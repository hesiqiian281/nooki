"""Eight fixed B0/B1 requests; reuse the original transport, ledger and cost guards."""
import copy
import hashlib
import importlib.util
import json
import mmap
import os
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab

FROZEN = '.runtime-cache/companion-controlled-review/b0-b1-mubqi53i'
FREEZE_SHA = '3b24558167726e9e2cc7fde5cd1b9335b5ffe7d297ddd0728efadfe38a6bc2a2'
MODEL = 'deepseek-flash'
ENDPOINT = 'https://api.deepseek.com/chat/completions'
LIMITS = dict(maxRequests=8, maxOutputTokens=1536, maxTotalOutputTokens=12288, retries=0)
LOADER = '.runtime-cache/companion-ab-experiment/ab-d02e698675bc40f082b550ebea33562a/execute-authorized-once.py'
RUNNER_FILES = ('scripts/lib/companion_ab_tail.py', 'scripts/lib/companion_ab_experiment.py',
                'scripts/lib/companion_ab_continuation.py', 'scripts/companion-ab-experiment.py')


def runner_hashes(root):
    return {name: hashlib.sha256((Path(root) / name).read_bytes()).hexdigest() for name in RUNNER_FILES}


def jobs():
    return [f'desktop/old_advice/{scene}/{arm}'
            for i, scene in enumerate(('venting', 'opinion', 'resolved', 'explicit_help'))
            for arm in (('B0', 'B1') if i % 2 == 0 else ('B1', 'B0'))]


def materials(root):
    folder = ab.contained(root, Path(root) / FROZEN)
    raw = (folder / 'freeze.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == FREEZE_SHA, 'tail_freeze_changed')
    freeze = ab.decode(raw)
    for name, sha in freeze['filesSHA256'].items():
        ab.require(hashlib.sha256(ab.contained(folder, folder / name).read_bytes()).hexdigest() == sha,
                   'tail_material_changed')
    rows = ab.read_json(folder / 'requests.synthetic.json')
    ab.require([row['id'] for row in rows] == jobs(), 'tail_jobs_invalid')
    for row in rows:
        payload = row['request']
        ab.require(ab.digest(payload) == row['requestSHA256'] and payload['model'] == MODEL
                   and payload == ab.payload_for(row, MODEL) and 'thinking' not in payload
                   and 'reasoning_effort' not in payload, 'tail_payload_changed')
    return {row['id']: row for row in rows}


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    rows = materials(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = storage / ('tail-' + uuid.uuid4().hex)
    plan = dict(schema='companion-ab-tail-v1', id=folder.name, channel='desktop',
                directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
                jobIds=jobs(), limits=copy.deepcopy(LIMITS), frozenSHA256=FREEZE_SHA,
                runnerSHA256=runner_hashes(root),
                credentialLoaderSHA256=hashlib.sha256((root / LOADER).read_bytes()).hexdigest())
    plan['planSHA256'] = ab.digest(plan)
    ab.contained(storage, folder).mkdir(parents=True, exist_ok=False)
    ab.write_new(folder / 'plan.json', plan)
    ab.write_new(folder / 'approval.json', dict(approved=False, planSHA256=plan['planSHA256']))
    ab.write_new(folder / 'cost-review.json', dict(reviewed=False, planSHA256=plan['planSHA256']))
    ab.write_new(folder / 'requests.actual.synthetic.json', [rows[job] for job in jobs()])
    return folder, plan


def context(root, folder, now):
    root, folder = Path(root), ab.contained(root, folder)
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-ab-tail-v1' and
               re.fullmatch(r'tail-[0-9a-f]{32}', plan.get('id', '')) and
               folder.name == plan['id'] and plan.get('directory') == folder.relative_to(root).as_posix(),
               'tail_identity_invalid')
    ab.require(plan.get('limits') == LIMITS and plan.get('jobIds') == jobs()
               and plan.get('channel') == 'desktop' and plan.get('frozenSHA256') == FREEZE_SHA,
               'tail_scope_changed')
    ab.require(plan.get('runnerSHA256') == runner_hashes(root), 'tail_runner_changed')
    ab.require(plan.get('planSHA256') == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}),
               'tail_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'tail_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'tail_expired')
    approval = ab.read_json(folder / 'approval.json')
    review = ab.read_json(folder / 'cost-review.json')
    policy = ab.validate_approval(plan, approval, review, now, max_requests=8)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT
               and approval['currency'] == 'CNY' and policy['ceiling'] <= 17000000
               and approval['credential']['environmentVariable'] == 'COMPANION_TAIL_BATCH_KEY',
               'tail_authorized_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
               and review['outputRateMicrounitsPerMillion'] == 8000000
               and review['fixedFeeMicrounitsPerRequest'] == 0, 'tail_cost_assumptions_changed')
    rows = materials(root)
    ab.require(ab.read_json(folder / 'requests.actual.synthetic.json') == [rows[job] for job in jobs()],
               'tail_actual_requests_changed')
    return plan, approval, review, policy, rows


