"""Fixed offline review scopes. No API/model/profile/path switches; cannot send a request."""
import argparse
import asyncio
import difflib
import hashlib
import json
import os
from pathlib import Path
import platform
import socket
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]


def write_continuous_prefix(stage, cases, result, guard_probes):
    """Offline-only lifecycle proof, never a model evaluation or sending plan."""
    first = cases[0]
    records = getattr(first, 'records', [])
    artifacts = {
        'turns.offline-fixture.json': records,
        'requests.offline-fixture.json': [r['wire'] for r in records],
        'first-request.synthetic.json': records[0]['wire']['request'] if records else None,
        'cases.offline-fixture.json': [dict(test=c._testMethodName, completed=getattr(c, 'completed', 0),
            stop=getattr(c, 'stop', None), records=getattr(c, 'records', []),
            codeProjectionCounterexample=getattr(c, 'code_projection_counterexample', None)) for c in cases],
        'README.md': (
            '# 桌面W1-W3连续接线：仅假HTTP\n\n'
            '三轮均经过真实_send_chat、ChatService、llm、自然记忆完成处理、commit及磁盘flush/reload。\n'
            'rawFakeContent是故意带标记且不回答代码题的测试返回，不是模型输出、参考答案或评分。\n'
            '第二三轮从本隔离资料实际已存用户／助手行重装配；不手写助手历史。\n'
            '已存正文与本次模型历史逐字核对，含换行／代码缩进；历史首败原件另存不覆盖。\n'
            'first-request为新首轮真实装配到假HTTP的payload；后两份依赖本次假返回，只能证明接线。\n'
            'W1的例子及W3的字面列表触发既有引用／非事实保护：sources为空，但普通history仍连续。\n'
            '没有读取评审oracle，没有执行代码，没有真实API或可发送计划；真实三轮输出仍未验证。\n'
            '新实测须另行确认授权、凭据用途、预算及动态运输接入，不能用旧静态24条额度。\n')}
    if not result.wasSuccessful():
        artifacts['first-failure-captures.json'] = [getattr(c, 'wires', []) for c in cases]
    for name, value in artifacts.items():
        (stage / name).write_text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    sources = ['engine/test_companion_continuous.py', 'engine/test_companion_media_feedback.py',
        'engine/test_desktop_relation.py', 'scripts/companion-controlled-review.py',
        'engine/plugins/desktop_app.py', 'engine/core/chat_service.py', 'engine/core/llm.py',
        'engine/core/desktop_memory_natural.py', 'engine/core/desktop_memory_intent.py',
        'engine/core/desktop_relation.py', 'engine/core/desktop_chat_input.py', 'engine/core/chatlog.py',
        'engine/core/prompt.py', 'engine/core/personas.py',
        'engine/test_persona_chat_context.py', 'engine/test_companion_feedback.py']
    ready = (result.wasSuccessful() and not result.skipped and len(records) == 3
             and getattr(first, 'completed', 0) == 3)
    summary = dict(revision='continuous-desktop-w1-w3-offline-v1', stage=str(stage),
        tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
        primaryChainCompleted=getattr(first, 'completed', 0), firstRequestCaptured=bool(records),
        primaryChainRequestCount=len(records), incomingOrdinaryHistoryRows=[r.get('ordinaryHistoryRows') for r in records],
        fakeHttpPosts=sum(len(getattr(c, 'wires', [])) for c in cases),
        realApiCalls=0, realModelOutputs=0, fixtureRepliesOnly=True, modelQualityVerified=False,
        sourceAUnchanged=True, actualCredentialsRead=False, userAppsOperated=False,
        liveAuthorized=False, notExecutablePlan=True, originalBatchQuotaReusable=False,
        guards=guard_probes, lifecycleOfflineVerified=ready,
        knownHistoryNewlineFlattening=any(r.get('historyProjectionDifferences') for r in records),
        modelHistoryNewlinesPreserved=ready and all(r.get('historicalAssistantNewlinesPreserved') for r in records),
        readyForRealCodeChain=False, offlineHistoryFormatVerified=ready and not any(r.get('historyProjectionDifferences') for r in records),
        readyForLiveExecution=False, liveTransportAttached=False, requiresFreshAuthorizationAndBudget=True,
        artifactSHA256={n: hashlib.sha256((stage / n).read_bytes()).hexdigest() for n in artifacts},
        sourceSHA256={n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in sources},
        exitCode=0 if ready else 1)
    (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: summary[k] for k in ('stage', 'tests', 'failures', 'errors', 'skipped',
        'primaryChainCompleted', 'incomingOrdinaryHistoryRows', 'fakeHttpPosts', 'lifecycleOfflineVerified', 'exitCode')}))
    return summary['exitCode']


