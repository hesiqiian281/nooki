import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch
from core import desktop_daily_delivery as d


class DailyTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.path=Path(self.tmp.name)/'inbox.json';self.inbox=d.DesktopInbox(self.path)
        self.p=d.Principal('local-user','p_12345678','desktop:local-user:persona:p_12345678')
        self.other=d.Principal('local-user','p_87654321','desktop:local-user:persona:p_87654321')
        self.now=datetime(2026,11,12,10,0).timestamp()

    def create(self):
        return self.inbox.create_reminder(self.p,'今天11点','吃饭','approved-1',now=self.now)

    def test_owned_cancel_rejects_unknown_other_and_repeat_without_write(self):
        source = self.create()['source']
        before = self.path.read_bytes()
        with patch.object(d.jsonstore, 'dump', side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.inbox.cancel_reminder(self.other, source), {'status': 'not_found'})
            self.assertEqual(self.inbox.cancel_reminder(self.p, 'missing'), {'status': 'not_found'})
        self.assertEqual(before, self.path.read_bytes())
        self.assertEqual(self.inbox.cancel_reminder(self.p, source), {'status': 'cancelled', 'source': source})
        with patch.object(d.jsonstore, 'dump', side_effect=AssertionError('unexpected write')):
            self.assertEqual(self.inbox.cancel_reminder(self.p, source), {'status': 'not_found'})
        self.assertEqual(self.inbox._load()['cancelled'], {})
        self.assertEqual(d.DesktopInbox(self.path).poll_due(self.p, now=self.now+3601), [])

    def test_owned_cancel_queued_and_presented_or_expired(self):
        source = self.create()['source']
        event = self.inbox.poll_due(self.p, now=self.now+3601)[0]
        self.assertEqual(self.inbox.cancel_reminder(self.p, source)['status'], 'cancelled')
        self.assertEqual(self.inbox.acknowledge_presented(self.p, event['event_id'], now=self.now+3602)['status'], 'cancelled')
        for operation, terminal in [('presented-case', 'presented'), ('expired-case', 'expired')]:
            row = self.inbox.create_reminder(self.p, '11:00', 'test', operation, now=self.now)
            events = self.inbox.poll_due(self.p, now=self.now+3601)
            if terminal == 'presented':
                self.inbox.acknowledge_presented(self.p, events[0]['event_id'], now=self.now+3602)
            else:
                self.inbox.poll_due(self.p, now=self.now+13*3600)
            with patch.object(d.jsonstore, 'dump', side_effect=AssertionError('unexpected write')):
                self.assertEqual(self.inbox.cancel_reminder(self.p, row['source']), {'status': 'not_found'})

    def test_owned_cancel_concurrent_ack_has_one_terminal_winner(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        source = self.create()['source']
        event = self.inbox.poll_due(self.p, now=self.now+3601)[0]
        barrier = Barrier(2)
        def cancel():
            barrier.wait()
            return d.DesktopInbox(self.path).cancel_reminder(self.p, source)
        def acknowledge():
            barrier.wait()
            return d.DesktopInbox(self.path).acknowledge_presented(self.p, event['event_id'], now=self.now+3602)
        with ThreadPoolExecutor(max_workers=2) as pool:
            a = pool.submit(cancel); b = pool.submit(acknowledge)
            cancelled, ack = a.result(), b.result()
        status = self.inbox.list_reminders(self.p)[0]['status']
        self.assertIn(status, {'presented', 'cancelled'})
        self.assertEqual(ack['status'], status)
        self.assertEqual(cancelled['status'], 'cancelled' if status == 'cancelled' else 'not_found')
        self.assertEqual(self.inbox.pending(self.p, now=self.now+3603), [])

    def test_create_idempotent_arguments_bound(self):
        first=self.create();self.assertEqual(first,self.create())
        with self.assertRaises(ValueError):
            self.inbox.create_reminder(self.p,'今天11点','不同内容','approved-1',now=self.now)
        self.assertEqual(len(self.inbox.list_reminders(self.p)),1)
        self.assertEqual(self.inbox.list_reminders(self.other),[])

    def test_restart_poll_stable_id_until_ack_then_no_replay(self):
        self.create();now=self.now+3601
        rows=self.inbox.poll_due(self.p,now=now);self.assertEqual(len(rows),1)
        restored=d.DesktopInbox(self.path)
        self.assertEqual(rows,restored.poll_due(self.p,now=now))
        self.assertEqual(restored.acknowledge_presented(self.other,rows[0]['event_id'],now=now)['status'],'not_found')
        self.assertEqual(restored.acknowledge_presented(self.p,rows[0]['event_id'],now=now)['status'],'presented')
        self.assertEqual(d.DesktopInbox(self.path).poll_due(self.p,now=now),[])
        self.assertEqual(self.inbox.list_reminders(self.p)[0]['status'],'presented')

    def test_cancel_before_and_after_queue(self):
        r=self.create();self.inbox.cancel_source(self.p,r['source'])
        self.assertEqual(self.inbox.poll_due(self.p,now=self.now+3601),[])
        self.assertEqual(self.create()['status'],'cancelled')

    def test_late_window_and_expiry(self):
        self.create();rows=self.inbox.poll_due(self.p,now=self.now+7200)
        self.assertTrue(rows[0]['late'])
        self.assertEqual(self.inbox.poll_due(self.p,now=self.now+13*3600),[])
        self.assertEqual(self.inbox.list_reminders(self.p)[0]['status'],'expired')

    def test_no_delivery_receipt_without_ack(self):
        self.create();rows=self.inbox.poll_due(self.p,now=self.now+3601)
        self.assertEqual(rows[0]['status'],'queued')
        self.assertEqual(self.inbox.list_reminders(self.p)[0]['status'],'queued')

    def test_no_wrong_actor_group_or_qq_mirroring(self):
        for p in (d.Principal('other','p_12345678',self.p.scope),d.Principal('local-user',self.p.persona,'group:12345')):
            with self.assertRaises(ValueError):self.inbox.pending(p,now=self.now)
        with self.assertRaises(ValueError):self.inbox.enqueue_reminder(self.p,{'id':'r_x','scope':'private:12345','text':'x','occurrence':'2026-11-12T10:00'},now=self.now)

    def test_sticker_only_catalog_id(self):
        self.assertEqual(d.sticker_payload('happy_1',{'happy_1'})['asset_id'],'happy_1')
        for value in ('../secret','https://x','file:///tmp/key','data:image/png;base64,xx','unknown'):
            with self.assertRaises(ValueError):d.sticker_payload(value,{'happy_1'})

    def test_proactive_default_off_quiet_idle_and_cooldown(self):
        kwargs=dict(now=self.now,last_activity=self.now-4000,local_hour=10)
        self.assertEqual(self.inbox.enqueue_proactive(self.p,'hi',**kwargs)['status'],'disabled')
        policy=d.ProactivePolicy(enabled=True)
        self.assertEqual(self.inbox.enqueue_proactive(self.p,'hi',policy=policy,**{**kwargs,'local_hour':23})['status'],'quiet_or_active')
        self.assertEqual(self.inbox.enqueue_proactive(self.p,'hi',policy=policy,**{**kwargs,'last_activity':self.now})['status'],'quiet_or_active')
        self.assertEqual(self.inbox.enqueue_proactive(self.p,'hi',policy=policy,**kwargs)['status'],'queued')
        self.assertEqual(self.inbox.enqueue_proactive(self.p,'hi again',policy=policy,**kwargs)['status'],'cooldown')

    def test_write_failure_cannot_claim_created(self):
        with patch.object(d.jsonstore,'dump',side_effect=OSError('owned fail')):
            with self.assertRaises(OSError):self.create()
        self.assertFalse(self.path.exists())

    def test_recurring_and_past_rejected(self):
        for when in ('每天11点','今天9点','随便什么时候'):
            with self.assertRaises(ValueError):self.inbox.create_reminder(self.p,when,'内容','x',now=self.now)

    def test_frozen_confirmed_time_is_not_reinterpreted(self):
        frozen=d.preview_reminder('明天7点',now=self.now)
        row=self.inbox.create_reminder(self.p,'明天7点','上课','approved-later',now=self.now+15*3600,due_snapshot=frozen)
        self.assertEqual(row['due_at'],frozen['due_at'])

    def test_poll_ack_is_same_occurrence_after_crash_between_writes(self):
        self.create();now=self.now+3601
        original=self.inbox._change;count=0
        def crash_after_queue(action):
            nonlocal count
            count+=1
            if count==2:raise OSError('power loss after queue')
            return original(action)
        with patch.object(self.inbox,'_change',side_effect=crash_after_queue):
            with self.assertRaises(OSError):self.inbox.poll_due(self.p,now=now)
        rows=d.DesktopInbox(self.path).poll_due(self.p,now=now)
        self.assertEqual(len(rows),1)

    def test_cancel_after_queue_never_acknowledges_presented(self):
        receipt=self.create();now=self.now+3601
        row=self.inbox.poll_due(self.p,now=now)[0]
        self.inbox.cancel_source(self.p,receipt['source'])
        self.assertEqual(self.inbox.acknowledge_presented(self.p,row['event_id'],now=now)['status'],'cancelled')
        self.assertEqual(d.DesktopInbox(self.path).poll_due(self.p,now=now),[])

    def test_expired_ack_does_not_claim_presented(self):
        self.create();row=self.inbox.poll_due(self.p,now=self.now+3601)[0]
        self.assertEqual(self.inbox.acknowledge_presented(self.p,row['event_id'],now=self.now+13*3600)['status'],'expired')

    def test_corrupt_schema_is_not_overwritten(self):
        self.path.write_text('{"version":999}',encoding='utf-8')
        with self.assertRaises(ValueError):self.create()
        self.assertEqual(self.path.read_text(encoding='utf-8'),'{"version":999}')

    def test_chinese_clock_and_minutes_normalized_only_in_new_preview(self):
        self.assertEqual(d.preview_reminder('明早七点',now=self.now)['occurrence'],'2026-11-13T07:00')
        self.assertEqual(d.preview_reminder('今天下午两点二十分',now=self.now)['occurrence'],'2026-11-12T14:20')
        self.assertEqual(d.preview_reminder('明天七点半',now=self.now)['occurrence'],'2026-11-13T07:30')

    def test_relative_minutes_hours_and_minute_rounding(self):
        self.assertEqual(d.preview_reminder('十分钟后',now=self.now)['due_at'],self.now+600)
        self.assertEqual(d.preview_reminder('两小时后',now=self.now)['due_at'],self.now+7200)
        self.assertEqual(d.preview_reminder('15分钟后',now=self.now+1)['due_at'],self.now+960)
        self.assertEqual(d.preview_reminder('一小时后',now=self.now)['occurrence'],'2026-11-12T11:00')

    def test_ambiguous_past_missing_recurrence_and_excess_rejected(self):
        for phrase in ('没有时间','稍后','七点左右','今天九点','每天七点','零分钟后','-1小时后','100000小时后','一百二分钟后','七点一刻','昨天七点','999999999999999999999999999999小时后'):
            with self.subTest(phrase=phrase),self.assertRaises(ValueError):
                d.preview_reminder(phrase,now=self.now)

    def test_relative_snapshot_not_shifted_at_confirm_or_retry(self):
        raw='十分钟后';frozen=d.preview_reminder(raw,now=self.now)
        row=self.inbox.create_reminder(self.p,raw,'吃饭','relative-approved',now=self.now+120,due_snapshot=frozen)
        self.assertEqual(row['due_at'],self.now+600)
        self.assertEqual(self.inbox.create_reminder(self.p,raw,'吃饭','relative-approved',now=self.now+900,due_snapshot=frozen),row)
