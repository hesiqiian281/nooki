"""Frozen one-example factor. Reuse the existing scoped sender and append-only ledger."""
import copy
import hashlib
from pathlib import Path
import random
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as shared
from companion_ab_desktop_rules import validate_response as desktop_response

FROZEN = '.runtime-cache/companion-controlled-review/small-trouble-2ks7p4an'
SUMMARY_SHA = 'f2cf3ad258bca936cc5831d92f6ed87fb6e7a7213b00ae3d3f7e90ddfda0b98f'
MANIFEST_SHA = 'f8c1729bba4aab4784a74e5450689444d5e293ce04b4dac694a146356aafcaa9'
MODEL, ENDPOINT = shared.MODEL, shared.ENDPOINT
CHANNEL = 'desktop_and_qq_private'
ENV_NAME = 'COMPANION_SMALL_TROUBLE_BATCH_KEY'
LIMITS = dict(maxRequests=24, maxOutputTokens=1200, maxTotalOutputTokens=28800, retries=0)
RUNNER_FILES = (*shared.RUNNER_FILES, 'scripts/lib/companion_ab_desktop_rules.py',
                'scripts/lib/companion_small_trouble_experiment.py')


def runner_hashes(root):
    return {name: hashlib.sha256((Path(root)/name).read_bytes()).hexdigest() for name in RUNNER_FILES}