def write_desktop_rules(stage, cases, result, guard_probes):
    """Freeze one factor inside the actual desktop natural-memory path; no live plan."""
    from test_companion_controlled import DESKTOP_BASELINE, FIXTURE, RULE_NAMES
    from core import prompt
    first = cases[0]
    samples = getattr(first, 'rules_only_review', [])
    replay = getattr(cases[1], 'rules_only_review', [])
    pairs = getattr(first, 'rules_only_pairs', [])
    shared = getattr(first, 'rules_only_shared', {})
    old_shared = json.loads((DESKTOP_BASELINE / 'conditions.json').read_text(encoding='utf-8'))['shared']
    fixed_names = ('persona', 'personaCardSource', 'continuousExamples', 'configuration', 'fixedTime',
                   'relationship', 'memoryFacts', 'anchorEvery', 'mode', 'runtimeSettings',
                   'fixtureOverrides', 'hostLocalTimeAtFixedEpoch', 'userExport', 'productionRules')
    fixed = {name: shared.get(name) == old_shared.get(name) for name in fixed_names}
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    rules = [dict(name=name, current=getattr(prompt, name), lean=fixture['policies']['lean'][name],
                  currentChars=len(getattr(prompt, name)), leanChars=len(fixture['policies']['lean'][name]),
                  reason=fixture['rulesOnly']['rationale'][name]) for name in RULE_NAMES]
    replay_exact = len(samples) == len(replay) == 8 and {
        r['id']: r['requestSHA256'] for r in samples} == {r['id']: r['requestSHA256'] for r in replay}
    artifacts = {'requests.synthetic.json': samples, 'replay.requests.synthetic.json': replay,
        'pairs.json': pairs, 'rule-differences.json': rules,
        'conditions.json': dict(shared=shared, pairs=getattr(first, 'rules_only_conditions', []),
                               fixedAgainstFrozenDesktopBaseline=fixed),
        'preparation.synthetic.json': [dict(id=r['id'], **r['preparation']) for r in samples],
        'README.md': (
            '# 桌面自然记忆同协议：生产A／已有lean B\n\n'
            '四条件各一对，另八份独立装配复现；全部是假HTTP，没有模型输出或质量结论。\n'
            'A与冻结desktop-baseline-r18-rzkkr98q四份最终payload逐份相同；B只换三段表达规则。\n'
            '自然记忆、JSON、思考关闭、温度1.05、1200上限、零重试固定；无三项采样扩展。\n'
            '同一合成人设／E0样例／纸花旧建议历史／时间／关系／空记忆；当前原话及来源ID固定。\n'
            '范围是三段规则整体，不能拆解归因到某句、字数或否定词；也不是自然记忆开关实验。\n'
            '四条件独立请求，不是连续聊天；评价含明确边界；QQ及真实角色材料未验。\n'
            '规则在system内、历史之前，其后仍有记忆协议及格式收束。\n'
            'URL／认证只用fixture.invalid／fixture-only；不能直接交给旧执行器或恢复旧额度。\n'
            '未授权真实调用，无发送计划、预算预留或输出评审。复跑入口：\n'
            '`python -I -B scripts/companion-controlled-review.py --scope desktop-rules-r18`\n')}
    for pair in pairs:
        scene = pair['id'].split('/')[-1]
        artifacts['diffs/' + scene + '-A-to-B.diff'] = pair['systemUnifiedDiff']
    if not result.wasSuccessful():
        artifacts['first-failure-transport.synthetic.json'] = [getattr(c, 'captured', []) for c in cases]
    for name, value in artifacts.items():
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    source_names = ['engine/test_companion_controlled.py', 'scripts/companion-controlled-review.py',
        'engine/test_companion_media_feedback.py', 'engine/core/prompt.py', 'engine/core/personas.py',
        'engine/core/desktop_memory_natural.py', 'engine/core/desktop_memory_intent.py',
        'engine/core/chat_service.py', 'engine/core/llm.py', 'engine/plugins/desktop_app.py',
        'scripts/fixtures/companion-controlled-r16.json', 'scripts/fixtures/companion-personas-v1.json',
        'scripts/fixtures/companion-b0-b1-tail_2026-11-07.json',
        'docs/evidence/companion-ph1-r18-user-export_2026-11-07.json']
    summary = dict(revision='desktop-natural-rules-r18-v1', productionRevision=prompt.CHAT_PIPELINE_REVISION,
        stage=str(stage), tests=result.testsRun, failures=len(result.failures), errors=len(result.errors),
        skipped=len(result.skipped), syntheticRequests=len(samples), comparedPairs=len(pairs),
        replayRequests=len(replay), replayExact=replay_exact,
        fakeHttpPosts=sum(len(getattr(c, 'captured', [])) for c in cases),
        rejectedMutations=getattr(cases[1], 'natural_rules_rejected_mutations', 0),
        fixedInputsAgainstFrozenBaseline=all(fixed.values()),
        frozenBaselineDirectory=str(DESKTOP_BASELINE.relative_to(ROOT)),
        frozenBaselineSHA256=hashlib.sha256((DESKTOP_BASELINE / 'requests.synthetic.json').read_bytes()).hexdigest(),
        onlyChange='Three existing expression blocks in messages[0].content; all other payload bytes fixed within pairs.',
        realApiCalls=0, actualCredentialsRead=False, qqSent=0, modelQualityVerified=False, packagedCandidate=False,
        liveAuthorized=False, notExecutablePlan=True, originalBatchQuotaReusable=False,
        guards=dict(**guard_probes, inheritedConfigurationCleared=True, arbitraryLoopbackAllowed=False),
        limitations=shared.get('limitations', []),
        artifactSHA256={n: hashlib.sha256((stage / n).read_bytes()).hexdigest() for n in artifacts},
        sourceSHA256={n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in source_names})
    summary['exitCode'] = 0 if (result.wasSuccessful() and not result.skipped and len(pairs) == 4
                               and replay_exact and all(fixed.values())) else 1
    (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: summary[k] for k in ('stage', 'tests', 'failures', 'errors', 'skipped',
        'syntheticRequests', 'comparedPairs', 'replayRequests', 'replayExact', 'fixedInputsAgainstFrozenBaseline', 'exitCode')}, ensure_ascii=False))
    return summary['exitCode']


def write_desktop_baseline(stage, cases, result, guard_probes):
    """An assembly alignment, not an A/B effect study or a live execution plan."""
    from test_companion_controlled import RULE_NAMES, FIXTURE, EXAMPLE_FIXTURE, digest
    from core import prompt
    first = cases[0]
    samples = getattr(first, 'rules_only_review', [])
    replay = getattr(cases[1], 'rules_only_review', [])
    shared = getattr(first, 'rules_only_shared', {})
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    old_dir = (ROOT / json.loads(EXAMPLE_FIXTURE.read_text(encoding='utf-8'))['baselineFrozenDirectory']).resolve()
    if not old_dir.is_relative_to(ROOT / '.runtime-cache/companion-controlled-review'):
        raise RuntimeError('baseline_reference_outside_owned_materials')
    old_conditions = json.loads((old_dir / 'conditions.json').read_text(encoding='utf-8'))
    fixed_names = ('persona', 'personaCardSource', 'continuousExamples', 'fixedTime', 'relationship',
                   'memoryFacts', 'anchorEvery', 'mode', 'runtimeSettings', 'hostLocalTimeAtFixedEpoch')
    fixed = {name: shared.get(name) == old_conditions['shared'].get(name) for name in fixed_names}
    old_batches = {}
    for label, name in (
        ('B0', 'tail-6b48b27c278a4fd0b12693c805001e87'),
        ('E0', 'examples-6f292f7d06ca4f44a8db36715bf2fb5c'),
        ('H0', 'history-ec302df674a643c19cd361bfc8ae15f6'),
    ):
        old_batches[label] = json.loads((ROOT / '.runtime-cache/companion-ab-experiment' / name /
                                        'requests.actual.synthetic.json').read_text(encoding='utf-8'))
    artifacts = {'requests.synthetic.json': samples, 'replay.requests.synthetic.json': replay,
                 'conditions.json': dict(shared=shared, cases=getattr(first, 'rules_only_conditions', [])),
                 'preparation.synthetic.json': getattr(first, 'baseline_preparations', [])}
    comparisons = []
    for row in samples:
        scene = row['pair'].split('/')[-1]
        context = next(c for c in first.rules_only_conditions if c['id'] == row['pair'])
        old_rows = [r for label, batch in old_batches.items() for r in batch
                    if r['arm'] == label and r['pair'] == row['pair']]
        old = old_rows[0]['request']
        before = row['preparation']['before']
        expected = old['messages'][0]['content']
        for name in RULE_NAMES:
            expected = expected.replace(fixture['policies']['lean'][name], getattr(prompt, name))
        old_context = next(c for c in old_conditions['pairs'] if c['id'] == row['pair'])
        checks = dict(priorB0E0H0Equal=all(r['request'] == old for r in old_rows),
            originalUserUnchanged=old['messages'][-1]['content'] == before['text'],
            historyTextUnchanged=old['messages'][1:-1] == before['history'],
            historyMetadataUnchanged=old_context['historyPrefix'] == context['historyPrefix'],
            preNaturalSystemEqualsOldAfterThreeProductionRuleReplacements=before['system'] == expected)
        comparisons.append(dict(id=scene, **checks,
            baselineRequestSHA256=row['requestSHA256'], oldRequestSHA256=digest(old),
            beforeNaturalSystemSHA256=digest(before['system']), afterNaturalSystemSHA256=digest(row['request']['messages'][0]['content']),
            oldWireParameters={k: v for k, v in old.items() if k != 'messages'},
            baselineWireParameters={k: v for k, v in row['request'].items() if k != 'messages'},
            changedMessageSlots=[i for i, (a, b) in enumerate(zip(old['messages'], row['request']['messages'])) if a != b],
            isSingleFactorComparison=False))
        artifacts['diffs/' + scene + '-old-b0-to-baseline.diff'] = ''.join(difflib.unified_diff(
            json.dumps(old, ensure_ascii=False, indent=2, sort_keys=True).splitlines(True),
            json.dumps(row['request'], ensure_ascii=False, indent=2, sort_keys=True).splitlines(True),
            fromfile='old-B0-E0-H0', tofile='production-A-natural-baseline'))
        artifacts['diffs/' + scene + '-system-before-and-after-natural.diff'] = ''.join(difflib.unified_diff(
            before['system'].splitlines(True), row['request']['messages'][0]['content'].splitlines(True),
            fromfile='actual-handler-before-natural-prepare', tofile='actual-final-system'))
        artifacts['diffs/' + scene + '-pre-natural-extra-drift.diff'] = ''.join(difflib.unified_diff(
            expected.splitlines(True), before['system'].splitlines(True),
            fromfile='old-system-with-production-rules', tofile='actual-pre-natural-system'))
    artifacts['differences.json'] = dict(fixedSyntheticInputs=fixed, cases=comparisons,
        note='Several intentional assembly/configuration changes from old experiments; no causal or quality comparison.')
    artifacts['README.md'] = (
        '# 桌面生产规则＋自然记忆离线基线\n\n'
        '四份实际处理器到假HTTP的最终请求；另四份独立复现用于哈希核对／反例断言。\n'
        '只复用合成人设、时钟、关系、空记忆与纸花旧历史，不读取现用人设或私人资料。\n'
        '本轮是请求装配对齐，不是A/B效果实验，无模型输出、评审分数、授权或可发送计划。\n'
        '最终user为协议JSON，原话保留在current_request；历史助手包入reply字段。\n'
        '来源ID是生产处理器为合成请求生成的；没有为旧历史补造记忆写入权限。\n'
        'fixture.invalid及fixture-only替代实际运输／认证，不得拿这些文件交给旧执行器发送。\n'
        'requests保存最终完整payload；preparation保存真实prepare前后；conditions列全部合成控制项。\n'
        'diffs同时保留旧B0→新基线、自然协议前后及额外漂移；布局是物理位置，不证明模型会遵守。\n')
    if not result.wasSuccessful():
        artifacts['first-failure-transport.synthetic.json'] = getattr(first, 'captured', [])
    for name, value in artifacts.items():
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    reproduced = len(samples) == len(replay) == 4 and [r['requestSHA256'] for r in samples] == [r['requestSHA256'] for r in replay]
    input_checks = all(fixed.values()) and len(comparisons) == 4 and all(
        c['priorB0E0H0Equal'] and c['originalUserUnchanged'] and c['historyTextUnchanged'] and c['historyMetadataUnchanged']
        for c in comparisons)
    sources = ['engine/test_companion_controlled.py', 'scripts/companion-controlled-review.py',
               'engine/test_companion_media_feedback.py', 'engine/core/prompt.py', 'engine/core/personas.py',
               'engine/core/desktop_memory_natural.py', 'engine/core/desktop_memory_intent.py',
               'engine/core/chat_service.py', 'engine/core/llm.py', 'engine/plugins/desktop_app.py',
               'scripts/fixtures/companion-controlled-r16.json', 'scripts/fixtures/companion-personas-v1.json',
               'scripts/fixtures/companion-b0-b1-tail_2026-11-07.json',
               'docs/evidence/companion-ph1-r18-user-export_2026-11-07.json']
    summary = dict(stage=str(stage), revision='desktop-natural-baseline-r18-v1', productionRevision=prompt.CHAT_PIPELINE_REVISION,
        tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
        syntheticRequests=len(samples), replayRequests=len(replay), fakeHttpPosts=sum(len(getattr(c, 'captured', [])) for c in cases),
        rejectedMutations=getattr(cases[1], 'baseline_rejected_mutations', 0), replayExact=reproduced,
        fixedSyntheticInputsVerified=input_checks, comparedPairs=0, isSingleFactorComparison=False,
        realApiCalls=0, qqSent=0, actualCredentialsRead=False, liveAuthorized=False, notExecutablePlan=True,
        modelQualityVerified=False, packagedCandidate=False, originalBatchQuotaReusable=False,
        guards=dict(**guard_probes, inheritedConfigurationCleared=True, arbitraryLoopbackAllowed=False),
        limitations=shared.get('limitations', []),
        sourceSHA256={n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in sources},
        artifactSHA256={n: hashlib.sha256((stage / n).read_bytes()).hexdigest() for n in artifacts})
    summary['exitCode'] = 0 if result.wasSuccessful() and not result.skipped and reproduced and input_checks else 1
    (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: summary[k] for k in ('stage', 'tests', 'failures', 'errors', 'skipped', 'syntheticRequests',
                                           'replayRequests', 'fakeHttpPosts', 'replayExact', 'fixedSyntheticInputsVerified', 'exitCode')}, ensure_ascii=False))
    return summary['exitCode']


