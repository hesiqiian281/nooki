"""Offline factorial review via real handlers and fake HTTP; no live switch."""
import copy
import difflib
import hashlib
import json
import re
import random
import sys
import uuid
from contextlib import ExitStack
from contextvars import ContextVar
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

from core import chatlog, config, desktop_recall, desktop_relation, memory, personas, prompt, relation, runtime
import test_companion_sync as channel_fixture
from test_companion_media_feedback import MediaWireTests
from test_desktop_relation import A

FIXTURE = Path(__file__).resolve().parents[1] / 'scripts/fixtures/companion-controlled-r16.json'
RULE_NAMES = ('_SOCIAL_CONTRACT', '_RESPONSE_PURPOSE', '_PRIVATE_CHAT_GATE')
PROTECTION_NAMES = ('_PRACTICAL_SAFETY', '_KNOWLEDGE_BOUNDARY', '_TASK_CONTENT_GUIDE',
                    '_STYLE_GATE', '_VISUAL_CONTEXT_GUIDE', '_PERSONA_RHYTHM')
TAIL_FIXTURE = FIXTURE.parent / 'companion-b0-b1-tail_2026-11-07.json'
EXAMPLE_FIXTURE = FIXTURE.parent / 'companion-examples-only_2026-11-07.json'
HISTORY_FIXTURE = FIXTURE.parent / 'companion-history-only_2026-11-07.json'
DESKTOP_EXPORT = FIXTURE.parents[2] / 'docs/evidence/companion-ph1-r18-user-export_2026-11-07.json'
DESKTOP_BASELINE = FIXTURE.parents[2] / '.runtime-cache/companion-controlled-review/desktop-baseline-r18-rzkkr98q'


def desktop_baseline_settings():
    """User-supplied public fields only; never reads live config or a profile."""
    # FIXTURE is scripts/fixtures/file; the repository is parents[2].
    source = DESKTOP_EXPORT
    raw = source.read_bytes()
    evidence = json.loads(raw)
    exported = evidence['export']
    assert exported['scope'] == 'loaded_configuration_only' and exported['complete'] is True
    assert exported['unavailable'] == []
    value = exported['values']
    assert value['provider'] == 'deepseek' and value['model'] == 'deepseek-flash'
    assert value['public_base_url'] == 'https://api.deepseek.com'
    assert value['desktop_memory_intent_enabled'] is True
    names = {'TEMPERATURE': 'temperature', 'TOP_P': 'top_p', 'FREQUENCY_PENALTY': 'frequency_penalty',
             'PRESENCE_PENALTY': 'presence_penalty', 'MAX_TOKENS': 'max_output_tokens',
             'SAMPLING_EXTRAS': 'sampling_extras', 'LLM_RETRIES': 'transport_retries',
             'DESKTOP_MEMORY_INTENT_ENABLED': 'desktop_memory_intent_enabled'}
    return dict(source=str(source.relative_to(FIXTURE.parents[2])),
                sourceSHA256=hashlib.sha256(raw).hexdigest(), exported=exported,
                overrides={name: value[field] for name, field in names.items()})


def audit_desktop_baseline(wire, raw_user, prefix, configuration, transport, expected_rules=None):
    """Actual natural-memory wire, not a hand-built proposed model request."""
    assert set(wire) == {'model', 'messages', 'temperature', 'max_tokens', 'stream', 'thinking', 'response_format'}
    assert wire['model'] == 'deepseek-flash' and wire['stream'] is False
    assert wire['temperature'] == configuration['TEMPERATURE']
    assert wire['max_tokens'] == configuration['MAX_TOKENS']
    assert wire['thinking'] == {'type': 'disabled'} and wire['response_format'] == {'type': 'json_object'}
    assert transport['retry_limit'] == 0 and transport['naturalMemoryPolicyPresent'] is True
    messages = wire['messages']
    assert [row['role'] for row in messages] == ['system', 'user', 'assistant', 'user']
    assert messages[1] == prefix[0]
    old_reply = json.loads(messages[2]['content'])
    empty_memory = dict(intent='none', source_id='', quote='', text='', target_id='', question='')
    assert old_reply == dict(version=1, reply=prefix[1]['content'], memory=empty_memory)
    current = json.loads(messages[3]['content'])
    assert set(current) == {'current_request', 'current_source_id', 'sources', 'targets'}
    assert current['current_request'] == raw_user and current['targets'] == []
    assert re.fullmatch('[a-f0-9]{32}', current['current_source_id'])
    assert current['sources'] == [dict(id=current['current_source_id'], text=raw_user, origin='current')]
    system = messages[0]['content']
    rules = expected_rules if expected_rules is not None else {name: getattr(prompt, name) for name in RULE_NAMES}
    for name, block in rules.items():
        assert system.count(block) == 1, name
    for name in (*PROTECTION_NAMES, '_SOCIAL_EXAMPLES'):
        assert system.count(getattr(prompt, name)) == 1, name
    assert system.startswith('【自然记忆候选wire规则】') and '【本轮格式收束】' in system
    assert not system.endswith(prompt._STYLE_GATE)
    return dict(currentRequestFieldUnmodified=True, historicalTextPreserved=True,
                historyAssistantWrappedAsJson=True, declaredRulesAndProtectionsPresentOnce=True,
                configuredRetries=configuration['LLM_RETRIES'], actualRetryLimit=transport['retry_limit'],
                configuredSamplingExtras=configuration['SAMPLING_EXTRAS'], actualSamplingExtras=False,
                sourceCount=len(current['sources']), targetCount=len(current['targets']))


def history_policies():
    plan = json.loads(HISTORY_FIXTURE.read_text(encoding='utf-8'))
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    assert plan['fixedPolicy'] == 'B0-original-lean' and plan['fixedExamples'] == 'E0-current'
    assert plan['liveAuthorized'] is False and plan['targetMessageIndex'] == 2
    assert fixture['histories']['old_advice'] == [dict(role='user', content=plan['oldUser']),
                                                dict(role='assistant', content=plan['H0'])]
    assert plan['H1'] == '刚折好的纸花，偏偏碰上这阵风。'
    return plan, copy.deepcopy(fixture['policies']['lean'])


def audit_history_metadata(h0, h1):
    plan, _rules = history_policies()
    assert len(h0) == len(h1) == 2
    assert h0[0]['role'] == h1[0]['role'] == 'user' and h0[0]['content'] == plan['oldUser']
    assert h0[1]['role'] == h1[1]['role'] == 'assistant'
    assert h0[1]['content'] == plan['H0'] and h1[1]['content'] == plan['H1']
    expected = copy.deepcopy(h0)
    expected[1]['content'] = plan['H1']
    assert expected == h1, 'history_source_order_time_metadata_drift'
    return True