def run(root, folder, *, transport=None, credential_reader=None, clock=None, validator=None,
        max_requests=8, require_stop=False, max_output=1536, response_validator=None):
    clock = clock or time.time
    validate = context if validator is None else validator
    folder = Path(folder)
    plan, approval, review, policy, rows = validate(root, folder, clock())
    ab.integer(max_requests, 'scoped_request_count_invalid', 1, 24)
    ab.require(plan['limits']['maxRequests'] == max_requests, 'scoped_request_count_mismatch')
    ab.require(plan['limits']['maxOutputTokens'] == max_output, 'scoped_output_cap_mismatch')
    with ab.exclusive(folder):
        for name in ('started.json', 'journal.jsonl'):
            ab.contained(folder, folder / name)
        done = ab.journal_state(folder, plan, policy, rows, approval, max_requests=max_requests, max_output=max_output)
        if require_stop:
            for line in (folder / 'journal.jsonl').read_bytes().splitlines():
                event = ab.decode(line)
                if event.get('kind') == 'completed':
                    ab.require(event['result']['finish_reason'] == 'stop', 'previous_nonstop_review_required')
                    if response_validator is not None:
                        response_validator(event['result'])
        if len(done) == max_requests:
            return dict(state='completed', attempts=max_requests, callsThisRun=0)
        reader = os.environ.get if credential_reader is None else credential_reader
        key = reader(policy['environmentVariable'])
        ab.require(isinstance(key, str) and 8 <= len(key) <= 4096 and not re.search(r'[\r\n\x00]', key),
                   'credential_unavailable')
        calls = 0
        for job in plan['jobIds'][len(done):]:
            current = validate(root, folder, clock())
            ab.require(current[:3] == (plan, approval, review), 'tail_approval_changed_during_run')
            payload = copy.deepcopy(rows[job]['request'])
            ab.require((len(done) + 1) * policy['ticket'] <= policy['ceiling'], 'budget_exhausted')
            ab.append_event(folder / 'journal.jsonl', dict(kind='reserved', sample=job,
                payloadSHA256=ab.digest(payload), costMicrounits=policy['ticket'], outputTokens=max_output))
            try:
                calls += 1
                result = (ab.post_once if transport is None else transport)(ENDPOINT, payload, key)
                ab.validate_result(result, policy['inputBound'], max_output=max_output)
                ab.require(key not in result['content'], 'response_contains_credential')
                if require_stop:
                    ab.require(result['finish_reason'] == 'stop', 'nonstop_batch_stopped_no_retry')
                if response_validator is not None:
                    response_validator(result)
                ab.append_event(folder / 'journal.jsonl', dict(kind='completed', sample=job, result=result))
                done.append(job)
            except BaseException as error:
                # Keep a bounded observation, including an empty length failure; no reasoning text is retained.
                from companion_ab_continuation import observation
                if 'result' in locals():
                    ab.append_event(folder / 'transport-observations.jsonl',
                                    dict(sample=job, result=observation(result, key)))
                ab.append_event(folder / 'journal.jsonl', dict(kind='stopped_unknown', sample=job))
                if isinstance(error, (KeyboardInterrupt, SystemExit)):
                    raise
                raise ab.Denied('request_unknown_batch_stopped_no_retry') from None
            finally:
                if 'result' in locals():
                    del result
        del key
        return dict(state='completed', attempts=len(done), callsThisRun=calls,
                    reservedCostMicrounits=len(done) * policy['ticket'], currency='CNY')


