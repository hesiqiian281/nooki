"""W1-W3 offline lifecycle: actual desktop handlers, fake HTTP only, no live entry."""
import copy
import ast
import hashlib
import json
from pathlib import Path
import sys
import time
import uuid
from contextvars import ContextVar
from unittest.mock import patch

import httpx

from core import chatlog, config, desktop_memory, desktop_memory_natural as natural
from core import desktop_relation, memory, personas, prompt, relation, runtime
from test_companion_media_feedback import MediaWireTests
from test_desktop_relation import A, SCOPE, Request

ROOT = Path(__file__).resolve().parents[1]
MATERIAL = ROOT / '.runtime-cache/companion-continuous-review/r18-new-topics-20261108'
INPUT_HASHES = {
    'runtime-inputs/chains.json': 'b7fa9fbc2c0c13de607ee86499364a7e7d3ec438ac099f2de67c73db61da7bf9',
    'runtime-inputs/initial-state.json': '54de04a32b525de89cef7a555af156a76bebdf4dae614b2ba6f7ef2f744ed755',
}


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode('utf-8')).hexdigest()


def load_prefix():
    """Read exactly the two runtime files; never open review/oracle or old ledgers."""
    inputs = {}
    for name, sha in INPUT_HASHES.items():
        raw = (MATERIAL / name).read_bytes()
        if hashlib.sha256(raw).hexdigest() != sha:
            raise ValueError('continuous_runtime_material_changed')
        inputs[name] = json.loads(raw)
    chain = next(c for c in inputs['runtime-inputs/chains.json']['chains'] if c['id'] == 'work-dedupe')
    prefix = copy.deepcopy(chain['userTurns'][:3])
    assert [t['id'] for t in prefix] == ['W1', 'W2', 'W3']
    assert all(t['assistantReply'] is None for t in prefix)
    state = inputs['runtime-inputs/initial-state.json']
    assert state['policy'] == 'A-production-only' and state['persona']['id'] == A
    return prefix, state


