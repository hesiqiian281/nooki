"""Synthetic cards and actual three-channel request assembly; no live model or QQ."""
import copy
import importlib
import json
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, MagicMock, patch

import nonebot
from nonebot.adapters.onebot.v11 import GroupMessageEvent, Message, MessageSegment

from core import config, prompt, personas, llm, media_usage, mode_policy, chatlog, memory, runtime
from core import prompt_context
from core.chat_service import ChatService
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, B, Request

FIXTURES = Path(__file__).resolve().parents[1] / 'scripts' / 'fixtures'


def cards():
    return json.loads((FIXTURES / 'companion-personas-v1.json').read_text(encoding='utf-8'))['personas']


class AssemblyTests(unittest.TestCase):
    def setUp(self):
        from contextlib import ExitStack
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(config, 'SYSTEM_PROMPT', '合成总纲，不是真实配置。'))
        self.stack.enter_context(patch.object(prompt.memes, 'tags', return_value=[]))
        self.features = self.stack.enter_context(patch.object(prompt.feature, 'prompt_fragments', return_value='合成功能协议'))

    def test_preview_and_actual_order_are_equal_for_two_cards_three_channels_three_modes(self):
        for card in cards():
            original = copy.deepcopy(card)
            for channel in ('desktop', 'qq_private', 'qq_group'):
                for mode in ('hybrid', 'companion', 'work'):
                    with self.subTest(card=card['id'], channel=channel, mode=mode):
                        kwargs = dict(mode=mode, desktop=channel == 'desktop', is_group=channel == 'qq_group',
                                      persona_snapshot=card, memory='合成记忆资料', context='合成时钟与状态')
                        view = prompt.source_of(**kwargs)
                        actual = prompt.system_prompt(**kwargs)
                        self.assertEqual(actual, view['system'])
                        self.assertEqual(actual, ''.join(p['text'] for p in view['parts'] if not p.get('preview_only')))
                        self.assertTrue(actual.endswith(prompt._STYLE_GATE))
                        self.assertEqual(actual.count(prompt._SOCIAL_CONTRACT), int(mode != 'work'))
                        self.assertEqual(prompt._PRIVATE_CHAT_GATE in actual, channel != 'qq_group' and mode != 'work')
                        self.assertEqual(prompt._GROUP_STYLE_GUIDE in actual, channel == 'qq_group')
                        self.assertEqual('合成功能协议' in actual, channel != 'desktop')
                        self.assertIn(card['card']['identity'], actual)
                        foreign = next(c for c in cards() if c['id'] != card['id'])
                        self.assertNotIn(foreign['card']['voice'], actual)
            self.assertEqual(card, original)

    def test_snapshot_assembly_never_fetches_live_persona_or_anchor(self):
        with (patch.object(prompt, 'persona', side_effect=AssertionError('live role lookup')),
              patch.object(prompt, 'persona_name', side_effect=AssertionError('live role name')),
              patch.object(prompt, 'persona_anchor', side_effect=AssertionError('live role anchor')),
              patch.object(personas, 'group_style', side_effect=AssertionError('live group role'))):
            for group in (False, True):
                view = prompt.source_of(mode='hybrid', is_group=group, persona_snapshot=cards()[0])
                self.assertIn('鲸鱼娘候选', view['system'])

    def test_periodic_and_group_hints_are_preview_only_not_base_or_user_text(self):
        with (patch.object(prompt, 'persona', return_value='合成角色正文'),
              patch.object(prompt, 'persona_name', return_value='合成角色'),
              patch.object(prompt, 'persona_anchor', return_value='周期锚'),
              patch.object(personas, 'group_style', return_value='角色群内分寸')):
            view = prompt.source_of(mode='hybrid', is_group=True)
            hints = [p for p in view['parts'] if p.get('preview_only')]
            self.assertEqual(len(hints), 2)
            self.assertNotIn('周期锚', view['system'])
            self.assertNotIn('角色群内分寸', view['system'])
            self.assertEqual(view['system'], prompt.system_prompt(mode='hybrid', is_group=True))
            actual = prompt.with_turn_context(view['system'], hints[0]['text'], hints[1]['text'])
            self.assertIn('角色群内分寸', actual)
            self.assertTrue(actual.endswith(prompt._STYLE_GATE))

    def test_desktop_has_no_qq_actions_and_work_filter_remains_authoritative(self):
        self.features.reset_mock()
        view = prompt.source_of(mode='work', desktop=True, persona_snapshot=cards()[0])
        self.features.assert_not_called()
        self.assertNotIn(prompt._MARKER_PROTOCOL, view['system'])
        self.assertIn('除非本应用针对当前请求返回明确成功结果', view['system'])
        with patch.object(prompt.feature, 'all_features', return_value=[SimpleNamespace(name='chat'), SimpleNamespace(name='relation')]):
            prompt.system_prompt(mode='work', persona_snapshot=cards()[0])
            self.assertEqual(self.features.call_args.kwargs['allowed_names'], {'chat'})
        prompt.system_prompt(mode='companion', persona_snapshot=cards()[0])
        self.assertEqual(self.features.call_args.kwargs['allowed_names'], {'chat', 'relation', 'promise'})

    def test_free_text_compatibility_and_no_forced_candidate_replacement(self):
        raw = '  独立原卡\n保持原来的表达。  '
        self.assertEqual(personas.render({'text': raw}), raw)
        actual = prompt.system_prompt(mode='hybrid', desktop=True, persona_snapshot={'name': '原卡', 'text': raw})
        self.assertIn(raw, actual)
        self.assertNotIn('鲸鱼娘候选', actual)
        self.assertNotIn('阿棠', actual)

    def test_review_material_is_bounded_complete_and_not_injected_as_history(self):
        data = json.loads((FIXTURES / 'companion-personas-v1.json').read_text(encoding='utf-8'))
        cases = json.loads((FIXTURES / 'companion-dialogues-v1.json').read_text(encoding='utf-8'))
        self.assertFalse(data['auto_apply'])
        self.assertEqual({c['id'] for c in cases['cases']}, {f'T{i:02d}' for i in range(1, 19)})
        for card in data['personas']:
            self.assertEqual(card['card'], personas.normalize_card(card['card']))
            self.assertLessEqual(len(card['card']['examples']), 6)
        for case in cases['cases']:
            self.assertGreaterEqual(len(case['turns']), 2)
            self.assertTrue(case['setup'] and case['expect'] and case['avoid'])
        value = prompt.system_prompt(mode='hybrid', desktop=True, persona_snapshot=data['personas'][0])
        self.assertNotIn(cases['cases'][7]['setup'], value)


class ChannelWireTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.qq = importlib.import_module('plugins.deepseek_chat')
        cls.app = importlib.import_module('plugins.desktop_app')

    def setUp(self):
        super().setUp()
        for index, card in enumerate(cards()):
            card['id'] = (A, B)[index]
            personas._cache['items'][index] = card
        self.text = '刚才只是吐槽，现在认真问列表和元组怎么选？'
        self.bot = SimpleNamespace(self_id='99999', call_api=AsyncMock(return_value={}))

    def context(self, group=False, to_me=True):
        message = Message([MessageSegment.at(99999 if to_me else 11111), MessageSegment.text(self.text)])
        event = (GroupMessageEvent(time=1793876400, self_id=99999, post_type='message',
            message_type='group', sub_type='normal', message_id=25, group_id=77777, user_id=12345,
            message=message, raw_message=str(message), font=0,
            sender={'user_id':12345, 'nickname':'合成人', 'card':'合成人'}, to_me=to_me)
            if group else SimpleNamespace(message_id=24, user_id=12345, self_id=99999, message=[], reply=None))
        key = 'group:77777' if group else 'private:12345'
        return SimpleNamespace(bot=self.bot, event=event, key=key,
            hist_key=key + ':12345' if group else key, mem_key=key, mem_keys=[key],
            user_id='12345', group_id='77777' if group else '', is_group=group, text=self.text,
            state={'batch_done':True}, finish=AsyncMock(),
            envelope=SimpleNamespace(has_quote=False, has_image=False, has_sticker=False, has_file=False,
                has_voice=False, has_video=False, file_names=[], quoted_segments=[], quoted_text=''))

    async def test_actual_handlers_reach_http_for_all_channels_modes_and_distinct_cards(self):
        class WireCaptured(BaseException): pass
        captured = []
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        async def post(url, **kw):
            captured.append(copy.deepcopy(kw['json']))
            raise WireCaptured()
        client.post = AsyncMock(side_effect=post)
        self.wire_review = []  # Only this fixed synthetic matrix, never a runtime logger.
        memory._cache['facts'] = [{'id':'wire-private', 'scope':'private:12345',
            'persona':A, 'text':'只在本人私聊出现的合成紫色茶杯', 'important':True}]
        patches = (patch.multiple(config, SYSTEM_PROMPT='合成总纲。', PROVIDER='deepseek', MODEL='fixture',
                BASE_URL='https://fixture.invalid', API_KEY='fixture-only', CLOCK_ENABLED=True,
                WEATHER_ENABLED=False, TELL_SPEAKER=True, DESKTOP_MEMORY_INTENT_ENABLED=False),
              patch.object(llm.httpx, 'AsyncClient', return_value=client), patch.object(llm, '_SEMAPHORE', None),
              patch.object(llm.usage, 'over_budget', return_value=False), patch.object(llm.usage, 'record'),
              patch.object(media_usage, 'note_llm_usage'),
              patch.object(prompt_context.life, 'compact_context', return_value=''),
              patch.object(self.qq.FEATURE, 'setting', return_value=0),
              patch.object(runtime, 'group_need_at', return_value=True),
              patch.object(self.qq.names, 'friend_name', AsyncMock(return_value='合成人')),
              patch.object(self.qq.names, 'member_name', AsyncMock(return_value='合成人')),
              patch.object(self.qq.names, 'group_name', AsyncMock(return_value='合成群')),
              patch.object(self.qq, '_CHAT_SERVICE', ChatService()),
              patch.object(self.app, '_CHAT_SERVICE', ChatService()), patch.object(self.app, '_APP_TOKEN', 'test-token'),
              patch.object(self.app.clock, 'context', return_value='2026-11-05 19:00 +08:00（合成固定时间）'),
              patch.object(self.app.chat_compaction, 'schedule_if_needed'))
        for managed in patches:
            self.stack.enter_context(managed)
        for pid in (A, B):
            role = personas.get(pid)
            foreign = personas.get(B if pid == A else A)
            for channel in ('desktop', 'qq_private', 'qq_group'):
                for mode in ('hybrid', 'companion', 'work'):
                    with self.subTest(pid=pid, channel=channel, mode=mode):
                        chatlog._cache = {}  # Identical empty history start for every sample.
                        before = len(captured)
                        if channel == 'desktop':
                            with self.assertRaises(WireCaptured):
                                await self.app._send_chat(Request(dict(persona_id=pid, text=self.text,
                                    request_id=f'sync-{pid}-{mode}', mode=mode)))
                        else:
                            ctx = self.context(channel == 'qq_group')
                            personas.bind(ctx.key, pid, drop_history=False)
                            with patch.object(mode_policy, 'resolve', return_value=(mode, '', role['name'])):
                                with self.assertRaises(WireCaptured): await self.qq._handle_chat_turn(ctx)
                        self.assertEqual(len(captured), before + 1)
                        system = captured[-1]['messages'][0]['content']
                        self.assertIn(role['card']['voice'], system)
                        self.assertNotIn(foreign['card']['voice'], system)
                        self.assertEqual(prompt._SOCIAL_CONTRACT in system, mode != 'work')
                        self.assertEqual('先说结论，再补必要的下一步。' in system, mode == 'work')
                        self.assertNotIn('参与就简短自然，不分析动机、不解释判断', system)
                        self.assertTrue(system.endswith(prompt._STYLE_GATE))
                        self.assertEqual(captured[-1]['messages'][-1]['content'], self.text)
                        self.assertEqual(captured[-1]['model'], 'fixture')
                        self.assertEqual(prompt._GROUP_STYLE_GUIDE in system, channel == 'qq_group')
                        self.assertIn('2026-11-05 19:00 +08:00', system)
                        self.wire_review.append(dict(channel=channel, mode=mode, persona_id=pid,
                            persona_name=role['name'], request=copy.deepcopy(captured[-1])))
                        if channel == 'qq_group':
                            self.assertNotIn('只在本人私聊出现的合成紫色茶杯', system)
                            self.assertIn('群聊行为', system)
                            self.assertIn('认真求助时给足必要内容', system)
        self.assertEqual(client.post.await_count, 18)
        self.bot.call_api.assert_not_awaited()

    async def test_group_not_addressed_remains_silent_and_cannot_read_private_memory(self):
        secret = '合成私聊秘密紫色茶杯'
        memory._cache['facts'] = [{'id':'private-secret', 'scope':'private:12345',
                                  'persona':A, 'text':secret, 'important':True}]
        ctx = self.context(group=True, to_me=False)
        personas.bind(ctx.key, A, drop_history=False)
        with (patch.object(runtime, 'group_need_at', return_value=True),
              patch.object(self.qq.FEATURE, 'setting', return_value=0),
              patch.object(self.qq.names, 'member_name', AsyncMock(return_value='合成人')),
              patch.object(mode_policy, 'resolve', return_value=('hybrid', '', '鲸鱼娘候选')),
              patch.object(self.qq._CHAT_SERVICE, 'generate', AsyncMock()) as generate):
            await self.qq._handle_chat_turn(ctx)
            generate.assert_not_awaited()
        self.assertFalse(ctx.state['behavior']['should_reply'])
        self.assertNotIn(secret, str(ctx.state['behavior_hits']))
        self.assertIn(self.text, chatlog.recent(ctx.hist_key, for_model=False)[-1]['content'])


if __name__ == '__main__':
    unittest.main()