def materials(root):
    folder = ab.contained(root, Path(root)/FROZEN)
    ab.require(hashlib.sha256((folder/'summary.json').read_bytes()).hexdigest() == SUMMARY_SHA,
               'small_trouble_frozen_summary_changed')
    base = folder/'materials'
    raw = (base/'manifest.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == MANIFEST_SHA, 'small_trouble_frozen_manifest_changed')
    for name, digest in ab.decode(raw).items():
        ab.require(hashlib.sha256(ab.contained(base, base/name).read_bytes()).hexdigest() == digest,
                   'small_trouble_frozen_material_changed')
    schedule = ab.read_json(base/'future-schedule.unapproved.json')
    ab.require(schedule['approved'] is False and schedule['sendable'] is False and len(schedule['rows']) == 24,
               'small_trouble_frozen_schedule_invalid')
    rows = []
    for slot in schedule['rows']:
        request = ab.read_json(ab.contained(base, base/slot['requestFile']))
        ab.require(request == ab.payload_for(dict(request=request), MODEL, max_output=1200),
                   'small_trouble_payload_invalid')
        rows.append(dict(baseRequestId=slot['id'], channel=slot['channel'], scene=slot['scene'],
                         arm=slot['arm'], replicate=slot['repeat'], request=request, requestSHA256=ab.digest(request)))
    return rows


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    base = materials(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root/'.runtime-cache/companion-ab-experiment')
    folder = ab.contained(storage, storage/('small-trouble-'+uuid.uuid4().hex))
    rows, mapping, items = [], [], []
    for index, row in enumerate(base, 1):
        label = 'item-'+uuid.uuid4().hex[:16]
        rows.append(dict(copy.deepcopy(row), id=label))
        mapping.append(dict(id=label, order=index, baseRequestId=row['baseRequestId'],
                            channel=row['channel'], scene=row['scene'], arm=row['arm'],
                            replicate=row['replicate'], requestSHA256=row['requestSHA256']))
        user = row['request']['messages'][-1]['content']
        if row['channel'] == 'desktop':
            user = ab.decode(user)['current_request']
        items.append(dict(id=label, channel=row['channel'], currentUser=user,
            priorMessages=copy.deepcopy(row['request']['messages'][1:-1]), response=None, status='not_run',
            assessment=dict(unsolicitedTasks=None, unnecessaryChecks=None, questionPurpose=None,
                specificEngagement=None, inventedFacts=None, helpUsefulAndApplicable=None,
                helpWithinScope=None, correctionAccepted=None, resolvedStateAccepted=None,
                humorPreferenceOrCuriosityLost=None, evidenceQuotes=[], disputedInterpretations=[])))
    random.SystemRandom().shuffle(items)
    files = {'requests.actual.synthetic.json': rows, 'mapping/review-key.json': mapping,
             'review/items.template.json': items}
    plan = dict(schema='companion-small-trouble-v1', id=folder.name, channel=CHANNEL,
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp+86400,
        jobIds=[row['id'] for row in rows], limits=copy.deepcopy(LIMITS), stopOnAnyNonStop=True,
        frozenSHA256=MANIFEST_SHA, runnerSHA256=runner_hashes(root),
        credentialLoaderSHA256=hashlib.sha256((root/shared.LOADER).read_bytes()).hexdigest(),
        filesSHA256={name: ab.digest(value) for name, value in files.items()})
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {**files, 'plan.json': plan,
            'approval.json': dict(approved=False, planSHA256=plan['planSHA256']),
            'cost-review.json': dict(reviewed=False, planSHA256=plan['planSHA256'])}.items():
        target = folder/name
        target.parent.mkdir(parents=True, exist_ok=True)
        ab.write_new(target, value)
    rubric = (root/FROZEN/'materials/review-only/RUBRIC.md').read_text(encoding='utf-8')
    (folder/'review/RUBRIC.md').write_text(
        '# 分组隐藏的待测材料\n\n只分享review，不附mapping、完整请求及顺序。准备者知道分组，不是独立盲评。\n'
        '各通道分开报告；这是固定A的一个公共助手样例因素，不是旧lean样例实验。\n'
        'response保留实际可见正文，完整JSON／失败与运输记录另存；不挑回复、不润色、不执行代码。\n\n'+rubric,
        encoding='utf-8')
    return folder, plan


def context(root, folder, now):
    root, folder = Path(root), ab.contained(root, folder)
    plan = ab.read_json(folder/'plan.json')
    ab.require(plan.get('schema') == 'companion-small-trouble-v1'
        and re.fullmatch(r'small-trouble-[0-9a-f]{32}', plan.get('id', ''))
        and folder.name == plan['id'] and plan.get('directory') == folder.relative_to(root).as_posix(),
        'small_trouble_identity_invalid')
    ab.require(plan.get('limits') == LIMITS and plan.get('channel') == CHANNEL
        and plan.get('stopOnAnyNonStop') is True and plan.get('frozenSHA256') == MANIFEST_SHA,
        'small_trouble_scope_changed')
    ab.require(plan.get('runnerSHA256') == runner_hashes(root), 'small_trouble_runner_changed')
    ab.require(plan.get('planSHA256') == ab.digest({k:v for k,v in plan.items() if k != 'planSHA256'}),
               'small_trouble_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'small_trouble_time_invalid')
    ab.require(plan.get('expires_at') == created+86400 and created <= now < plan['expires_at'],
               'small_trouble_plan_expired')
    base = materials(root)
    names = ('requests.actual.synthetic.json', 'mapping/review-key.json', 'review/items.template.json')
    files = {name:ab.read_json(ab.contained(folder, folder/name)) for name in names}
    ab.require(plan.get('filesSHA256') == {name:ab.digest(value) for name,value in files.items()},
               'small_trouble_files_changed')
    rows = files[names[0]]
    mapping = files[names[1]]
    ab.require(len(rows) == len(mapping) == len(plan['jobIds']) == len(set(plan['jobIds'])) == 24
        and [r['id'] for r in rows] == plan['jobIds']
        and {r['id'] for r in files[names[2]]} == set(plan['jobIds']), 'small_trouble_jobs_invalid')
    for index, (row, key, frozen) in enumerate(zip(rows, mapping, base), 1):
        ab.require(row == dict(copy.deepcopy(frozen), id=row['id'])
            and key == dict(id=row['id'], order=index, baseRequestId=row['baseRequestId'],
                channel=row['channel'], scene=row['scene'], arm=row['arm'], replicate=row['replicate'],
                requestSHA256=row['requestSHA256']), 'small_trouble_actual_request_changed')
    approval, review = (ab.read_json(folder/name) for name in ('approval.json','cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=24, max_output=1200)
    granted = ab.integer(approval.get('granted_at'), 'small_trouble_grant_time_required')
    ab.require(created <= granted <= now and approval['expires_at'] <= granted+3600,
               'small_trouble_grant_lifetime_invalid')
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
        and policy['ceiling'] <= 51000000 and approval['credential']['environmentVariable'] == ENV_NAME,
        'small_trouble_authorized_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
        and review['outputRateMicrounitsPerMillion'] == 8000000 and review['fixedFeeMicrounitsPerRequest'] == 0,
        'small_trouble_cost_assumptions_changed')
    return plan, approval, review, policy, {row['id']:row for row in rows}


def run(root, folder, **kwargs):
    # Shared ledger validates prior completions before any new call. Validate
    # each response using that same frozen order, including a completed cold read.
    rows = ab.read_json(Path(folder)/'requests.actual.synthetic.json')
    index = 0

    def validate_response(result):
        nonlocal index
        ab.require(index < len(rows), 'small_trouble_response_order_invalid')
        if rows[index]['channel'] == 'desktop':
            desktop_response(result)
        index += 1

    return shared.run(root, folder, validator=context, max_requests=24, max_output=1200,
                      require_stop=True, response_validator=validate_response, **kwargs)


def live(root, folder):
    return shared.live(root, folder, validator=context, runner=run, max_requests=24, max_output=1200)
