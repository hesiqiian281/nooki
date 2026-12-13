"""Temporary synthetic stores only, no provider or QQ calls."""
import copy
from unittest.mock import patch
from test_persona_chat_context import PersonaChatContextTests, A, B, QQ, DESKTOP
from core import chatlog, config, cross_channel_archive as archive, persona_memory_link as links, memory


class ArchiveTests(PersonaChatContextTests):
    def compact(self, scope=QQ):
        with patch.object(config, 'CHATLOG_KEEP', 2):
            snap = chatlog.compaction_snapshot(scope)
            self.assertTrue(chatlog.commit_compaction(scope, snap, 'UNPROVEN_MODEL_SUMMARY'))

    def test_future_compaction_and_reload_retains_source_extracts(self):
        self.bind()
        self.store([self.row('旧项目确定先做资料检索', ago=100), self.row('好', 'assistant', ago=99), self.row('今天', ago=3), self.row('收到', 'assistant', ago=2)])
        self.compact()
        chatlog.reload()
        value = self.project()
        self.assertIn('阶段原话：旧项目确定先做资料检索', value)
        self.assertIn('来源时间', value)
        self.assertNotIn('UNPROVEN_MODEL_SUMMARY', value)
        self.assertLessEqual(len(value), 5000)

    def test_atomic_failure_restores_archive_and_messages(self):
        self.bind()
        self.store([self.row('保留原文', ago=100), self.row('答', 'assistant', ago=99), self.row('新', ago=3), self.row('答', 'assistant', ago=2)])
        before = copy.deepcopy(chatlog._load())
        with patch.object(config, 'CHATLOG_KEEP', 2):
            snap = chatlog.compaction_snapshot(QQ)
        with patch.object(chatlog.jsonstore, 'dump', side_effect=OSError('synthetic write failure')):
            with self.assertRaises(OSError):
                chatlog.commit_compaction(QQ, snap, '摘要')
        self.assertEqual(before[QQ]['messages'], chatlog._load()[QQ]['messages'])
        self.assertNotIn(archive.SLOT, chatlog._load()[QQ])

    def test_exclusions_caps_and_lexical_hits(self):
        self.bind()
        rows = [self.row('项目火箭资料检索早期决定', ago=500), self.row('私人附件', ago=499, desktop_attachment_ids='x'), self.row('sk-'+'x'*30, ago=498)]
        rows += [self.row('普通话题'+str(i), ago=400-i) for i in range(250)]
        saved = archive.capture(QQ, rows, [])
        self.assertLessEqual(len(saved), archive.MAX_ROWS)
        self.assertNotIn('私人附件', str(saved)); self.assertNotIn('sk-', str(saved))
        saved = archive.capture(QQ, [rows[0], *rows[-5:]], [])
        self.store([], **{archive.SLOT: saved})
        value = archive.render(QQ, A, qq=True, since=0, text='火箭资料检索决定是什么')
        self.assertIn('相关旧原话：项目火箭资料检索早期决定', value)
        self.assertLessEqual(len(value), archive.MAX_RENDER)

    def test_clear_recall_and_unbind_invalidate(self):
        self.bind()
        saved = archive.capture(QQ, [self.row('旧片段')], [])
        self.store([], **{archive.SLOT: saved})
        self.assertIn('旧片段', self.project())
        chatlog.clear(QQ)
        self.assertNotIn('旧片段', self.project())
        slot={archive.SLOT: saved}
        chatlog.record_recall_tombstone(slot, 'a'*32, self.now)
        self.assertNotIn(archive.SLOT, slot)
        data=copy.deepcopy(memory._load()); state=data['desktop_memory']
        links.change(state, self.identity, '')
        self.save(memory, data)
        self.assertEqual(self.project(), '')

    def test_correction_barrier_and_group_rejection(self):
        self.bind()
        saved=archive.capture(QQ, [self.row('旧决定')], [])
        self.store([self.row('更正 我选另一版', ago=1)], **{archive.SLOT: saved})
        self.assertNotIn('旧决定', self.project())
        self.assertEqual(archive.capture('group:12345', [self.row('群内容')], []), [])
        self.assertEqual(archive.capture('private:12346', [self.row('别人的')], []), [])
        self.assertEqual(archive.render(QQ, B, qq=True, since=0), '')

    def test_archive_age_and_barrier_are_checked_on_each_read(self):
        self.bind()
        saved=archive.capture(QQ, [self.row('过期样本')], [])
        self.store([], **{archive.SLOT: saved})
        self.now += archive.AGE+1
        self.assertNotIn('过期样本', self.project())

    def test_correction_survives_second_compaction_and_reload(self):
        self.bind()
        saved = archive.capture(QQ, [self.row('原来选A', ago=200)], [])
        corrected = archive.capture(QQ, [self.row('更正 我选B', ago=100)], saved)
        corrected = archive.capture(QQ, [self.row('继续讨论', ago=50)], corrected)
        self.store([], **{archive.SLOT: corrected})
        chatlog.reload()
        value = self.project()
        self.assertIn('更正 我选B', value)
        self.assertNotIn('原来选A', value)

    def test_correction_on_peer_suppresses_older_archive(self):
        self.bind()
        saved = archive.capture(QQ, [self.row('旧想法')], [])
        self.store([], **{archive.SLOT: saved})
        self.store([self.row('更正 选新方案', ago=1)], DESKTOP)
        self.assertNotIn('旧想法', self.project())

    def test_qq_actual_notice_entry_revokes_before_notice(self):
        import asyncio
        import importlib
        import nonebot
        from nonebot.adapters.onebot.v11 import FriendRecallNoticeEvent
        nonebot.init(_env_file=())
        plugin = importlib.import_module('plugins.deepseek_chat')
        self.bind()
        saved=archive.capture(QQ, [self.row('压缩前撤回原话')], [])
        self.store([self.row('近期撤回原话')], **{archive.SLOT: saved})
        event=FriendRecallNoticeEvent(time=int(self.now), self_id=98765, post_type='notice', notice_type='friend_recall', user_id=12345, message_id=42)
        with patch.object(plugin.batch, 'cancel_recalled'):
            asyncio.run(plugin._cancel_recalled_batch(event))
        self.assertEqual(self.project(), '')
        chatlog.reload()
        self.assertEqual(self.project(), '')

    def test_qq_compaction_preserves_distinct_legally_bound_personas(self):
        self.bind()
        data=copy.deepcopy(memory._load())
        data['desktop_memory']['qq_links']['desktop:local-user:persona:'+B]={'qq_user':'12345','persona_id':B,'pool_mode':'unified-v1'}
        self.save(memory,data)
        first=archive.capture(QQ,[self.row('角色A原话',pid=A)],[])
        both=archive.capture(QQ,[self.row('角色B原话',pid=B,ago=50)],first)
        self.store([],**{archive.SLOT:both})
        a=archive.render(QQ,A,qq=True,since=0)
        b=archive.render(QQ,B,qq=True,since=0)
        self.assertIn('角色A原话',a);self.assertNotIn('角色B原话',a)
        self.assertIn('角色B原话',b);self.assertNotIn('角色A原话',b)

    def test_peer_correction_survives_its_compaction(self):
        self.bind()
        old=archive.capture(QQ,[self.row('过时选择',ago=100)],[])
        corrected=archive.capture(DESKTOP,[self.row('更正 我选新版',ago=50)],[])
        self.store([],**{archive.SLOT:old})
        self.store([],DESKTOP,**{archive.SLOT:corrected})
        chatlog.reload()
        self.assertNotIn('过时选择',self.project())