def live(root, folder, *, validator=None, runner=None, max_requests=8, max_output=1536):
    """Narrow one-shot loader. Invoke only with explicit current-batch user authorization."""
    root, folder = Path(root), Path(folder)
    plan, *_ = (context if validator is None else validator)(root, folder, time.time())
    ab.integer(max_requests, 'scoped_request_count_invalid', 1, 24)
    ab.require(plan['limits']['maxRequests'] == max_requests, 'scoped_request_count_mismatch')
    ab.require(plan['limits']['maxOutputTokens'] == max_output, 'scoped_output_cap_mismatch')
    ab.require(not any((folder / name).exists() for name in
               ('live-attempt.json', 'started.json', 'journal.jsonl', 'run.lock')), 'tail_already_started_no_retry')
    loader_path = ab.contained(root, root / LOADER)
    ab.require(hashlib.sha256(loader_path.read_bytes()).hexdigest() == plan['credentialLoaderSHA256'],
               'tail_credential_loader_changed')
    spec = importlib.util.spec_from_file_location('tail_reviewed_field_parser', loader_path)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)  # Defines the old whitelist parser; does not run its main.
    ab.write_new(folder / 'live-attempt.json', dict(planSHA256=plan['planSHA256'], startedAt=int(time.time())))
    receipt = dict(plan=plan['id'], credentialExtracted=False, transportEntries=0, retries=0,
                   userAppsOperated=False, qqSends=0)

    def reader(_name):
        profile = Path(os.environ['APPDATA']) / 'WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12'
        base = profile / '鲸鱼娘工作台'
        pointer = profile / 'active-data-dir.json'
        if pointer.is_file():
            metadata = json.loads(pointer.read_text(encoding='utf-8-sig'))
            if isinstance(metadata, dict) and metadata.get('directory'):
                base = Path(metadata['directory'])
        with (base / 'settings/.env').open('rb') as stream:
            with mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as mapped:
                ab.require(loader.field(mapped, 'LLM_PROVIDER') == 'deepseek'
                           and loader.field(mapped, 'LLM_MODEL') == MODEL
                           and loader.field(mapped, 'LLM_BASE_URL').rstrip('/') == 'https://api.deepseek.com',
                           'tail_r17_model_changed')
                key = loader.field(mapped, 'LLM_API_KEY') or loader.field(mapped, 'DEEPSEEK_API_KEY')
                ab.require(8 <= len(key) <= 4096 and key.isascii(), 'credential_unavailable')
                receipt['credentialExtracted'] = True
                return key

    def sender(endpoint, payload, key):
        receipt['transportEntries'] += 1
        print(json.dumps(dict(attempt=receipt['transportEntries'], limit=max_requests, max_tokens=max_output)), flush=True)
        try:
            result = ab.post_once(endpoint, payload, key)
            safe = dict(responseReceived=True,
                        visibleChars=len(result['content']) if isinstance(result.get('content'), str) else 0)
            if result.get('finish_reason') in ('stop', 'length'):
                safe['finish_reason'] = result['finish_reason']
            if type(result.get('completion_tokens')) is int:
                safe['completion_tokens'] = result['completion_tokens']
            print(json.dumps(safe), flush=True)
            return result
        except ab.Denied as error:
            receipt['transportCode'] = str(error)
            raise

    try:
        receipt.update((run if runner is None else runner)(root, folder, transport=sender, credential_reader=reader))
    except ab.Denied as error:
        receipt.update(state='stopped_no_retry', code=str(error))
    except BaseException:
        receipt.update(state='stopped_no_retry', code='tail_execution_exception')
    receipt['finishedAt'] = int(time.time())
    ab.write_new(folder / 'execution-receipt.json', receipt)
    return receipt
