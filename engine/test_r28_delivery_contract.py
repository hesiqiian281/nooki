"""Synthetic-only contracts; no app bootstrap, QQ client, private store or network."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch

from core import r28_delivery_contract as d
from core.desktop_daily_delivery import Principal


class DeliveryTests(unittest.TestCase):
    def setUp(self):
        evidence = Path(__file__).resolve().parents[1] / '.runtime-cache/r27-continuation-20261112'
        evidence.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='delivery-synthetic-', dir=evidence); self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'new-r28.sqlite3'
        self.now = datetime(2026, 11, 12, 10, tzinfo=timezone.utc).timestamp()
        self.ctx = d.Context('local-user', 'p_12345678', 'desktop', 'desktop:local-user',
            'UTC', 'permission-v1', 'binding-v1', 'r28-desktop')
        self.p = Principal('local-user', 'p_12345678', 'desktop:local-user:persona:p_12345678')
        self.co = d.DeliveryCoordinator(self.path, clock=lambda: self.now)

    def snapshot(self):
        return {'due_at': self.now + 60, 'occurrence': '2026-11-12T10:01'}

    def prepare(self, source='source-1', **kwargs):
        return self.co.prepare(self.ctx, source, hashlib.sha256(source.encode()).hexdigest(),
            {'when': '一分钟后', 'text': '合成提醒'}, now=self.now, due_snapshot=self.snapshot(), **kwargs)

    def create(self, **kwargs):
        proposal = self.prepare(**kwargs)
        self.co.approve(proposal, self.ctx, now=self.now)
        return self.co.list_tasks(self.ctx)[0]

    def test_desktop_adapter_create_poll_ack_once_and_legacy_source_label(self):
        inbox = d.UnifiedDesktopInbox(self.path, coordinator=self.co, context_provider=lambda p:self.ctx)
        row = inbox.create_reminder(self.p, '一分钟后', '合成提醒', 'approved-1', now=self.now,
            due_snapshot=self.snapshot(), source_id='real-request-1', source_proof='a'*64)
        self.assertEqual(row['status'], 'scheduled')
        event = inbox.poll_due(self.p, now=self.now+61)[0]
        self.assertEqual(event['status'], 'sending')
        self.assertEqual(inbox.poll_due(self.p, now=self.now+62), [])
        ack = inbox.acknowledge_presented(self.p, event['event_id'], now=self.now+63)
        self.assertEqual(ack['status'], 'presented')
        self.assertEqual(inbox.acknowledge_presented(self.p, event['event_id'], now=self.now+64)['status'], 'presented')
        self.assertEqual(inbox.list_reminders(self.p)[0]['source_kind'], 'host_request')
        inbox.create_reminder(self.p, '一分钟后', '旧接口合成兼容', 'approved-2', now=self.now, due_snapshot=self.snapshot())
        self.assertEqual(inbox.list_reminders(self.p)[0]['source_kind'], 'legacy_operation')

    def test_opaque_approval_immutable_business_and_exact_time_zone(self):
        proposal = self.prepare()
        review = self.co.review(proposal, self.ctx)
        review['text'] = 'renderer mutation'
        self.assertEqual(self.co.review(proposal, self.ctx)['text'], '合成提醒')
        with self.assertRaises(ValueError): self.co.approve({'task_id':proposal.task_id,'approved':True}, self.ctx, now=self.now)
        with self.assertRaises(ValueError): self.co.approve(d.Proposal(proposal.task_id,proposal.nonce), self.ctx, now=self.now)
        with self.assertRaises(ValueError): self.co.approve(proposal, replace(self.ctx, permission_revision='v2'), now=self.now)
        self.assertEqual(self.co.approve(proposal, self.ctx, now=self.now)['status'],'scheduled')
        with self.assertRaises(ValueError): self.co.approve(proposal,self.ctx,now=self.now)
        with self.assertRaises(ValueError): self.co.prepare(self.ctx,'bad','b'*64,{'when':'一分钟后','text':'test','confirmed':True},now=self.now)
        with self.assertRaises(ValueError): self.co.prepare(replace(self.ctx,time_zone='UTC+08:00'),'tz','c'*64,{'when':'一分钟后','text':'test'},now=self.now,due_snapshot=self.snapshot())

    def test_same_source_dedup_different_source_same_text_distinct(self):
        proposal = self.prepare()
        self.assertIs(self.prepare(), proposal)
        self.co.approve(proposal,self.ctx,now=self.now)
        duplicate = self.prepare()
        self.assertEqual(duplicate['task_id'],proposal.task_id)
        with self.assertRaises(ValueError): self.co.prepare(self.ctx,'source-1','f'*64,{'when':'一分钟后','text':'合成提醒'},now=self.now,due_snapshot=self.snapshot())
        other=self.prepare(source='source-2');self.co.approve(other,self.ctx,now=self.now)
        self.assertNotEqual(other.task_id,proposal.task_id)
        self.assertEqual(len(self.co.list_tasks(self.ctx)),2)

    def test_thread_claim_atomic_and_only_one_sender(self):
        task=self.create();event=task['deliveries'][0]['delivery_id'];barrier=threading.Barrier(2)
        calls=[]
        def act():
            barrier.wait()
            return self.co.dispatch(event,self.ctx,lambda c:(calls.append(c['delivery_id']) or {'status':'accepted','receipt_id':'desktop-accepted'}),now=self.now+61)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(lambda _:act(),range(2)))
        self.assertEqual(len(calls),1)
        self.assertTrue(all(result['status'] in {'accepted','sending'} for result in results))
        self.assertEqual(self.co.list_tasks(self.ctx)[0]['status'],'accepted')

    def test_independent_process_claims_do_not_double_dispatch(self):
        import os
        import subprocess
        import sys
        task=self.create();event=task['deliveries'][0]['delivery_id']
        engine=str(Path(__file__).resolve().parent)
        program="""import json,sys
