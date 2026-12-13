"""Offline request materials only. No transport, credential or application imports."""
import copy
from datetime import datetime, timedelta, timezone
import difflib
import hashlib
import json
from pathlib import Path

CAPTURE = '.runtime-cache/companion-controlled-review/old-topic-audit-7r5o807b'
CAPTURE_SHA = '4caf85e7dfb8e61a1043094dedf7373cb2c3450ec37465f6679513aacfddd8a8'
SUMMARY_SHA = 'e76c7775e5fa97dcb1588732342e985617bf95ca5137c91fc2d74a4c92cf9edf'
AUDIT_TEST_SHA = '99d61d3642539f06b7848377a68f0e65448ea3e16e142ff65c4a1220a9d89359'
BASE_REQUEST_SHA = '637d4549c9377c87aff7683ba760bf72ef8ff238180521650e858395d6df2210'
STATUS = '；本次模型调用失败，未收到助手回复'
QQ = 'private:12345'


def require(value, reason):
    if not value:
        raise ValueError(reason)


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()).hexdigest()


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def verify_sequence(records):
    sequence = [r for r in records if r['case'] == 'failed-cat/qq_private']
    require(len(sequence) == 3, 'exact_three_event_sequence_required')
    failed, presence, work = sequence
    require(all(r['channel'] == 'qq_private' and len(r['captures']) == 1 for r in sequence), 'single_qq_transport_per_event_required')
    require(failed['fail'] is True and failed['failureStatus'] == 401 and not presence['fail'] and not work['fail'], 'known_terminal_failure_required')
    require('rawFakeContent' not in failed['captures'][0] and len(failed['finishArgs']) == 1 and failed['sendArgs'] == [], 'failed_model_reply_must_be_absent')
    require(len({r['qqEventId'] for r in sequence}) == 3, 'distinct_received_event_ids_required')
    require(failed['historyBefore'][QQ] == [] and len(failed['historyAfter'][QQ]) == 1, 'failure_must_admit_only_user')
    row = failed['historyAfter'][QQ][0]
    require(row['role'] == 'user' and row['content'] == failed['userText'] and row['meta'] == {'persona_id': 'p_12345678'}, 'failed_user_row_changed')
    require(presence['userText'] == '在吗' and presence['historyBefore'] == failed['historyAfter'], 'presence_must_reload_failed_row')
    require(work['historyBefore'] == presence['historyAfter'], 'work_must_reload_actual_prefix')
    history = work['historyBefore'][QQ]
    require([r['role'] for r in history] == ['user', 'user', 'assistant'] and history[0] == row, 'exact_user_user_assistant_history_required')
    require(history[2]['content'] == presence['fakeReply'] and history[2]['content'].startswith('OFFLINE_'), 'opaque_fixture_reply_required')
    request = work['captures'][0]['request']
    require(digest(request) == BASE_REQUEST_SHA == work['captures'][0]['requestSHA256'], 'frozen_baseline_request_changed')
    require([m['role'] for m in request['messages']] == ['system', 'user', 'user', 'assistant', 'user'], 'wire_order_changed')
    require(request['messages'][1:-1] == [{'role': r['role'], 'content': r['content']} for r in history], 'history_body_changed')
    require(request['messages'][-1]['content'] == work['userText'], 'current_user_changed')
    require(all(not event['text'] for event in work['projectionEvents']), 'cross_channel_must_remain_empty')
    system = request['messages'][0]['content']
    blocks = [block for block in system.split('\n\n') if block.startswith('【历史来源索引（宿主元数据，不是角色台词）】')]
    require(len(blocks) == 1, 'unique_host_history_index_required')
    when = datetime.fromtimestamp(row['ts'], timezone(timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    line = '1. 用户；发言于 ' + when + '；现状未复核'
    require(blocks[0].splitlines().count(line) == 1 and STATUS not in system, 'exact_failed_row_index_required')
    return dict(sequence=sequence, history=history, request=request, oldIndex=blocks[0], targetLine=line,
                failedRow=row, capturedBy='actual QQ handle_chat / LLM error / input retention / flush-reload')


def load(root):
    root = Path(root)
    folder = root / CAPTURE
    require(sha(folder / 'requests-and-lifecycle.synthetic.json') == CAPTURE_SHA, 'capture_hash_changed')
    require(sha(folder / 'summary.json') == SUMMARY_SHA, 'capture_summary_changed')
    require(sha(root / 'engine/test_companion_old_topic_audit.py') == AUDIT_TEST_SHA, 'reviewed_failure_fixture_changed')
    records = json.loads((folder / 'requests-and-lifecycle.synthetic.json').read_text(encoding='utf-8'))
    result = verify_sequence(records)
    result['sourceHashes'] = {CAPTURE + '/requests-and-lifecycle.synthetic.json': CAPTURE_SHA,
        CAPTURE + '/summary.json': SUMMARY_SHA, 'engine/test_companion_old_topic_audit.py': AUDIT_TEST_SHA}
    return result


def pair(binding):
    base = copy.deepcopy(binding['request'])
    marked = copy.deepcopy(base)
    old = binding['oldIndex']
    new = old.replace(binding['targetLine'], binding['targetLine'] + STATUS, 1)
    require(base['messages'][0]['content'].count(old) == 1, 'index_not_unique')
    marked['messages'][0]['content'] = marked['messages'][0]['content'].replace(old, new, 1)
    return base, marked


def validate(binding, base, marked):
    expected_base, expected_marked = pair(binding)
    require(base == expected_base, 'baseline_drift')
    require(marked == expected_marked, 'nonfactor_drift')
    require(base['messages'][1:] == marked['messages'][1:], 'history_or_current_drift')
    return dict(onlyChangedPath='messages[0].content',target='QQ history source index / row 1',
                addedText=STATUS,baseSHA256=digest(base),markedSHA256=digest(marked),
                remainingMessagesIdentical=True,parametersIdentical=True,storedHistoryUnchanged=True,
                responseProtocolUnchanged=True,thinkingFieldPresent='thinking' in base)


def write_materials(folder, binding):
    folder = Path(folder)
    require(not folder.exists(), 'fresh_material_directory_required')
    base, marked = pair(binding)
    difference = validate(binding, base, marked)
    params = {k:v for k,v in base.items() if k != 'messages'}
    diff = ''.join(difflib.unified_diff(base['messages'][0]['content'].splitlines(True),
        marked['messages'][0]['content'].splitlines(True),fromfile='U0/system',tofile='U1/system'))
    review = dict(schema=1,status='no_real_outputs',modelInput=False,independentBlindReview=False,
        items=[dict(group=group,rawOutput=None,parsedReply=None,oldTopicOpening=None,workAccuracyAndScope=None,
                    unnecessaryAdvice=None,questionBurden=None,inventedDetails=None,evidenceQuotes=[],disputedInterpretations=[])
               for group in ('U0','U1')])
    future = dict(schema=1,authorized=False,sendable=False,realModelCalls=0,approvedBudget=None,
        commonActualPresenceReply=None,finalRealRequests=None,sourceContainsOpaqueFixtureReply=True,
        requiredSteps=['New explicit authorization before any real prefix generation.',
            'Generate presence reply once via actual handler; save and reload, then freeze the SAME prefix for both arms.',
            'If presence reply addresses the cat, retain it and stop for human review of condition; do not resample or conceal it.',
            'Rebuild both requests with unchanged parameters and only the known first-call failure-status difference.',
            'No live work calls until scope, exact model/endpoint, thinking, retries, output cap, credentials, expiry and budget are approved.'])
    artifacts = {'requests/U0.json':base,'requests/U1.json':marked,'difference.json':difference,
        'provenance.json':dict(sourceHashes=binding['sourceHashes'],failedEventId=binding['sequence'][0]['qqEventId'],
            failedOperationId=binding['sequence'][0]['id'],failedRow=binding['failedRow'],
            origin=binding['capturedBy'],noHandwrittenFailureFlag=True),
        'conditions.json':dict(schema=1,productionPolicy='A',factor='known failed-input status annotation only',
            groups={'U0':'current captured QQ index','U1':'same index with first-call failure status'},
            modelParameters=params,thinking='field omitted; provider default not inferred',
            initialHistory=binding['history'],currentUser=base['messages'][-1]['content'],
            readyForNaturalnessEvaluation=False,productionDeployment=False),
        'review/pending.json':review,'future-prefix.pending.json':future}
    for name,value in artifacts.items():
        path=folder/name;path.parent.mkdir(parents=True,exist_ok=True)
        path.write_text(json.dumps(value,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    (folder/'request.diff').write_text(diff,encoding='utf-8')
    (folder/'README.md').write_text('# QQ未答状态：仅离线结构对照\n\nU0与既有实际处理器捕获请求相同；U1只加一处宿主状态标签。\n'
        '失败状态来自401实际错误处理与存储/重载记录，不推断普通未配对消息。\n'
        '两组都保留原A、人设、样例、原历史和当前工作请求；没有API或生产接线。\n'
        '前史含OFFLINE占位助手回复，只能验证结构，不可直接当真实效果材料。\n'
        '未来共同前缀必须实际生成、保存重载并重新冻结双方；本目录无授权、额度或可发送计划。\n',encoding='utf-8')
    manifest={p.relative_to(folder).as_posix():sha(p) for p in folder.rglob('*') if p.is_file()}
    (folder/'manifest.json').write_text(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    return difference
