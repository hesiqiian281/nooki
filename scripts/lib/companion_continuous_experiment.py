"""Three dynamic desktop turns: reuse approved transport, pricing and journal primitives."""
import copy
from contextvars import ContextVar
import hashlib
import importlib.util
import ipaddress
import json
import mmap
import os
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as shared
from companion_ab_desktop_rules import validate_response

MODEL, ENDPOINT = 'deepseek-flash', 'https://api.deepseek.com/chat/completions'
TURNS = ('W1', 'W2', 'W3')
LIMITS = dict(maxRequests=3, maxOutputTokens=1200, maxTotalOutputTokens=3600, maxPayloadBytes=131072, retries=0)
ENV_NAME = 'COMPANION_CONTINUOUS_BATCH_KEY'
MATERIAL = '.runtime-cache/companion-continuous-review/r18-new-topics-20261108'
INPUT_HASHES = {
    'runtime-inputs/chains.json': 'b7fa9fbc2c0c13de607ee86499364a7e7d3ec438ac099f2de67c73db61da7bf9',
    'runtime-inputs/initial-state.json': '54de04a32b525de89cef7a555af156a76bebdf4dae614b2ba6f7ef2f744ed755',
}


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def network_allowed(ticket, event, args):
    if not ticket.get():
        return False
    if event == 'socket.getaddrinfo':
        return args[0] == 'api.deepseek.com' and args[1] == 443
    if event == 'socket.connect':
        try:
            return args[1][1] == 443 and ipaddress.ip_address(args[1][0]).is_global
        except (ValueError, TypeError, IndexError):
            return False
    return False


def inputs(root):
    values = {}
    for name, expected in INPUT_HASHES.items():
        path = ab.contained(root, Path(root) / MATERIAL / name)
        ab.require(sha(path) == expected, 'continuous_input_changed')
        values[name] = ab.read_json(path)
    chain = next(c for c in values['runtime-inputs/chains.json']['chains'] if c['id'] == 'work-dedupe')
    turns = chain['userTurns'][:3]
    ab.require(tuple(t['id'] for t in turns) == TURNS and all(t['assistantReply'] is None for t in turns),
               'continuous_scope_invalid')
    return copy.deepcopy(turns), values['runtime-inputs/initial-state.json']