sys.path.insert(0,sys.argv[1])
from core.r28_delivery_contract import DeliveryCoordinator,Context
co=DeliveryCoordinator(sys.argv[2])
ctx=Context('local-user','p_12345678','desktop','desktop:local-user','UTC','permission-v1','binding-v1','r28-desktop')
print(json.dumps(co.claim(sys.argv[3],ctx,now=float(sys.argv[4]))))
"""
        environment={k:os.environ[k] for k in ('SystemRoot','WINDIR','PATH') if k in os.environ}
        environment.update(HOME=self.temp.name,USERPROFILE=self.temp.name,TEMP=self.temp.name,TMP=self.temp.name,PYTHONDONTWRITEBYTECODE='1')
        children=[]
        try:
            for _ in range(2):
                children.append(subprocess.Popen([sys.executable,'-I','-B','-c',program,engine,str(self.path),event,str(self.now+61)],
                    env=environment,cwd=self.temp.name,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,encoding='utf-8'))
            results=[]
            for child in children:
                stdout,stderr=child.communicate(timeout=10)
                self.assertEqual(child.returncode,0,stderr)
                results.append(json.loads(stdout))
            self.assertEqual(sum(result['status']=='claimed' for result in results),1)
            self.assertTrue(all(result['status'] in {'claimed','sending','unknown'} for result in results))
        finally:
            for child in children:
                if child.poll() is None:child.kill();child.communicate(timeout=5)

    def test_restart_sending_unknown_never_claimed_again(self):
        task=self.create();event=task['deliveries'][0]['delivery_id']
        claim=self.co.claim(event,self.ctx,now=self.now+61)
        reboot=d.DeliveryCoordinator(self.path,clock=lambda:self.now+62)
        self.assertEqual(reboot.claim(event,self.ctx,now=self.now+63)['status'],'unknown')
        self.assertEqual(reboot.list_tasks(self.ctx)[0]['status'],'unknown')
        # An exact authoritative old receipt can reconcile, without another send.
        self.assertEqual(reboot.record_receipt(event,claim['claim_token'],state='accepted',receipt_id='late-business-ack')['status'],'accepted')
        self.assertEqual(reboot.claim(event,self.ctx,now=self.now+64)['status'],'accepted')

    def test_timeout_unknown_no_retry_and_receipt_write_failure_stops(self):
        task=self.create();event=task['deliveries'][0]['delivery_id'];calls=[]
        def fail(claim):calls.append(claim);raise TimeoutError('synthetic unknown')
        self.assertEqual(self.co.dispatch(event,self.ctx,fail,now=self.now+61)['status'],'unknown')
        self.assertEqual(self.co.dispatch(event,self.ctx,fail,now=self.now+62)['status'],'unknown')
        self.assertEqual(len(calls),1)
        second=self.create(source='source-2');event2=second['deliveries'][0]['delivery_id']
        with patch.object(self.co,'_write_receipt',side_effect=sqlite3.OperationalError('synthetic disk failure')):
            with self.assertRaises(d.ReceiptUncertain):self.co.dispatch(event2,self.ctx,lambda c:{'status':'accepted'},now=self.now+61)
        with self.assertRaises(d.ReceiptUncertain):self.co.claim(event2,self.ctx,now=self.now+62)
        reboot=d.DeliveryCoordinator(self.path)
        self.assertEqual(reboot.claim(event2,self.ctx,now=self.now+62)['status'],'unknown')

    def test_text_success_sticker_failure_preserves_partial_no_replay(self):
        task=self.create(sticker_id='u_self_owned');text,sticker=task['deliveries']
        calls=[]
        self.co.dispatch(text['delivery_id'],self.ctx,lambda c:(calls.append('text') or {'status':'presented'}),now=self.now+61)
        self.co.dispatch(sticker['delivery_id'],self.ctx,lambda c:(calls.append('sticker') or {'status':'invalid_receipt'}),now=self.now+61)
        self.assertEqual(self.co.list_tasks(self.ctx)[0]['status'],'partial')
        self.co.dispatch(text['delivery_id'],self.ctx,lambda c:calls.append('replayed'),now=self.now+62)
        self.co.dispatch(sticker['delivery_id'],self.ctx,lambda c:calls.append('replayed'),now=self.now+62)
        self.assertEqual(calls,['text','sticker'])

    def test_qq_requires_separate_permission_and_never_calls_sender(self):
        qq=d.Target('qq_private','private:synthetic-owner','synthetic-bot')
        with self.assertRaises(ValueError):self.prepare(targets=[qq])
        self.co=d.DeliveryCoordinator(self.path,target_allowed=lambda c,t:True)
        task=self.create(targets=[qq]);event=task['deliveries'][0]['delivery_id'];calls=[]
        result=self.co.dispatch(event,self.ctx,lambda c:calls.append(c),now=self.now+61)
        self.assertEqual(result['status'],'qq_disabled');self.assertFalse(calls)
        self.assertEqual(self.co.list_tasks(self.ctx)[0]['targets'][0]['bot'],'synthetic-bot')

    def test_role_owner_permission_binding_and_source_lifecycle_isolation(self):
        task=self.create();event=task['deliveries'][0]['delivery_id']
        self.assertEqual(self.co.claim(event,replace(self.ctx,persona='p_87654321'),now=self.now+61)['status'],'not_found')
        self.assertEqual(self.co.list_tasks(replace(self.ctx,owner='other-owner')),[])
        self.co.invalidate(self.ctx,reason='clear')
        self.co.invalidate(self.ctx,reason='recall',source_id='source-1')
        # Clearing/recalling history does not silently cancel a committed local promise.
        self.assertEqual(self.co.claim(event,replace(self.ctx,binding_revision='unbound-v2'),now=self.now+61)['status'],'claimed')
        pending=self.prepare(source='pending-1');self.co.invalidate(self.ctx,reason='role_switch')
        with self.assertRaises(ValueError):self.co.approve(pending,self.ctx,now=self.now)
        second=self.create(source='permission-task');event2=second['deliveries'][0]['delivery_id']
        self.assertEqual(self.co.claim(event2,replace(self.ctx,permission_revision='permission-v2'),now=self.now+61)['status'],'cancelled')

    def test_cancel_before_claim_late_ack_expired_and_pending_restart(self):
        task=self.create();event=task['deliveries'][0]['delivery_id']
        self.assertEqual(self.co.cancel(self.ctx,task['source'])['status'],'cancelled')
        self.assertEqual(self.co.claim(event,self.ctx,now=self.now+61)['status'],'cancelled')
        self.assertEqual(self.co.cancel(self.ctx,task['source'])['status'],'not_found')
        next_task=self.create(source='expired-1');event2=next_task['deliveries'][0]['delivery_id']
        self.assertEqual(self.co.claim(event2,self.ctx,now=self.now+13*3600)['status'],'expired')
        pending=self.prepare(source='pending-restart')
        new=d.DeliveryCoordinator(self.path)
        self.assertTrue(any(row['status']=='expired' for row in new.list_tasks(self.ctx)))
        with self.assertRaises(ValueError):new.approve(pending,self.ctx,now=self.now)

    def test_accepted_and_presented_separate_and_presented_not_read(self):
        task=self.create();event=task['deliveries'][0]['delivery_id'];claim=self.co.claim(event,self.ctx,now=self.now+61)
        self.co.record_receipt(event,claim['claim_token'],state='accepted',receipt_id='renderer-accepted')
        self.assertEqual(self.co.list_tasks(self.ctx)[0]['status'],'accepted')
        inbox=d.UnifiedDesktopInbox(self.path,coordinator=self.co,context_provider=lambda p:self.ctx)
        self.assertEqual(inbox.acknowledge_presented(self.p,event,now=self.now+62)['status'],'presented')
        self.assertEqual(self.co.list_tasks(self.ctx)[0]['status'],'presented')
        self.assertNotIn('read',self.co.list_tasks(self.ctx)[0])

    def test_old_store_not_read_or_modified_and_model_owner_fields_rejected(self):
        old=Path(self.temp.name)/'daily-inbox.json';raw=b'{"synthetic_old_store":"DO_NOT_MIGRATE"}'
        old.write_bytes(raw)
        self.create()
        self.assertEqual(old.read_bytes(),raw)
        for injected in ['owner','persona','scope','confirmed','bot','permission_revision']:
            with self.assertRaises(ValueError):
                self.co.prepare(self.ctx,'injected-'+injected,'a'*64,{'when':'一分钟后','text':'test',injected:'forged'},now=self.now,due_snapshot=self.snapshot())
        self.assertEqual(len(self.co.list_tasks(self.ctx)),1)

    def test_page_limit_does_not_claim_unreturned_events(self):
        inbox=d.UnifiedDesktopInbox(self.path,coordinator=self.co,context_provider=lambda p:self.ctx,presentation_limit=50)
        for index in range(52):
            inbox.create_reminder(self.p,'一分钟后','合成提醒','operation-'+str(index),now=self.now,due_snapshot=self.snapshot())
        first=inbox.poll_due(self.p,now=self.now+61);second=inbox.poll_due(self.p,now=self.now+62)
        self.assertEqual(len(first),50);self.assertEqual(len(second),2)
        self.assertEqual(len({item['event_id'] for item in first+second}),52)
        self.assertEqual(inbox.poll_due(self.p,now=self.now+63),[])

    def test_default_toast_consumer_claims_only_one_per_response(self):
        inbox=d.UnifiedDesktopInbox(self.path,coordinator=self.co,context_provider=lambda p:self.ctx)
        for index in range(2):
            inbox.create_reminder(self.p,'一分钟后','合成提醒','operation-'+str(index),now=self.now,due_snapshot=self.snapshot())
        first=inbox.poll_due(self.p,now=self.now+61)
        self.assertEqual(len(first),1)
        states=[part['state'] for row in self.co.list_tasks(self.ctx) for part in row['deliveries']]
        self.assertCountEqual(states,['sending','queued'])
        second=inbox.poll_due(self.p,now=self.now+62)
        self.assertEqual(len(second),1);self.assertNotEqual(first[0]['event_id'],second[0]['event_id'])


if __name__ == '__main__':
    unittest.main()