def main(*, argv=None, entry_callback=None, offline_callback=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scope', choices=('rules-only', 'b0-b1', 'examples-only', 'history-only', 'desktop-baseline-r18', 'desktop-rules-r18', 'desktop-continuous-w1-w3', 'model-history-format', 'continuous-w1-w3-entry-verify', 'continuous-w1-w3-runtime', 'desktop-continuous-w4-w5', 'continuous-w4-w5-entry-verify', 'continuous-w4-w5-runtime', 'desktop-continuous-s1-s5', 'social-chain-entry-verify', 'social-chain-runtime', 'old-topic-audit', 'unanswered-state-pair', 'qq-prefix-entry-verify', 'qq-prefix-runtime', 'qq-work-baseline', 'qq-work-entry-verify', 'qq-work-runtime', 'small-trouble', 'dsh-persona-offline'), default='rules-only')
    args = parser.parse_args(argv)
    dsh_offline = args.scope == 'dsh-persona-offline'
    if dsh_offline != (offline_callback is not None):
        parser.error('offline scope requires its isolated preparation callback')
    runtime_entry = args.scope in ('continuous-w1-w3-runtime', 'continuous-w4-w5-runtime', 'social-chain-runtime', 'qq-prefix-runtime', 'qq-work-runtime')
    entry_verify = args.scope == 'continuous-w1-w3-entry-verify'
    followup = args.scope in ('desktop-continuous-w4-w5', 'continuous-w4-w5-entry-verify', 'continuous-w4-w5-runtime')
    followup_verify = args.scope == 'continuous-w4-w5-entry-verify'
    followup_prep = args.scope == 'desktop-continuous-w4-w5'
    social_prep = args.scope == 'desktop-continuous-s1-s5'
    social_verify = args.scope == 'social-chain-entry-verify'
    social_runtime = args.scope == 'social-chain-runtime'
    social = social_prep or social_verify or social_runtime
    old_topic = args.scope == 'old-topic-audit'
    unanswered = args.scope == 'unanswered-state-pair'
    qq_prefix_verify = args.scope == 'qq-prefix-entry-verify'
    qq_prefix_runtime = args.scope == 'qq-prefix-runtime'
    qq_prefix = qq_prefix_verify or qq_prefix_runtime
    work_baseline = args.scope == 'qq-work-baseline'
    work_entry_verify = args.scope == 'qq-work-entry-verify'
    work_runtime = args.scope == 'qq-work-runtime'
    work_entry = work_entry_verify or work_runtime
    small_trouble = args.scope == 'small-trouble'
    if runtime_entry and entry_callback is None:
        parser.error('runtime entry requires a plan-bound authorized caller')
    if entry_callback is not None and not runtime_entry:
        parser.error('unexpected runtime caller')
    tail_only = args.scope == 'b0-b1'
    examples_only = args.scope == 'examples-only'
    history_only = args.scope == 'history-only'
    desktop_baseline = args.scope == 'desktop-baseline-r18'
    desktop_rules = args.scope == 'desktop-rules-r18'
    history_format = args.scope == 'model-history-format'
    continuous = dsh_offline or small_trouble or work_entry or work_baseline or qq_prefix or unanswered or old_topic or social or followup or history_format or entry_verify or runtime_entry or args.scope == 'desktop-continuous-w1-w3'
    small_scope = tail_only or examples_only or history_only
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
    # Drop inherited provider credentials/config before ANY application import.
    allowed = {'systemroot', 'windir', 'path', 'comspec', 'pathext', 'programfiles',
               'programfiles(x86)', 'programw6432', 'os', 'processor_architecture',
               'number_of_processors'}
    for key in list(os.environ):
        if key.lower() not in allowed:
            del os.environ[key]
    parent = ROOT / '.runtime-cache/companion-controlled-review'
    parent.mkdir(parents=True, exist_ok=True)
    prefix = 'social-entry-runtime-' if social_runtime else 'social-entry-verify-' if social_verify else 'social-chain-prep-' if social_prep else 'followup-entry-verify-' if followup_verify else 'followup-entry-runtime-' if followup and runtime_entry else 'desktop-followup-prep-' if followup else 'continuous-entry-runtime-' if runtime_entry else 'continuous-entry-verify-' if entry_verify else 'model-history-format-' if history_format else 'desktop-continuous-w1-w3-' if continuous else 'desktop-rules-r18-' if desktop_rules else 'desktop-baseline-r18-' if desktop_baseline else 'history-only-' if history_only else 'examples-only-' if examples_only else 'b0-b1-' if tail_only else 'rules-only-'
    if old_topic:
        prefix = 'old-topic-audit-'
    if unanswered:
        prefix = 'unanswered-state-pair-'
    if qq_prefix:
        prefix = 'qq-prefix-runtime-' if qq_prefix_runtime else 'qq-prefix-verify-'
    if work_baseline:
        prefix = 'qq-work-baseline-'
    if work_entry:
        prefix = 'qq-work-runtime-' if work_runtime else 'qq-work-entry-verify-'
    if small_trouble:
        prefix = 'small-trouble-'
    if dsh_offline:
        prefix = 'dsh-persona-offline-'
    stage = Path(tempfile.mkdtemp(prefix=prefix, dir=parent))
    if dsh_offline:
        # Avoid even attempting to read an existing workspace bytecode cache.
        # Python falls back to source; writes remain disabled below.
        sys.pycache_prefix = str(stage / 'unused-bytecode')
        print(json.dumps({'stage': str(stage.relative_to(ROOT)), 'phase': 'isolated_before_import'}))
    os.environ['BOT_ENV_FILE'] = str(stage / 'absent.env')
    os.environ['BOT_DATA_DIR'] = str(stage / 'isolated-data')
    os.environ['BOT_LOG_DIR'] = str(stage / 'isolated-logs')
    os.environ['BOT_STICKER_DIR'] = str(stage / 'isolated-stickers')
    for key in ('TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE'):
        os.environ[key] = str(stage / key)
        Path(os.environ[key]).mkdir()
    os.environ['PYTHONDONTWRITEBYTECODE'] = '1'
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(ROOT / 'engine'))
    if dsh_offline or small_trouble or work_entry or work_baseline or qq_prefix or unanswered or social or entry_verify or followup_verify or runtime_entry:
        sys.path.insert(0, str(ROOT / 'scripts/lib'))
    if work_baseline or work_entry:
        import companion_qq_work_baseline as work_material
        work_sources = {ROOT / work_material.PREFIX / n for n in work_material.PINS}

    def audit(event, args):
        if runtime_entry and entry_callback.network_allowed(event, args):
            return
        if event == 'socket.getaddrinfo' and args[0] not in ('127.0.0.1', '::1', 'localhost', None):
            raise RuntimeError('controlled_review_public_dns_denied')
        if event in {'socket.sendto', 'subprocess.Popen'}:
            raise RuntimeError('controlled_review_external_action_denied')
        if event == 'socket.connect':
            # Windows asyncio's own socketpair only, never a user loopback app.
            frame = sys._getframe(1)
            while frame:
                if frame.f_code is socket.socketpair.__code__:
                    listener = frame.f_locals.get('lsock')
                    if listener is not None and listener.getsockname()[:2] == args[1][:2]:
                        return
                frame = frame.f_back
            raise RuntimeError('controlled_review_network_denied')
        if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            if dsh_offline and not offline_callback.allow_open(path, args, stage):
                raise RuntimeError('dsh_offline_unlisted_read_or_write_denied')
            if small_trouble:
                if path.is_relative_to(ROOT / '.runtime-cache/companion-ab-experiment'):
                    raise RuntimeError('small_trouble_old_experiment_read_denied')
                if 'review-only' in path.parts and not path.is_relative_to(stage):
                    raise RuntimeError('small_trouble_reviewer_material_read_denied')
            if work_baseline and path.is_relative_to(ROOT / '.runtime-cache/companion-ab-experiment'):
                mode = args[1] if len(args) > 1 and isinstance(args[1], str) else ''
                flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
                if (path not in work_sources or any(c in mode for c in 'wax+')
                        or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)):
                    raise RuntimeError('work_baseline_old_authority_review_or_write_denied')
            if social or qq_prefix or work_entry:
                old_root = ROOT / '.runtime-cache/companion-ab-experiment'
                if path.is_relative_to(old_root):
                    first_part = path.relative_to(old_root).parts
                    owned_test = bool(first_part) and ((social_verify and first_part[0].startswith('social-entry-owned-'))
                        or (qq_prefix_verify and first_part[0].startswith('qq-prefix-owned-'))
                        or (work_entry_verify and first_part[0].startswith('qq-work-owned-')))
                    current_plan = (social_runtime or qq_prefix_runtime or work_runtime) and path.is_relative_to(Path(entry_callback.allowed_plan_folder).resolve())
                    parser_source = old_root / 'ab-d02e698675bc40f082b550ebea33562a/execute-authorized-once.py'
                    mode = args[1] if len(args) > 1 and isinstance(args[1], str) else ''
                    flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
                    code_only = (not social_prep and path == parser_source
                        and not any(c in mode for c in 'wax+')
                        and not flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
                    prefix_evidence = (work_entry and path in work_sources and not any(c in mode for c in 'wax+')
                        and not flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND))
                    if not (owned_test or current_plan or code_only or prefix_evidence):
                        raise RuntimeError('social_old_experiment_read_denied')
                if path.is_relative_to(ROOT / '.runtime-cache/companion-continuous-review/s-chain-fixed-a-20261108/review-only'):
                    raise RuntimeError('social_reviewer_material_denied')
            if work_entry and path.is_relative_to(ROOT / '.runtime-cache/companion-controlled-review/qq-work-baseline-28lurarg/materials/review-only'):
                raise RuntimeError('work_entry_reviewer_material_denied')
            old_run = ROOT / '.runtime-cache/companion-ab-experiment/continuous-593a7fe98ebf45e7a8dd857950d6e29a'
            if followup and path.is_relative_to(ROOT / '.runtime-cache/companion-continuous-review/w4-w5-from-real-prefix-20261108/review-only'):
                raise RuntimeError('followup_review_material_read_denied')
            if followup and path.is_relative_to(old_run):
                mode = args[1] if len(args) > 1 and isinstance(args[1], str) else ''
                flags = args[2] if len(args) > 2 and isinstance(args[2], int) else 0
                if any(c in mode for c in 'wax+') or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND):
                    raise RuntimeError('followup_old_evidence_write_denied')
                if path.name in {'approval.json', 'cost-review.json'} or path.is_relative_to(old_run / 'review'):
                    raise RuntimeError('followup_old_authorization_or_review_read_denied')
            if continuous and path.is_relative_to(ROOT / '.runtime-cache/companion-continuous-review/r18-new-topics-20261108/review-only'):
                raise RuntimeError('continuous_review_material_read_denied')
            if ((path.name == '.env' or path.name.startswith('.env.')) and stage not in path.parents
                    or (ROOT / 'engine/data') in path.parents or path == ROOT / 'engine/data'):
                raise RuntimeError('controlled_review_private_data_denied')

    # Only stdlib OS-version metadata; warm before the strict subprocess guard.
    platform.uname()
    sys.addaudithook(audit)
    guard_probes = {}
    for name, event, args in (
        ('publicDnsDenied', 'socket.getaddrinfo', ('example.invalid', 443)),
        ('userLoopbackDenied', 'socket.connect', (None, ('127.0.0.1', 18281))),
        ('privateEnvDenied', 'open', (str(ROOT / 'engine/.env'), 'r', 0)),
        ('childDenied', 'subprocess.Popen', ('owned-never-executed',)),
    ):
        try:
            sys.audit(event, *args)  # Synthetic audit events; no I/O is performed.
        except RuntimeError:
            guard_probes[name] = True
        else:
            raise RuntimeError('controlled_review_guard_probe_failed:' + name)
    if continuous:
        review_path = ROOT / '.runtime-cache/companion-continuous-review/r18-new-topics-20261108/review-only/work-checks.json'
        try:
            sys.audit('open', str(review_path), 'r', 0)
        except RuntimeError:
            guard_probes['reviewerMaterialReadDenied'] = True
        else:
            raise RuntimeError('continuous_reviewer_guard_probe_failed')
        if dsh_offline:
            return offline_callback.run(stage, guard_probes)
        if small_trouble:
            import companion_small_trouble as trouble_material
            from test_companion_small_trouble import SmallTroubleAuditTests, SmallTroubleMaterialTests
            audit_case=SmallTroubleAuditTests('test_capture_and_audit_six_actual_requests')
            with (stage/'test.log').open('w',encoding='utf-8') as log:
                audit_result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.TestSuite([audit_case]))
                records=getattr(audit_case,'captures',[])
                audits=getattr(audit_case,'audits',[])
                eligible=False;stop_reason=None;material_result=None;prepared=None
                if not audit_result.wasSuccessful() or audit_result.skipped:
                    stop_reason='audit_failed_stop_before_example_preparation'
                elif any(a['conflicts'] for a in audits):
                    stop_reason='assembly_conflict_stop_before_example_preparation'
                else:
                    try:
                        trouble_material.variant(audit_case.examples)
                        eligible=True
                    except ValueError:
                        stop_reason='no_suitable_single_public_example'
                if eligible:
                    SmallTroubleMaterialTests.records=records
                    SmallTroubleMaterialTests.examples=audit_case.examples
                    material_result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(SmallTroubleMaterialTests))
                    if material_result.wasSuccessful() and not material_result.skipped:
                        prepared=trouble_material.write_materials(stage/'materials',records,audit_case.examples,audit_case.rules,audit_case.state)
                    else:
                        stop_reason='single_example_material_checks_failed'
            audit_data=dict(records=records,audits=audits,examples=getattr(audit_case,'examples',None),
                rules=getattr(audit_case,'rules',None),syntheticState=getattr(audit_case,'state',None),
                assemblyConflictFound=any(a['conflicts'] for a in audits),stopReason=stop_reason)
            (stage/'audit-and-requests.synthetic.json').write_text(json.dumps(audit_data,ensure_ascii=False,indent=2),encoding='utf-8')
            results=[audit_result]+([material_result] if material_result else [])
            summary=dict(tests=sum(r.testsRun for r in results),failures=sum(len(r.failures) for r in results),
                errors=sum(len(r.errors) for r in results),skipped=sum(len(r.skipped) for r in results),
                exitCode=0 if prepared else 1,stage=str(stage),guards=guard_probes,auditConditions=len(records),
                assemblyConflictFound=any(a['conflicts'] for a in audits),stopReason=stop_reason,materials=prepared,
                realApiCalls=0,actualCredentialsRead=False,modelResponsesReturned=0,userAppsOperated=False,
                productionChanged=False,approved=False,sendable=False,realEffectsVerified=False,
                sourceSHA256={n:hashlib.sha256((ROOT/n).read_bytes()).hexdigest() for n in
                    ('scripts/companion-controlled-review.py','scripts/lib/companion_small_trouble.py','engine/test_companion_small_trouble.py',
                     'engine/core/prompt.py','engine/core/behavior.py','engine/core/chatlog.py','engine/core/chat_service.py','engine/core/llm.py')})
            (stage/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
            print(json.dumps({k:v for k,v in summary.items() if k!='sourceSHA256'}),flush=True)
            return summary['exitCode']
        if work_baseline:
            from test_companion_qq_work_baseline import WorkBaselineTests
            names=('test_capture_full_request_and_exact_original_reload',
                'test_nonhistory_rules_protocol_and_result_mutations_rejected',
                'test_prefix_body_timestamp_source_order_and_paragraph_mutations_rejected',
                'test_old_authorizations_private_material_and_review_reads_denied',
                'test_material_module_has_no_sender_or_credential_entry')
            cases=[WorkBaselineTests(name) for name in names]
            with (stage/'test.log').open('w',encoding='utf-8') as log:
                result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.TestSuite(cases))
            capture=getattr(cases[0],'capture',None)
            if capture:
                (stage/'capture-first.json').write_text(json.dumps(capture,ensure_ascii=False,indent=2),encoding='utf-8')
            passed=result.wasSuccessful() and not result.skipped
            checks=work_material.write_materials(stage/'materials',cases[0].binding,capture) if passed else None
            files={p.relative_to(stage).as_posix():hashlib.sha256(p.read_bytes()).hexdigest() for p in (stage/'materials').rglob('*') if p.is_file()} if passed else {}
            summary=dict(tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
                exitCode=0 if passed else 1,stage=str(stage),realApiCalls=0,actualCredentialsRead=False,
                modelResponsesReturned=0,qqSends=0,userAppsOperated=False,productionChanged=False,
                U0U1LiveStatus='paused',approved=False,sendable=False,workResponse=None,
                guards=guard_probes,checks=checks,artifactSHA256=files,
                sourceSHA256={n:hashlib.sha256((ROOT/n).read_bytes()).hexdigest() for n in
                    ('scripts/companion-controlled-review.py','scripts/lib/companion_qq_work_baseline.py',
                     'engine/test_companion_qq_work_baseline.py','engine/core/prompt.py','engine/core/chatlog.py',
                     'engine/core/relation.py','engine/plugins/deepseek_chat.py')})
            (stage/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
            print(json.dumps({k:v for k,v in summary.items() if k not in {'sourceSHA256','artifactSHA256'}}),flush=True)
            return summary['exitCode']
        if unanswered:
            import companion_unanswered_review as state_review
            from test_companion_unanswered_review import UnansweredReviewTests
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(UnansweredReviewTests))
            passed = result.wasSuccessful() and not result.skipped
            difference = state_review.write_materials(stage / 'materials', state_review.load(ROOT)) if passed else None
            summary = dict(tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
                exitCode=0 if passed else 1,stage=str(stage),difference=difference,guards=guard_probes,
                realApiCalls=0,actualCredentialsRead=False,applicationModulesImported=False,userAppsOperated=False,
                productionChanged=False,readyForNaturalnessEvaluation=False,sendable=False,approved=False)
            (stage/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
            print(json.dumps(summary),flush=True)
            return summary['exitCode']
        if old_topic:
            import test_companion_old_topic_audit as topic_audit
            cases = list(unittest.defaultTestLoader.loadTestsFromModule(topic_audit))
            if len(cases) != 7:
                raise RuntimeError('old_topic_case_discovery_changed')
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            return topic_audit.write_audit(stage, cases, result, guard_probes)
        if work_entry_verify:
            from test_companion_qq_work_entry import WorkEntryTests
            from companion_qq_work_experiment import source_hashes
            cases=list(unittest.defaultTestLoader.loadTestsFromTestCase(WorkEntryTests))
            cases.sort(key=lambda c:c._testMethodName=='test_full_bootstrap_one_fake_call_then_cold_without_key')
            with (stage/'test.log').open('w',encoding='utf-8') as log:
                result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.TestSuite(cases))
            path=stage/'offline-work-entry-demonstration.json'
            path.write_text(json.dumps([c.demo for c in cases if hasattr(c,'demo')],ensure_ascii=False,indent=2),encoding='utf-8')
            summary=dict(tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
                exitCode=0 if result.wasSuccessful() and not result.skipped else 1,realApiCalls=0,actualCredentialsRead=False,
                userAppsOperated=False,fakeTransportsOnly=True,U0U1Paused=True,guards=guard_probes,stage=str(stage),
                sourceSHA256=source_hashes(ROOT),artifactSHA256={path.name:hashlib.sha256(path.read_bytes()).hexdigest()})
            (stage/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
            print(json.dumps({k:v for k,v in summary.items() if k not in {'sourceSHA256','artifactSHA256'}}),flush=True)
            return summary['exitCode']
        if qq_prefix_verify:
            from test_companion_qq_prefix_entry import QqPrefixEntryTests
            from companion_qq_prefix_experiment import source_hashes
            cases = list(unittest.defaultTestLoader.loadTestsFromTestCase(QqPrefixEntryTests))
            # The one-plan runtime audit hook is permanent, so exercise it last.
            cases.sort(key=lambda c: c._testMethodName == 'test_full_bootstrap_fake_one_call_then_zero_call_cold_read')
            with (stage/'test.log').open('w',encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.TestSuite(cases))
            path=stage/'offline-qq-prefix-demonstration.json'
            path.write_text(json.dumps([c.demo for c in cases if hasattr(c,'demo')],ensure_ascii=False,indent=2),encoding='utf-8')
            summary=dict(tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
                exitCode=0 if result.wasSuccessful() and not result.skipped else 1,realApiCalls=0,actualCredentialsRead=False,
                userAppsOperated=False,fakeTransportsOnly=True,guards=guard_probes,stage=str(stage),
                sourceSHA256=source_hashes(ROOT),artifactSHA256={path.name:hashlib.sha256(path.read_bytes()).hexdigest()})
            (stage/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf-8')
            print(json.dumps({k:v for k,v in summary.items() if k not in {'sourceSHA256','artifactSHA256'}}),flush=True)
            return summary['exitCode']
        if social_verify:
            from test_companion_social_entry import SocialEntryTests
            cases = list(unittest.defaultTestLoader.loadTestsFromTestCase(SocialEntryTests))
            # Runtime audit hooks are intentionally permanent and bind one plan directory.
            # Install that nested integration hook last; do not weaken it for later fixtures.
            cases.sort(key=lambda c: c._testMethodName == 'test_fake_approved_bootstrap_five_calls_then_zero_call_cold_read')
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            from companion_social_experiment import source_hashes
            demos = [c.demo for c in cases if hasattr(c, 'demo')]
            path = stage / 'offline-social-entry-demonstration.json'
            path.write_text(json.dumps(demos, ensure_ascii=False, indent=2), encoding='utf-8')
            summary = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
                exitCode=0 if result.wasSuccessful() and not result.skipped else 1, realApiCalls=0,
                actualCredentialsRead=False, userAppsOperated=False, fakeTransportsOnly=True, guards=guard_probes,
                stage=str(stage), testOrder=[c._testMethodName for c in cases], sourceSHA256=source_hashes(ROOT),
                artifactSHA256={path.name: hashlib.sha256(path.read_bytes()).hexdigest()})
            (stage / 'summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
            print(json.dumps({k: v for k, v in summary.items() if k not in {'sourceSHA256', 'artifactSHA256'}}))
            return summary['exitCode']
        if social_prep:
            from test_companion_social_chain import SocialChainPreparationTests
            names = ('test_capture_S1_complete_request_without_reply',
                     'test_five_fake_replies_commit_reload_and_feed_next_request',
                     'test_changed_fake_transport_content_is_carried_not_ideal_text',
                     'test_failures_stop_without_retry_or_later_turn',
                     'test_memory_proposal_is_not_written_and_stops',
                     'test_review_and_old_experiment_inputs_are_denied')
            cases = [SocialChainPreparationTests(n) for n in names]
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            first = getattr(cases[0], 'first_capture', None)
            chain = getattr(cases[1], 'records', [])
            artifacts = {
                'S1.request.synthetic.json': first['wire']['request'] if first else None,
                'S1.capture.json': first,
                'chain.fixture-only.json': dict(fakeOnly=True, realModelOutputs=0, turns=chain),
                'counterfactual.fixture-only.json': dict(fakeOnly=True, realModelOutputs=0, turns=getattr(cases[2], 'records', [])),
                'stops.fixture-only.json': [dict(fakeOnly=True, failure=getattr(c, 'failure', None),
                    stop=getattr(c, 'stop', None), turns=getattr(c, 'records', [])) for c in cases[3:5]],
            }
            for name, value in artifacts.items():
                (stage / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
            replay = bool(first and chain and first['wire']['request'] == chain[0]['wire']['request'])
            from companion_continuous_experiment import source_hashes
            from core import prompt
            sources = source_hashes(ROOT)
            for name in ('engine/test_companion_social_chain.py', 'engine/test_companion_completion_read.py'):
                sources[name] = hashlib.sha256((ROOT / name).read_bytes()).hexdigest()
            summary = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
                exitCode=0 if result.wasSuccessful() and not result.skipped and replay else 1,
                realApiCalls=0, actualCredentialsRead=False, userAppsOperated=False, approved=False, sendable=False,
                oldRealWChainRerun=False, oldAuthorizationRead=False, guards=guard_probes, stage=str(stage),
                productionRevision=prompt.CHAT_PIPELINE_REVISION, firstRequestReproduced=replay,
                completedFakeTurns=getattr(cases[1], 'completed', 0), fakeHttpPosts=sum(len(getattr(c, 'wires', [])) for c in cases),
                actualModelReplies=0, modelQualityVerified=False, realFollowupRequestsPrepared=False,
                ordinaryHistoryRows=[len(v['historyBefore']) for v in chain], sourceSHA256=sources,
                artifactSHA256={n: hashlib.sha256((stage / n).read_bytes()).hexdigest() for n in artifacts})
            (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps({k: v for k, v in summary.items() if k not in {'sourceSHA256', 'artifactSHA256'}}, ensure_ascii=False))
            return summary['exitCode']
        if followup_verify:
            from test_companion_followup_entry import FollowupEntryTests
            cases = list(unittest.defaultTestLoader.loadTestsFromTestCase(FollowupEntryTests))
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            from companion_followup_experiment import source_hashes
            receipt = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors),
                skipped=len(result.skipped), exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
                actualCredentialsRead=False, realApiCalls=0, userAppsOperated=False, guards=guard_probes,
                stage=str(stage), fakeTransportsOnly=True, sourceSHA256=source_hashes(ROOT))
            demos = [c.demo for c in cases if hasattr(c, 'demo')]
            path = stage / 'offline-followup-demonstration.json'
            path.write_text(json.dumps(demos, ensure_ascii=False, indent=2), encoding='utf-8')
            receipt['artifactSHA256'] = {path.name: hashlib.sha256(path.read_bytes()).hexdigest()}
            bootstrap = stage / 'bootstrap-receipts.fake-only.json'
            bootstrap.write_text(json.dumps([c.bootstrap_receipt for c in cases if hasattr(c, 'bootstrap_receipt')],
                                            ensure_ascii=False, indent=2), encoding='utf-8')
            receipt['artifactSHA256'][bootstrap.name] = hashlib.sha256(bootstrap.read_bytes()).hexdigest()
            (stage / 'summary.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')
            print(json.dumps({k: v for k, v in receipt.items() if k not in {'sourceSHA256', 'artifactSHA256'}}))
            return receipt['exitCode']
        if followup_prep:
            from test_companion_followup import FollowupPreparationTests, load_saved, MATERIAL
            names = ('test_w4_full_request_uses_exact_saved_prefix',
                     'test_w5_requires_committed_reloaded_transport_reply',
                     'test_w5_changes_with_actual_transport_not_ideal_reply',
                     'test_w4_failure_or_memory_proposal_never_reaches_w5',
                     'test_saved_prefix_tampering_is_rejected',
                     'test_old_authorization_and_evidence_writes_are_denied')
            cases = [FollowupPreparationTests(n) for n in names]
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            first = getattr(cases[0], 'w4_capture', None)
            artifacts = {
                'W4.request.synthetic.json': first['wire']['request'] if first else None,
                'W4.capture.json': first,
                'start.saved-synthetic-messages.json': load_saved()[0][-1]['historyAfter'],
                'W5.flow.fake-only.json': getattr(cases[1], 'fixture_demo', None),
                'stops.fake-only.json': getattr(cases[3], 'failure_records', []),
                'preparation-context.json': json.loads((MATERIAL / 'runtime-inputs/preparation-context.json').read_text(encoding='utf-8')),
            }
            for name, value in artifacts.items():
                (stage / name).write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
            summary = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
                exitCode=0 if result.wasSuccessful() and not result.skipped and first else 1,
                actualCredentialsRead=False, realApiCalls=0, oldRequestsRegenerated=0, oldAuthorityRead=False,
                userAppsOperated=False, approved=False, sendable=False, guards=guard_probes,
                stage=str(stage), W4Status='full_request_only', W5Status='real_W4_reply_required',
                fakeDemonstrationIsRealResult=False,
                sourceSHA256={n: hashlib.sha256((ROOT / n).read_bytes()).hexdigest() for n in (
                    'scripts/companion-controlled-review.py', 'engine/test_companion_followup.py',
                    'engine/core/chatlog.py', 'engine/core/prompt.py', 'engine/core/desktop_memory_natural.py')},
                artifactSHA256={n: hashlib.sha256((stage / n).read_bytes()).hexdigest() for n in artifacts})
            (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps({k: v for k, v in summary.items() if k not in {'sourceSHA256', 'artifactSHA256'}}, ensure_ascii=False))
            return summary['exitCode']
        if runtime_entry:
            result = asyncio.run(entry_callback.run(stage))
            print(json.dumps(result), flush=True)
            return 0 if result.get('state') == 'completed' else 2
        if entry_verify:
            from test_companion_continuous_entry import EntryGuardTests, EntryHostTests
            cases = list(unittest.defaultTestLoader.loadTestsFromTestCase(EntryGuardTests))
            cases += list(unittest.defaultTestLoader.loadTestsFromTestCase(EntryHostTests))
            with (stage / 'test.log').open('w', encoding='utf-8') as log:
                result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
            receipt = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors),
                skipped=len(result.skipped), exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
                actualCredentialsRead=False, realApiCalls=0, userAppsOperated=False, guards=guard_probes,
                stage=str(stage), fakeTransportsOnly=True)
            demos = [c.demo for c in cases if hasattr(c, 'demo')]
            demo_path = stage / 'offline-entry-demonstration.json'
            demo_path.write_text(json.dumps(demos, ensure_ascii=False, indent=2), encoding='utf-8')
            from companion_continuous_experiment import source_hashes
            receipt['sourceSHA256'] = source_hashes(ROOT)
            receipt['sourceSHA256']['engine/test_companion_continuous_entry.py'] = hashlib.sha256(
                (ROOT / 'engine/test_companion_continuous_entry.py').read_bytes()).hexdigest()
            receipt['artifactSHA256'] = {'offline-entry-demonstration.json': hashlib.sha256(demo_path.read_bytes()).hexdigest()}
            (stage / 'summary.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')
            print(json.dumps({k: v for k, v in receipt.items() if k not in ('sourceSHA256', 'artifactSHA256')}))
            return receipt['exitCode']
        from test_companion_continuous import ContinuousDesktopTests
        names = ('test_actual_http_reply_commits_reloads_and_enters_next_turn',
            'test_counterfactual_fake_reply_is_inherited_without_ideal_replacement',
            'test_history_format_is_preserved_through_committed_history',
            'test_literal_code_preserves_syntax_and_source_content',
            'test_model_history_preserves_lf_crlf_tabs_fences_and_edge_space',
            'test_model_history_keeps_provenance_and_time_prefix',
            'test_timeline_default_remains_single_line_and_bounded',
            'test_recent_preserves_format_without_reviving_recall_or_veto_content',
            'test_completed_id_does_not_regenerate_or_duplicate_history',
            'test_timeout_stops_at_w2_without_retry_or_w3',
            'test_length_stops_at_w2_even_with_complete_json',
            'test_invalid_json_stops_without_repair_generation',
            'test_memory_proposal_is_not_approved_or_written_and_stops_chain')
        cases = [ContinuousDesktopTests(name) for name in names]
        if history_format:
            from test_persona_chat_context import PersonaChatContextTests
            from test_companion_feedback import SourceTests
            for adjacent in (PersonaChatContextTests, SourceTests):
                cases.extend(unittest.defaultTestLoader.loadTestsFromTestCase(adjacent))
        with (stage / 'test.log').open('w', encoding='utf-8') as log:
            result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
        return write_continuous_prefix(stage, cases, result, guard_probes)
    from test_companion_controlled import (ControlledWireTests, RULE_NAMES, tail_policies, example_policies,
                                          history_policies, history_review_artifacts)
    from core import prompt
    names = (
        'test_rules_only_requests_hold_inputs_and_report_actual_order',
        'test_rule_pair_audit_rejects_nontarget_drift_duplicates_and_removed_guards',
        'test_lean_policy_is_smaller_and_no_production_setting_enables_it')
    if tail_only:
        names = ('test_b0_b1_requests_change_only_last_sentence',
                 'test_b0_b1_tail_audit_rejects_every_other_change', *names[1:])
    if examples_only:
        names = ('test_example_requests_change_only_example_body',
                 'test_example_pair_audit_rejects_other_changes_and_removed_guards',
                 'test_example_variants_reuse_existing_body_and_preserve_source_declaration',
                 'test_b0_b1_tail_audit_rejects_every_other_change', *names[1:])
    if history_only:
        names = ('test_history_requests_change_only_old_assistant_content',
                 'test_history_pair_audit_rejects_every_other_content_role_and_parameter_change',
                 'test_history_metadata_only_content_slot_changes',
                 'test_history_review_templates_hide_labels_and_keep_mapping_separate', *names[1:])
    if desktop_baseline:
        names = ('test_desktop_baseline_actual_natural_memory_wire', 'test_desktop_baseline_replay_and_wire_drift_guards')
    if desktop_rules:
        names = ('test_desktop_natural_rules_only_actual_wire', 'test_desktop_natural_rules_replay_rejects_extra_variables')
    cases = [ControlledWireTests(name) for name in names]
    with (stage / 'test.log').open('w', encoding='utf-8') as log:
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(unittest.TestSuite(cases))
    if desktop_baseline:
        return write_desktop_baseline(stage, cases, result, guard_probes)
    if desktop_rules:
        return write_desktop_rules(stage, cases, result, guard_probes)
    samples = getattr(cases[0], 'rules_only_review', [])
    pairs = getattr(cases[0], 'rules_only_pairs', [])
    fixture = json.loads((ROOT / 'scripts/fixtures/companion-controlled-r16.json').read_text(encoding='utf-8'))
    rules = [dict(name=name, current=getattr(prompt, name), lean=fixture['policies']['lean'][name],
                  currentChars=len(getattr(prompt, name)), leanChars=len(fixture['policies']['lean'][name]),
                  reason=fixture['rulesOnly']['rationale'][name]) for name in RULE_NAMES]
    if tail_only:
        tail_plan, baseline, candidate = tail_policies()
        rules = [dict(name='_RESPONSE_PURPOSE', B0=baseline['_RESPONSE_PURPOSE'],
                      B1=candidate['_RESPONSE_PURPOSE'], B0Chars=120, B1Chars=129,
                      originalTail=tail_plan['originalTail'], replacementTail=tail_plan['replacementTail'])]
    if examples_only:
        example_plan, fixed_rules, example_sets = example_policies()
        rules = []  # No rule changes in this scope.
    if history_only:
        history_plan, fixed_rules = history_policies()
        rules = []
    artifacts = {'requests.synthetic.json': samples, 'pairs.json': pairs, 'rule-differences.json': rules,
                 'conditions.json': dict(shared=getattr(cases[0], 'rules_only_shared', {}),
                                        pairs=getattr(cases[0], 'rules_only_conditions', []))}
    if tail_only:
        artifacts['conditions.json'].update(policies={'B0': baseline, 'B1': candidate},
            plan=tail_plan, liveAuthorized=False, originalBatchQuotaReusable=False)
    if examples_only:
        artifacts['example-differences.json'] = dict(E0=example_sets['E0'], E1=example_sets['E1'],
            E0Chars=len(example_sets['E0']), E1Chars=len(example_sets['E1']),
            fixedRules=fixed_rules, onlyChange='_SOCIAL_EXAMPLES body; common header unchanged')
        artifacts['conditions.json'].update(fixedRules=fixed_rules, exampleVariants=example_sets,
            plan=example_plan, liveAuthorized=False, originalBatchQuotaReusable=False)
    if history_only:
        artifacts['history-differences.json'] = dict(changedPayloadFields=['messages[2].content'],
            H0=history_plan['H0'], H1=history_plan['H1'], oldUser=history_plan['oldUser'],
            fixedRules=fixed_rules, fixedExamples=prompt._SOCIAL_EXAMPLES,
            note='Whole historical assistant reply only; both arms retain paper-flower history.')
        artifacts['conditions.json'].update(fixedRules=fixed_rules, fixedExamples=prompt._SOCIAL_EXAMPLES,
            plan=history_plan, liveAuthorized=False, originalBatchQuotaReusable=False)
        if result.wasSuccessful() and len(samples) == 8:
            artifacts.update(history_review_artifacts(samples))
    if not result.wasSuccessful():
        artifacts['first-failure-transport.synthetic.json'] = getattr(cases[0], 'captured', [])
    for name, value in artifacts.items():
        target = stage / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    files = ['engine/core/prompt.py', 'engine/core/personas.py', 'engine/core/relation.py',
             'engine/core/chat_service.py', 'engine/core/llm.py', 'engine/core/desktop_recall.py',
             'engine/core/prompt_context.py', 'engine/core/desktop_relation.py', 'engine/plugins/deepseek_chat.py',
             'engine/plugins/desktop_app.py', 'engine/test_companion_controlled.py',
             'engine/test_companion_media_feedback.py', 'scripts/companion-controlled-review.py',
             'scripts/fixtures/companion-controlled-r16.json', 'scripts/fixtures/companion-personas-v1.json']
    if small_scope:
        files.append('scripts/fixtures/companion-b0-b1-tail_2026-11-07.json')
    if examples_only or history_only:
        files.append('scripts/fixtures/companion-examples-only_2026-11-07.json')
    if history_only:
        files.append('scripts/fixtures/companion-history-only_2026-11-07.json')
    revision = (history_plan['revision'] if history_only else example_plan['revision'] if examples_only else
                tail_plan['revision'] if tail_only else fixture['rulesOnly']['revision'])
    summary = dict(revision=revision, productionRevision=prompt.CHAT_PIPELINE_REVISION,
        tests=result.testsRun,
        failures=len(result.failures), errors=len(result.errors), skipped=len(result.skipped),
        syntheticRequests=len(samples), comparedPairs=len(pairs), realApiCalls=0, qqSent=0,
        modelQualityVerified=False, packagedCandidate=False, stage=str(stage),
        factors=(dict(policy=['B0', 'B1'], examples=['current'], histories=['old_advice'], channels=['desktop'],
                      scenes=[row['id'] for row in tail_plan['cases']], onlyChange='last sentence of _RESPONSE_PURPOSE')
                 if tail_only else dict(policy=['current', 'lean'], examples=['current'],
                     histories=['clean', 'old_advice'], channels=['desktop', 'qq_private', 'qq_group'],
                     scenes=['sharing', 'venting', 'resolved', 'work', 'opinion', 'goodbye'])),
        guards=dict(**guard_probes, inheritedConfigurationCleared=True, syntheticAuditProbesOnly=True,
                    arbitraryLoopbackAllowed=False),
        limitations=['text-only; natural-memory protocol disabled; empty synthetic memory facts',
                     'synthetic persona, fixed PH0 voice/examples/group style, not the active user card',
                     'one-turn fixed prefixes, not generated continuous conversations',
                     'Fake HTTP, regardless of model identifier; no provider capability or naturalness evidence',
                     'Only declared rule text varies; relationship/style/safety/identity/protocol blocks remain.',
                     'Rules are inside system before history; layout is physical evidence, not semantic priority proof.'],
        hashRecipe='SHA256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode(utf-8)); source/artifact hashes use raw bytes',
        artifactSHA256={name: hashlib.sha256((stage / name).read_bytes()).hexdigest() for name in artifacts},
        sourceSHA256={name: hashlib.sha256((ROOT / name).read_bytes()).hexdigest() for name in files})
    summary.update(liveAuthorized=False, actualCredentialsRead=False, originalBatchQuotaReusable=False)
    if examples_only:
        summary['factors'] = dict(policy=['B0-original-lean'], examples=['E0-current', 'E1-choice-body'],
            histories=['old_advice'], channels=['desktop'],
            scenes=['venting', 'opinion', 'resolved', 'explicit_help'],
            onlyChange='_SOCIAL_EXAMPLES body; common source header unchanged')
        summary['limitations'] += example_plan['limitations']
    if history_only:
        summary['factors'] = dict(policy=['B0-original-lean'], examples=['E0-current'], histories=['H0','H1'],
            channels=['desktop'], scenes=['venting','opinion','resolved','explicit_help'],
            onlyChange='messages[2].content', targetEndpoint=history_plan['targetEndpoint'])
        summary['limitations'] += history_plan['limitations']
        summary['limitations'] = [s for s in summary['limitations'] if not s.startswith('Only declared rule text varies;')]
        summary['limitations'].append('Only specified historical assistant content varies; system, rules, examples and source metadata stay fixed.')
    summary['exitCode'] = 0 if result.wasSuccessful() and not result.skipped and len(samples) == (8 if small_scope else 72) and len(pairs) == (4 if small_scope else 36) else 1
    (stage / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({key: summary[key] for key in ('stage', 'revision', 'productionRevision', 'tests',
        'failures', 'errors', 'skipped', 'syntheticRequests', 'comparedPairs', 'exitCode')}, ensure_ascii=False))
    return summary['exitCode']


if __name__ == '__main__':
    raise SystemExit(main())