def source_hashes(root):
    root = Path(root)
    # Static source only. No enumeration of data, profiles, attachments or installed runtimes.
    files = [p.relative_to(root).as_posix() for directory in ('engine/core', 'engine/plugins')
             for p in sorted((root / directory).rglob('*.py'))]
    files += ['scripts/companion-ab-experiment.py', 'scripts/companion-controlled-review.py',
        'scripts/lib/companion_continuous_experiment.py', 'scripts/lib/companion_continuous_host.py',
        'scripts/lib/companion_ab_experiment.py', 'scripts/lib/companion_ab_tail.py',
        'scripts/lib/companion_ab_continuation.py',
        'scripts/lib/companion_ab_desktop_rules.py', 'engine/test_companion_continuous.py',
        'engine/test_companion_media_feedback.py', 'engine/test_companion_sync.py',
        'engine/test_desktop_memory.py', 'engine/test_desktop_relation.py']
    return {n: sha(ab.contained(root, root / n)) for n in files}


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    turns, _ = inputs(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = ab.contained(storage, storage / ('continuous-' + uuid.uuid4().hex))
    plan = dict(schema='companion-continuous-w1-w3-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=list(TURNS), limits=copy.deepcopy(LIMITS), policy='A-production-only',
        model=MODEL, endpoint=ENDPOINT, thinking={'type': 'disabled'}, temperature=1.05,
        response_format={'type': 'json_object'}, inputSHA256=INPUT_HASHES,
        userTurnsSHA256=ab.digest(turns), sourceSHA256=source_hashes(root),
        credentialLoaderSHA256=sha(root / shared.LOADER), dynamicHistory=True, stopOnAnyNonStop=True)
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {'plan.json': plan, 'approval.json': dict(approved=False, planSHA256=plan['planSHA256']),
        'cost-review.json': dict(reviewed=False, planSHA256=plan['planSHA256']),
        'cost-proposal.json': dict(approved=False, currency='CNY', maxCostMicrounits=7000000,
            maxInputTokens=1048576, inputRateMicrounitsPerMillion=2000000,
            outputRateMicrounitsPerMillion=8000000, reservationMicrounitsPerRequest=2106752,
            reservationTotalMicrounits=6320256, source='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
            checkedDate='2026-11-08', credentialScope='Existing credential proposed for these three synthetic requests only; not yet authorized.'),
        'user-turns.synthetic.json': turns}.items():
        ab.write_new(folder / name, value)
    return folder, plan


def context(root, folder, now=None):
    root, folder = Path(root), ab.contained(root, folder)
    now = time.time() if now is None else now
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-continuous-w1-w3-v1'
        and re.fullmatch(r'continuous-[0-9a-f]{32}', plan.get('id', ''))
        and plan['id'] == folder.name and plan.get('directory') == folder.relative_to(root).as_posix(),
        'continuous_plan_identity_invalid')
    ab.require(plan.get('planSHA256') == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}), 'continuous_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'continuous_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'continuous_expired')
    ab.require(plan.get('jobIds') == list(TURNS) and plan.get('limits') == LIMITS
        and plan.get('channel') == 'desktop' and plan.get('policy') == 'A-production-only'
        and plan.get('model') == MODEL and plan.get('endpoint') == ENDPOINT
        and plan.get('thinking') == {'type': 'disabled'} and plan.get('temperature') == 1.05
        and plan.get('response_format') == {'type': 'json_object'} and plan.get('dynamicHistory') is True
        and plan.get('stopOnAnyNonStop') is True and plan.get('inputSHA256') == INPUT_HASHES,
        'continuous_scope_changed')
    approval, review = (ab.read_json(folder / n) for n in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=3, max_output=1200)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
        and policy['ceiling'] <= 7000000 and approval['credential']['environmentVariable'] == ENV_NAME,
        'continuous_approval_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
        and review['outputRateMicrounitsPerMillion'] == 8000000 and review['fixedFeeMicrounitsPerRequest'] == 0,
        'continuous_cost_assumptions_changed')
    ab.require(plan.get('sourceSHA256') == source_hashes(root), 'continuous_source_changed')
    ab.require(plan.get('credentialLoaderSHA256') == sha(root / shared.LOADER), 'continuous_loader_changed')
    turns, state = inputs(root)
    ab.require(plan.get('userTurnsSHA256') == ab.digest(turns)
        and ab.read_json(folder / 'user-turns.synthetic.json') == turns, 'continuous_user_turns_changed')
    return plan, approval, review, policy, turns, state


