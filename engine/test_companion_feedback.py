"""PH1 feedback regressions: owned history/card and intercepted transport only.

These tests establish assembly and delivery properties, not model naturalness.
"""
import copy
import importlib
import json
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import nonebot

from core import chatlog, chat_presentation, config, llm, media_usage, mode_policy, personas, prompt, runtime, send
from core import desktop_memory_natural as natural
from core.chat_service import ChatService
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, B, Request, SCOPE

CODE = ("列表可修改，元组创建后不能改元素。\n\n"
        "items = [1, 2]\nitems.append(3)\nprint(items)\n\n"
        "point = (1, 2)\nprint(point)\n需要增删元素时选列表。")
CARD = {"identity": "合成测试鲸", "never_say": "作为一个 AI\n根据我的设定", "examples": [
    {"user": "这游戏匹配全是演员", "her": "那不是匹配，是排队抽签"},
    {"user": "你有没有钱养我", "her": "没有，本鲸自己都靠主人养。你先去找点活"},
    {"user": "FF14 好玩吗", "her": "看你喜不喜欢副本和排队，想玩就试"},
    {"user": "你怎么又说米饭", "her": "换个话题，本鲸也会说别的"},
    {"user": "@别人 给我算一卦", "her": "你问的是别人，本鲸不抢这个话头"},
    {"user": "你怎么看这事", "her": "先说是哪件，本鲸不靠猜题聊天"}]}


class PresentationTests(unittest.IsolatedAsyncioTestCase):
    async def test_unfenced_example_is_whole_in_desktop_private_group_and_qq_delivery(self):
        for mode in ('hybrid', 'companion', 'work'):
            self.assertEqual(chat_presentation.desktop_messages(CODE, mode=mode), [CODE])
            for group in (False, True):
                self.assertEqual(send._natural_chunks(CODE, group=group, mode=mode), [CODE])
        bot = SimpleNamespace(send=AsyncMock())
        with patch.object(config, 'QQ_PLAIN_FORMAT', True), patch.object(send, '_human_bool', return_value=False):
            result = await send.send_text(bot, SimpleNamespace(), CODE)
        self.assertTrue(result.complete)
        bot.send.assert_awaited_once()
        self.assertEqual(bot.send.await_args.args[1].extract_plain_text(), CODE)

    def test_other_code_shapes_protected_and_ordinary_paragraphs_still_split_losslessly(self):
        for code in ("说明\n\ndef f():\n    return 1", "说明\n\nconst value = 1;\nconsole.log(value)",
                     "说明\n\n>>> a = [1]\n>>> a.append(2)", "说明\n\nimport math\nprint(math.pi)"):
            self.assertEqual(chat_presentation.desktop_messages(code), [code])
        text = '这架势像赶末班车。\n\n讲完就下车了。'
        parts = chat_presentation.desktop_messages(text)
        self.assertEqual(len(parts), 2)
        self.assertEqual('\n\n'.join(parts), text)
        long_code = CODE * 100
        chunks = send._natural_chunks(long_code)
        self.assertGreater(len(chunks), 1)
        self.assertEqual(''.join(chunks), long_code)
        self.assertTrue(all(len(chunk) <= config.MAX_REPLY_LEN for chunk in chunks))


