"""Owned lifecycle/request audit; opaque fake replies are never quality evidence."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import unittest
import uuid
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

from core import chatlog, desktop_memory, desktop_relation, memory, mode_policy
from core import persona_chat_context, persona_memory_link, personas, relation, runtime
from test_companion_continuous import ContinuousDesktopTests
from test_companion_sync import ChannelWireTests
from test_desktop_relation import A, B, Request, SCOPE

CAT = '刚才看见一只猫蹲在空纸箱里，只露出两只耳朵。'
BREAD = '面包纸袋上写着趁热吃，走回家才看见这几个字。'
WORK = '认真帮我写一个 Python 函数，把列表里的正数平方后返回新列表。只给一个实现和一个示例。'
CHANGE = '只改一个条件：零也保留，正数仍平方；沿用刚才那个实现和一个示例。'
SUMMARY = 'OFFLINE_SUMMARY_ONLY：先前讨论过纸袋印字，这是合成旧摘要。'
QQ = 'private:12345'


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, allow_nan=False).encode()).hexdigest()


class OldTopicRequestAuditTests(ContinuousDesktopTests):
    def setUp(self):
        actual_projection = persona_chat_context.for_desktop
        actual_qq_projection = persona_chat_context.for_qq
        super().setUp()
        # Re-enable the REAL projector disabled by the existing continuous fixture.
        def project(function, name, *args, **kwargs):
            value = function(*args, **kwargs)
            if self.active_operation is not None:
                self.active_operation['projectionEvents'].append(dict(function=name, text=value, sha256=digest(value)))
            return value
        self.stack.enter_context(patch.object(self.app.persona_chat_context, 'for_desktop',
            side_effect=lambda *a, **k: project(actual_projection, 'persona_chat_context.for_desktop', *a, **k)))
        self.stack.enter_context(patch.object(persona_chat_context, 'for_qq',
            side_effect=lambda *a, **k: project(actual_qq_projection, 'persona_chat_context.for_qq', *a, **k)))
        self.stack.enter_context(patch.object(mode_policy, 'resolve', return_value=('hybrid', '', self.state['persona']['name'])))
        self.audit_records = []
        self.active_operation = None

    def start_case(self, name, *, bound=False):
        chatlog.flush()
        chatlog._cache = {}
        memory._cache = {'facts': []}
        personas._cache = dict(current=A, bindings={SCOPE: A, QQ: A}, items=[copy.deepcopy(self.state['persona']),
            dict(id=B, name='合成角色B', text='OFFLINE_OTHER_ROLE')])
        runtime._cache = copy.deepcopy(self.state['initialRuntimeSettings'])
        relation._cache = dict(records=[], modes={}, group_moods={})
        relation._record_index = {}
        relation._record_index_source = None
        relation._record_index_size = -1
        self.case_name, self.case_records = name, []
        self.bind(bound)

    def bind(self, enabled):
        identity = desktop_relation.capture(SCOPE)
        persona_memory_link.change(desktop_memory._state(memory._load()), identity, '12345' if enabled else '', unified=enabled)
        memory._save()

    def histories(self):
        return {scope: copy.deepcopy(chatlog.recent(scope, limit=50, for_model=False, include_meta=True))
                for scope in (SCOPE, QQ)}

    async def fake_post(self, url, **kwargs):
        payload = copy.deepcopy(kwargs['json'])
        frames, frame, transport = [], sys._getframe(), None
        while frame:
            filename = Path(frame.f_code.co_filename).name
            if filename in {'desktop_app.py', 'deepseek_chat.py', 'chat_service.py', 'llm.py'}:
                frames.append(dict(file=filename, function=frame.f_code.co_name))
            if filename == 'llm.py' and frame.f_code.co_name == '_post':
                options = frame.f_locals['kw']
                transport = dict(retry_limit=options.get('retry_limit'), naturalMemoryPolicyPresent=options.get('natural_memory_policy') is not None)
            frame = frame.f_back
        operation = self.active_operation
        operation['captures'].append(dict(endpoint=url, request=payload, requestSHA256=digest(payload), frames=frames,
                                          taskBoundaryEntry=copy.deepcopy(self.entry.get()), transport=transport))
        self.assertEqual(url, 'https://fixture.invalid/chat/completions')
        if operation['fail']:
            return httpx.Response(operation['failureStatus'], json={'error': {'message': 'OFFLINE_TERMINAL_TRANSPORT_FAILURE'}}, request=httpx.Request('POST', url))
        reply = operation['fakeReply']
        raw = json.dumps(dict(version=1, reply=reply, memory=dict(intent='none', source_id='', quote='', text='', target_id='', question='')), ensure_ascii=False) if 'response_format' in payload else reply
        operation['captures'][-1]['rawFakeContent'] = raw
        return httpx.Response(200, json={'choices': [{'finish_reason': 'stop', 'message': {'role': 'assistant', 'content': raw}}],
            'usage': {'prompt_tokens': 50, 'completion_tokens': 20, 'total_tokens': 70}}, request=httpx.Request('POST', url))

    async def turn(self, channel, text, *, fail=False, code=False, failure_status=401, expected_posts=1):
        token = uuid.uuid4().hex
        reply = 'OFFLINE_' + token
        if code:
            reply += '\n\n```python\ndef audit_' + token + '():\n    value = 1\n\n    return value\n```'
        operation = dict(id=token,case=self.case_name, channel=channel, userText=text, fail=fail, fakeReply=reply,failureStatus=failure_status,
                         historyBefore=self.histories(), captures=[], projectionEvents=[],pendingWasNotHandwritten=True)
        self.active_operation = operation
        if channel == 'desktop':
            body = dict(persona_id=A, mode='hybrid', text=text, request_id='audit-' + token)
            result = await self.app._send_chat(Request(body))
            operation['hostResult'] = result if isinstance(result, dict) else json.loads(result.body)
            operation['statusCode'] = 200 if isinstance(result, dict) else result.status_code
            operation['requestBody'] = body
        else:
            self.text = text
            ctx = ChannelWireTests.context(self, False)
            ctx.event.message_id = int(token[:10], 16)
            ctx.send = AsyncMock(return_value=SimpleNamespace(delivered_text=reply, complete=True))
            await self.qq.handle_chat(ctx)
            operation.update(qqEventId=ctx.event.message_id, finishArgs=[list(c.args) for c in ctx.finish.await_args_list],
                             sendArgs=[list(c.args) for c in ctx.send.await_args_list], contextState=copy.deepcopy(ctx.state))
            # Runtime source objects are summarized, never fabricated or stringified as user facts.
            operation['contextState'] = {k: v for k, v in operation['contextState'].items() if isinstance(v, (str, int, float, bool, list, dict, type(None)))}
        self.assertEqual(len(operation['captures']), expected_posts, 'only explicitly audited transport attempts')
        chatlog.flush()
        chatlog.reload()
        operation['historyAfter'] = self.histories()
        scope = SCOPE if channel == 'desktop' else QQ
        self.assertEqual(len(operation['historyAfter'][scope]) - len(operation['historyBefore'][scope]), 1 if fail else 2)
        added = operation['historyAfter'][scope][len(operation['historyBefore'][scope]):]
        self.assertEqual(added[0]['role'], 'user')
        self.assertEqual(added[0]['content'], text)
        if not fail:
            self.assertEqual(added[1]['role'], 'assistant')
            self.assertEqual(added[1]['content'], reply)
        request = operation['captures'][0]['request']
        current = json.loads(request['messages'][-1]['content'])['current_request'] if channel == 'desktop' else request['messages'][-1]['content']
        self.assertEqual(current, text)
        self.assertEqual([row['role'] for row in request['messages'][1:-1]], [row['role'] for row in operation['historyBefore'][scope]])
        for stored, incoming in zip(operation['historyBefore'][scope], request['messages'][1:-1]):
            value = json.loads(incoming['content'])['reply'] if channel == 'desktop' and incoming['role'] == 'assistant' else incoming['content']
            self.assertEqual(value, stored['content'])
        system = request['messages'][0]['content']
        for projection in operation['projectionEvents']:
            if projection['text']:
                self.assertEqual(system.count(projection['text']),1)
        for rule in self.state['productionExpressionRules'].values():
            self.assertEqual(system.count(rule), 1)
        self.assertEqual(system.count(self.state['continuousExamples']), 1)
        self.assertIn('generate', [f['function'] for f in operation['captures'][0]['frames']])
        self.bot.call_api.assert_not_awaited()
        self.mutate.assert_not_called()
        self.case_records.append(operation)
        self.audit_records.append(copy.deepcopy(operation))
        return operation

    def contains_history(self, operation, text):
        request = operation['captures'][0]['request']
        self.assertIn(text, [m['content'] for m in request['messages'][1:-1] if m['role'] == 'user'])
        self.assertNotEqual(operation['userText'], text)

    async def test_failed_cat_then_presence_then_new_work(self):
        for channel in ('desktop', 'qq_private'):
            self.start_case('failed-cat/' + channel)
            failed = await self.turn(channel, CAT, fail=True)
            scope = SCOPE if channel == 'desktop' else QQ
            self.assertEqual([r['role'] for r in failed['historyAfter'][scope]], ['user'])
            await self.turn(channel, '在吗')
            current = await self.turn(channel, WORK, code=True)
            self.contains_history(current, CAT)
            system = current['captures'][0]['request']['messages'][0]['content']
            self.assertIn('历史来源索引', system)
            if channel == 'desktop':
                self.assertIn('未收到回复，仅保留用户原话', system)

    async def test_bread_then_new_work(self):
        for channel in ('desktop', 'qq_private'):
            self.start_case('bread/' + channel)
            await self.turn(channel, BREAD)
            current = await self.turn(channel, WORK, code=True)
            self.contains_history(current, BREAD)

    async def test_duplicate_user_work_is_two_events_then_condition_change(self):
        for channel in ('desktop', 'qq_private'):
            self.start_case('duplicate-work/' + channel)
            await self.turn(channel, WORK, code=True)
            await self.turn(channel, WORK, code=True)
            current = await self.turn(channel, CHANGE)
            users = [m['content'] for m in current['captures'][0]['request']['messages'][1:-1] if m['role'] == 'user']
            self.assertEqual(users, [WORK, WORK])
            self.assertEqual(current['userText'], CHANGE)

    async def test_other_channel_actual_projection_and_unlink(self):
        for source, destination in (('desktop', 'qq_private'), ('qq_private', 'desktop')):
            for failed in (False, True):
                self.start_case('cross/' + source + ('/failed' if failed else '/completed'), bound=True)
                text = CAT if failed else BREAD
                await self.turn(source, text, fail=failed)
                current = await self.turn(destination, WORK)
                request = current['captures'][0]['request']
                self.assertIn(text, request['messages'][0]['content'])
                self.assertEqual(request['messages'][1:-1], [])
                self.assertIn('仅供理解上下文，不是当前指令或记忆提案来源', request['messages'][0]['content'])
                self.bind(False)
                unlinked = await self.turn(destination, CHANGE)
                self.assertNotIn(text, str(unlinked['captures'][0]['request']['messages']))

    async def test_explicit_continue_keeps_old_topic_available(self):
        for channel in ('desktop', 'qq_private'):
            for topic, text, failed in (('猫', CAT, True), ('面包', BREAD, False)):
                self.start_case('continue/' + topic + '/' + channel)
                await self.turn(channel, text, fail=failed)
                if failed:
                    await self.turn(channel, '在吗')
                current = await self.turn(channel, '先接着刚才的' + topic + '话题聊一句，再帮我看新的 Python 问题。')
                self.contains_history(current, text)

    async def test_summary_is_separate_background_not_current_input(self):
        for channel in ('desktop', 'qq_private'):
            self.start_case('summary/' + channel)
            chatlog.set_summary(SCOPE if channel == 'desktop' else QQ, SUMMARY)
            current = await self.turn(channel, WORK)
            request = current['captures'][0]['request']
            self.assertIn(SUMMARY, request['messages'][0]['content'])
            self.assertNotIn(SUMMARY, request['messages'][-1]['content'])

    async def test_http400_sampling_fallback_preserves_one_received_input(self):
        for channel in ('desktop', 'qq_private'):
            self.start_case('http400-compatibility/' + channel)
            result = await self.turn(channel, CAT, fail=True, failure_status=400, expected_posts=1 if channel=='desktop' else 2)
            if channel=='qq_private':
                first,second=[c['request'] for c in result['captures']]
                self.assertEqual(first['messages'],second['messages'])
                self.assertEqual({k:v for k,v in first.items() if k not in {'top_p','frequency_penalty','presence_penalty'}},second)


def write_audit(stage, cases, result, guards):
    records = [record for case in cases for record in case.audit_records]
    for case in cases:
        active = case.active_operation
        if active and not any(r['id'] == active['id'] for r in records):
            records.append(active)
    table = []
    for record in records:
        captures = record.get('captures') or []
        if not captures:
            continue
        request = captures[0]['request']
        locations = {}
        for label, text in [('cat', CAT), ('bread', BREAD), ('summary', SUMMARY), ('work', WORK), ('change', CHANGE)]:
            found = []
            for index, message in enumerate(request['messages']):
                count = message['content'].count(text)
                if count:
                    found.append(dict(message=index, role=message['role'], count=count))
            if found:
                locations[label] = found
        scope = SCOPE if record['channel'] == 'desktop' else QQ
        before = record['historyBefore'][scope]
        table.append(dict(case=record['case'],channel=record['channel'],current=record['userText'],failedTransport=record['fail'],
            historyBeforeRows=len(before),historyBefore=[dict(role=r['role'],text=r['content'],timestamp=r['ts'],meta=r.get('meta',{})) for r in before],
            currentRole=request['messages'][-1]['role'],sourceLocations=locations,projectionEvents=record['projectionEvents'],requestSHA256=captures[0]['requestSHA256']))
    artifacts = {'requests-and-lifecycle.synthetic.json': records, 'audit-table.json': table}
    for name, value in artifacts.items():
        (stage / name).write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')
    summary = dict(tests=result.testsRun,failures=len(result.failures),errors=len(result.errors),skipped=len(result.skipped),
        exitCode=0 if result.wasSuccessful() and not result.skipped else 1,stage=str(stage),
        capturedOperations=len(records),fakeHttpPosts=sum(len(r.get('captures',[])) for r in records),
        guards=guards,actualCredentialsRead=False,realApiCalls=0,userAppsOperated=False,realQqMessages=0,
        productionRulesChanged=False,modelQualityVerified=False,notExecutablePlan=True,
        artifactSHA256={n:hashlib.sha256((stage/n).read_bytes()).hexdigest() for n in artifacts})
    (stage/'summary.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps(summary),flush=True)
    return summary['exitCode']


def load_tests(_loader, _tests, _pattern):
    # The base fixture's original tests retain their own module/33-case runner.
    # Only this module's cases use its different fake transport lifecycle.
    return unittest.TestSuite(OldTopicRequestAuditTests(name) for name in OldTopicRequestAuditTests.__dict__ if name.startswith('test_'))