class ContinuousDesktopTests(MediaWireTests):
    def setUp(self):
        super().setUp()
        self.turns, self.state = load_prefix()
        self.wires, self.records, self.preparations = [], [], []
        self.stop = None
        self.variant, self.failure = 'base', None
        self.chain_id = 'offline-' + uuid.uuid4().hex
        self.queued_raw = None
        self.completed = 0
        # Fresh fixture state once per chain, never once per turn.
        personas._cache = dict(current=A, bindings={SCOPE: A}, items=[copy.deepcopy(self.state['persona'])])
        runtime._cache = copy.deepcopy(self.state['initialRuntimeSettings'])
        relation._cache = dict(records=[dict(conv=SCOPE, persona=A, user='local-user',
            **self.state['initialRelationship'], history=[])], modes={}, group_moods={})
        chatlog._cache = {}
        memory._cache = {'facts': []}
        self.original_rules = {n: getattr(prompt, n) for n in self.state['productionExpressionRules']}
        self.assertEqual(self.original_rules, self.state['productionExpressionRules'])
        self.assertEqual(prompt._SOCIAL_EXAMPLES, self.state['continuousExamples'])
        self.original_examples = prompt._SOCIAL_EXAMPLES
        self.state_snapshots = []
        self.entry = ContextVar('continuous_actual_handler_entry', default=None)
        original_send = self.app._send_chat
        original_generate = self.app._generate_watching_client
        async def observe_send(request):
            token = self.entry.set(dict(handler='_send_chat'))
            try:
                return await original_send(request)
            finally:
                self.entry.reset(token)
        async def observe_generate(request, chat_request):
            token = self.entry.set(dict(handler=(self.entry.get() or {}).get('handler'),
                generation='_generate_watching_client', scope=chat_request.conversation_id))
            try:
                return await original_generate(request, chat_request)
            finally:
                self.entry.reset(token)
        self.stack.enter_context(patch.object(self.app, '_send_chat', side_effect=observe_send))
        self.stack.enter_context(patch.object(self.app, '_generate_watching_client', side_effect=observe_generate))
        for manager in (
            patch.multiple(config, **self.state['configurationSnapshot']),
            patch.multiple(config, MODEL='deepseek-flash', CHATLOG_ENABLED=True, MAX_HISTORY=12),
            patch.object(natural, 'pending', natural.PendingProposals()),
            patch.object(self.app.persona_chat_context, 'for_desktop', return_value=''),
            patch.object(relation, '_sync_life'),
            patch.object(self.qq.prompt_context.life, 'compact_context', return_value=''),
            patch.object(self.qq.prompt_context.life, 'context', return_value=''),
            patch.object(self.qq.FEATURE, 'setting', side_effect=lambda name:
                self.state['anchorEvery'] if name == 'PERSONA_ANCHOR_EVERY' else 0),
            patch.object(self.http.post, 'side_effect', self.fake_post),
            patch.object(desktop_memory, 'mutate', side_effect=AssertionError('no memory write allowed')),
        ):
            self.stack.enter_context(manager)
        self.mutate = desktop_memory.mutate
        prepare = natural.prepare
        def observe_prepare(request, snapshot, **kwargs):
            value = prepare(request, snapshot, **kwargs)
            self.preparations.append(dict(
                before=dict(system=request.system, text=request.text, history=copy.deepcopy(list(request.history))),
                after=dict(system=value.system, text=value.text, history=copy.deepcopy(list(value.history))),
                historyRows=copy.deepcopy(list(kwargs.get('history_rows', ()))),
                maxOutputTokens=value.text_turn_limits.max_output_tokens,
                jsonObject=value.text_turn_limits.json_object))
            return value
        self.stack.enter_context(patch.object(natural, 'prepare', side_effect=observe_prepare))

    async def fake_post(self, url, **kwargs):
        payload = copy.deepcopy(kwargs['json'])
        frames, transport, frame = [], None, sys._getframe()
        while frame:
            filename = Path(frame.f_code.co_filename).name
            if filename in {'desktop_app.py', 'chat_service.py', 'llm.py'}:
                frames.append(dict(file=filename, function=frame.f_code.co_name))
            if filename == 'llm.py' and frame.f_code.co_name == '_post':
                options = frame.f_locals['kw']
                transport = dict(retry_limit=options.get('retry_limit'),
                    naturalMemoryPolicyPresent=options.get('natural_memory_policy') is not None)
            frame = frame.f_back
        index = len(self.wires) + 1
        raw = self.queued_raw
        self.wires.append(dict(turnId=f'W{index}', request=payload, requestSHA256=digest(payload),
                               endpoint=url, frames=frames, taskBoundaryEntry=copy.deepcopy(self.entry.get()),
                               transport=transport, rawFakeContent=raw))
        if index == 2 and self.failure == 'timeout':
            raise httpx.ReadTimeout('offline synthetic timeout')
        finish = 'length' if index == 2 and self.failure == 'length' else 'stop'
        if index == 2 and self.failure == 'invalid-json':
            raw = 'OFFLINE_INVALID_JSON'
        if index == 2 and self.failure == 'memory-proposal':
            source = json.loads(payload['messages'][-1]['content'])
            raw = json.dumps(dict(version=1, reply='OFFLINE_PENDING_ONLY', memory=dict(intent='remember',
                source_id=source['current_source_id'], quote=source['current_request'],
                text=source['current_request'], target_id='', question='')), ensure_ascii=False)
        self.wires[-1].update(rawFakeContent=raw, finishReason=finish)
        return httpx.Response(200, json={'choices': [{'finish_reason': finish,
            'message': {'role': 'assistant', 'content': raw}}],
            'usage': {'prompt_tokens': 30, 'completion_tokens': 20, 'total_tokens': 50}},
            request=httpx.Request('POST', 'https://fixture.invalid/chat/completions'))

    def make_raw(self, turn_id):
        # Deliberately NOT a reference answer. Test markers expose transport-vs-store differences.
        reply = f'OFFLINE_TRANSPORT_ONLY {self.variant} {turn_id}: 此处不是代码答案。\r\n\r\n保留实际回传的这一行。\r\n[表情: 开心]<好感变化:+1>'
        if turn_id == 'W1':
            reply = reply.replace('\r\n[表情:', '\r\n\r\n```python\r\ndef offline_probe():\r\n    value = 1\r\n    return value\r\n```\r\n[表情:')
        return json.dumps(dict(version=1, reply=reply, memory=dict(intent='none', source_id='',
            quote='', text='', target_id='', question='')), ensure_ascii=False)

    def history(self):
        return copy.deepcopy(chatlog.recent(SCOPE, limit=24, for_model=False, include_meta=True))

    async def run_prefix(self):
        for index, turn in enumerate(self.turns):
            before = self.history()
            state_before = copy.deepcopy(desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid'))
            request_id = f'{self.chain_id}-{turn["id"]}'
            self.queued_raw = self.make_raw(turn['id'])
            body = dict(persona_id=A, mode='hybrid', text=turn['userText'], request_id=request_id)
            count = self.http.post.await_count
            result = await self.app._send_chat(Request(body))
            self.assertEqual(self.http.post.await_count, count + 1)
            host = result if isinstance(result, dict) else json.loads(result.body)
            after = self.history()
            record = dict(turnId=turn['id'], body=body, status='completed',
                historyBefore=before, historyAfter=after, hostResult=copy.deepcopy(host),
                stateBefore=state_before,
                stateAfter=copy.deepcopy(desktop_relation.snapshot(desktop_relation.capture(SCOPE), 'hybrid')),
                wire=copy.deepcopy(self.wires[-1]), preparation=copy.deepcopy(self.preparations[-1]))
            self.records.append(record)
            if (host.get('ok') is not True or host.get('memory_notice') == 'chat:failed'
                    or host.get('memory_warning') or host.get('memory_proposal')
                    or any((row.get('meta') or {}).get('desktop_memory_intent') for row in after[-2:])):
                record['status'] = 'stopped'
                self.stop = dict(turnId=turn['id'], unattempted=[t['id'] for t in self.turns[index + 1:]],
                                 automaticRetries=0)
                break
            self.assert_success(record, turn, index)
            self.completed += 1
            # Real flush/reload proves the next request consumes committed isolated history.
            chatlog.flush()
            chatlog.reload()
            self.assertEqual(self.history(), after)
        self.mutate.assert_not_called()
        self.bot.call_api.assert_not_awaited()
        self.assertEqual(memory.facts(SCOPE, A), [])
        self.assertEqual({n: getattr(prompt, n) for n in self.original_rules}, self.original_rules)
        self.assertEqual(prompt._SOCIAL_EXAMPLES, self.original_examples)
        self.assertEqual(self.http.post.await_count, len(self.records))

    def assert_success(self, record, turn, index):
        wire, after, before = record['wire'], record['historyAfter'], record['historyBefore']
        payload, host = wire['request'], record['hostResult']
        self.assertEqual(wire['endpoint'], 'https://fixture.invalid/chat/completions')
        self.assertEqual(wire['transport'], dict(retry_limit=0, naturalMemoryPolicyPresent=True))
        self.assertTrue({'generate', 'chat_with_history', '_post'}
                        <= {row['function'] for row in wire['frames']})
        self.assertEqual(wire['taskBoundaryEntry'], dict(handler='_send_chat',
            generation='_generate_watching_client', scope=SCOPE))
        self.assertEqual({k: v for k, v in payload.items() if k != 'messages'}, dict(
            model='deepseek-flash', temperature=1.05, max_tokens=1200, stream=False,
            response_format={'type': 'json_object'}, thinking={'type': 'disabled'}))
        for name, value in self.original_rules.items():
            self.assertEqual(payload['messages'][0]['content'].count(value), 1, name)
        self.assertEqual(payload['messages'][0]['content'].count(self.original_examples), 1)
        self.assertEqual(len(before), index * 2)
        self.assertEqual(len(after), (index + 1) * 2)
        self.assertEqual([r['role'] for r in after], ['user', 'assistant'] * (index + 1))
        self.assertEqual(after[:-2], before)
        self.assertEqual(after[-2]['content'], turn['userText'])
        self.assertEqual(after[-1]['content'], host['text'])
        self.assertNotIn('[表情:', host['text'])
        self.assertNotIn('<好感变化:', host['text'])
        self.assertNotIn('\r', host['text'])
        self.assertIn(self.variant, host['text'])
        self.assertNotEqual(json.loads(wire['rawFakeContent'])['reply'], host['text'])
        self.assertEqual(chatlog.turn_count(SCOPE), index + 1)
        user_meta, assistant_meta = [r['meta'] for r in after[-2:]]
        self.assertNotIn('desktop_input_pending', user_meta)
        self.assertEqual(user_meta['desktop_message_id'], host['user_message_id'])
        self.assertEqual(assistant_meta['desktop_message_id'], host['message_id'])
        self.assertEqual(user_meta['desktop_memory_source'], assistant_meta['desktop_memory_source'])
        current = json.loads(payload['messages'][-1]['content'])
        self.assertEqual(current['current_request'], turn['userText'])
        self.assertEqual(current['current_source_id'], host['user_message_id'])
        self.assertEqual(current['targets'], [])
        # W1 says example; W3 has a literal list. Existing nonfact/quote protection applies.
        if turn['id'] in ('W1', 'W3'):
            self.assertEqual(current['sources'], [])
            self.assertEqual(user_meta['desktop_memory_source'], 'ineligible')
        else:
            self.assertEqual(current['sources'], [dict(id=host['user_message_id'],
                text=turn['userText'], origin='current')])
            self.assertEqual(user_meta['desktop_memory_source'], 'eligible:' + record['body']['request_id'])
        actual_history = payload['messages'][1:-1]
        self.assertEqual(len(actual_history), len(before))
        projection_differences = []
        for stored, incoming in zip(before, actual_history):
            self.assertEqual(incoming['role'], stored['role'])
            projected = chatlog.model_history_message(chatlog._desktop_model_row(SCOPE, stored), include_time=False)
            if stored['role'] == 'assistant':
                wrapped = json.loads(incoming['content'])
                self.assertEqual(wrapped['reply'], projected['content'])
                self.assertEqual(wrapped['memory'], dict(intent='none', source_id='', quote='', text='', target_id='', question=''))
                self.assertEqual(wrapped['version'], 1)
                if wrapped['reply'] != stored['content']:
                    projection_differences.append(dict(messageId=stored['meta']['desktop_message_id'],
                        stored=stored['content'], modelReply=wrapped['reply'],
                        cause='model history did not preserve stored format'))
                self.assertEqual(wrapped['reply'], stored['content'])
            else:
                self.assertEqual(incoming['content'], projected['content'])
        self.assertEqual(projection_differences, [])
        # Source proofs and presentation must come from commit, not a manually populated cache.
        self.assertEqual(record['stateAfter']['affection'], record['stateBefore']['affection'] + 1)
        record.update(storedReply=after[-1]['content'], parsedReply=json.loads(wire['rawFakeContent'])['reply'],
            displayedParts=host.get('reply_parts', [host['text']]),
            incomingHistorySHA256=digest(actual_history), committedHistorySHA256=digest(after),
            ordinaryHistoryRows=len(actual_history), sourceCount=len(current['sources']),
            historyProjectionDifferences=projection_differences,
            historicalAssistantNewlinesPreserved=not projection_differences)

    async def test_actual_http_reply_commits_reloads_and_enters_next_turn(self):
        await self.run_prefix()
        self.assertIsNone(self.stop)
        self.assertEqual(self.completed, 3)

    async def test_counterfactual_fake_reply_is_inherited_without_ideal_replacement(self):
        self.variant = 'COUNTERFACTUAL_NEVER_REFERENCE'
        await self.run_prefix()
        self.assertEqual(self.completed, 3)
        for record in self.records[1:]:
            for message in record['wire']['request']['messages'][1:-1]:
                if message['role'] == 'assistant':
                    self.assertIn(self.variant, json.loads(message['content'])['reply'])

    async def test_history_format_is_preserved_through_committed_history(self):
        await self.run_prefix()
        self.assertEqual([len(r['historyProjectionDifferences']) for r in self.records], [0, 0, 0])
        self.assertTrue(all(r['historicalAssistantNewlinesPreserved'] for r in self.records))
        for record in self.records[1:]:
            first = json.loads(record['wire']['request']['messages'][2]['content'])['reply']
            self.assertIn('```python\ndef offline_probe():\n    value = 1\n    return value\n```', first)

    def test_literal_code_preserves_syntax_and_source_content(self):
        code = 'def offline_probe():\n    value = 1\n    return value\n'
        stored = dict(role='assistant', kind='text', content=code)
        projected = chatlog.model_history_message(stored, include_time=False)
        ast.parse(code)  # Parse owned fixture text only; never exec/eval or model code.
        self.assertEqual(projected['content'], code)
        self.assertEqual(ast.dump(ast.parse(projected['content'])), ast.dump(ast.parse(code)))
        self.assertEqual(stored['content'], code)
        self.code_projection_counterexample = dict(stored=code, modelContent=projected['content'],
            ownedFixtureOnly=True, originalSyntaxParses=True, projectedSyntaxParses=True, executed=False)

    def test_model_history_preserves_lf_crlf_tabs_fences_and_edge_space(self):
        for content in ('  leading\n\ntrailing  \n', 'line1\r\n\tline2\r\n',
                        '```python\ndef f():\n    return 1\n```', 'plain one line'):
            for role in ('user', 'assistant'):
                row = dict(role=role, kind='text', content=content)
                original = copy.deepcopy(row)
                self.assertEqual(chatlog.model_history_message(row, include_time=False)['content'], content)
                self.assertEqual(row, original)

    def test_model_history_keeps_provenance_and_time_prefix(self):
        now = time.time()
        for role, kind, label in [('user', 'forward', '转发内容摘要（非本人经历）'),
                                  ('assistant', 'forward', '转发记录处理结果（非本人经历）'),
                                  ('assistant', 'proactive', '我（主动）'),
                                  ('assistant', 'care', '我（主动关心）'),
                                  ('assistant', 'sticker', '发送记录'),
                                  ('assistant', 'unknown', '系统记录')]:
            row = dict(role=role, kind=kind, content='line one\n  line two', ts=now - 86400)
            prefix = '【' + label + '；仅供理解上下文】'
            value = chatlog.model_history_message(row, now=now, include_time=False)
            self.assertEqual(value['content'], prefix + row['content'])
            dated = chatlog.model_history_message(row, now=now)
            self.assertEqual(dated['content'], chatlog._human_when(row['ts'], now) + value['content'])
        pic = dict(role='assistant', kind='pic', content='通过 Bing 图片搜索发出\n图像记录')
        self.assertEqual(chatlog.model_history_message(pic, include_time=False)['content'],
                         '【发送记录；仅供理解上下文】按请求发出\n图像记录')

    def test_timeline_default_remains_single_line_and_bounded(self):
        row = dict(role='assistant', kind='text', content='  a\n\nb  ')
        self.assertEqual(chatlog.history_line_parts(row, '我', '用户'), ('我', 'a  b'))
        self.assertEqual(chatlog.render_timeline([row]), '我：a  b')
        long_row = dict(row, content='x' * 250 + '\nend')
        self.assertEqual(chatlog.render_timeline([long_row]), '我：' + 'x' * 200)

    def test_recent_preserves_format_without_reviving_recall_or_veto_content(self):
        code = 'def f():\n    return 1\n'
        rows = [dict(role='user', content='OWNED_WITHDRAWN', meta={'desktop_recalled': True}),
                dict(role='assistant', kind='text', content=code),
                dict(role='user', kind='text', content='别保存这句话：OWNED_VETO',
                     meta={'desktop_memory_veto': True})]
        chatlog._cache = {SCOPE: dict(messages=copy.deepcopy(rows))}
        before = copy.deepcopy(chatlog._cache)
        view = chatlog.recent(SCOPE)
        self.assertEqual(len(view), 2)
        self.assertEqual(view[0]['content'], code)
        self.assertNotIn('OWNED_WITHDRAWN', json.dumps(view))
        self.assertNotIn('OWNED_VETO', json.dumps(view))
        self.assertEqual(chatlog._cache, before)

    async def test_completed_id_does_not_regenerate_or_duplicate_history(self):
        await self.run_prefix()
        before, calls = self.history(), self.http.post.await_count
        result = await self.app._send_chat(Request(self.records[0]['body']))
        self.assertEqual(result['text'], self.records[0]['hostResult']['text'])
        self.assertEqual(self.http.post.await_count, calls)
        self.assertEqual(self.history(), before)

    async def test_timeout_stops_at_w2_without_retry_or_w3(self):
        self.failure = 'timeout'
        await self.run_prefix()
        self.assertEqual(self.stop, dict(turnId='W2', unattempted=['W3'], automaticRetries=0))
        self.assertEqual(self.completed, 1)
        self.assertEqual(self.http.post.await_count, 2)

    async def test_length_stops_at_w2_even_with_complete_json(self):
        self.failure = 'length'
        await self.run_prefix()
        self.assertEqual(self.stop['unattempted'], ['W3'])
        self.assertEqual(self.records[-1]['hostResult']['memory_notice'], 'chat:failed')
        self.assertEqual(self.completed, 1)

    async def test_invalid_json_stops_without_repair_generation(self):
        self.failure = 'invalid-json'
        await self.run_prefix()
        self.assertEqual(self.stop['unattempted'], ['W3'])
        self.assertEqual(self.completed, 1)

    async def test_memory_proposal_is_not_approved_or_written_and_stops_chain(self):
        self.failure = 'memory-proposal'
        await self.run_prefix()
        self.assertEqual(self.stop['unattempted'], ['W3'])
        self.assertIn('memory_proposal', self.records[-1]['hostResult'])
        self.assertEqual(self.completed, 1)
        self.mutate.assert_not_called()