class SourceTests(unittest.TestCase):
    def test_related_sample_only_no_first_two_fallback_or_persona_mutation(self):
        frozen = {'card': copy.deepcopy(CARD)}
        before = copy.deepcopy(frozen)
        with patch.object(personas, 'for_scope', side_effect=AssertionError('live persona read')):
            for text in ('老师这是开了二倍速吧，我怀疑他在赶火车', '今天老师又讲得飞快，我感觉脑子还停在上一页',
                         '先这样，我去忙啦', '哦', 'Python列表和元组的区别', ''):
                self.assertEqual(personas.example_reminder(text=text, persona_snapshot=frozen), '')
            related = personas.example_reminder(text='FF14 好玩吗', persona_snapshot=frozen)
            self.assertIn('看你喜不喜欢副本', related)
            self.assertNotIn('找点活', related)
            self.assertEqual(personas.example_reminder(text='FF14 好玩吗', limit=10, persona_snapshot=frozen), '')
        self.assertEqual(frozen, before)
        self.assertNotIn('嗯', CARD['never_say'])  # Supplied card did not forbid this token.

    def test_host_dates_separate_from_speech_and_literal_user_dates_untouched(self):
        stamp = time.mktime((2026, 11, 4, 17, 43, 0, 0, 0, -1))
        rows = [{'role': 'user', 'content': '项目二当时没理清', 'ts': stamp},
                {'role': 'assistant', 'content': '（今天 17:43）这是用户要引用的原文', 'ts': stamp}]
        before = copy.deepcopy(rows)
        index = chatlog.history_time_context(rows)
        self.assertIn('2026-11-04 17:43:00', index)
        self.assertIn('现状未复核', index)
        self.assertNotIn('项目二', index)
        self.assertEqual(chatlog.model_history_message(rows[1], include_time=False)['content'], rows[1]['content'])
        self.assertEqual(rows, before)
        for value in (None, float('inf'), -1, 'invalid'):
            self.assertIn('发言于 未知', chatlog.history_time_context([dict(rows[0], ts=value)]))


class RequestWireTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.app = importlib.import_module('plugins.desktop_app')
        cls.qq = importlib.import_module('plugins.deepseek_chat')

    def setUp(self):
        super().setUp()
        personas._cache['items'][0]['card'] = copy.deepcopy(CARD)
        self.identity = natural.relation.capture(SCOPE)
        self.stamp = time.time() - 86400
        self.rows = [dict(role='user', content='项目二当时还没理清', ts=self.stamp, kind='text', meta={'persona_id': A}),
                     dict(role='assistant', content='当时先看第一处报错。', ts=self.stamp + 1, kind='text', meta={'persona_id': A})]
        self.captured = []
        class Captured(BaseException): pass
        self.Captured = Captured
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        async def post(url, **kw):
            self.captured.append(copy.deepcopy(kw['json']))
            raise Captured()
        client.post = AsyncMock(side_effect=post)
        for managed in (
            patch.multiple(config, PROVIDER='deepseek', MODEL='fixture', BASE_URL='https://fixture.invalid',
                           API_KEY='fixture-only', DESKTOP_MEMORY_INTENT_ENABLED=True, WEATHER_ENABLED=False),
            patch.object(llm.httpx, 'AsyncClient', return_value=client), patch.object(llm, '_SEMAPHORE', None),
            patch.object(llm.usage, 'over_budget', return_value=False), patch.object(llm.usage, 'record'),
            patch.object(media_usage, 'note_llm_usage'), patch.object(self.app, '_CHAT_SERVICE', ChatService()),
            patch.object(self.app, '_APP_TOKEN', 'test-token'), patch.object(self.app.clock, 'context', return_value='合成时钟'),
            patch.object(self.app.chat_compaction, 'schedule_if_needed'), patch.object(natural, 'pending', natural.PendingProposals()),
        ):
            self.stack.enter_context(managed)

    async def test_actual_natural_protocol_wire_dates_not_reply_and_source_authority_unchanged(self):
        chatlog._cache = {SCOPE: {'messages': copy.deepcopy(self.rows), 'summary': '当时项目二未理清。'}}
        with self.assertRaises(self.Captured):
            await self.app._send_chat(Request(dict(persona_id=A, text='老师这是开了二倍速吧，我怀疑他在赶火车',
                                                  mode='hybrid', request_id='feedback-natural-wire')))
        self.assertEqual(len(self.captured), 1)
        wire = self.captured[0]
        self.wire_review = wire
        self.assertEqual(wire['response_format'], {'type': 'json_object'})
        system = wire['messages'][0]['content']
        self.assertIn('历史来源索引', system)
        self.assertIn(time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(self.stamp)), system)
        self.assertIn('来源日期未知，近况未复核', system)
        self.assertNotIn('你先去找点活', system)
        old_reply = json.loads(next(m['content'] for m in wire['messages'] if m['role'] == 'assistant'))
        self.assertEqual(old_reply['reply'], self.rows[1]['content'])
        self.assertEqual(old_reply['memory']['intent'], 'none')
        payload = json.loads(wire['messages'][-1]['content'])
        self.assertEqual(payload['sources'][-1]['text'], '老师这是开了二倍速吧，我怀疑他在赶火车')
        for source in payload['sources']:
            self.assertNotIn('历史来源索引', source['text'])
            self.assertNotIn('发言于', source['text'])
        self.assertEqual(chatlog._cache[SCOPE]['messages'][:2], self.rows)
        self.assertEqual(natural.pending._rows, {})

    def test_qq_private_history_filters_other_role_and_keeps_date_in_system_metadata_only(self):
        scope = 'private:12345'
        rows = [*copy.deepcopy(self.rows), dict(role='user', content='另一角色的合成内容', ts=time.time(),
                                              kind='text', meta={'persona_id': B})]
        chatlog._cache = {scope: {'messages': rows}}
        ctx = SimpleNamespace(is_group=False, key=scope, hist_key=scope, user_id='12345',
                              state={'chat_persona_id': A}, event=SimpleNamespace(message_id=25))
        history = self.qq._receive_chat_input(ctx, '先这样，我去忙啦', '合成人')
        self.assertEqual([m['content'] for m in history], [r['content'] for r in self.rows])
        self.assertIn('历史来源索引', ctx.state['history_time_context'])
        self.assertNotIn('另一角色', str(history))
        self.assertNotIn('项目二', ctx.state['history_time_context'])

    async def test_actual_qq_private_and_group_wire_use_current_card_without_repeating_unrelated_examples(self):
        from test_companion_sync import ChannelWireTests
        self.text = '老师这是开了二倍速吧，我怀疑他在赶火车'
        self.bot = SimpleNamespace(self_id='99999', call_api=AsyncMock(return_value={}))
        for managed in (patch.object(self.qq, '_CHAT_SERVICE', ChatService()),
                        patch.object(self.qq.FEATURE, 'setting', return_value=0),
                        patch.object(runtime, 'group_need_at', return_value=True),
                        patch.object(mode_policy, 'resolve', return_value=('hybrid', '', '合成测试鲸')),
                        patch.object(self.qq.names, 'friend_name', AsyncMock(return_value='合成人')),
                        patch.object(self.qq.names, 'member_name', AsyncMock(return_value='合成人')),
                        patch.object(self.qq.names, 'group_name', AsyncMock(return_value='合成群'))):
            self.stack.enter_context(managed)
        self.qq_wire_review = []
        for group in (False, True):
            ctx = ChannelWireTests.context(self, group)
            personas.bind(ctx.key, A, drop_history=False)
            chatlog._cache = {ctx.hist_key: {'messages': copy.deepcopy(self.rows), 'summary': '过去项目二未理清'}}
            with self.assertRaises(self.Captured):
                await self.qq._handle_chat_turn(ctx)
            wire = self.captured[-1]
            self.qq_wire_review.append(wire)
            system = wire['messages'][0]['content']
            self.assertEqual(system.count('你先去找点活'), 1)  # Original card kept, not reinforced again.
            self.assertIn('旧近况未复核', system)
            self.assertEqual(wire['messages'][-1]['content'], self.text)
            if not group:
                self.assertIn('历史来源索引', system)
                assistant = next(m for m in wire['messages'] if m['role'] == 'assistant')
                self.assertEqual(assistant['content'], self.rows[1]['content'])
            self.assertTrue(system.endswith(prompt._STYLE_GATE))

    async def test_backend_revision_is_authenticated_content_free_metadata(self):
        result = await self.app._status(Request())
        self.assertEqual(result['chat_pipeline_revision'], prompt.CHAT_PIPELINE_REVISION)
        self.assertEqual(result['model'], 'fixture')
        denied = await self.app._status(Request(authorized=False))
        self.assertEqual(denied.status_code, 401)
        self.assertNotIn('fixture-only', json.dumps(result))