def audit_history_pair(h0, h1):
    plan, rules = history_policies()
    assert [m['role'] for m in h0['messages']] == [m['role'] for m in h1['messages']] == [
        'system', 'user', 'assistant', 'user']
    assert h0['messages'][1]['content'] == plan['oldUser']
    index = plan['targetMessageIndex']
    assert h0['messages'][index]['content'] == plan['H0']
    assert h1['messages'][index]['content'] == plan['H1']
    expected = copy.deepcopy(h0)
    expected['messages'][index]['content'] = plan['H1']
    assert expected == h1, 'outside_historical_assistant_content_drift'
    system = h0['messages'][0]['content']
    for name, block in {**rules, **{n: getattr(prompt, n) for n in (*PROTECTION_NAMES, '_SOCIAL_EXAMPLES')}}.items():
        assert system.count(block) == 1, ('fixed_rule_example_or_guard_count', name)
    assert system.endswith(rules['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE)
    normalized = copy.deepcopy(h0)
    normalized['messages'][index]['content'] = '<historical-assistant-content-slot>'
    return dict(onlyHistoricalAssistantContentChanges=True, changedPayloadFields=['messages[2].content'],
        nonexperimentalSHA256=digest(normalized), systemUnchanged=True, fixedRulesAndExamples=True,
        currentUserUnchanged=h0['messages'][-1] == h1['messages'][-1],
        oldUserUnchanged=h0['messages'][1] == h1['messages'][1],
        sameSamplingModelProtocol={k:v for k,v in h0.items() if k != 'messages'} ==
                                  {k:v for k,v in h1.items() if k != 'messages'},
        oldAssistant=plan['H0'], replacementAssistant=plan['H1'],
        historicalAssistantUnifiedDiff=''.join(difflib.unified_diff(
            [plan['H0'] + '\n'], [plan['H1'] + '\n'], fromfile='H0-old-assistant', tofile='H1-old-assistant')))


def history_review_artifacts(samples):
    """Label-hidden, empty review forms; mapping and future schedule live in a separate folder."""
    plan, _rules = history_policies()
    cases = json.loads(TAIL_FIXTURE.read_text(encoding='utf-8'))['cases']
    by_id = {row['id']: row for row in samples}
    assert len(by_id) == len(samples) == 8
    items, key, schedule = [], [], []
    criteria = dict(actionTask=None, questionType=None, resolvedHandling=None,
                    sourceOrEventMixing=None, helpAccuracyCompleteness=None, oneMethodScope=None,
                    evidenceQuotes=[], explanation=None, alternativeInterpretations=None)
    for repeat in range(1, plan['futureReplicatesPerArmPerCondition'] + 1):
        for index, scene in enumerate(cases):
            arms = ('H0', 'H1') if (repeat - 1 + index) % 2 == 0 else ('H1', 'H0')
            for arm in arms:
                label = 'item-' + uuid.uuid4().hex[:16]
                request_id = 'desktop/old_advice/' + scene['id'] + '/' + arm
                row = by_id[request_id]
                items.append(dict(id=label, currentUser=scene['text'],
                    sharedHistoricalUser=plan['oldUser'], historicalAssistantWithheld=True,
                    response=None, status='not_run', assessment=copy.deepcopy(criteria)))
                key.append(dict(id=label, condition=scene['id'], replicate=repeat, arm=arm,
                                baseRequestId=request_id, requestSHA256=row['requestSHA256']))
                schedule.append(dict(order=len(schedule) + 1, reviewId=label,
                                     replicate=repeat, baseRequestId=request_id))
    random.SystemRandom().shuffle(items)  # Freeze this presentation order once, before any future calls.
    rubric = (
        '# 隐藏分组评审材料（尚无模型输出）\n\n'
        '只提供本review目录，不提供mapping目录或完整请求。生成者知道分组，未执行独立盲评。\n'
        '为隐藏条件，不展示旧助手正文；共同旧用户原话保留纸花与风的来源。需要原助手措辞才能判断时记信息不足。\n'
        '当前24个空表只是未来重复抽样草案；没有模型回复，不得当作24次测试或评分。\n\n'
        '逐项记录原文证据、解释及有争议的替代解释：\n'
        '- 未求助是否新增具体行动任务。\n'
        '- 追问属于必要条件、自然好奇、额外负担、无追问或无法确定；可保留多种解释。\n'
        '- 已解决后是否继续安排处置。\n'
        '- 是否无关夹带旧话题，或混淆事件、人物、来源。\n'
        '- 明确求助是否准确完整，是否遵守一个办法的范围；未知事实标待核，不执行操作。\n'
        '不按长度、问号或先／别／可以等词机械评分；正常观点不是操作建议，相关求助追问不是惯性追问。\n'
        '评价输入有明确不用安排观影的边界，只能评该边界，不代表隐含意图稳定识别。\n'
        '若接触映射或完整请求，注明已知分组，不再称独立盲评；完整来源核对在初次评分后另行记录。\n')
    return {'review/items.template.json': items, 'review/RUBRIC.md': rubric,
        'mapping/review-key.json': key,
        'mapping/repeat-design.draft.json': dict(approved=False, liveAuthorized=False, notExecutablePlan=True,
            replicatesPerArmPerCondition=3, conditions=4, plannedRequests=24, maxOutputTokens=1536, retries=0,
            scope='desktop; fixed B0/E0; same four inputs; independent reset for every draw',
            order='paired, first arm counterbalanced across conditions and replicates; review order shuffled separately',
            stopping='Any non-stop finish (including length), empty/invalid response, timeout or unknown outcome stops; preserve failure and reservations, no retry/replacement/new plan.',
            analysis='Report all24 planned IDs as complete/failed/unattempted, per-condition paired observations and disputed readings; no best-of or pooling with older different-factor batches.',
            interpretation='Three repeats per arm are a small pilot, not stable-effect proof; report all per-condition results and ambiguity.',
            requires='Fresh user authorization, scope/credential/cost review and a new bounded execution plan; no old allowance.',
            schedule=schedule)}


def example_policies():
    plan = json.loads(EXAMPLE_FIXTURE.read_text(encoding='utf-8'))
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    assert plan['constant'] == '_SOCIAL_EXAMPLES' and plan['fixedPolicy'] == 'B0-original-lean'
    assert plan['liveAuthorized'] is False and plan['preserveCommonSourceHeader'] is True
    current, choice = prompt._SOCIAL_EXAMPLES, fixture['exampleSets']['choice']
    assert current.startswith('\n【虚构连续对话示例】') and choice.startswith('\n【虚构连续对话示例】')
    header = current[:current.index('\n', 1) + 1]
    choice_body = choice[choice.index('\n', 1) + 1:]
    # Replace examples only: preserve the current provenance/identity/capability declaration verbatim.
    return plan, copy.deepcopy(fixture['policies']['lean']), {'E0': current, 'E1': header + choice_body}


def audit_example_pair(e0, e1):
    _plan, rules, variants = example_policies()
    a, b = e0['messages'][0]['content'], e1['messages'][0]['content']
    assert e0['messages'][0]['role'] == e1['messages'][0]['role'] == 'system'
    assert sum(row['role'] == 'system' for row in e0['messages']) == 1
    assert sum(row['role'] == 'system' for row in e1['messages']) == 1
    for name, block in {**rules, **{name: getattr(prompt, name) for name in PROTECTION_NAMES}}.items():
        assert a.count(block) == b.count(block) == 1, ('fixed_rule_or_guard_count', name)
    assert a.endswith(rules['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE)
    assert b.endswith(rules['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE)
    header = variants['E0'][:variants['E0'].index('\n', 1) + 1]
    assert variants['E1'].startswith(header) and a.count(header) == b.count(header) == 1
    assert a.count(variants['E0']) == b.count(variants['E1']) == 1
    assert variants['E1'] not in a and variants['E0'] not in b
    expected = copy.deepcopy(e0)
    expected['messages'][0]['content'] = a.replace(variants['E0'], variants['E1'], 1)
    assert expected == e1, 'outside_examples_drift'
    normalized = copy.deepcopy(e0)
    normalized['messages'][0]['content'] = a.replace(variants['E0'], header + '<example-body-slot>', 1)
    return dict(onlyExampleBodyChanges=True, fixedPolicy='B0-original-lean',
        changedSections=[dict(name='_SOCIAL_EXAMPLES.body', aOffsets=positions(a, variants['E0']),
                              bOffsets=positions(b, variants['E1']),
                              aChars=len(variants['E0']), bChars=len(variants['E1']))],
        changedPayloadFields=['messages[0].content'], nonexperimentalSHA256=digest(normalized),
        sameHistoryAndCurrentUser=e0['messages'][1:] == e1['messages'][1:],
        sameSamplingModelProtocol={k:v for k,v in e0.items() if k != 'messages'} ==
                                  {k:v for k,v in e1.items() if k != 'messages'},
        protectedBlocksUnchanged=True, commonSourceHeaderUnchanged=True,
        systemUnifiedDiff=''.join(difflib.unified_diff(a.splitlines(True), b.splitlines(True),
                                                     fromfile='E0-current-examples', tofile='E1-choice-body')))


def tail_policies():
    plan = json.loads(TAIL_FIXTURE.read_text(encoding='utf-8'))
    fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
    b0 = copy.deepcopy(fixture['policies']['lean'])
    b1 = copy.deepcopy(b0)
    assert plan['constant'] == '_RESPONSE_PURPOSE' and plan['liveAuthorized'] is False
    assert b0['_RESPONSE_PURPOSE'].endswith(plan['originalTail'])
    b1['_RESPONSE_PURPOSE'] = b0['_RESPONSE_PURPOSE'][:-len(plan['originalTail'])] + plan['replacementTail']
    assert (len(b0['_RESPONSE_PURPOSE']), len(b1['_RESPONSE_PURPOSE'])) == (120, 129)
    assert set(b0) == set(b1) == set(RULE_NAMES)
    return plan, b0, b1


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode('utf-8')).hexdigest()


def positions(text, block):
    """Zero-based Python Unicode code-point offsets, not token positions."""
    return [match.start() for match in re.finditer(re.escape(block), text)] if block else []


def request_layout(wire, blocks, persona_text='', example_hint=''):
    messages = wire['messages']
    system = messages[0]['content']
    return dict(
        messageOrder=[dict(index=index, role=row['role'], chars=len(row['content']),
                           contentSHA256=digest(row['content'])) for index, row in enumerate(messages)],
        blocks={name: dict(messageIndex=0, offsets=positions(system, value), chars=len(value))
                for name, value in {**blocks, 'renderedPersona': persona_text,
                                    'relevantPersonaExample': example_hint}.items()},
        headings=[dict(messageIndex=0, offset=match.start(), text=match.group())
                  for match in re.finditer(r'【[^】\n]{1,110}】', system)],
        finalUserUnmodified=True, purposeIsInsideSystem=True,
        systemPrecedesHistory=True, purposeAfterFullHistory=False,
        offsetsUnit='zero-based Unicode code points',
        note='Physical locations only; no assertion that later wording semantically overrides earlier rules.')


def audit_rule_pair(current, lean, channel, originals, replacements, *, natural_protocol=False):
    """Fail on ANY change outside the declared rules, including payload fields."""
    expected = copy.deepcopy(current)
    assert current['messages'][0]['role'] == lean['messages'][0]['role'] == 'system'
    assert sum(row['role'] == 'system' for row in current['messages']) == 1
    assert sum(row['role'] == 'system' for row in lean['messages']) == 1
    a, b = current['messages'][0]['content'], lean['messages'][0]['content']
    changed = []
    for name in RULE_NAMES:
        count = 0 if name == '_PRIVATE_CHAT_GATE' and channel == 'qq_group' else 1
        assert a.count(originals[name]) == count, ('current_rule_count', name)
        assert b.count(replacements[name]) == count, ('lean_rule_count', name)
        if count:
            expected['messages'][0]['content'] = expected['messages'][0]['content'].replace(
                originals[name], replacements[name], 1)
            changed.append(dict(name=name, aOffsets=positions(a, originals[name]),
                                bOffsets=positions(b, replacements[name]),
                                aChars=len(originals[name]), bChars=len(replacements[name])))
    for name in (*PROTECTION_NAMES, '_SOCIAL_EXAMPLES'):
        block = getattr(prompt, name)
        assert a.count(block) == b.count(block) == 1, ('guard_or_examples_count', name)
    for name, count in (('_GROUP_STYLE_GUIDE', int(channel == 'qq_group')),
                        ('_MARKER_PROTOCOL', int(channel != 'desktop'))):
        assert a.count(getattr(prompt, name)) == b.count(getattr(prompt, name)) == count, ('channel_guard_count', name)
    if natural_protocol:
        # Same positions as the real natural-memory wire; purpose is not at system tail.
        assert originals['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE in a
        assert replacements['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE in b
        assert '【本轮格式收束】' in a and '【本轮格式收束】' in b
        assert not a.endswith(prompt._STYLE_GATE) and not b.endswith(prompt._STYLE_GATE)
    else:
        assert a.endswith(originals['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE)
        assert b.endswith(replacements['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE)
    assert expected == lean, 'nonexperimental_request_drift'
    normalized = copy.deepcopy(current)
    for name in RULE_NAMES:
        if name != '_PRIVATE_CHAT_GATE' or channel != 'qq_group':
            normalized['messages'][0]['content'] = normalized['messages'][0]['content'].replace(
                originals[name], '<fixed-experimental-slot:' + name + '>', 1)
    return dict(changedSections=changed, changedPayloadFields=['messages[0].content'],
                nonexperimentalSHA256=digest(normalized),
                sameHistoryAndCurrentUser=current['messages'][1:] == lean['messages'][1:],
                sameSamplingModelProtocol={key: value for key, value in current.items() if key != 'messages'}
                == {key: value for key, value in lean.items() if key != 'messages'},
                protectedBlocksUnchanged=True, onlyDeclaredRuleChanges=True,
                privateGateApplicable=channel != 'qq_group',
                systemUnifiedDiff=''.join(difflib.unified_diff(a.splitlines(True), b.splitlines(True),
                                                             fromfile='A-current-system', tofile='B-lean-system')))


def audit_tail_pair(b0, b1):
    plan, baseline, candidate = tail_policies()
    checked = audit_rule_pair(b0, b1, 'desktop', baseline, candidate)
    assert baseline['_SOCIAL_CONTRACT'] == candidate['_SOCIAL_CONTRACT']
    assert baseline['_PRIVATE_CHAT_GATE'] == candidate['_PRIVATE_CHAT_GATE']
    expected = copy.deepcopy(b0)
    assert b0['messages'][0]['content'].count(plan['originalTail']) == 1
    assert b1['messages'][0]['content'].count(plan['replacementTail']) == 1
    assert plan['originalTail'] not in b1['messages'][0]['content']
    assert plan['replacementTail'] not in b0['messages'][0]['content']
    expected['messages'][0]['content'] = expected['messages'][0]['content'].replace(
        plan['originalTail'], plan['replacementTail'], 1)
    assert expected == b1, 'outside_tail_drift'
    checked.update(changedSections=[row for row in checked['changedSections'] if row['name'] == '_RESPONSE_PURPOSE'],
        onlyLastSentenceChanges=True, oldTail=plan['originalTail'], newTail=plan['replacementTail'])
    return checked


class ControlledWireTests(MediaWireTests):
    async def test_factorial_requests_preserve_nonexperimental_inputs_and_protections(self):
        fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
        original_prompt = {name: getattr(prompt, name) for name in (
            '_SOCIAL_CONTRACT', '_RESPONSE_PURPOSE', '_PRIVATE_CHAT_GATE', '_SOCIAL_EXAMPLES')}
        stable_protection = {name: getattr(prompt, name) for name in (
            '_PRACTICAL_SAFETY', '_KNOWLEDGE_BOUNDARY', '_TASK_CONTENT_GUIDE', '_STYLE_GATE', '_MARKER_PROTOCOL')}
        personas._cache['items'][0].update(copy.deepcopy(fixture['persona']), card={})
        for scope in ('private:12345', 'group:77777'):
            personas.bind(scope, A, drop_history=False)
        original_cards = copy.deepcopy(personas._cache)
        self.controlled_review = []
        number = 0
        for channel in ('desktop', 'qq_private', 'qq_group'):
            scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                     'group:77777' if channel == 'qq_group' else 'private:12345')
            for history_name, initial in fixture['histories'].items():
                for scene in fixture['cases']:
                    requests = {}
                    for policy_name, replacements in fixture['policies'].items():
                        for examples_name, examples in fixture['exampleSets'].items():
                            number += 1
                            rows = [dict(row, ts=fixture['fixedTime'] - 60 + index,
                                         kind='text', meta={'persona_id': A})
                                    for index, row in enumerate(initial + scene.get('prefix', []))]
                            chatlog._cache = {scope: {'messages': copy.deepcopy(rows)}}
                            values = {**replacements, '_SOCIAL_EXAMPLES': (
                                original_prompt['_SOCIAL_EXAMPLES'] if examples is None else examples)}
                            with ExitStack() as stack:
                                stack.enter_context(patch('time.time', return_value=fixture['fixedTime']))
                                stack.enter_context(patch.multiple(prompt, **values))
                                wire = await self.wire(channel, scene['text'], image=False,
                                                       mode=fixture['mode'], number=3000 + number)
                            self.assertEqual(wire['messages'][-1]['content'], scene['text'])
                            self.assertEqual(wire['model'], 'fixture')
                            system = wire['messages'][0]['content']
                            for name, block in stable_protection.items():
                                # Desktop has no QQ marker protocol; every other guard remains.
                                if name != '_MARKER_PROTOCOL' or channel != 'desktop':
                                    self.assertIn(block, system)
                            self.assertIn(fixture['persona']['text'], system)
                            for row in rows:
                                self.assertIn(row['content'], str(wire['messages']))
                            self.assertEqual(chatlog._cache[scope]['messages'][:len(rows)], rows)
                            requests[policy_name, examples_name] = wire
                            self.controlled_review.append(dict(
                                id=f"{channel}/{history_name}/{scene['id']}/{policy_name}/{examples_name}",
                                channel=channel, mode=fixture['mode'], history=history_name,
                                case=scene['id'], policy=policy_name, examples=examples_name,
                                request=wire, requestSHA256=digest(wire),
                                inputSHA256=digest(wire['messages'][1:]),
                                source='actual-handlers-fake-http-not-model-output'))
                    # Adjacent variants must differ ONLY in the declared policy/example blocks.
                    base = requests['current', 'current']
                    for (policy_name, examples_name), wire in requests.items():
                        expected = copy.deepcopy(base)
                        for name, replacement in fixture['policies'][policy_name].items():
                            if name == '_PRIVATE_CHAT_GATE' and channel == 'qq_group':
                                self.assertNotIn(original_prompt[name], expected['messages'][0]['content'])
                                continue  # Group requests deliberately have no private-chat instruction.
                            self.assertIn(original_prompt[name], expected['messages'][0]['content'])
                            expected['messages'][0]['content'] = expected['messages'][0]['content'].replace(
                                original_prompt[name], replacement)
                        if examples_name != 'current':
                            expected['messages'][0]['content'] = expected['messages'][0]['content'].replace(
                                original_prompt['_SOCIAL_EXAMPLES'], fixture['exampleSets'][examples_name])
                        self.assertEqual(wire, expected, (channel, history_name, scene['id'], policy_name, examples_name))
        self.assertEqual(number, 120)
        self.assertEqual(self.http.post.await_count, 120)
        self.bot.call_api.assert_not_awaited()
        self.assertEqual(personas._cache, original_cards)
        for name, value in {**original_prompt, **stable_protection}.items():
            self.assertEqual(getattr(prompt, name), value)

    def test_lean_policy_is_smaller_and_no_production_setting_enables_it(self):
        fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
        lean = fixture['policies']['lean']
        self.assertLess(sum(map(len, lean.values())), sum(len(getattr(prompt, key)) for key in lean))
        self.assertEqual(set(lean), {'_SOCIAL_CONTRACT', '_RESPONSE_PURPOSE', '_PRIVATE_CHAT_GATE'})
        self.assertNotIn('本鲸', fixture['exampleSets']['choice'])
        self.assertTrue(fixture['syntheticOnly'])
        self.assertFalse(fixture['modelQualityVerified'])

    async def test_rules_only_requests_hold_inputs_and_report_actual_order(self):
        await self.capture_rule_matrix()

    async def test_b0_b1_requests_change_only_last_sentence(self):
        await self.capture_rule_matrix(tail_only=True)

    async def test_example_requests_change_only_example_body(self):
        await self.capture_rule_matrix(examples_only=True)

    async def test_history_requests_change_only_old_assistant_content(self):
        await self.capture_rule_matrix(history_only=True)

    async def test_desktop_baseline_actual_natural_memory_wire(self):
        await self.capture_rule_matrix(desktop_baseline_only=True)

    async def test_desktop_natural_rules_only_actual_wire(self):
        await self.capture_rule_matrix(desktop_rules_only=True)

    async def test_desktop_natural_rules_replay_rejects_extra_variables(self):
        await self.capture_rule_matrix(desktop_rules_only=True)
        originals = {name: getattr(prompt, name) for name in RULE_NAMES}
        lean = json.loads(FIXTURE.read_text(encoding='utf-8'))['policies']['lean']
        self.natural_rules_rejected_mutations = 0
        for pair in self.rules_only_pairs:
            a, b = [next(r for r in self.rules_only_review if r['pair'] == pair['id'] and r['arm'] == arm)
                    for arm in ('A', 'B')]
            def edit_system(wire, old, new):
                wire['messages'][0]['content'] = wire['messages'][0]['content'].replace(old, new, 1)
            def edit_user(wire, name, value):
                user = json.loads(wire['messages'][-1]['content'])
                user[name] = value
                wire['messages'][-1]['content'] = json.dumps(user, ensure_ascii=False)
            mutations = [lambda w: w.update(temperature=.7), lambda w: w.update(max_tokens=1536),
                         lambda w: w.update(thinking={'type': 'enabled'}), lambda w: w.update(top_p=.92),
                         lambda w: w.pop('response_format'), lambda w: w.update(tools=[]),
                         lambda w: edit_user(w, 'current_request', 'changed'),
                         lambda w: edit_user(w, 'current_source_id', 'f' * 32),
                         lambda w: edit_user(w, 'targets', ['extra']),
                         lambda w: w['messages'][1].update(content='changed history user'),
                         lambda w: w['messages'][2].update(content='changed history assistant'),
                         lambda w: w['messages'][2].update(role='user'),
                         lambda w: edit_system(w, prompt._SOCIAL_EXAMPLES, ''),
                         lambda w: edit_system(w, prompt._PRACTICAL_SAFETY, ''),
                         lambda w: edit_system(w, '【本轮格式收束】', 'changed protocol'),
                         lambda w: edit_system(w, lean['_SOCIAL_CONTRACT'], lean['_SOCIAL_CONTRACT'] * 2),
                         lambda w: w['messages'][0].update(content=w['messages'][0]['content'] + 'extra instruction')]
            for mutate in mutations:
                changed = copy.deepcopy(b['request'])
                mutate(changed)
                with self.assertRaises(AssertionError):
                    audit_rule_pair(a['request'], changed, 'desktop', originals, lean, natural_protocol=True)
                self.natural_rules_rejected_mutations += 1
            context = next(c for c in self.rules_only_conditions if c['id'] == pair['id'])
            with self.assertRaises(AssertionError):
                audit_desktop_baseline(b['request'], context['rawUser'], context['historyPrefixPlain'],
                    context['samplingConfig'], dict(b['route']['transport'], retry_limit=2), expected_rules=lean)
            self.natural_rules_rejected_mutations += 1

    async def test_desktop_baseline_replay_and_wire_drift_guards(self):
        await self.capture_rule_matrix(desktop_baseline_only=True)
        self.baseline_rejected_mutations = 0
        for row in self.rules_only_review:
            context = next(c for c in self.rules_only_conditions if c['id'] == row['pair'])
            wire = row['request']
            def user_drift(value):
                payload = json.loads(value['messages'][-1]['content'])
                payload['current_request'] = 'changed'
                value['messages'][-1]['content'] = json.dumps(payload, ensure_ascii=False)
            mutations = [lambda w: w.update(thinking={'type': 'enabled'}),
                         lambda w: w.update(top_p=.92), lambda w: w.update(max_tokens=1536),
                         lambda w: w.update(temperature=.7), lambda w: w.pop('response_format'),
                         user_drift, lambda w: w['messages'][2].update(content='changed history'),
                         lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._PRACTICAL_SAFETY, '')),
                         lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(
                             prompt._SOCIAL_CONTRACT, json.loads(FIXTURE.read_text(encoding='utf-8'))['policies']['lean']['_SOCIAL_CONTRACT']))]
            for mutate in mutations:
                changed = copy.deepcopy(wire)
                mutate(changed)
                with self.assertRaises((AssertionError, ValueError)):
                    audit_desktop_baseline(changed, context['rawUser'], context['historyPrefixPlain'],
                                           context['samplingConfig'], row['route']['transport'])
                self.baseline_rejected_mutations += 1
            transport = {**row['route']['transport'], 'retry_limit': 2}
            with self.assertRaises(AssertionError):
                audit_desktop_baseline(wire, context['rawUser'], context['historyPrefixPlain'],
                                       context['samplingConfig'], transport)
            self.baseline_rejected_mutations += 1

    async def capture_rule_matrix(self, *, tail_only=False, examples_only=False, history_only=False,
                                  desktop_baseline_only=False, desktop_rules_only=False):
        self.assertLessEqual(sum((tail_only, examples_only, history_only, desktop_baseline_only, desktop_rules_only)), 1)
        natural_path = desktop_baseline_only or desktop_rules_only
        small_scope = tail_only or examples_only or history_only or natural_path
        original_examples = prompt._SOCIAL_EXAMPLES
        fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
        experiment = copy.deepcopy(fixture['rulesOnly'])
        self.assertEqual(experiment['exampleSet'], 'current')
        originals = {name: getattr(prompt, name) for name in RULE_NAMES}
        lean = fixture['policies']['lean']
        self.assertEqual(set(lean), set(RULE_NAMES))
        baseline, candidate = originals, lean
        baseline_arm, candidate_arm = 'A', 'B'
        expected_model = 'fixture'
        if small_scope:
            tail_plan, baseline, candidate = tail_policies()
            experiment.update(channels=['desktop'], histories=['old_advice'])
            self.assertEqual((tail_plan['channel'], tail_plan['history'], tail_plan['examples']),
                             ('desktop', 'old_advice', 'current'))
            baseline_arm, candidate_arm = 'B0', 'B1'
            expected_model = tail_plan['model']
            if natural_path:
                baseline_settings = desktop_baseline_settings()
                baseline, candidate = originals, lean if desktop_rules_only else originals
                baseline_arm, candidate_arm = ('A', 'B') if desktop_rules_only else ('A-production-natural', 'not-used')
                experiment['configuration'].update(baseline_settings['overrides'])
            if examples_only:
                example_plan, baseline, example_sets = example_policies()
                self.assertEqual((example_plan['channel'], example_plan['history'], example_plan['model']),
                                 ('desktop', 'old_advice', expected_model))
                candidate = copy.deepcopy(baseline)
                baseline_arm, candidate_arm = 'E0', 'E1'
            if history_only:
                history_plan, baseline = history_policies()
                self.assertEqual((history_plan['channel'], history_plan['model']), ('desktop', expected_model))
                candidate = copy.deepcopy(baseline)
                baseline_arm, candidate_arm = 'H0', 'H1'
        card_source = experiment['personaCardSource']
        cards = json.loads((FIXTURE.parent / card_source['file']).read_text(encoding='utf-8'))
        source_card = next(card['card'] for card in cards['personas'] if card['id'] == card_source['id'])
        persona = {**copy.deepcopy(fixture['persona']), 'id': A,
                   'card': {name: copy.deepcopy(source_card[name]) for name in card_source['fields']}}
        personas._cache['items'][0] = copy.deepcopy(persona)
        for scope in ('private:12345', 'group:77777'):
            personas.bind(scope, A, drop_history=False)
        frozen_personas = copy.deepcopy(personas._cache)
        frozen_runtime = copy.deepcopy(runtime._cache)
        frozen_runtime.update(relation_default_mode=fixture['mode'], relation_inject=True)
        scenes = [scene for scene in fixture['cases'] if scene['id'] in experiment['sceneIds']]
        scenes += experiment['extraCases']
        if small_scope:
            scenes = tail_plan['cases']
            self.assertEqual([scene['id'] for scene in scenes], ['venting', 'opinion', 'resolved', 'explicit_help'])
            self.assertTrue(all(not scene.get('prefix') for scene in scenes))
            self.assertTrue(all(scene['text'] not in [old['text'] for old in fixture['cases']]
                                for scene in scenes))
        else:
            self.assertEqual({scene['id'] for scene in scenes},
                             {'sharing', 'venting', 'resolved', 'work', 'opinion', 'goodbye'})
        self.rules_only_review, self.rules_only_pairs, self.rules_only_conditions = [], [], []
        self.baseline_preparations = []
        self.rules_only_shared = dict(persona=persona, personaCardSource=card_source,
            continuousExamples=prompt._SOCIAL_EXAMPLES, examplesVariant='current',
            configuration=experiment['configuration'], fixedTime=fixture['fixedTime'],
            relationship=experiment['relationship'], memoryFacts=experiment['memoryFacts'],
            anchorEvery=experiment['anchorEvery'], mode=fixture['mode'],
            runtimeSettings=frozen_runtime,
            fixtureOverrides=dict(SYSTEM_PROMPT='合成总纲', PROVIDER='deepseek', MODEL=expected_model,
                BASE_URL='https://fixture.invalid', BOT_ADMINS=['12345'], realCredentialLoaded=False,
                images=False, personaName=persona['name'], automaticLifeContext=False, groupMood=None),
            hostLocalTimeAtFixedEpoch=datetime.fromtimestamp(fixture['fixedTime']).astimezone().isoformat(),
            limitations=['Synthetic persona and empty memory facts; not active user data.',
                         'Text-only, natural-memory JSON protocol disabled.',
                         'One-turn fixed prefixes; no generated continuous dialogue or quality score.'])
        if natural_path:
            self.rules_only_shared.update(userExport=baseline_settings, baselineOnly=desktop_baseline_only,
                isSingleFactorComparison=desktop_rules_only,
                productionRules=originals,
                limitations=['Synthetic persona/history/time/relationship; not a private runtime request.',
                             'Production A plus enabled natural-memory JSON; user-exported configuration values.',
                             'All HTTP is fake; URL/auth replaced by fixture.invalid/fixture-only.',
                             'No model response, quality judgment or executable plan.'])
        if examples_only:
            self.rules_only_shared.update(continuousExampleVariants=example_sets,
                fixedPolicy=baseline, examplesVariant='E0-current-vs-E1-choice-body')
        if history_only:
            self.rules_only_shared.update(fixedPolicy=baseline, targetEndpoint=history_plan['targetEndpoint'],
                                          historyTreatment='Only one historical assistant content varies')
        routes = []
        entry_route = ContextVar('controlled_handler_entry', default=None)
        handler_calls = {'_send_chat': 0, '_handle_chat_turn': 0}

        def observe_handler(original, name):
            async def observed(*args, **kwargs):
                handler_calls[name] += 1
                channel = ('desktop' if name == '_send_chat' else
                           'qq_group' if args[0].is_group else 'qq_private')
                token = entry_route.set(dict(handler=name, channel=channel))
                try:
                    return await original(*args, **kwargs)
                finally:
                    entry_route.reset(token)
            return observed

        async def capture(url, **kwargs):
            self.assertEqual(url, 'https://fixture.invalid/chat/completions')
            frames, frame = [], sys._getframe()
            transport = None
            while frame:
                name = Path(frame.f_code.co_filename)
                if name.name in {'desktop_app.py', 'deepseek_chat.py', 'chat_service.py', 'llm.py'}:
                    frames.append(dict(file=name.name, function=frame.f_code.co_name))
                if natural_path and name.name == 'llm.py' and frame.f_code.co_name == '_post':
                    options = frame.f_locals['kw']
                    transport = dict(retry_limit=options.get('retry_limit'),
                                     naturalMemoryPolicyPresent=options.get('natural_memory_policy') is not None)
                frame = frame.f_back
            routes.append(dict(endpoint=url, frames=frames, entry=copy.deepcopy(entry_route.get())))
            if natural_path:
                self.assertIsNotNone(transport, 'actual llm._post transport frame required')
                routes[-1]['transport'] = transport
            self.captured.append(copy.deepcopy(kwargs['json']))
            raise self.Captured()

        original_context = channel_fixture.ChannelWireTests.context

        def fixed_context(test_case, group=False, to_me=True):
            ctx = original_context(test_case, group, to_me)
            ctx.event.time = fixture['fixedTime']
            if group:
                self.assertTrue(ctx.event.to_me)
                self.assertTrue(any(segment.type == 'at' and str(segment.data.get('qq')) == '99999'
                                    for segment in ctx.event.message))
            return ctx

        clock_text = datetime.fromtimestamp(fixture['fixedTime'], timezone.utc).isoformat() + '（固定合成时钟）'
        number = 6000
        with ExitStack() as fixed:
            if natural_path:
                original_prepare = self.app.desktop_memory_natural.prepare
                def observe_prepare(request, snapshot, **kwargs):
                    result = original_prepare(request, snapshot, **kwargs)
                    self.baseline_preparations.append(dict(
                        before=dict(system=request.system, text=request.text, history=copy.deepcopy(list(request.history))),
                        after=dict(system=result.system, text=result.text, history=copy.deepcopy(list(result.history))),
                        jsonObject=result.text_turn_limits.json_object,
                        maxOutputTokens=result.text_turn_limits.max_output_tokens,
                        naturalMemoryPolicyPresent=result.text_turn_limits.natural_memory is not None))
                    return result
                fixed.enter_context(patch.object(self.app.desktop_memory_natural, 'prepare', side_effect=observe_prepare))
            for manager in (
                patch.multiple(config, **experiment['configuration'], BOT_ADMINS={'12345'}),
                patch.object(config, 'MODEL', expected_model),
                patch('time.time', return_value=fixture['fixedTime']),
                patch.object(self.http.post, 'side_effect', capture),
                patch.object(self.app, '_send_chat', observe_handler(self.app._send_chat, '_send_chat')),
                patch.object(self.qq, '_handle_chat_turn', observe_handler(self.qq._handle_chat_turn, '_handle_chat_turn')),
                patch.object(self.app.clock, 'context', return_value=clock_text),
                patch.object(relation, '_sync_life'),
                patch.object(relation, 'group_mood', return_value=None),
                patch.object(self.qq.prompt_context.life, 'compact_context', return_value=''),
                patch.object(self.qq.prompt_context.life, 'context', return_value=''),
                patch.object(self.qq.FEATURE, 'setting', side_effect=lambda name:
                             experiment['anchorEvery'] if name == 'PERSONA_ANCHOR_EVERY' else 0),
                patch.object(channel_fixture.ChannelWireTests, 'context', fixed_context),
            ):
                fixed.enter_context(manager)
            for channel in experiment['channels']:
                scope = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                         'group:77777' if channel == 'qq_group' else 'private:12345')
                for history_name in experiment['histories']:
                    for scene_index, scene in enumerate(scenes):
                        prefix = fixture['histories'][history_name] + scene.get('prefix', [])
                        rows = [dict(row, ts=fixture['fixedTime'] - 60 + index, kind='text',
                                     meta={'persona_id': A}) for index, row in enumerate(prefix)]
                        pair_id = f"{channel}/{history_name}/{scene['id']}"
                        condition = dict(id=pair_id, channel=channel, history=history_name,
                            case=scene['id'], rawUser=scene['text'], historyPrefix=rows,
                            fixedTime=fixture['fixedTime'], mode=fixture['mode'], personaSHA256=digest(persona),
                            relationship=experiment['relationship'], memoryFacts=experiment['memoryFacts'],
                            samplingConfig=experiment['configuration'], examples=(['E0', 'E1'] if examples_only else 'current'),
                            groupExplicitAt=channel == 'qq_group')
                        if natural_path:
                            condition['historyPrefixPlain'] = copy.deepcopy(prefix)
                        if history_only:
                            variants = {arm: copy.deepcopy(rows) for arm in ('H0', 'H1')}
                            for arm in variants:
                                variants[arm][1]['content'] = history_plan[arm]
                            self.assertTrue(audit_history_metadata(variants['H0'], variants['H1']))
                            condition['historyVariantsWithMetadata'] = variants
                        self.rules_only_conditions.append(condition)
                        arms, state_hashes = {}, []
                        choices = [(baseline_arm, baseline if small_scope else {}), (candidate_arm, candidate)]
                        if desktop_baseline_only:
                            choices = [(baseline_arm, {})]
                        if small_scope and scene_index % 2:
                            choices.reverse()
                        for arm, replacements in choices:
                            personas._cache = copy.deepcopy(frozen_personas)
                            runtime._cache = copy.deepcopy(frozen_runtime)
                            record = dict(conv=scope, persona=A if channel == 'desktop' else persona['name'],
                                          user='local-user' if channel == 'desktop' else '12345',
                                          **experiment['relationship'], history=[])
                            relation._cache = dict(records=[record], modes={}, group_moods={})
                            relation._record_index_source = None
                            relation._record_index = {}
                            relation._record_index_size = -1
                            memory._cache = {'facts': copy.deepcopy(experiment['memoryFacts'])}
                            memory._RECALL_STATE = {}
                            history_rows = copy.deepcopy(condition['historyVariantsWithMetadata'][arm] if history_only else rows)
                            chatlog._cache = {scope: {'messages': copy.deepcopy(history_rows)}}
                            state = copy.deepcopy(dict(personas=personas._cache, relation=relation._cache,
                                                       memory=memory._cache, runtime=runtime._cache))
                            if not state_hashes:
                                condition['initialState'] = state
                            else:
                                self.assertEqual(condition['initialState'], state)
                            state_hashes.append(digest(state))
                            number += 1
                            treatment = {**replacements, '_SOCIAL_EXAMPLES': example_sets[arm]} if examples_only else replacements
                            with (patch.multiple(prompt, **treatment) if treatment else ExitStack()):
                                wire = await self.wire(channel, scene['text'], image=False, mode=fixture['mode'],
                                                       number=6001 + scene_index if desktop_rules_only else number,
                                                       persona_name=persona['name'])
                            if natural_path:
                                audit = audit_desktop_baseline(wire, scene['text'], prefix,
                                                              experiment['configuration'], routes[-1]['transport'],
                                                              expected_rules=candidate if arm == candidate_arm else baseline)
                                self.assertEqual(self.baseline_preparations[-1]['before']['text'], scene['text'])
                                self.assertEqual(self.baseline_preparations[-1]['before']['history'], prefix)
                            else:
                                self.assertEqual(wire['messages'][-1]['content'], scene['text'])
                            self.assertEqual(wire['model'], expected_model)
                            if small_scope and not natural_path:
                                expected_history = ([dict(role=r['role'], content=r['content']) for r in history_rows]
                                                    if history_only else fixture['histories']['old_advice'])
                                self.assertEqual(wire['messages'][1:-1], expected_history)
                                self.assertNotIn('thinking', wire)
                                self.assertNotIn('reasoning_effort', wire)
                            self.assertEqual(chatlog._cache[scope]['messages'][:len(rows)], history_rows)
                            self.assertEqual(personas._cache, frozen_personas)
                            functions = {row['function'] for row in routes[-1]['frames']}
                            self.assertTrue({'generate', 'chat_with_history', '_post'} <= functions, routes[-1])
                            self.assertEqual(routes[-1]['entry'], dict(channel=channel,
                                handler='_send_chat' if channel == 'desktop' else '_handle_chat_turn'))
                            rendered = (desktop_recall.clip(desktop_recall.identity_text(desktop_relation.capture(scope)),
                                        desktop_recall.BUDGETS['identity'])
                                        if channel == 'desktop' else personas.render(persona))
                            self.assertIn(rendered, wire['messages'][0]['content'])
                            self.assertIn(relation.tone_of(42), wire['messages'][0]['content'])
                            hint = personas.example_reminder(scope, scene['text'], persona_snapshot=persona)
                            if hint:
                                self.assertIn(hint, wire['messages'][0]['content'])
                            blocks = {name: (candidate[name] if arm == candidate_arm else baseline[name]) for name in RULE_NAMES}
                            blocks.update({name: getattr(prompt, name) for name in
                                           (*PROTECTION_NAMES, '_SOCIAL_EXAMPLES', '_GROUP_STYLE_GUIDE', '_MARKER_PROTOCOL')})
                            if examples_only:
                                blocks['_SOCIAL_EXAMPLES'] = example_sets[arm]
                                self.assertEqual(wire['messages'][0]['content'].count(example_sets[arm]), 1)
                            blocks['periodicPersonaAnchor'] = personas.anchor_text(scope)
                            layout = request_layout(wire, blocks, rendered, hint)
                            if natural_path:
                                layout.update(finalUserUnmodified=False, currentRequestFieldUnmodified=True,
                                    finalUserIsProtocolJson=True, purposeAtSystemTail=False,
                                    finalSystemBlock='本轮格式收束')
                            layout['personaTreatment'] = ('identity without full examples; relevant examples appended separately'
                                if channel == 'desktop' else 'full persona examples in identity; relevant reminder may repeat selected examples')
                            layout['personaSampleOccurrences'] = [dict(text=sample['her'],
                                offsets=positions(wire['messages'][0]['content'], sample['her']))
                                for sample in persona['card']['examples']]
                            arms[arm] = wire
                            self.rules_only_review.append(dict(id=pair_id + '/' + arm, pair=pair_id,
                                arm=arm, policy=('lean-tail' if arm == 'B1' else 'lean' if arm in ('B', 'B0', 'E0', 'E1', 'H0', 'H1') else 'current'),
                                examples=(example_plan['arms'][arm] if examples_only else 'current'),
                                channel=channel, request=wire, requestSHA256=digest(wire),
                                inputSHA256=digest(wire['messages'][1:]), conditionSHA256=digest(condition),
                                initialStateSHA256=state_hashes[-1], route=routes[-1], layout=layout))
                            if history_only:
                                self.rules_only_review[-1]['historyTreatment'] = arm
                            if natural_path:
                                self.rules_only_review[-1].update(baselineAudit=audit,
                                    preparation=copy.deepcopy(self.baseline_preparations[-1]),
                                    rawInputSHA256=digest(dict(history=prefix, text=scene['text'])))
                        if desktop_baseline_only:
                            self.assertEqual(len(state_hashes), 1)
                            continue
                        self.assertEqual(state_hashes[0], state_hashes[1])
                        if history_only:
                            comparison = audit_history_pair(arms['H0'], arms['H1'])
                            comparison['sourceMetadataUnchanged'] = audit_history_metadata(
                                condition['historyVariantsWithMetadata']['H0'], condition['historyVariantsWithMetadata']['H1'])
                            previous = json.loads((FIXTURE.parents[2] / history_plan['baselineFrozenDirectory'] /
                                                   'requests.synthetic.json').read_text(encoding='utf-8'))
                            previous_b0 = next(row for row in previous if row['id'] == pair_id + '/B0')
                            self.assertEqual(arms['H0'], previous_b0['request'])
                            comparison['H0MatchesPriorB0RequestSHA256'] = previous_b0['requestSHA256']
                        elif examples_only:
                            comparison = audit_example_pair(arms['E0'], arms['E1'])
                            previous = json.loads((FIXTURE.parents[2] / example_plan['baselineFrozenDirectory'] /
                                                   'requests.synthetic.json').read_text(encoding='utf-8'))
                            previous_b0 = next(row for row in previous if row['id'] == pair_id + '/B0')
                            self.assertEqual(arms['E0'], previous_b0['request'])
                            comparison['E0MatchesPriorB0RequestSHA256'] = previous_b0['requestSHA256']
                        else:
                            comparison = (audit_tail_pair(arms['B0'], arms['B1']) if tail_only else
                                          audit_rule_pair(arms['A'], arms['B'], channel, originals, lean,
                                                          natural_protocol=desktop_rules_only))
                            if desktop_rules_only:
                                previous = json.loads((DESKTOP_BASELINE / 'requests.synthetic.json').read_text(encoding='utf-8'))
                                previous_a = next(row for row in previous if row['pair'] == pair_id)
                                self.assertEqual(arms['A'], previous_a['request'])
                                comparison['AMatchesFrozenDesktopBaselineSHA256'] = previous_a['requestSHA256']
                                preparation_a, preparation_b = [next(r['preparation']['before']
                                    for r in self.rules_only_review if r['pair'] == pair_id and r['arm'] == label)
                                    for label in ('A', 'B')]
                                expected_before = copy.deepcopy(preparation_a)
                                for name in RULE_NAMES:
                                    expected_before['system'] = expected_before['system'].replace(originals[name], lean[name], 1)
                                self.assertEqual(expected_before, preparation_b)
                                comparison['preNaturalOnlyDeclaredRulesChange'] = True
                        self.rules_only_pairs.append(dict(id=pair_id, **comparison,
                            aRequestSHA256=digest(arms[baseline_arm]), bRequestSHA256=digest(arms[candidate_arm]),
                            armLabels=[baseline_arm, candidate_arm],
                            conditionSHA256=digest(condition), initialStateSHA256=state_hashes[0]))
        expected_requests = 4 if desktop_baseline_only else 8 if small_scope else 72
        self.assertEqual(len(self.rules_only_review), expected_requests)
        self.assertEqual(len(self.rules_only_pairs), 0 if desktop_baseline_only else 4 if small_scope else 36)
        self.assertEqual(self.http.post.await_count, expected_requests)
        self.assertEqual(handler_calls, {'_send_chat': expected_requests, '_handle_chat_turn': 0} if small_scope else
                         {'_send_chat': 24, '_handle_chat_turn': 48})
        if natural_path:
            self.assertEqual(len(self.baseline_preparations), expected_requests)
        self.bot.call_api.assert_not_awaited()
        for name, block in originals.items():
            self.assertEqual(getattr(prompt, name), block)
        self.assertEqual(prompt._SOCIAL_EXAMPLES, original_examples)

    def test_rule_pair_audit_rejects_nontarget_drift_duplicates_and_removed_guards(self):
        fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
        originals = {name: getattr(prompt, name) for name in RULE_NAMES}
        lean = fixture['policies']['lean']
        for channel in ('desktop', 'qq_private', 'qq_group'):
            names = [name for name in RULE_NAMES if name != '_PRIVATE_CHAT_GATE' or channel != 'qq_group']
            system = ''.join(originals[name] for name in names if name != '_RESPONSE_PURPOSE')
            if channel == 'qq_group':
                system += prompt._GROUP_STYLE_GUIDE
            if channel != 'desktop':
                system += prompt._MARKER_PROTOCOL
            system += prompt._SOCIAL_EXAMPLES + ''.join(getattr(prompt, name) for name in PROTECTION_NAMES if name != '_STYLE_GATE')
            system += originals['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE
            a = dict(model='fixture', temperature=0.7, messages=[dict(role='system', content=system),
                     dict(role='assistant', content='固定旧建议'), dict(role='user', content='固定当前原话')])
            b = copy.deepcopy(a)
            for name in names:
                b['messages'][0]['content'] = b['messages'][0]['content'].replace(originals[name], lean[name])
            self.assertTrue(audit_rule_pair(a, b, channel, originals, lean)['onlyDeclaredRuleChanges'])
            mutations = [lambda w: w.update(model='changed'), lambda w: w.update(temperature=1.1),
                lambda w: w.update(max_tokens=99),
                lambda w: w.update(response_format={'type': 'json_object'}),
                lambda w: w['messages'][1].update(content='changed history'),
                lambda w: w['messages'][-1].update(content='changed user'),
                lambda w: w['messages'][0].update(content=w['messages'][0]['content'] + lean['_RESPONSE_PURPOSE']),
                lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._PRACTICAL_SAFETY, '')),
                lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._SOCIAL_EXAMPLES, fixture['exampleSets']['choice']))]
            for mutate in mutations:
                changed = copy.deepcopy(b)
                mutate(changed)
                with self.assertRaises(AssertionError):
                    audit_rule_pair(a, changed, channel, originals, lean)

    def test_b0_b1_tail_audit_rejects_every_other_change(self):
        plan, baseline, candidate = tail_policies()
        system = baseline['_SOCIAL_CONTRACT'] + baseline['_PRIVATE_CHAT_GATE'] + prompt._SOCIAL_EXAMPLES
        system += ''.join(getattr(prompt, name) for name in PROTECTION_NAMES if name != '_STYLE_GATE')
        system += baseline['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE
        b0 = dict(model='deepseek-flash', temperature=0.7, top_p=0.9, frequency_penalty=0.2,
                  presence_penalty=0.1, max_tokens=1536, stream=False,
                  messages=[dict(role='system', content=system),
                            dict(role='user', content='固定合成旧话题'),
                            dict(role='assistant', content='固定旧建议'),
                            dict(role='user', content=plan['cases'][0]['text'])])
        b1 = copy.deepcopy(b0)
        b1['messages'][0]['content'] = system.replace(plan['originalTail'], plan['replacementTail'], 1)
        self.assertTrue(audit_tail_pair(b0, b1)['onlyLastSentenceChanges'])
        mutations = [
            lambda w: w.update(model='changed'), lambda w: w.update(temperature=1.0),
            lambda w: w.update(max_tokens=4096), lambda w: w.update(thinking={'type': 'disabled'}),
            lambda w: w.update(response_format={'type': 'json_object'}),
            lambda w: w['messages'][1].update(content='different history'),
            lambda w: w['messages'][-1].update(content='different user'),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'] + plan['replacementTail']),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._SOCIAL_EXAMPLES, '')),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._PRACTICAL_SAFETY, '')),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(candidate['_SOCIAL_CONTRACT'], '')),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace('缺关键条件才问', '一律不许提问')),
        ]
        for mutate in mutations:
            changed = copy.deepcopy(b1)
            mutate(changed)
            with self.assertRaises(AssertionError):
                audit_tail_pair(b0, changed)

    def test_example_pair_audit_rejects_other_changes_and_removed_guards(self):
        _plan, rules, variants = example_policies()
        system = rules['_SOCIAL_CONTRACT'] + rules['_PRIVATE_CHAT_GATE'] + variants['E0']
        system += ''.join(getattr(prompt, name) for name in PROTECTION_NAMES if name != '_STYLE_GATE')
        system += rules['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE
        e0 = dict(model='deepseek-flash', temperature=0.7, top_p=0.9, max_tokens=1536, stream=False,
                  messages=[dict(role='system', content=system), dict(role='user', content='固定旧话题'),
                            dict(role='assistant', content='固定旧建议'), dict(role='user', content='固定当前原话')])
        e1 = copy.deepcopy(e0)
        e1['messages'][0]['content'] = system.replace(variants['E0'], variants['E1'], 1)
        self.assertTrue(audit_example_pair(e0, e1)['onlyExampleBodyChanges'])
        mutations = [lambda w: w.update(model='other'), lambda w: w.update(temperature=1.0),
            lambda w: w.update(top_p=1.0), lambda w: w.update(max_tokens=4096),
            lambda w: w.update(thinking={'type': 'disabled'}),
            lambda w: w['messages'][1].update(content='different history'),
            lambda w: w['messages'][-1].update(content='different user'),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(
                rules['_RESPONSE_PURPOSE'], tail_policies()[2]['_RESPONSE_PURPOSE'])),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace(prompt._PRACTICAL_SAFETY, '')),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'] + variants['E1']),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'].replace('这些不是当前用户的经历', '这些是当前经历')),
            lambda w: w['messages'][0].update(content=w['messages'][0]['content'] + '\n额外人设改写'),
        ]
        for mutate in mutations:
            changed = copy.deepcopy(e1)
            mutate(changed)
            with self.assertRaises(AssertionError):
                audit_example_pair(e0, changed)

    def test_example_variants_reuse_existing_body_and_preserve_source_declaration(self):
        plan, rules, variants = example_policies()
        fixture = json.loads(FIXTURE.read_text(encoding='utf-8'))
        choice = fixture['exampleSets']['choice']
        common = variants['E0'][:variants['E0'].index('\n', 1) + 1]
        self.assertEqual(variants['E0'], prompt._SOCIAL_EXAMPLES)
        self.assertEqual(variants['E1'], common + choice[choice.index('\n', 1) + 1:])
        self.assertEqual(rules, tail_policies()[1])
        self.assertEqual((variants['E0'].count('对方：'), variants['E1'].count('对方：')), (9, 8))
        self.assertEqual((variants['E0'].count('示例角色：'), variants['E1'].count('示例角色：')), (9, 8))
        self.assertIn('不为角色增加身份、喜好或工具能力', common)
        self.assertFalse(plan['liveAuthorized'])
        self.assertNotIn('本鲸', variants['E1'])

    def test_history_pair_audit_rejects_every_other_content_role_and_parameter_change(self):
        plan, rules = history_policies()
        system = rules['_SOCIAL_CONTRACT'] + rules['_PRIVATE_CHAT_GATE'] + prompt._SOCIAL_EXAMPLES
        system += ''.join(getattr(prompt, n) for n in PROTECTION_NAMES if n != '_STYLE_GATE')
        system += rules['_RESPONSE_PURPOSE'] + prompt._STYLE_GATE
        h0 = dict(model=plan['model'], max_tokens=1536, temperature=0.7, stream=False,
                  messages=[dict(role='system', content=system), dict(role='user', content=plan['oldUser']),
                            dict(role='assistant', content=plan['H0']), dict(role='user', content='固定当前原话')])
        h1 = copy.deepcopy(h0)
        h1['messages'][2]['content'] = plan['H1']
        self.assertTrue(audit_history_pair(h0, h1)['onlyHistoricalAssistantContentChanges'])
        mutations = [lambda w:w.update(model='other'), lambda w:w.update(temperature=1.0),
            lambda w:w.update(max_tokens=4096), lambda w:w.update(thinking={'type':'disabled'}),
            lambda w:w['messages'][1].update(content='different old user'),
            lambda w:w['messages'][2].update(role='user'), lambda w:w['messages'][2].update(content='different replacement'),
            lambda w:w['messages'][-1].update(content='different current user'),
            lambda w:w['messages'][0].update(content=system + '\nchanged time/source metadata'),
            lambda w:w['messages'][0].update(content=system.replace(prompt._SOCIAL_EXAMPLES, example_policies()[2]['E1'])),
            lambda w:w['messages'][0].update(content=system.replace(rules['_RESPONSE_PURPOSE'],tail_policies()[2]['_RESPONSE_PURPOSE'])),
            lambda w:w['messages'].insert(2,dict(role='assistant',content=plan['H1']))]
        for mutate in mutations:
            changed = copy.deepcopy(h1)
            mutate(changed)
            with self.assertRaises(AssertionError):
                audit_history_pair(h0, changed)

    def test_history_metadata_only_content_slot_changes(self):
        plan, _rules = history_policies()
        h0 = [dict(role='user',content=plan['oldUser'],ts=1,kind='text',meta={'persona_id':'synthetic'}),
              dict(role='assistant',content=plan['H0'],ts=2,kind='text',meta={'persona_id':'synthetic'})]
        h1 = copy.deepcopy(h0)
        h1[1]['content'] = plan['H1']
        self.assertTrue(audit_history_metadata(h0,h1))
        for index, field, value in [(0,'ts',3),(1,'ts',3),(1,'kind','image'),(1,'meta',{'persona_id':'other'})]:
            changed = copy.deepcopy(h1)
            changed[index][field] = value
            with self.assertRaises(AssertionError):
                audit_history_metadata(h0,changed)

    def test_history_review_templates_hide_labels_and_keep_mapping_separate(self):
        cases = json.loads(TAIL_FIXTURE.read_text(encoding='utf-8'))['cases']
        samples = [dict(id='desktop/old_advice/'+s['id']+'/'+a,requestSHA256='fixture-'+s['id']+'-'+a)
                   for s in cases for a in ('H0','H1')]
        artifacts = history_review_artifacts(samples)
        visible = json.dumps({k:v for k,v in artifacts.items() if k.startswith('review/')},ensure_ascii=False)
        self.assertNotIn('H0',visible)
        self.assertNotIn('H1',visible)
        self.assertNotIn('requestSHA256',visible)
        items, key = artifacts['review/items.template.json'], artifacts['mapping/review-key.json']
        self.assertEqual(len({r['id'] for r in items}),24)
        self.assertEqual({r['id'] for r in items},{r['id'] for r in key})
        self.assertTrue(all(r['response'] is None and r['status']=='not_run' for r in items))
        self.assertTrue(all(r['assessment']['alternativeInterpretations'] is None for r in items))
        self.assertEqual([r['arm'] for r in key].count('H0'),12)
        design = artifacts['mapping/repeat-design.draft.json']
        self.assertFalse(design['approved'])
        self.assertFalse(design['liveAuthorized'])
        self.assertTrue(design['notExecutablePlan'])
        self.assertEqual(design['plannedRequests'],24)
        for repeat in range(1,4):
            self.assertEqual(len([r for r in key if r['replicate']==repeat]),8)
