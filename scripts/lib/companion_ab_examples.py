"""Fixed E0/E1 material binding; shared eight-request ledger/transport and narrow loader."""
import copy
import hashlib
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as eight

FROZEN = '.runtime-cache/companion-controlled-review/examples-only-lykfsyfq'
FREEZE_SHA = '21a4dcb2a497c93132660ab1d1808b0d9b4184b84825231cab09d383718d798b'
MODEL, ENDPOINT = eight.MODEL, eight.ENDPOINT
LIMITS = dict(maxRequests=8, maxOutputTokens=1536, maxTotalOutputTokens=12288, retries=0)
RUNNER_FILES = (*eight.RUNNER_FILES, 'scripts/lib/companion_ab_examples.py')


def jobs():
    return [f'desktop/old_advice/{scene}/{arm}'
            for i, scene in enumerate(('venting', 'opinion', 'resolved', 'explicit_help'))
            for arm in (('E0', 'E1') if i % 2 == 0 else ('E1', 'E0'))]


def runner_hashes(root):
    return {name: hashlib.sha256((Path(root) / name).read_bytes()).hexdigest() for name in RUNNER_FILES}


def materials(root):
    folder = ab.contained(root, Path(root) / FROZEN)
    raw = (folder / 'freeze.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == FREEZE_SHA, 'examples_freeze_changed')
    freeze = ab.decode(raw)
    for name, sha in freeze['filesSHA256'].items():
        ab.require(hashlib.sha256(ab.contained(folder, folder / name).read_bytes()).hexdigest() == sha,
                   'examples_material_changed')
    rows = ab.read_json(folder / 'requests.synthetic.json')
    ab.require([row['id'] for row in rows] == jobs(), 'examples_jobs_invalid')
    ab.require(ab.read_json(folder / 'rule-differences.json') == [], 'examples_rules_not_fixed')
    for row in rows:
        payload = row['request']
        ab.require(ab.digest(payload) == row['requestSHA256'] and payload['model'] == MODEL
                   and payload == ab.payload_for(row, MODEL) and 'thinking' not in payload
                   and 'reasoning_effort' not in payload, 'examples_payload_changed')
    return {row['id']: row for row in rows}


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    rows = materials(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = storage / ('examples-' + uuid.uuid4().hex)
    plan = dict(schema='companion-ab-examples-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=jobs(), limits=copy.deepcopy(LIMITS), frozenSHA256=FREEZE_SHA,
        runnerSHA256=runner_hashes(root),
        credentialLoaderSHA256=hashlib.sha256((root / eight.LOADER).read_bytes()).hexdigest())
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
    ab.require(plan.get('schema') == 'companion-ab-examples-v1'
               and re.fullmatch(r'examples-[0-9a-f]{32}', plan.get('id', ''))
               and folder.name == plan['id'] and plan.get('directory') == folder.relative_to(root).as_posix(),
               'examples_identity_invalid')
    ab.require(plan.get('limits') == LIMITS and plan.get('jobIds') == jobs() and plan.get('channel') == 'desktop'
               and plan.get('frozenSHA256') == FREEZE_SHA, 'examples_scope_changed')
    ab.require(plan.get('runnerSHA256') == runner_hashes(root), 'examples_runner_changed')
    ab.require(plan.get('planSHA256') == ab.digest({k:v for k,v in plan.items() if k != 'planSHA256'}),
               'examples_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'examples_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'examples_expired')
    approval, review = (ab.read_json(folder / name) for name in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=8)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
               and policy['ceiling'] <= 17000000
               and approval['credential']['environmentVariable'] == 'COMPANION_EXAMPLES_BATCH_KEY',
               'examples_authorized_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
               and review['outputRateMicrounitsPerMillion'] == 8000000
               and review['fixedFeeMicrounitsPerRequest'] == 0, 'examples_cost_assumptions_changed')
    rows = materials(root)
    ab.require(ab.read_json(folder / 'requests.actual.synthetic.json') == [rows[job] for job in jobs()],
               'examples_actual_requests_changed')
    return plan, approval, review, policy, rows


def run(root, folder, **kwargs):
    return eight.run(root, folder, validator=context, **kwargs)


def live(root, folder):
    return eight.live(root, folder, validator=context, runner=run)
