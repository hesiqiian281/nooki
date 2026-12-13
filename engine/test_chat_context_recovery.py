"""Owned stores and fake transports only. Never consumes real API/QQ/history."""
import asyncio
import copy
import importlib
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import nonebot
from core import chatlog, config, desktop_chat_input as inputs, deepseek, jsonstore, relation
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, B, SCOPE


class RecoveryTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.app = importlib.import_module('plugins.desktop_app')
        cls.qq = importlib.import_module('plugins.deepseek_chat')

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, '_APP_TOKEN', 'test-token'))
        self.stack.enter_context(patch.object(self.app.clock, 'context', return_value='owned'))
        self.stack.enter_context(patch.object(self.app.chat_compaction, 'schedule_if_needed'))
        self.stack.enter_context(patch.object(self.app.desktop_memory, 'enqueue', return_value=False))
        self.stack.enter_context(patch.object(config, 'API_KEY', 'owned-not-a-key'))
        self.generate = AsyncMock(return_value=ChatResponse('在呢。', 'desktop', SCOPE))
        self.stack.enter_context(patch.object(self.app, '_CHAT_SERVICE', SimpleNamespace(generate=self.generate)))

    def request(self, text='在吗', rid='recovery-1', **kw):
        return Request(dict(text=text, persona_id=A, mode='hybrid', request_id=rid, **kw))

    async def test_failed_batch_and_timeout_survive_reload_in_next_context_once(self):
        parts = ['星期六要考试', '专业课也听不懂', '现在课也多了']
        self.generate.side_effect = [deepseek.DeepSeekError('owned outage'), TimeoutError('owned timeout'),
                                     ChatResponse('我看到你刚才说考试和课程的事。', 'desktop', SCOPE)]
        first = await self.app._send_chat(self.request('\n\n'.join(parts), user_parts=parts))
        self.assertEqual(first.status_code, 502)
        self.assertTrue(json.loads(first.body)['input_recorded'])
        second = await self.app._send_chat(self.request('还在吗', 'recovery-2'))
        self.assertEqual(second.status_code, 504)
        self.assertEqual(self.generate.await_count, 2)  # no automatic retry
        chatlog.reload()
        stored = self.app._history_messages(SCOPE)
        self.assertEqual([x['role'] for x in stored], ['user', 'user'])
        self.assertEqual(stored[0]['user_parts'], parts)
        self.assertTrue(all(x['reply_missing'] for x in stored))
        result = await self.app._send_chat(self.request('在吗', 'recovery-3'))
        self.assertTrue(result['ok'])
        history = self.generate.await_args.args[0].history
        self.assertEqual([x['content'] for x in history], ['\n\n'.join(parts), '还在吗'])
        self.assertFalse(any(x['role'] == 'assistant' for x in history))
        rows = chatlog.recent(SCOPE, for_model=False)
        self.assertEqual([x['role'] for x in rows], ['user', 'user', 'user', 'assistant'])

    async def test_explicit_retry_promotes_same_user_once_and_rebind_is_rejected(self):
        self.generate.side_effect = deepseek.DeepSeekError('offline')
        request = self.request('原话')
        await self.app._send_chat(request)
        bad = await self.app._send_chat(self.request('换绑内容'))
        self.assertEqual(bad.status_code, 409)
        with patch.object(self.app.desktop_memory, 'command') as mutate:
            command = await self.app._send_chat(self.request('记住：不能借失败请求换绑'))
            self.assertEqual(command.status_code, 409)
            mutate.assert_not_called()
        with patch.object(self.app.desktop_attachments, 'resolve_for_chat', AsyncMock()) as resolve:
            quoted = await self.app._send_chat(self.request('换为引用', quote_id='legacy-owned'))
            self.assertEqual(quoted.status_code, 409)
            resolve.assert_not_awaited()
        self.assertEqual(self.generate.await_count, 1)
        self.generate.side_effect = None
        result = await self.app._send_chat(request)
        self.assertTrue(result['ok'])
        self.assertEqual(self.generate.await_args.args[0].history, [])
        self.assertEqual(chatlog.turn_count(SCOPE), 1)
        rows = self.app._history_messages(SCOPE)
        self.assertEqual(len(rows), 2)
        self.assertNotIn('reply_missing', rows[0])
        await self.app._send_chat(request)
        self.assertEqual(self.generate.await_count, 2)
        self.assertEqual(len(self.app._history_messages(SCOPE)), 2)

    async def test_clear_during_inflight_does_not_restore_input_or_reply_even_feature_off(self):
        async def cleared(_request):
            chatlog.clear(SCOPE)
            return ChatResponse('迟到回复', 'desktop', SCOPE)
        self.generate.side_effect = cleared
        result = await self.app._send_chat(self.request())
        self.assertEqual(result.status_code, 409)
        self.assertEqual(chatlog.recent(SCOPE), [])
        self.assertEqual(relation._load().get('desktop_receipts', {}), {})

    async def test_task_cancellation_keeps_received_input_without_assistant_or_memory_authority(self):
        self.generate.side_effect = asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await self.app._send_chat(self.request('课程很多，刚才还没说完'))
        rows = chatlog.recent(SCOPE, for_model=False, include_meta=True)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['meta']['desktop_memory_source'], 'ineligible')
        self.assertEqual(relation._load().get('desktop_receipts', {}), {})
        self.assertEqual(self.app._history_messages(f'desktop:local-user:persona:{B}'), [])

    async def test_clear_then_transport_failure_does_not_claim_retained_input(self):
        async def failed(_request):
            chatlog.clear(SCOPE)
            raise deepseek.DeepSeekError('owned outage after clear')
        self.generate.side_effect = failed
        result = await self.app._send_chat(self.request())
        self.assertEqual(result.status_code, 502)
        self.assertNotIn('input_recorded', json.loads(result.body))
        self.assertEqual(chatlog.recent(SCOPE), [])

    async def test_storage_failure_rolls_back_input_and_does_not_call_model(self):
        before = copy.deepcopy(chatlog._load())
        original = jsonstore.dump
        def fail(path, *args, **kw):
            if path == chatlog.FILE: raise OSError('owned locked input store')
            return original(path, *args, **kw)
        with patch.object(jsonstore, 'dump', side_effect=fail):
            result = await self.app._send_chat(self.request())
        self.assertEqual(result.status_code, 500)
        self.assertNotIn('input_recorded', json.loads(result.body))
        self.assertEqual(chatlog._load(), before)
        self.generate.assert_not_awaited()

    async def test_history_disabled_and_pre_disconnected_do_not_record(self):
        request = self.request(); request.disconnected = True
        result = await self.app._send_chat(request)
        self.assertEqual(result.status_code, 499)
        self.assertEqual(chatlog.recent(SCOPE), [])
        with patch.object(config, 'CHATLOG_ENABLED', False):
            self.assertTrue((await self.app._send_chat(self.request()))['ok'])
        self.assertEqual(chatlog.recent(SCOPE), [])

    async def test_pending_sources_do_not_enter_natural_memory_authorized_history(self):
        from core import desktop_memory_natural as natural
        with patch.object(config, 'DESKTOP_MEMORY_INTENT_ENABLED', True):
            inputs.receive(SCOPE, '1'*32, 'owned-digest', '帮我记一下：旧测试暗号')
            snapshot = natural.capture(self.identity, '在吗', '2'*32, '3'*32,
                                       started_at=__import__('time').monotonic())
        self.assertFalse(any(source.message_id == '1'*32 for source in snapshot.context.sources))

    async def test_qq_private_unanswered_inputs_retained_but_current_not_duplicated(self):
        context = SimpleNamespace(hist_key='private:owned', key='private:owned', is_group=False,
                                  state={}, event=SimpleNamespace(time=0))
        calls = []
        for text, failed in [('考试还没准备', True), ('课程也好多', True), ('在吗', False)]:
            context.state = {}
            history = self.qq._receive_chat_input(context, text, 'owned')
            self.assertNotIn(text, [x['content'] for x in history])
            calls.append(history)
            # The real plugin calls generate after this same receive boundary.
            transport = AsyncMock(side_effect=deepseek.DeepSeekError('offline')) if failed else AsyncMock(return_value='在呢')
            if failed:
                with self.assertRaises(deepseek.DeepSeekError): await transport(history=history, text=text)
            else: await transport(history=history, text=text)
            transport.assert_awaited_once()
            self.qq._record_unanswered_user_event(context, text)  # cannot append again
        chatlog.flush(); chatlog.reload()
        self.assertEqual([x['content'] for x in calls[-1]], ['考试还没准备', '课程也好多'])
        self.assertEqual([x['content'] for x in chatlog.recent('private:owned')], ['考试还没准备', '课程也好多', '在吗'])
        self.assertEqual(chatlog.recent('private:other'), [])


if __name__ == '__main__':
    unittest.main()
