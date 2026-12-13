"""Unified persona facts with owned stores; no user profile, API or QQ."""
import copy
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import patch
import nonebot

from core import desktop_memory as dm, desktop_relation as dr, memory, personas, jsonstore
from core import persona_memory_link as link, desktop_recall, chatlog, persona_chat_context
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, B


class UnifiedTests(MemoryFixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.identity = dr.capture('desktop:local-user:persona:' + A)
        personas.bind('private:12345', A, drop_history=False)

    def bind(self, unified=True, user='12345'):
        return self.mutate('qq_link', qq_user=user, unified=unified)

    def test_legacy_binding_does_not_silently_gain_writes(self):
        self.bind(False)
        self.assertIsNone(link.for_qq('private:12345', A))
        with self.assertRaises(ValueError): link.write(self.identity, '我喜欢咖啡')
        self.bind()
        self.assertEqual(link.for_qq('private:12345', A).scope, self.identity.scope)
        for scope in ('group:12345', 'private:54321', 'global'):
            self.assertIsNone(link.for_qq(scope, A))
        self.assertIsNone(link.for_qq('private:12345', B))

    def test_both_writers_reuse_same_id_and_reload(self):
        self.bind()
        first = self.mutate(text='我喜欢咖啡')['id']
        second = link.write(self.identity, '我喜欢咖啡')['id']
        self.assertEqual(first, second)
        self.assertEqual(len(memory.facts(self.identity.scope, A)), 1)
        memory.reload()
        self.assertIn('咖啡', link.qq_context('private:12345', '12345', '咖啡', persona_id=A))
        qq = link.write(self.identity, '我喜欢自行车')
        self.assertEqual(qq['scope'], self.identity.scope)
        self.assertEqual(qq['desktop_provenance']['scope'], 'private:12345')
        self.assertIn(qq['id'], [r['id'] for r in dm.view(self.identity)['facts']])

    def test_legacy_qq_alias_can_be_edited_and_deleted_from_desktop(self):
        old = memory.add('private:12345', '我喜欢咖啡', persona=A, source='manual')
        original = copy.deepcopy(memory._load()['facts'])
        self.bind()
        self.assertEqual(memory._load()['facts'], original)
        self.assertTrue(next(r for r in dm.view(self.identity)['facts'] if r['id'] == old['id'])['editable'])
        self.mutate('correct', id=old['id'], text='我喜欢红茶')
        self.assertIn('红茶', link.qq_context('private:12345', '12345', '红茶', persona_id=A))
        self.mutate('delete', id=old['id'])
        self.assertNotIn('红茶', link.qq_context('private:12345', '12345', '红茶', persona_id=A))

    def test_qq_delete_is_role_scoped_not_global_clear(self):
        self.bind()
        one = self.mutate(text='我喜欢咖啡')['id']
        other = memory.add('private:12345', '小猫喜欢咖啡', persona=B, source='manual')
        global_row = memory.add('global', '全局喜欢咖啡', source='manual')
        wrong_user = memory.add('private:54321', '别人喜欢咖啡', persona=A, source='manual')
        self.assertEqual(link.forget(self.identity, '咖啡'), 1)
        self.assertFalse(next(r for r in memory._load()['facts'] if r['id'] == one)['active'])
        for row in (other, global_row, wrong_user):
            self.assertTrue(next(r for r in memory._load()['facts'] if r['id'] == row['id']).get('active', True))

    def test_duplicate_aliases_do_not_resurrect_after_correct_or_delete(self):
        for action in ('correct', 'delete'):
            with self.subTest(action=action):
                memory._cache['facts'] = []
                self.bind()
                canonical = self.mutate(text='我喜欢咖啡')['id']
                memory.add('private:12345', '我喜欢咖啡', persona=A, source='manual')
                self.mutate(action, id=canonical, **({'text':'我喜欢红茶'} if action == 'correct' else {}))
                self.assertFalse(any(r.get('active', True) and r['text'] == '我喜欢咖啡' for r in memory._load()['facts']))

    def test_unlink_revokes_alias_access_and_late_qq_write(self):
        old = memory.add('private:12345', '我喜欢咖啡', persona=A, source='manual')
        self.bind()
        captured = link.for_qq('private:12345', A)
        self.bind(user='')
        self.assertIsNone(link.for_qq('private:12345', A))
        with self.assertRaises(ValueError): link.write(captured, '我喜欢红茶')
        with self.assertRaises(ValueError): self.mutate('delete', id=old['id'])
        self.assertEqual(desktop_recall.select(self.identity, '咖啡')['items'], [])

    def test_strict_publish_failure_no_success_or_mutation(self):
        self.bind()
        before = copy.deepcopy(memory._load())
        with patch.object(jsonstore, 'dump', side_effect=OSError('owned fault')):
            with self.assertRaises(OSError): link.write(self.identity, '我喜欢咖啡')
        self.assertEqual(memory._load(), before)
        for text in ('密码是secret', '我的病史是健康问题'):
            with self.assertRaises(ValueError): link.write(self.identity, text)

    def test_invalid_bool_and_model_cannot_overwrite_confirmed_fact(self):
        with self.assertRaises(ValueError): self.bind(unified='true')
        self.bind()
        self.mutate(text='我喜欢咖啡')
        with self.assertRaises(ValueError): link.write(self.identity, '我喜欢红茶', keyword='咖啡', source='auto')
        self.assertTrue(any(r['text'] == '我喜欢咖啡' and r.get('active', True) for r in memory._load()['facts']))

    def test_renamed_ambiguous_alias_revoked_even_for_frozen_identity(self):
        old = memory.add('private:12345', '喜欢咖啡', persona='小鲸', source='manual')
        self.bind()
        self.assertTrue(link.owns(self.identity, old))
        personas._load()['items'][1]['name'] = '小鲸'
        self.assertFalse(link.owns(self.identity, old))
        self.assertEqual(link.qq_rows(self.identity), [])

    def test_actor_rebind_revokes_captured_qq_write_and_delete(self):
        self.bind()
        identity = link.for_qq('private:12345', A)
        self.bind(user='54321')
        with self.assertRaises(ValueError): link.write(identity, '我喜欢红茶', qq_user='12345')
        with self.assertRaises(ValueError): link.forget(identity, qq_user='12345')

    def test_clear_from_either_endpoint_revokes_other_history_even_after_relink(self):
        self.bind()
        self.mutate(text='我喜欢咖啡')
        chatlog.append(self.identity.scope, 'user', '桌面还要做项目二', kind='chat')
        chatlog.append('private:12345', 'user', 'QQ还有考试', meta={'persona_id':A})
        chatlog.flush()
        self.assertIn('考试', persona_chat_context.for_desktop(self.identity))
        chatlog.clear(self.identity.scope)
        self.assertEqual(persona_chat_context.for_desktop(self.identity), '')
        self.bind(user=''); self.bind()
        self.assertEqual(persona_chat_context.for_desktop(self.identity), '')
        self.assertTrue(any(r['text'] == '我喜欢咖啡' for r in dm.view(self.identity)['facts']))


class Stop(Exception):
    pass


class QQWiringTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init(_env_file=())
        cls.commands = importlib.import_module('plugins.memory_cmd')
        cls.chat = importlib.import_module('plugins.deepseek_chat')

    def setUp(self):
        super().setUp()
        personas.bind('private:12345', A, drop_history=False)
        self.mutate('qq_link', qq_user='12345', unified=True)
        self.messages = []
        async def finish(text):
            self.messages.append(text)
            raise Stop()
        self.ctx = SimpleNamespace(text='', key='private:12345', hist_key='private:12345',
            mem_key='private:12345', mem_keys=['private:12345'], user_id='12345',
            is_group=False, state={'chat_persona_id':A}, finish=finish)

    async def command(self, text):
        self.ctx.text = text
        with self.assertRaises(Stop): await self.commands.handle(self.ctx)

    async def test_real_qq_commands_save_edit_show_delete_same_desktop_facts(self):
        await self.command('帮我记一下：我喜欢咖啡')
        self.assertIn('桌面', self.messages[-1])
        self.assertIn('咖啡', dm.view(self.identity)['facts'][0]['text'])
        await self.command('更正记忆：咖啡 => 我喜欢红茶')
        self.assertTrue(any(r.get('active', True) and r['text'] == '我喜欢红茶' for r in dm.view(self.identity)['facts']))
        await self.command('看记忆')
        self.assertIn('红茶', self.messages[-1])
        await self.command('忘记 红茶')
        self.assertFalse(any(r.get('active', True) for r in dm.view(self.identity)['facts']))

    async def test_real_receive_tags_and_isolates_unlinked_next_role_without_losing_failed_input(self):
        self.chat._receive_chat_input(self.ctx, '考试还没准备', 'owned')
        self.ctx.state = {'chat_persona_id':A}
        self.assertIn('考试还没准备', str(self.chat._receive_chat_input(self.ctx, '在吗', 'owned')))
        self.ctx.state = {'chat_persona_id':B}
        self.assertEqual(self.chat._receive_chat_input(self.ctx, '小猫在吗', 'owned'), [])
        chatlog.flush()
        self.assertEqual([r['meta']['persona_id'] for r in chatlog.recent(self.ctx.key, for_model=False, include_meta=True)], [A,A,B])

    async def test_prompt_assembly_and_desktop_assembly_include_actual_other_endpoint_context(self):
        from core import prompt_context
        chatlog.append(self.identity.scope, 'user', '桌面聊到项目二还没做', kind='chat')
        chatlog.append(self.ctx.key, 'user', 'QQ聊到考试还没准备', meta={'persona_id':A})
        chatlog.flush()
        with patch.object(prompt_context.config, 'WEATHER_ENABLED', False):
            parts = await prompt_context.context_parts(None, self.ctx.key, self.ctx.user_id,
                self.identity.name, '在吗', persona_id=A, include_speaker=False)
        self.assertIn('项目二', str([p for p in parts if p['name'] == '同角色跨端近况']))
        recall = desktop_recall.select(self.identity, '考试')
        built = desktop_recall.assemble(self.identity, 'owned base', recall,
            cross_channel=persona_chat_context.for_desktop(self.identity))
        self.assertIn('考试', built)
        self.assertLessEqual(recall['report']['blocks']['cross_channel']['chars'], 3000)


if __name__ == '__main__': unittest.main()
