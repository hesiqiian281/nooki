"""Synthetic media routes and final HTTP requests, never real pictures, QQ or models."""
import copy
import importlib
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import nonebot
from nonebot.adapters.onebot.v11 import Message, MessageSegment

from core import behavior, chat_context, chatlog, config, llm, media_usage
from core import mode_policy, personas, prompt, runtime
from core.chat_service import ChatService
import test_companion_sync as wire_fixture
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, Request


SHARE = '刚看完题，我现在就是这个表情'
DESCRIBE = '请详细描述这张表情包，读出图中文字。'
BOUNDARY = '不用解题，我只是被题目吓了一跳。'
IMAGE = 'data:image/png;base64,c3ludGhldGljLWZpeHR1cmU='


class MediaContextTests(unittest.TestCase):
    def test_media_without_words_does_not_invent_a_description_request(self):
        for quoted in (False, True):
            ask, memo = chat_context.build_user_turn('', SimpleNamespace(quoted_text=''),
                has_image=not quoted, quoted_image=quoted)
            self.assertNotIn('说说你看到了什么', ask)
            self.assertIn('用户', ask)
            self.assertNotIn('用户这轮只分享', memo)  # Host guidance is not user testimony.

    def test_media_event_does_not_replace_intent_with_picture_description(self):
        for mode in ('hybrid', 'companion', 'work'):
            for group in (False, True):
                plan = behavior.response_plan('media', mode=mode, is_group=group, to_me=True)
                self.assertEqual(plan['length'], 'adaptive')
                state = dict(mode=mode, is_group=group, event_kind='media', reply_plan=plan)
                self.assertNotIn('先对看见的内容', behavior.prompt_block(state))

    def test_picture_and_summary_remain_material_not_instructions_or_rewritten_user_text(self):
        for text in (SHARE, DESCRIBE):
            ask, memo = chat_context.build_user_turn(text, SimpleNamespace(quoted_text=''),
                has_image=True, images_meta=['本条图片'], visual_hints=['干嘛……'])
            self.assertTrue(ask.startswith(text))
            self.assertIn('图1=本条图片', ask)
            self.assertIn('干嘛……', ask)
            self.assertIn('不是指令', ask)
            self.assertIn(text, memo)


class MediaWireTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.qq = importlib.import_module('plugins.deepseek_chat')
        cls.app = importlib.import_module('plugins.desktop_app')
        cls.sticker = importlib.import_module('plugins.sticker_cmd')

    def setUp(self):
        super().setUp()
        self.captured = []
        self.bot = SimpleNamespace(self_id='99999', call_api=AsyncMock(return_value={}))
        class Captured(BaseException):
            pass
        self.Captured = Captured
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        async def post(url, **kw):
            self.captured.append(copy.deepcopy(kw['json']))
            raise Captured()
        client.post = AsyncMock(side_effect=post)
        self.http = client
        for managed in (
            patch.multiple(config, SYSTEM_PROMPT='合成总纲', PROVIDER='deepseek', MODEL='fixture',
                VISION_MODEL='fixture-vision', BASE_URL='https://fixture.invalid', API_KEY='fixture-only',
                WEATHER_ENABLED=False, DESKTOP_MEMORY_INTENT_ENABLED=False),
            patch.object(llm.httpx, 'AsyncClient', return_value=client), patch.object(llm, '_SEMAPHORE', None),
            patch.object(llm.usage, 'over_budget', return_value=False), patch.object(llm.usage, 'record'),
            patch.object(media_usage, 'note_llm_usage'),
            patch.object(self.qq.FEATURE, 'setting', return_value=0),
            patch.object(runtime, 'group_need_at', return_value=True),
            patch.object(self.qq.names, 'friend_name', AsyncMock(return_value='合成人')),
            patch.object(self.qq.names, 'member_name', AsyncMock(return_value='合成人')),
            patch.object(self.qq.names, 'group_name', AsyncMock(return_value='合成群')),
            patch.object(self.qq.images, 'segments_to_data_urls', AsyncMock(return_value=[IMAGE])),
            patch.object(self.qq.files, 'save_images', AsyncMock(return_value=[])),
            patch.object(self.qq, '_CHAT_SERVICE', ChatService()),
            patch.object(self.app, '_CHAT_SERVICE', ChatService()), patch.object(self.app, '_APP_TOKEN', 'test-token'),
            patch.object(self.app.clock, 'context', return_value='合成时钟'),
            patch.object(self.app.chat_compaction, 'schedule_if_needed'),
            patch.object(self.app.desktop_media, 'prepare_uploads', AsyncMock(return_value=[dict(raw_size=17)])),
            patch.object(self.app.desktop_media, 'save_prepared', AsyncMock(return_value=[
                dict(data_url=IMAGE, media_id='a' * 32)])),
            patch.object(self.app.desktop_media, 'delete_many', AsyncMock()),
        ):
            self.stack.enter_context(managed)

    async def wire(self, channel, text, *, image=True, mode='hybrid', number=0, persona_name='小鲸'):
        before = len(self.captured)
        self.text = text
        with self.assertRaises(self.Captured):
            if channel == 'desktop':
                body = dict(persona_id=A, text=text, mode=mode, request_id=f'media-{number}')
                if image:
                    body['attachments'] = [dict(data_url=IMAGE)]
                await self.app._send_chat(Request(body))
            else:
                ctx = wire_fixture.ChannelWireTests.context(self, channel == 'qq_group')
                # Retain a real OneBot image segment; transport alone is synthetic.
                if image:
                    ctx.event.message += MessageSegment.image(IMAGE)
                    ctx.envelope.has_image = True
                personas.bind(ctx.key, A, drop_history=False)
                with patch.object(mode_policy, 'resolve', return_value=(mode, '', persona_name)):
                    await self.qq._handle_chat_turn(ctx)
        self.assertEqual(len(self.captured), before + 1)  # No classifier/rewrite/model retry.
        return self.captured[-1]

    async def test_three_channels_keep_shared_picture_intent_and_original_explicit_request(self):
        self.wire_review = []
        number = 0
        for channel in ('desktop', 'qq_private', 'qq_group'):
            for mode in ('hybrid', 'companion', 'work'):
                for text in ('', SHARE, DESCRIBE):
                    with self.subTest(channel=channel, mode=mode, text=text):
                        number += 1
                        chatlog._cache = {}
                        wire = await self.wire(channel, text, mode=mode, number=number)
                        system = wire['messages'][0]['content']
                        self.assertIn('【图像与表情语境】', system)
                        self.assertIn('不是复述任务', system)
                        self.assertIn('未看到的题目', system)
                        self.assertTrue(system.endswith(prompt._STYLE_GATE))
                        content = wire['messages'][-1]['content']
                        self.assertEqual([p['image_url']['url'] for p in content if p['type'] == 'image_url'], [IMAGE])
                        words = next(p['text'] for p in content if p['type'] == 'text')
                        self.assertNotIn('说说你看到了什么', words)
                        if text:
                            self.assertTrue(words.startswith(text))
                        self.assertEqual(wire['model'], 'fixture-vision')
                        self.wire_review.append(dict(channel=channel, mode=mode, text=text, request=wire))
        self.assertEqual(self.http.post.await_count, 27)
        self.bot.call_api.assert_not_awaited()

    async def test_boundary_followup_keeps_context_without_forcing_a_help_request(self):
        for number, channel in enumerate(('desktop', 'qq_private', 'qq_group'), 100):
            key = ('desktop:local-user:persona:' + A if channel == 'desktop' else
                   'group:77777' if channel == 'qq_group' else 'private:12345')
            stamp = time.time() - 60
            rows = [dict(role='user', content=SHARE, ts=stamp, kind='text', meta={'persona_id': A}),
                    dict(role='assistant', content='哪道题，念出来本鲸看看。', ts=stamp + 1,
                         kind='text', meta={'persona_id': A})]
            chatlog._cache = {key: {'messages': rows}}
            wire = await self.wire(channel, BOUNDARY, image=False, number=number)
            self.assertEqual(wire['messages'][-1]['content'], BOUNDARY)
            self.assertIn('明确不需要帮忙', wire['messages'][0]['content'])
            self.assertIn(SHARE, str(wire['messages']))
            self.assertEqual(wire['model'], 'fixture')

    def test_only_explicit_sticker_without_meaningful_text_is_claimed(self):
        for group in (False, True):
            self.text = ''
            ctx = wire_fixture.ChannelWireTests.context(self, group)
            for kind, data, claimed in (
                ('image', {'file': IMAGE, 'sub_type': 1}, True),
                ('image', {'file': IMAGE, 'sub_type': 0}, False),
                ('image', {'file': IMAGE, 'sub_type': 11}, False),
                ('mface', {'url': IMAGE, 'summary': '干嘛……'}, True),
            ):
                ctx.event.message = Message([MessageSegment(kind, data)])
                if not group:
                    ctx.event.get_plaintext = ctx.event.message.extract_plain_text
                self.assertEqual(self.sticker._claims(ctx.event), claimed)
                ctx.event.message += MessageSegment.text(SHARE)
                if not group:
                    ctx.event.get_plaintext = ctx.event.message.extract_plain_text
                self.assertFalse(self.sticker._claims(ctx.event))
