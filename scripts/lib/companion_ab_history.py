"""Frozen H0/H1 three-repeat schedule; reuse scoped transport, ledger and credential loader."""
import copy
import hashlib
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as shared

FROZEN = '.runtime-cache/companion-controlled-review/history-only-7e4rnt_8'
FREEZE_SHA = 'd153530e0b2573d9a6fc68657e8e3a435057d470ac18fc428290c124775de8d6'
MODEL, ENDPOINT = shared.MODEL, shared.ENDPOINT
LIMITS = dict(maxRequests=24, maxOutputTokens=1536, maxTotalOutputTokens=36864, retries=0)
RUNNER_FILES = (*shared.RUNNER_FILES, 'scripts/lib/companion_ab_history.py')


def runner_hashes(root):
    return {n: hashlib.sha256((Path(root) / n).read_bytes()).hexdigest() for n in RUNNER_FILES}


def materials(root):
    folder = ab.contained(root, Path(root) / FROZEN)
    raw = (folder / 'freeze.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == FREEZE_SHA, 'history_freeze_changed')
    for n, h in ab.decode(raw)['filesSHA256'].items():
        ab.require(hashlib.sha256(ab.contained(folder, folder / n).read_bytes()).hexdigest() == h,
                   'history_material_changed')
    base_rows = ab.read_json(folder / 'requests.synthetic.json')
    base = {r['id']: r for r in base_rows}
    draft = ab.read_json(folder / 'mapping/repeat-design.draft.json')
    mapping = {r['id']: r for r in ab.read_json(folder / 'mapping/review-key.json')}
    ab.require(len(base_rows) == len(base) == 8 and len(draft['schedule']) == len(mapping) == 24,
               'history_matrix_invalid')
    rows = {}
    for index, slot in enumerate(draft['schedule'], 1):
        label, base_id = slot['reviewId'], slot['baseRequestId']
        key = mapping[label]
        row = base[base_id]
        payload = row['request']
        ab.require(slot['order'] == index and label not in rows and key['baseRequestId'] == base_id
                   and slot['replicate'] == key['replicate'] and key['requestSHA256'] == row['requestSHA256'],
                   'history_schedule_invalid')
        ab.require(ab.digest(payload) == row['requestSHA256'] and payload['model'] == MODEL
                   and payload == ab.payload_for(row, MODEL) and 'thinking' not in payload
                   and 'reasoning_effort' not in payload, 'history_payload_changed')
        rows[label] = dict(copy.deepcopy(row), id=label, baseRequestId=base_id, replicate=slot['replicate'])
    ab.require(all(sum(r['baseRequestId'] == n for r in rows.values()) == 3 for n in base),
               'history_repeat_count_invalid')
    return rows


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    rows = materials(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = storage / ('history-' + uuid.uuid4().hex)
    plan = dict(schema='companion-ab-history-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=list(rows), limits=copy.deepcopy(LIMITS), stopOnAnyNonStop=True,
        frozenSHA256=FREEZE_SHA, runnerSHA256=runner_hashes(root),
        credentialLoaderSHA256=hashlib.sha256((root / shared.LOADER).read_bytes()).hexdigest())
    plan['planSHA256'] = ab.digest(plan)
    ab.contained(storage, folder).mkdir(parents=True, exist_ok=False)
    ab.write_new(folder / 'plan.json', plan)
    ab.write_new(folder / 'approval.json', dict(approved=False, planSHA256=plan['planSHA256']))
    ab.write_new(folder / 'cost-review.json', dict(reviewed=False, planSHA256=plan['planSHA256']))
    ab.write_new(folder / 'requests.actual.synthetic.json', list(rows.values()))
    for n in ('mapping/review-key.json', 'mapping/repeat-design.draft.json', 'review/items.template.json'):
        target = folder / n
        target.parent.mkdir(parents=True, exist_ok=True)
        ab.write_new(target, ab.read_json(root / FROZEN / n))
    rubric = (root / FROZEN / 'review/RUBRIC.md').read_text(encoding='utf-8')
    rubric = rubric.replace('（尚无模型输出）', '').replace(
        '当前24个空表只是未来重复抽样草案；没有模型回复，不得当作24次测试或评分。',
        '本目录逐项标记返回、失败与未尝试；空项不是模型输出，不自动当作评分。')
    (folder / 'review/RUBRIC.md').write_text(rubric, encoding='utf-8')
    return folder, plan


def context(root, folder, now):
    root, folder = Path(root), ab.contained(root, folder)
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-ab-history-v1'
               and re.fullmatch(r'history-[0-9a-f]{32}', plan.get('id', ''))
               and folder.name == plan['id'] and plan.get('directory') == folder.relative_to(root).as_posix(),
               'history_identity_invalid')
    rows = materials(root)
    ab.require(plan.get('limits') == LIMITS and plan.get('jobIds') == list(rows)
               and plan.get('channel') == 'desktop' and plan.get('stopOnAnyNonStop') is True
               and plan.get('frozenSHA256') == FREEZE_SHA, 'history_scope_changed')
    ab.require(plan.get('runnerSHA256') == runner_hashes(root), 'history_runner_changed')
    ab.require(plan.get('planSHA256') == ab.digest({k:v for k,v in plan.items() if k != 'planSHA256'}),
               'history_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'history_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'history_expired')
    approval, review = (ab.read_json(folder / n) for n in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=24)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
               and policy['ceiling'] <= 51000000
               and approval['credential']['environmentVariable'] == 'COMPANION_HISTORY_BATCH_KEY',
               'history_authorized_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
               and review['outputRateMicrounitsPerMillion'] == 8000000
               and review['fixedFeeMicrounitsPerRequest'] == 0, 'history_cost_assumptions_changed')
    ab.require(ab.read_json(folder / 'requests.actual.synthetic.json') == list(rows.values()), 'history_actual_requests_changed')
    for n in ('mapping/review-key.json', 'mapping/repeat-design.draft.json', 'review/items.template.json'):
        ab.require(ab.read_json(folder / n) == ab.read_json(root / FROZEN / n), 'history_review_mapping_changed')
    return plan, approval, review, policy, rows


def run(root, folder, **kwargs):
    return shared.run(root, folder, validator=context, max_requests=24, require_stop=True, **kwargs)


def live(root, folder):
    return shared.live(root, folder, validator=context, runner=run, max_requests=24)
