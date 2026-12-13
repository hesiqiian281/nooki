"""Owned sources and fake chat transports only; no persona-quality claim."""
import copy
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import nonebot
from core import behavior, chatlog, config, desktop_memory as dm
from core import memory, persona_memory_link as link, personas, desktop_recall, llm, media_usage, mode_policy
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, B, SCOPE, Request


class ReplyPolicyTests(unittest.TestCase):
    def test_social_questions_are_not_automatically_work_plans(self):
        for mode in ('hybrid', 'companion'):
            for text in ('你现在在干嘛？', '让你写你真写啊？', '你有web开发学习的经验吗',
                         '那我下午干什么呢', '认真问，列表和元组怎么选？'):
                with self.subTest(mode=mode, text=text):
                    plan = behavior.response_plan(behavior.classify_event(text), mode=mode)
                    self.assertNotEqual(plan['length'], 'conclusion')
                    block = behavior.prompt_block(dict(mode=mode, event_kind='question', reply_plan=plan))
                    self.assertNotIn('下一步', block)
                    self.assertIn('认真求助', block)

    def test_work_questions_keep_actionable_answers(self):
        plan = behavior.response_plan('question', mode='work')
        self.assertEqual(plan['length'], 'conclusion')
        self.assertIn('下一步', behavior.prompt_block(dict(mode='work', reply_plan=plan)))


class SourceTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.qq = importlib.import_module('plugins.deepseek_chat')
        cls.commands = importlib.import_module('plugins.memory_cmd')
        cls.app = importlib.import_module('plugins.desktop_app')

    def setUp(self):
        super().setUp()
        personas.bind('private:12345', A, drop_history=False)
        self.mutate('qq_link', qq_user='12345', unified=True)
        self.ctx = SimpleNamespace(text='我喜欢咖啡', key='private:12345', hist_key='private:12345',
            user_id='12345', is_group=False, state={'chat_persona_id': A},
            event=SimpleNamespace(message_id=17, message=[]), envelope=SimpleNamespace(has_quote=False))

    def receive(self, text='我喜欢咖啡'):
        self.ctx.text = text
        self.qq._receive_chat_input(self.ctx, text, '合成人')
        return self.ctx.state.get('qq_memory_source')

    def auto(self, text='我喜欢咖啡', **kw):
        return link.write(self.identity, text, source='auto', qq_user='12345',
                          source_event=self.ctx.state.get('qq_memory_source'), **kw)

    async def test_real_marker_wiring_keeps_extraction_below_user_confirmation(self):
        self.receive()
        with patch.object(self.commands, '_model_memory_enabled', return_value=True):
            await self.commands.on_important('我喜欢咖啡', self.ctx)
        fact = dm.view(self.identity)['facts'][0]
        self.assertEqual(fact['source'], 'auto')
        self.assertEqual(fact['evidence'], 'extracted')
        self.assertEqual(fact['review_status'], 'unreviewed')
        self.assertLess(fact['confidence'], .95)
        self.assertFalse(fact.get('desktop_pinned', False))
        source = fact['desktop_provenance']
        self.assertEqual(source['origin'], 'qq_auto')
        self.assertEqual(source['scope'], self.ctx.key)
        self.assertEqual(source['quote'], '我喜欢咖啡')
        self.assertTrue(source['message_id'])
        self.assertTrue(source['source_hash'])
        recall = desktop_recall.select(self.identity, '咖啡')
        self.assertIn('模型提取，尚未确认', recall['related'])
        self.assertEqual(recall['pinned'], '')

    def test_missing_or_fabricated_source_and_invented_content_are_atomic_rejections(self):
        for source in (None, {}, {'quote': '我喜欢咖啡'}):
            before = copy.deepcopy(memory._load())
            with self.subTest(source=source), self.assertRaises(ValueError):
                link.write(self.identity, '我喜欢咖啡', source='auto', qq_user='12345', source_event=source)
            self.assertEqual(memory._load(), before)
        self.receive()
        before = copy.deepcopy(memory._load())
        with self.assertRaises(ValueError): self.auto('我喜欢红茶')
        self.assertEqual(memory._load(), before)

    def test_explicit_same_text_confirmation_promotes_only_that_fact(self):
        self.receive()
        extracted = self.auto()
        self.receive('我喜欢自行车')
        other = self.auto('我喜欢自行车')
        confirmed = link.write(self.identity, '我喜欢咖啡', qq_user='12345')
        self.assertEqual(confirmed['id'], extracted['id'])
        self.assertEqual(confirmed['source'], 'manual')
        self.assertEqual(confirmed['evidence'], 'confirmed')
        self.assertEqual(confirmed['review_status'], 'confirmed')
        self.assertEqual(next(r for r in dm.view(self.identity)['facts'] if r['id'] == other['id'])['evidence'], 'extracted')
        self.receive()
        self.auto()
        self.assertEqual(next(r for r in dm.view(self.identity)['facts'] if r['id'] == confirmed['id'])['source'], 'manual')

    def test_clear_rebind_role_edit_and_source_mutation_revoke_proof(self):
        for change in ('clear', 'rebind', 'role', 'edit', 'source'):
            with self.subTest(change=change):
                self.mutate('qq_link', qq_user='12345', unified=True)
                personas.bind('private:12345', A, drop_history=False)
                self.receive()
                if change == 'clear': chatlog.clear(self.ctx.key)
                elif change == 'rebind': self.mutate('qq_link', qq_user='54321', unified=True)
                elif change == 'role': personas.bind(self.ctx.key, B, drop_history=False)
                elif change == 'edit': personas.update(A, text='新角色内容')
                else: chatlog._load()[self.ctx.key]['messages'][-1]['content'] = '被改写原话'
                before = copy.deepcopy(memory._load())
                with self.assertRaises(ValueError): self.auto()
                self.assertEqual(memory._load(), before)

    def test_no_save_quote_and_media_do_not_create_auto_sources(self):
        for text, flag in (('别记住这句话：我喜欢咖啡', ''), ('我喜欢咖啡', 'has_quote'),
                           ('我喜欢咖啡', 'has_image'), ('我喜欢咖啡', 'has_file')):
            self.ctx.envelope = SimpleNamespace(has_quote=False, **({flag: True} if flag != 'has_quote' and flag else {}))
            if flag == 'has_quote': self.ctx.envelope.has_quote = True
            self.receive(text)
            with self.assertRaises(ValueError): self.auto()

    def test_automatic_correction_cannot_override_confirmed_and_failure_never_publishes(self):
        self.mutate(text='我喜欢咖啡')
        self.receive('我喜欢红茶')
        before = copy.deepcopy(memory._load())
        with self.assertRaises(ValueError): self.auto('我喜欢红茶', keyword='咖啡')
        self.assertEqual(memory._load(), before)
        self.receive('我喜欢自行车')
        with patch.object(dm.jsonstore, 'dump', side_effect=OSError('owned write fault')):
            with self.assertRaises(OSError): self.auto('我喜欢自行车')
        self.assertEqual(memory._load(), before)

    def test_desktop_explicit_confirmation_and_correction_upgrade_extraction(self):
        self.receive()
        fact = self.auto()
        confirmed = self.mutate(text='我喜欢咖啡')
        self.assertEqual(confirmed['id'], fact['id'])
        self.assertEqual(dm.view(self.identity)['facts'][0]['evidence'], 'confirmed')
        self.receive('我喜欢自行车')
        second = self.auto('我喜欢自行车')
        self.mutate('correct', id=second['id'], text='我喜欢跑步')
        self.assertEqual(next(r for r in dm.view(self.identity)['facts'] if r['id'] == second['id'])['evidence'], 'confirmed')

    def test_old_auto_confirmed_rows_are_protected_without_bulk_migration(self):
        self.mutate(text='我喜欢咖啡')
        memory._load()['facts'][0]['source'] = 'auto'  # old affected row
        self.receive('我喜欢红茶')
        before = copy.deepcopy(memory._load())
        with self.assertRaises(ValueError): self.auto('我喜欢红茶', keyword='咖啡')
        self.assertEqual(memory._load(), before)

    def test_provenance_failure_keeps_plain_chat_and_disables_auto_write(self):
        with patch.object(link, 'capture_source', side_effect=ValueError('owned capture fault')):
            self.receive()
        self.assertEqual(chatlog.recent(self.ctx.key, for_model=False)[-1]['content'], '我喜欢咖啡')
        self.assertIsNone(self.ctx.state.get('qq_memory_source'))
        with self.assertRaises(ValueError): self.auto()

    def test_expired_source_and_wrong_actor_cannot_publish(self):
        proof = self.receive()
        with patch.object(link.time, 'time', return_value=proof.captured_at + 301):
            with self.assertRaises(ValueError): self.auto()
        with self.assertRaises(ValueError):
            link.write(self.identity, '我喜欢咖啡', source='auto', qq_user='54321', source_event=proof)

    def test_group_and_unbound_input_cannot_issue_same_persona_proof(self):
        self.ctx.is_group = True
        self.assertIsNone(self.receive())
        self.ctx.is_group = False
        self.mutate('qq_link', qq_user='')
        self.assertIsNone(self.receive())

    async def test_desktop_final_request_without_relation_opt_in_stays_social(self):
        with (patch.object(self.app, '_APP_TOKEN', 'test-token'),
              patch.object(self.app.clock, 'context', return_value='合成时间'),
              patch.object(self.app.chat_compaction, 'schedule_if_needed'),
              patch.object(self.app.desktop_memory, 'enqueue', return_value=False),
              patch.object(config, 'DESKTOP_MEMORY_INTENT_ENABLED', False),
              patch.object(self.app._CHAT_SERVICE, 'generate', AsyncMock(return_value=ChatResponse('在呢。', 'desktop', SCOPE))) as model):
            for mode in ('hybrid', 'companion', 'work'):
                result = await self.app._send_chat(Request(dict(persona_id=A, text='你有web开发学习的经验吗',
                    request_id='ph1-' + mode, mode=mode)))
                self.assertTrue(result['ok'], result)
                request = model.await_args.args[0]
                self.assertEqual('先说结论，再补必要的下一步。' in request.system, mode == 'work')
                self.assertIn('没有对应能力', request.system)
                self.assertEqual(request.text, '你有web开发学习的经验吗')

    async def test_actual_qq_handler_and_desktop_reach_http_wire_with_social_intent(self):
        class WireCaptured(BaseException): pass
        captured = []
        client = MagicMock()
        client.__aenter__ = AsyncMock(return_value=client)
        client.__aexit__ = AsyncMock(return_value=False)
        async def post(url, **kwargs):
            captured.append(kwargs['json'])
            raise WireCaptured()
        client.post = AsyncMock(side_effect=post)
        self.ctx.bot = SimpleNamespace(self_id='99999', call_api=AsyncMock(return_value={}))
        self.ctx.group_id = ''
        self.ctx.mem_key = self.ctx.key
        self.ctx.mem_keys = [self.ctx.key]
        self.ctx.finish = AsyncMock()
        self.ctx.text = '你有web开发学习的经验吗'
        self.ctx.envelope = SimpleNamespace(has_quote=False, has_image=False, has_sticker=False,
            has_file=False, has_voice=False, has_video=False, file_names=[], quoted_segments=[], quoted_text='')
        self.ctx.event.reply = None
        from core import prompt_context
        from core.chat_service import ChatService
        with (patch.multiple(config, PROVIDER='deepseek', MODEL='fixture', BASE_URL='https://fixture.invalid',
                  API_KEY='fixture-only', WEATHER_ENABLED=False, CLOCK_ENABLED=False, TELL_SPEAKER=False,
                  DESKTOP_MEMORY_INTENT_ENABLED=False),
              patch.object(llm.httpx, 'AsyncClient', return_value=client),
              patch.object(llm, '_SEMAPHORE', None), patch.object(llm.usage, 'over_budget', return_value=False),
              patch.object(llm.usage, 'record'), patch.object(media_usage, 'note_llm_usage'),
              patch.object(prompt_context.life, 'compact_context', return_value=''),
              patch.object(self.qq.FEATURE, 'setting', return_value=0),
              patch.object(self.qq.names, 'friend_name', AsyncMock(return_value='合成人')),
              patch.object(self.qq, '_CHAT_SERVICE', ChatService()),
              patch.object(self.app, '_APP_TOKEN', 'test-token'),
              patch.object(self.app, '_CHAT_SERVICE', ChatService()),
              patch.object(self.app.clock, 'context', return_value='合成时间'),
              patch.object(self.app.chat_compaction, 'schedule_if_needed')):
            for mode in ('hybrid', 'companion', 'work'):
                self.ctx.state = {'batch_done': True}
                with patch.object(mode_policy, 'resolve', return_value=(mode, '', '小鲸')):
                    with self.assertRaises(WireCaptured): await self.qq._handle_chat_turn(self.ctx)
                with self.assertRaises(WireCaptured):
                    await self.app._send_chat(Request(dict(persona_id=A, text=self.ctx.text,
                        request_id='ph1-wire-' + mode, mode=mode)))
                for payload in captured[-2:]:
                    system = payload['messages'][0]['content']
                    self.assertEqual('先说结论，再补必要的下一步。' in system, mode == 'work')
                    self.assertIn('稳定身份A', system)
                    self.assertEqual(payload['messages'][-1]['content'], self.ctx.text)
                    self.assertEqual(payload['model'], 'fixture')
            self.assertEqual(client.post.await_count, 6)


if __name__ == '__main__': unittest.main()
