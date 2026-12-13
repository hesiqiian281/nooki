"""Owned fixtures only: private memory links, presentation parity and pacing."""
import asyncio
import copy
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import config, memory, personas, desktop_recall, persona_memory_link as link
from core import prompt, send, chat_presentation
from core import desktop_relation as dr
from test_desktop_memory import MemoryFixture
from test_desktop_relation import A, B


class LinkTests(MemoryFixture, unittest.TestCase):
    def bind(self, user='12345'):
        return self.mutate('qq_link', qq_user=user)

    def test_explicit_binding_round_trip_and_no_data_migration(self):
        self.mutate(text='我喜欢咖啡')
        old = copy.deepcopy(memory._load()['facts'])
        self.assertEqual(link.qq_context('private:12345', '12345', '咖啡'), '')
        self.bind()
        self.assertEqual(memory._load()['facts'], old)
        self.assertIn('咖啡', link.qq_context('private:12345', '12345', '咖啡'))
        memory.reload()
        self.assertEqual(link.binding(self.identity)['qq_user'], '12345')
        self.bind('')
        self.assertEqual(link.qq_context('private:12345', '12345', '咖啡'), '')

    def test_group_other_user_other_role_and_unscoped_memory_cannot_cross(self):
        self.mutate(text='我喜欢咖啡')
        self.bind()
        for scope, user in [('group:12345', '12345'), ('private:12346','12346'), ('private:12345','12346')]:
            self.assertEqual(link.qq_context(scope, user, '咖啡'), '')
        personas.bind('private:12345', B, drop_history=False)
        self.assertEqual(link.qq_context('private:12345', '12345', '咖啡'), '')
        self.assertEqual(link.qq_rows(dr.capture('desktop:local-user:persona:' + B)), [])

    def test_qq_saved_role_memory_readonly_and_unlink_removes_access(self):
        good = memory.add('private:12345', '我喜欢咖啡', persona=A, source='manual')
        memory.add('private:12345', '我喜欢茶', persona=B, source='manual')
        memory.add('private:12345', '共享咖啡', persona='', source='manual')
        memory.add('private:12346', '别人的咖啡', persona=A, source='manual')
        self.bind()
        selected = desktop_recall.select(self.identity, '咖啡')['items']
        self.assertEqual([row['id'] for row in selected], [good['id']])
        panel = self.mutate('qq_link', qq_user='12345')['view']['facts']
        row = next(row for row in panel if row['id'] == good['id'])
        self.assertFalse(row['editable'])
        with self.assertRaises(ValueError): self.mutate('delete', id=good['id'])
        self.bind('')
        self.assertEqual(desktop_recall.select(self.identity, '咖啡')['items'], [])

    def test_pending_deleted_expired_and_sensitive_do_not_cross(self):
        self.mutate(text='我喜欢咖啡')
        self.bind()
        row = memory._load()['facts'][0]
        for updates in ({'active': False}, {'review_status':'pending'}, {'expires_at':1},
                        {'desktop_sensitive':True}, {'text':'我的病史是咖啡'}):
            original = copy.deepcopy(row); row.update(updates)
            self.assertEqual(link.qq_context('private:12345', '12345', '咖啡'), '')
            row.clear(); row.update(original)

    def test_invalid_scope_account_confirmation_and_stale_binding_rejected(self):
        for user in ('', '123', 'private:12345', '12345 or 12346', 12345):
            if user == '': continue
            with self.assertRaises(ValueError): self.bind(user)
        with self.assertRaises(ValueError): self.mutate('qq_link', qq_user='12345', confirmed=False)
        state = {}
        with self.assertRaises(ValueError): link.change(state, dr.capture('desktop:local-user'), '12345')
        self.bind()
        memory._load()['desktop_memory']['qq_links'][self.identity.scope]['persona_id'] = B
        self.assertIsNone(link.binding(self.identity))


class PresentationTests(unittest.IsolatedAsyncioTestCase):
    async def test_same_sentences_and_paragraphs_as_desktop_and_slower_real_send_order(self):
        text = '终于下课了，刚才那节课确实讲得太赶了。先喘口气吧，这会儿不用急着把所有事情都做完。'
        pieces = chat_presentation.desktop_messages(text, mode='hybrid')
        self.assertGreater(len(pieces), 1)
        self.assertEqual(send._natural_chunks(text, mode='hybrid'), pieces)
        events = []
        async def deliver(_event, value): events.append(('send',str(value)))
        async def sleep(delay): events.append(('gap',delay))
        with (patch.object(config,'QQ_PLAIN_FORMAT',False), patch.object(send,'_human_bool',return_value=False),
              patch.object(send,'_human_setting',return_value=0), patch.object(send.asyncio,'sleep',side_effect=sleep)):
            result = await send.send_text(SimpleNamespace(send=deliver), SimpleNamespace(), text, mode='hybrid')
        self.assertTrue(result.complete)
        self.assertEqual([v for k,v in events if k=='send'],pieces)
        for kind, value in events:
            if kind=='gap': self.assertGreaterEqual(value,1.5); self.assertLessEqual(value,6)
        self.assertEqual([k for k,v in events], ['send','gap','send'])
        self.assertEqual(send._natural_chunks(text,mode='work'),[text])

    async def test_cancel_in_gap_never_sends_remaining_chunks(self):
        bot = SimpleNamespace(send=AsyncMock())
        with (patch.object(config,'QQ_PLAIN_FORMAT',False), patch.object(send,'_human_bool',return_value=False),
              patch.object(send.asyncio,'sleep',side_effect=asyncio.CancelledError())):
            with self.assertRaises(asyncio.CancelledError):
                await send.send_text(bot,SimpleNamespace(),'终于下课啦\n\n先好好休息一会儿')
        self.assertEqual(bot.send.await_count,1)

    def test_private_style_identical_guard_but_work_and_groups_remain_distinct(self):
        with patch.object(prompt.memes,'tags',return_value=[]):
            for desktop in (True,False):
                for mode in ('work','hybrid','companion'):
                    value=prompt.system_prompt(mode=mode,desktop=desktop,persona_text='自己的角色')
                    self.assertEqual(prompt._PRIVATE_CHAT_GATE in value,mode!='work')
                    self.assertTrue(value.endswith(prompt._STYLE_GATE))
            self.assertNotIn(prompt._PRIVATE_CHAT_GATE,prompt.system_prompt(mode='hybrid',is_group=True))


if __name__=='__main__': unittest.main()
