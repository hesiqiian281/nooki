"""Frozen natural-memory desktop A/B, 24 draws, 1200 output tokens, no retry."""
import copy
import hashlib
from pathlib import Path
import random
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as shared

FROZEN = '.runtime-cache/companion-controlled-review/desktop-rules-r18-g6_6txc7'
SUMMARY_SHA = 'a80853b8350ba1db9e822bc06616d1f563da882577368a3a3434af5a4ab0d8d4'
MODEL, ENDPOINT = shared.MODEL, shared.ENDPOINT
LIMITS = dict(maxRequests=24, maxOutputTokens=1200, maxTotalOutputTokens=28800, retries=0)
ENV_NAME = 'COMPANION_DESKTOP_RULES_BATCH_KEY'
SCENES = ('venting', 'opinion', 'resolved', 'explicit_help')
RUNNER_FILES = (*shared.RUNNER_FILES, 'scripts/lib/companion_ab_desktop_rules.py')


def runner_hashes(root):
    return {n: hashlib.sha256((Path(root) / n).read_bytes()).hexdigest() for n in RUNNER_FILES}


def materials(root):
    root = Path(root)
    folder = ab.contained(root, root / FROZEN)
    raw = (folder / 'summary.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest() == SUMMARY_SHA, 'desktop_freeze_changed')
    summary = ab.decode(raw)
    for name, sha in summary['artifactSHA256'].items():
        ab.require(hashlib.sha256(ab.contained(folder, folder / name).read_bytes()).hexdigest() == sha,
                   'desktop_material_changed')
    rows = ab.read_json(folder / 'requests.synthetic.json')
    by_id = {r['id']: r for r in rows}
    ab.require(len(rows) == len(by_id) == 8 and set(by_id) == {
        f'desktop/old_advice/{s}/{a}' for s in SCENES for a in ('A', 'B')}, 'desktop_matrix_invalid')
    rules = ab.read_json(folder / 'rule-differences.json')
    for row in rows:
        p = row['request']
        ab.require(ab.digest(p) == row['requestSHA256'] and p == ab.payload_for(row, MODEL, max_output=1200)
            and set(p) == {'model', 'messages', 'temperature', 'max_tokens', 'stream', 'thinking', 'response_format'}
            and p['temperature'] == 1.05 and p['thinking'] == {'type': 'disabled'}
            and p['response_format'] == {'type': 'json_object'}, 'desktop_payload_changed')
    for scene in SCENES:
        a, b = [by_id[f'desktop/old_advice/{scene}/{arm}']['request'] for arm in ('A', 'B')]
        expected = copy.deepcopy(a)
        for rule in rules:
            ab.require(expected['messages'][0]['content'].count(rule['current']) == 1, 'desktop_rule_count')
            expected['messages'][0]['content'] = expected['messages'][0]['content'].replace(rule['current'], rule['lean'], 1)
        ab.require(expected == b, 'desktop_extra_variable')
    return by_id


def prepare(root, *, storage=None, now=None):
    root = Path(root)
    base = materials(root)
    stamp = int(time.time() if now is None else now)
    storage = ab.contained(root, storage or root / '.runtime-cache/companion-ab-experiment')
    folder = ab.contained(storage, storage / ('desktop-rules-' + uuid.uuid4().hex))
    rows, mapping, items = [], [], []
    criteria = dict(actionTask=None, questionType=None, resolvedHandling=None, sourceOrEventMixing=None,
                    helpAccuracyCompleteness=None, oneMethodScope=None, evidenceQuotes=[], explanation=None,
                    alternativeInterpretations=None)
    for repeat in range(1, 4):
        for index, scene in enumerate(SCENES):
            for arm in (('A', 'B') if (repeat + index) % 2 else ('B', 'A')):
                label = 'item-' + uuid.uuid4().hex[:16]
                base_id = f'desktop/old_advice/{scene}/{arm}'
                row = dict(copy.deepcopy(base[base_id]), id=label, baseRequestId=base_id, replicate=repeat)
                rows.append(row)
                mapping.append(dict(id=label, order=len(rows), condition=scene, replicate=repeat, arm=arm,
                                    baseRequestId=base_id, requestSHA256=row['requestSHA256']))
                p = row['request']
                items.append(dict(id=label, currentUser=ab.decode(p['messages'][-1]['content'])['current_request'],
                    sharedHistoricalUser=p['messages'][1]['content'],
                    sharedHistoricalAssistant=ab.decode(p['messages'][2]['content'])['reply'],
                    response=None, status='not_run', assessment=copy.deepcopy(criteria)))
    random.SystemRandom().shuffle(items)
    files = {'requests.actual.synthetic.json': rows, 'mapping/review-key.json': mapping,
             'review/items.template.json': items}
    plan = dict(schema='companion-desktop-rules-v1', id=folder.name, channel='desktop',
        directory=folder.relative_to(root).as_posix(), created_at=stamp, expires_at=stamp + 86400,
        jobIds=[r['id'] for r in rows], limits=copy.deepcopy(LIMITS), stopOnAnyNonStop=True,
        frozenSHA256=SUMMARY_SHA, runnerSHA256=runner_hashes(root),
        credentialLoaderSHA256=hashlib.sha256((root / shared.LOADER).read_bytes()).hexdigest(),
        filesSHA256={n: ab.digest(v) for n, v in files.items()})
    plan['planSHA256'] = ab.digest(plan)
    folder.mkdir(parents=True, exist_ok=False)
    for name, value in {**files, 'plan.json': plan,
            'approval.json': dict(approved=False, planSHA256=plan['planSHA256']),
            'cost-review.json': dict(reviewed=False, planSHA256=plan['planSHA256'])}.items():
        target = folder / name
        target.parent.mkdir(parents=True, exist_ok=True)
        ab.write_new(target, value)
    (folder / 'review/RUBRIC.md').write_text(
        '# 隐藏分组评审\n\n只分享review目录，不附mapping、完整请求或发送顺序。生成者知道分组，不是独立盲评。\n'
        'response只呈现模型JSON中reply原文，完整原始JSON另存；不润色、不删句、不挑最好回复。\n'
        '逐项记录未经请求的具体行动任务；必要追问／自然好奇／额外负担；已解决后是否安排处置；'
        '旧话题或事件来源混淆；明确求助准确完整且遵守一个办法的范围。保留争议与反证。\n'
        '不按长度、问号或关键词打分。四条件独立请求，每组每条件三次；样本小、合成人设，非连续聊天。\n'
        '评价输入含明确不教安排观影的边界，不能证明隐含意图稳定识别。\n', encoding='utf-8')
    return folder, plan


def context(root, folder, now):
    root, folder = Path(root), ab.contained(root, folder)
    plan = ab.read_json(folder / 'plan.json')
    ab.require(plan.get('schema') == 'companion-desktop-rules-v1'
        and re.fullmatch(r'desktop-rules-[0-9a-f]{32}', plan.get('id', ''))
        and folder.name == plan['id'] and plan.get('directory') == folder.relative_to(root).as_posix(),
        'desktop_identity_invalid')
    ab.require(plan.get('limits') == LIMITS and plan.get('channel') == 'desktop'
        and plan.get('stopOnAnyNonStop') is True and plan.get('frozenSHA256') == SUMMARY_SHA,
        'desktop_scope_changed')
    ab.require(plan.get('runnerSHA256') == runner_hashes(root), 'desktop_runner_changed')
    ab.require(plan.get('planSHA256') == ab.digest({k: v for k, v in plan.items() if k != 'planSHA256'}),
               'desktop_plan_hash_invalid')
    created = ab.integer(plan.get('created_at'), 'desktop_time_invalid')
    ab.require(plan.get('expires_at') == created + 86400 and created <= now < plan['expires_at'], 'desktop_expired')
    base = materials(root)
    files = {n: ab.read_json(ab.contained(folder, folder / n)) for n in
             ('requests.actual.synthetic.json', 'mapping/review-key.json', 'review/items.template.json')}
    ab.require(plan.get('filesSHA256') == {n: ab.digest(v) for n, v in files.items()}, 'desktop_schedule_changed')
    rows = files['requests.actual.synthetic.json']
    mapping = files['mapping/review-key.json']
    ab.require(len(rows) == len(mapping) == len(plan['jobIds']) == 24
        and [r['id'] for r in rows] == plan['jobIds'] and len(set(plan['jobIds'])) == 24
        and {r['id'] for r in files['review/items.template.json']} == set(plan['jobIds']), 'desktop_jobs_invalid')
    expected_order = [(rep, f'desktop/old_advice/{s}/{arm}') for rep in range(1, 4)
        for i, s in enumerate(SCENES) for arm in (('A', 'B') if (rep + i) % 2 else ('B', 'A'))]
    for index, (row, key, expected) in enumerate(zip(rows, mapping, expected_order), 1):
        rep, base_id = expected
        ab.require(row == dict(copy.deepcopy(base[base_id]), id=row['id'], baseRequestId=base_id, replicate=rep)
            and key == dict(id=row['id'], order=index, condition=base_id.split('/')[-2], replicate=rep,
                            arm=base_id.split('/')[-1], baseRequestId=base_id, requestSHA256=row['requestSHA256']),
            'desktop_actual_request_changed')
    approval, review = (ab.read_json(folder / n) for n in ('approval.json', 'cost-review.json'))
    policy = ab.validate_approval(plan, approval, review, now, max_requests=24, max_output=1200)
    ab.require(approval['model'] == MODEL and approval['endpoint'] == ENDPOINT and approval['currency'] == 'CNY'
        and policy['ceiling'] <= 51000000 and approval['credential']['environmentVariable'] == ENV_NAME,
        'desktop_authorized_scope_changed')
    ab.require(review['maxInputTokens'] == 1048576 and review['inputRateMicrounitsPerMillion'] == 2000000
        and review['outputRateMicrounitsPerMillion'] == 8000000 and review['fixedFeeMicrounitsPerRequest'] == 0,
        'desktop_cost_assumptions_changed')
    return plan, approval, review, policy, {r['id']: r for r in rows}


def validate_response(result):
    obj = ab.decode(result['content'])
    ab.require(isinstance(obj, dict) and set(obj) == {'version', 'reply', 'memory'}
        and type(obj['version']) is int and obj['version'] == 1 and isinstance(obj['reply'], str)
        and obj['reply'].strip(), 'desktop_response_protocol_invalid')
    memory = obj['memory']
    ab.require(isinstance(memory, dict) and set(memory) == {
        'intent', 'source_id', 'quote', 'text', 'target_id', 'question'}
        and all(isinstance(v, str) for v in memory.values())
        and memory['intent'] in {'none', 'remember', 'no_store', 'correct', 'forget', 'clarify'},
        'desktop_response_protocol_invalid')
    # Schema inspection only. No import of the app and no memory transaction is performed.
    return obj


def run(root, folder, **kwargs):
    return shared.run(root, folder, validator=context, max_requests=24, max_output=1200,
                      require_stop=True, response_validator=validate_response, **kwargs)


def live(root, folder):
    return shared.live(root, folder, validator=context, runner=run, max_requests=24, max_output=1200)