class Gateway:
    """Plan-bound meter. App transport always uses fixture-only authentication."""
    turn_ids = TURNS
    history_offset = 0

    @staticmethod
    def context(root, folder, now=None):
        return context(root, folder, now)

    def expected_sources(self, index, source_id):
        return [] if index != 1 else [dict(id=source_id, text=self.turns[index]['userText'], origin='current')]

    def committed_source(self, index, request_id):
        return 'eligible:' + request_id if index == 1 else 'ineligible'

    def restore_environment(self, env):
        pass

    def __init__(self, root, folder, *, transport, credential_reader, clock=None):
        self.root, self.folder = Path(root), Path(folder)
        self.clock = clock or time.time
        self.bound = self.context(root, folder, self.clock())
        self.plan, self.approval, self.review, self.policy, self.turns, self.state = self.bound
        self.transport, self.reader = transport, credential_reader
        self.attempts, self.completed, self.received, self.key = 0, 0, {}, None
        self.active, self.before, self.observation, self.stopped = None, [], None, None

    def fresh(self):
        ab.require(self.context(self.root, self.folder, self.clock())[:3] == self.bound[:3], 'continuous_authorization_changed')

    def begin_turn(self, index, before):
        self.fresh()
        ab.require(self.stopped is None and index == self.completed == self.attempts and index < len(self.turn_ids),
                   'continuous_turn_order_invalid')
        self.active, self.before = index, copy.deepcopy(before)
        ab.require(len(before) == self.history_offset + index * 2, 'continuous_history_count_invalid')

    def stop(self, code):
        if self.stopped is None:
            self.stopped = code
            ab.append_event(self.folder / 'journal.jsonl', dict(kind='stopped', code=code,
                attempts=self.attempts, completed=self.completed, unattempted=list(self.turn_ids[self.attempts:])))

    def send(self, url, payload, observed):
        self.fresh()
        i = self.active
        ab.require(self.stopped is None and i is not None and self.attempts == self.completed == i and i < len(self.turn_ids),
                   'continuous_extra_model_call_denied')
        ab.require(url == 'https://fixture.invalid/chat/completions'
            and observed == {'retry_limit': 0, 'naturalMemoryPolicyPresent': True}, 'continuous_host_transport_changed')
        expected = dict(model=MODEL, temperature=1.05, max_tokens=1200, stream=False,
                        thinking={'type': 'disabled'}, response_format={'type': 'json_object'})
        ab.require({k: v for k, v in payload.items() if k != 'messages'} == expected, 'continuous_wire_parameters_changed')
        ab.require(len(json.dumps(payload, ensure_ascii=False).encode('utf-8')) <= 131072, 'continuous_input_bytes_exceeded')
        messages = payload['messages']
        ab.require([m['role'] for m in messages] == ['system'] + ['user', 'assistant'] * (self.history_offset // 2 + i) + ['user'],
                   'continuous_wire_roles_changed')
        for name, block in self.state['productionExpressionRules'].items():
            ab.require(messages[0]['content'].count(block) == 1, 'continuous_production_A_changed')
        ab.require(messages[0]['content'].count(self.state['continuousExamples']) == 1, 'continuous_examples_changed')
        ab.require(self.state['persona']['text'] in messages[0]['content'], 'continuous_persona_changed')
        current = ab.decode(messages[-1]['content'])
        ab.require(current['current_request'] == self.turns[i]['userText'], 'continuous_current_user_changed')
        scope = 'desktop:local-user:persona:' + self.state['persona']['id']
        source_id = hashlib.sha256((scope + '\0' + self.plan['id'] + '-' + self.turn_ids[i]).encode()).hexdigest()[:32]
        ab.require(set(current) == {'current_request', 'current_source_id', 'sources', 'targets'}
            and current['current_source_id'] == source_id and current['targets'] == []
            and current['sources'] == self.expected_sources(i, source_id), 'continuous_source_protocol_changed')
        for old, incoming in zip(self.before, messages[1:-1]):
            actual = ab.decode(incoming['content'])['reply'] if incoming['role'] == 'assistant' else incoming['content']
            ab.require(old['role'] == incoming['role'] and actual == old['content'], 'continuous_stored_history_changed')
        if self.key is None:
            self.key = self.reader(self.policy['environmentVariable'])
            ab.require(isinstance(self.key, str) and 8 <= len(self.key) <= 4096
                and not re.search(r'[\r\n\x00]', self.key), 'credential_unavailable')
        ab.require((self.attempts + 1) * self.policy['ticket'] <= self.policy['ceiling'], 'continuous_budget_exhausted')
        name = self.turn_ids[i]
        ab.write_new(self.folder / ('request-' + name + '.json'), payload)
        ab.append_event(self.folder / 'journal.jsonl', dict(kind='reserved', turn=name,
            payloadSHA256=ab.digest(payload), historySHA256=ab.digest(self.before),
            costMicrounits=self.policy['ticket'], outputTokens=1200))
        self.attempts += 1
        result = None
        try:
            result = self.transport(ENDPOINT, copy.deepcopy(payload), self.key)
            ab.validate_result(result, self.policy['inputBound'], max_output=1200)
            ab.require(self.key not in result['content'], 'response_contains_credential')
            ab.write_new(self.folder / ('response-' + name + '.json'), result)
            ab.require(result['finish_reason'] == 'stop', 'continuous_nonstop_no_retry')
            envelope = validate_response(result)
            ab.require(envelope['memory']['intent'] == 'none'
                and all(v == '' for k, v in envelope['memory'].items() if k != 'intent'),
                'continuous_memory_proposal_requires_review')
            self.received[name] = copy.deepcopy(result)
            return result
        except BaseException as error:
            # No raw exception, provider error body or reasoning is logged.
            if result is not None:
                from companion_ab_continuation import observation
                ab.append_event(self.folder / 'observations.jsonl', dict(turn=name, result=observation(result, self.key)))
            code = str(error) if isinstance(error, ab.Denied) else 'continuous_transport_unknown_no_retry'
            self.stop(code)
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            raise ab.Denied(code) from None

    def commit_turn(self, host_record):
        self.fresh()
        ab.require(self.stopped is None and self.active == self.completed
            and self.attempts == self.completed + 1, 'continuous_host_commit_order_invalid')
        i = self.completed
        host, after = host_record['hostResult'], host_record['historyAfter']
        ab.require(host.get('ok') is True and not any(k in host for k in
            ('memory_notice', 'memory_warning', 'memory_proposal', 'history_warning')), 'continuous_host_result_requires_review')
        ab.require(len(after) == self.history_offset + (i + 1) * 2 and after[:-2] == self.before
            and [r['role'] for r in after] == ['user', 'assistant'] * (self.history_offset // 2 + i + 1)
            and after[-2]['content'] == self.turns[i]['userText'] and after[-1]['content'] == host['text'],
            'continuous_commit_history_invalid')
        ab.require('desktop_input_pending' not in after[-2]['meta'], 'continuous_input_not_committed')
        expected_request_id = self.plan['id'] + '-' + self.turn_ids[i]
        ab.require(host_record['body']['request_id'] == expected_request_id
            and after[-2]['meta']['desktop_message_id'] == host['user_message_id']
            and after[-1]['meta']['desktop_message_id'] == host['message_id']
            and after[-2]['meta']['desktop_memory_source'] == after[-1]['meta']['desktop_memory_source']
                == self.committed_source(i, expected_request_id),
            'continuous_committed_source_proof_invalid')
        name = self.turn_ids[i]
        ab.write_new(self.folder / ('turn-' + name + '.json'), host_record)
        ab.append_event(self.folder / 'journal.jsonl', dict(kind='committed', turn=name,
            recordSHA256=ab.digest(host_record), historySHA256=ab.digest(after)))
        self.completed += 1
        self.active = None


def completed_read(folder, policy, expected=3):
    path = Path(folder) / 'completed.json'
    if not path.is_file():
        return None
    receipt = ab.read_json(path)
    ab.require(receipt.get('binding') == policy['binding'] and receipt.get('attempts') == receipt.get('completed') == expected
        and receipt.get('journalSHA256') == sha(Path(folder) / 'journal.jsonl'), 'continuous_completed_receipt_changed')
    for name, expected_hash in receipt['filesSHA256'].items():
        ab.require(sha(ab.contained(folder, Path(folder) / name)) == expected_hash, 'continuous_completed_file_changed')
    return dict(state='completed', attempts=expected, completed=expected, callsThisRun=0)


async def execute(root, folder, *, transport, credential_reader, clock=None, gateway_type=Gateway):
    """Only called inside the existing guarded runtime. No application import before approval."""
    bound = gateway_type.context(root, folder, clock() if clock else None)
    count = len(bound[0]['jobIds'])
    folder = Path(folder)
    with ab.exclusive(folder):
        cold = completed_read(folder, bound[3], expected=count)
        if cold:
            return cold
        ab.require(not any((folder / n).exists() for n in ('started.json', 'journal.jsonl')), 'continuous_started_no_resume')
        ab.write_new(folder / 'started.json', dict(binding=bound[3]['binding']))
        ab.append_event(folder / 'journal.jsonl', dict(kind='binding', binding=bound[3]['binding']))
        gateway = gateway_type(root, folder, transport=transport, credential_reader=credential_reader, clock=clock)
        try:
            from companion_continuous_host import run_host
            records = await run_host(gateway)
            ab.require(gateway.attempts == gateway.completed == count, 'continuous_incomplete')
            result = dict(state='completed', attempts=count, completed=count, callsThisRun=count,
                reservedCostMicrounits=count * gateway.policy['ticket'], currency='CNY')
            ab.write_new(folder / 'outputs.synthetic.json', records)
            files = [f'{kind}-{turn}.json' for turn in gateway.turn_ids for kind in ('request', 'response', 'turn')]
            ab.write_new(folder / 'completed.json', dict(binding=gateway.policy['binding'], **result,
                journalSHA256=sha(folder / 'journal.jsonl'), filesSHA256={n: sha(folder / n) for n in files}))
            return result
        except BaseException as error:
            gateway.stop(str(error) if isinstance(error, ab.Denied) else 'continuous_host_failed_no_retry')
            if isinstance(error, (KeyboardInterrupt, SystemExit)):
                raise
            return dict(state='stopped_no_retry', attempts=gateway.attempts, completed=gateway.completed,
                        code=gateway.stopped, callsThisRun=gateway.attempts)
        finally:
            gateway.key = None


def read_approved_credential(root):
    """Future authorized run only. Reuse the old reviewed whitelist parser, never log secrets."""
    path = ab.contained(root, Path(root) / shared.LOADER)
    spec = importlib.util.spec_from_file_location('continuous_reviewed_field_parser', path)
    loader = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loader)
    profile = Path(os.environ['APPDATA']) / 'WhaleBuddy-Natural-Memory-Clean-20261102-4b0e6c12'
    base = profile / '鲸鱼娘工作台'
    pointer = profile / 'active-data-dir.json'
    if pointer.is_file():
        metadata = json.loads(pointer.read_text(encoding='utf-8-sig'))
        if isinstance(metadata, dict) and metadata.get('directory'):
            base = Path(metadata['directory'])
    with (base / 'settings/.env').open('rb') as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as mapped:
        ab.require(loader.field(mapped, 'LLM_PROVIDER') == 'deepseek' and loader.field(mapped, 'LLM_MODEL') == MODEL
            and loader.field(mapped, 'LLM_BASE_URL').rstrip('/') == 'https://api.deepseek.com', 'continuous_credential_recipient_changed')
        key = loader.field(mapped, 'LLM_API_KEY') or loader.field(mapped, 'DEEPSEEK_API_KEY')
        ab.require(8 <= len(key) <= 4096 and key.isascii(), 'credential_unavailable')
        return key


def live(root, folder, *, context_reader=context, execute_runner=execute, runtime_scope='continuous-w1-w3-runtime', max_requests=3):
    """One-shot explicit authorization required; preparation and verification never call the loader."""
    root, folder = Path(root), Path(folder)
    bound = context_reader(root, folder)
    with ab.exclusive(folder):
        cold = completed_read(folder, bound[3], expected=max_requests)
        if cold:
            return cold
        ab.require(not any((folder / n).exists() for n in ('live-attempt.json', 'started.json', 'journal.jsonl')),
                   'continuous_already_attempted_no_retry')
        ab.write_new(folder / 'live-attempt.json', dict(planSHA256=bound[0]['planSHA256'], startedAt=int(time.time())))
    key = None
    receipt = dict(credentialRead=False, transportEntries=0, retries=0, userAppsOperated=False, qqSends=0)
    class Entry:
        def __init__(self):
            self.ticket = ContextVar('continuous_authorized_post_only', default=False)
            self.allowed_plan_folder = folder

        def network_allowed(self, event, args):
            return network_allowed(self.ticket, event, args)

        async def run(self, stage):
            receipt['isolationStage'] = str(stage.relative_to(root))
            def send(endpoint, payload, supplied):
                ab.require(endpoint == ENDPOINT and supplied == key, 'continuous_transport_binding_invalid')
                receipt['transportEntries'] += 1
                print(json.dumps(dict(attempt=receipt['transportEntries'], limit=max_requests, max_tokens=1200)), flush=True)
                token = self.ticket.set(True)
                try:
                    return ab.post_once(endpoint, payload, supplied)
                finally:
                    self.ticket.reset(token)
            receipt.update(await execute_runner(root, folder, transport=send, credential_reader=lambda _: key))
            return receipt
    try:
        # Read only after the new plan is approved and one-shot marker persisted, before application bootstrap.
        key = read_approved_credential(root)
        receipt['credentialRead'] = True
        spec = importlib.util.spec_from_file_location('continuous_guarded_runtime', root / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.main(argv=['--scope', runtime_scope], entry_callback=Entry())
    except ab.Denied as error:
        receipt.update(state='stopped_no_retry', code=str(error))
    except BaseException as error:
        # Class and source location only: never echo exception values or credential paths.
        frame = error.__traceback__
        while frame and frame.tb_next:
            frame = frame.tb_next
        site = dict(file=Path(frame.tb_frame.f_code.co_filename).name,
                    function=frame.tb_frame.f_code.co_name, line=frame.tb_lineno) if frame else None
        receipt.update(state='stopped_no_retry', code='continuous_execution_exception',
                       exceptionKind=type(error).__name__, exceptionSite=site)
    finally:
        key = None
    ab.write_new(folder / 'execution-receipt.json', receipt)
    return receipt
