"""Original backend/index ownership, bounded gap/archive and actual owned exits."""
import asyncio
from datetime import date,timedelta
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

from core import local_agent_quota_index as index
from core import local_agent_crash_backend as backend
from core import local_agent_acceptance as admission
from core import local_agent_runtime_contract as wire
from core.local_agent_dynamic_host import create_dynamic_host
from core.local_agent_crash_store import CONTRACT,open_crash_store
from core.local_agent_append_ledger import _canonical
from test_local_agent_quota_index import BASE,owned_open
from test_local_agent_crash_backend import Harness,app_factory,BINDING

ROOT=Path(__file__).resolve().parent.parent


class IndexExtensionTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='quota-multiday-owned-',dir=ROOT/'.runtime-cache')
        self.root=Path(self.temp.name)/'pool';self.day='2026-10-30';self.owners=[]
        self.addCleanup(self.temp.cleanup);self.addCleanup(self.cleanup)

    def cleanup(self):
        for owner in reversed(self.owners):owner.close()

    def open(self,mode='recover'):
        owner=owned_open(self.root,self.day,mode,day_source=lambda:self.day)
        self.owners.append(owner);return owner

    def consume(self,owner,number=1):
        ledger=owner.ledger;t=ledger.reserve(parent_id='a'*48,attempt_id=f'{number:048x}',participant='local_candidate',
            input_bound=20,output_cap=40,expires_at_ms=ledger._clock()+10000,request_hash='b'*64)
        ledger.dispatch(t);ledger.settle(t,request_hash='b'*64,usage_day=owner._state['currentDay'],
            receipt_id=f'{number:064x}',prompt_tokens=10,completion_tokens=5,total_tokens=15)

    def test_explicit_gap_records_owned_zero_call_days_without_replaying_consumption(self):
        owner=self.open('create');self.consume(owner);self.day='2026-11-02'
        self.assertEqual(owner.catch_up_days(),3);self.assertEqual(owner.catch_up_days(),0)
        self.assertEqual([d['used'] for d in owner.snapshot()['assessment']['days']],[32,0,0,0])
        owner.close();self.assertEqual(self.open().snapshot()['currentDay'],self.day)

    def test_32_day_gap_archives_without_deleting_history_or_repeating_baseline(self):
        owner=self.open('create');self.consume(owner);self.day=(date(2026,10,30)+timedelta(days=32)).isoformat()
        self.assertEqual(owner.catch_up_days(),32)
        self.assertEqual((len(owner._archived()),len(owner._state['entries'])),(31,2))
        days=owner.snapshot()['assessment']['days'];self.assertEqual(len(days),33)
        self.assertEqual(sum(d['used'] for d in days),32);owner.close()
        recovered=self.open();self.assertEqual(sum(d['used'] for d in recovered.snapshot()['assessment']['days']),32)
        self.assertEqual(len(list(self.root.glob('day-*.bin'))),33)

    def test_gap_over_32_days_is_refused_before_any_publication(self):
        owner=self.open('create');raw=(self.root/'index.json').read_bytes();self.day='2026-12-02'
        with self.assertRaisesRegex(index.QuotaIndexError,'gap_capacity'):owner.catch_up_days()
        self.assertEqual((self.root/'index.json').read_bytes(),raw);self.assertEqual(len(owner._stores),1)

    def test_gap_with_unlisted_future_file_is_not_zero_call_evidence(self):
        owner=self.open('create');raw=(self.root/'index.json').read_bytes()
        future=self.root/'day-2026-10-31.bin';future.write_bytes(b'owned-unlisted-call-counterexample');self.day='2026-11-01'
        with self.assertRaises(index.QuotaIndexError):owner.catch_up_days()
        self.assertEqual(future.read_bytes(),b'owned-unlisted-call-counterexample')
        self.assertEqual((self.root/'index.json').read_bytes(),raw)

    def test_archive_retains_exact_files_and_current_balance(self):
        owner=self.open('create');self.consume(owner);self.day='2026-10-31';owner.advance_day();self.consume(owner,2)
        before={s._path.name:hashlib.sha256(s._read()).hexdigest() for s in owner._stores}
        self.assertTrue(owner.archive_history());self.assertFalse(owner.archive_history())
        self.assertEqual(owner._state['schema'],'quota-index-v2')
        self.assertEqual(owner.snapshot()['assessment']['observedUsed'],15)
        self.assertEqual(before,{s._path.name:hashlib.sha256(s._read()).hexdigest() for s in owner._stores})
        owner.close();self.assertEqual(self.open().snapshot()['assessment']['observedUsed'],15)

    def test_retention_capacity_refuses_before_writing_and_never_prunes(self):
        with patch.object(index,'MAX_DAYS',3),patch.object(index,'MAX_ARCHIVE_DAYS',2):
            owner=self.open('create');self.day='2026-11-03';self.assertEqual(owner.catch_up_days(),4)
            self.assertEqual((len(owner._archived()),len(owner._state['entries'])),(2,3))
            before=(self.root/'index.json').read_bytes();self.day='2026-11-04'
            with self.assertRaisesRegex(index.QuotaIndexError,'gap_capacity'):owner.catch_up_days()
            with self.assertRaisesRegex(index.QuotaIndexError,'retention_capacity'):owner.archive_history()
            self.assertEqual((self.root/'index.json').read_bytes(),before)
            self.assertEqual(len(list(self.root.glob('day-*.bin'))),5)

    def test_unknown_and_hold_block_gap_and_archive(self):
        owner=self.open('create');ledger=owner.ledger
        t=ledger.reserve(parent_id='a'*48,attempt_id='f'*48,participant='local_candidate',input_bound=1,output_cap=2,
            expires_at_ms=ledger._clock()+10000,request_hash='b'*64)
        before=(self.root/'index.json').read_bytes();self.day='2026-11-01'
        for operation in (owner.catch_up_days,owner.archive_history):
            with self.assertRaises(index.QuotaIndexError):operation()
        ledger.dispatch(t)
        with self.assertRaises(index.QuotaIndexError):owner.catch_up_days()
        self.assertEqual((self.root/'index.json').read_bytes(),before)

    def test_archived_missing_file_or_modified_sealed_head_cannot_be_forgotten(self):
        owner=self.open('create');self.consume(owner);self.day='2026-10-31';owner.advance_day();owner.archive_history();owner.close()
        path=self.root/'day-2026-10-30.bin'
        s=open_crash_store(enabled=True,contract=CONTRACT,host_path=path,binding=owner._binding('2026-10-30'),clock=lambda:10.)
        try:
            ledger=s.ledger;t=ledger.reserve(parent_id='a'*48,attempt_id='e'*48,participant='local_candidate',input_bound=1,
                output_cap=2,expires_at_ms=ledger._clock()+10000,request_hash='b'*64);ledger.cancel(t)
        finally:s.close()
        with self.assertRaises(index.QuotaIndexError):self.open()
        path.unlink()
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertFalse(path.exists())

    def test_attempt_and_receipt_dedup_survive_archive(self):
        owner=self.open('create');self.consume(owner);self.day='2026-10-31';owner.advance_day();owner.archive_history()
        self.consume(owner)  # deliberately misuse raw private ledger to construct a negative history
        self.assertEqual(owner.snapshot()['assessment']['state'],'receipt_reused_across_days')
        owner.close()
        with self.assertRaises(index.QuotaIndexError):self.open()

    def test_archive_close_or_replace_failure_does_not_wash_old_cost(self):
        owner=self.open('create');self.consume(owner);self.day='2026-10-31';owner.advance_day()
        before=(self.root/'index.json').read_bytes()
        with patch.object(index.os,'replace',side_effect=OSError('owned-archive-fault')):
            with self.assertRaises(index.QuotaIndexError):owner.archive_history()
        self.assertEqual((self.root/'index.json').read_bytes(),before);owner.close()
        self.assertEqual([d['used'] for d in self.open().snapshot()['assessment']['days']],[32,0])

    def test_rehashed_archive_gap_or_duplicate_entry_is_refused(self):
        owner=self.open('create');self.day='2026-10-31';owner.advance_day();owner.archive_history();owner.close()
        p=self.root/'index.json';raw=p.read_bytes()
        for change in (lambda v:v['archive'][0].update(day='2026-10-29'),lambda v:v['archive'].append(v['archive'][0])):
            e=json.loads(raw);change(e['payload']);e['sha256']=hashlib.sha256(_canonical(e['payload'])).hexdigest()
            p.write_bytes(_canonical(e))
            with self.assertRaises(index.QuotaIndexError):self.open()
        p.write_bytes(raw)

    def test_actual_archive_and_gap_publication_crashes_recover_original_totals(self):
        for stage in ('archive_staged','archive_published','gap_first_active'):
            with self.subTest(stage=stage):
                self.root=Path(self.temp.name)/stage;self.day='2026-10-30';owner=self.open('create');self.consume(owner)
                if stage!='gap_first_active':self.day='2026-10-31';owner.advance_day()
                owner.close()
                p=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--owned-crash',str(self.root),stage],
                    cwd=ROOT/'engine',capture_output=True,timeout=25)
                self.assertEqual(p.returncode,66,p.stderr.decode(errors='replace'))
                self.day='2026-11-02' if stage=='gap_first_active' else '2026-10-31'
                recovered=self.open()
                if stage=='gap_first_active':self.assertEqual(recovered.catch_up_days(),2)
                self.assertEqual(sum(d['used'] for d in recovered.snapshot()['assessment']['days']),32)
                recovered.close()
                print(json.dumps(dict(ownedMultidayCrash=True,stage=stage,childExit=66,preservedUsed=32,realApiCalls=0)))


class BackendIndexTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        p=patch.object(admission,'_BOOTS',set());p.start();self.addCleanup(p.stop)
        self.temp=tempfile.TemporaryDirectory(prefix='quota-backend-multiday-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup);self.root=Path(self.temp.name)/'pool';self.day='2026-10-30';self.hosts=[]
        self.shared_lock=threading.Lock()
        policy=BASE|dict(limit=50000,initialUsed=0)
        self.owner=owned_open(self.root,self.day,'create',policy=policy,day_source=lambda:self.day)
        self.addAsyncCleanup(self.dispose)

    async def dispose(self):
        for h in reversed(self.hosts):
            for _ in range(20):
                state=await h.host.close()
                if state['closed'] or state['cleanupFailed']:break
                await asyncio.sleep(.01)
        self.owner.close()

    def construct(self):
        h=Harness(self.root/f'day-{self.owner._state["currentDay"]}.bin')
        h.lock=self.shared_lock
        h.binding=BINDING|dict(usageDay=self.owner._state['currentDay'])
        h.host=app_factory(h.lock)(enabled=True,source=h.source,key=h.key,boot_ref=h.boot,parent_ports=h.parent_ports,
            model_call=h.model,send=h.send,clock=lambda:h.mono,wall=lambda:h.wall,quota_owner=self.owner)
        self.hosts.append(h);return h

    async def make(self):
        h=self.construct();await h.host.start();self.assertEqual((await h.pop())['kind'],'ready');return h

    async def test_same_original_store_and_budget_then_new_explicit_boot_for_next_day(self):
        with patch.object(backend,'open_crash_store',side_effect=AssertionError('second file open')):h=await self.make()
        self.assertIs(h.host._store,self.owner._stores[-1]);self.assertEqual((await h.admit())['code'],'admitted')
        await h.rpc('execute',h.payload());await h.settled()
        self.assertIs(h.parents[0][1]._ledger,h.host._store.ledger)
        used=h.host._store.snapshot()['ledger']['committedTokens'];self.assertGreater(used,0)
        self.day='2026-10-31';report=await h.host.prepare_next_day();self.assertTrue(report['prepared'])
        self.assertTrue(report['newBootRequired']);self.assertEqual(report['advancedDays'],1)
        self.assertFalse(h.lock.locked());self.assertTrue(h.host.snapshot()['indexLeaseReleased'])
        with self.assertRaises(backend.CrashBackendError):await h.host.start()
        second=await self.make();self.assertNotEqual(second.boot,h.boot);self.assertIs(second.host._store,self.owner._stores[-1])
        self.assertEqual((await second.admit())['code'],'admitted');await second.rpc('execute',second.payload());await second.settled()
        self.assertEqual((h.calls,second.calls,len(h.parents),len(second.parents)),(1,1,1,1))
        assessment=self.owner.snapshot()['assessment']
        self.assertEqual([d['used'] for d in assessment['days']],[used,used])
        self.assertEqual(assessment['state'],'observed_candidate_ready')
        self.assertIs(h.lock,second.lock)
        print(json.dumps(dict(originalMultidayBackend=True,boots=2,originalBudgets=2,fakeModelCalls=2,oldUsed=used,newUsed=used,realApiCalls=0)))

    async def test_attached_owner_blocks_raw_access_switch_archive_and_second_backend(self):
        h=await self.make();second=self.construct()
        with self.assertRaises(backend.CrashBackendError):await second.host.start()
        for op in (self.owner.advance_day,self.owner.catch_up_days,self.owner.archive_history):
            with self.assertRaisesRegex(index.QuotaIndexError,'backend_active'):op()
        with self.assertRaises(index.QuotaIndexError):_=self.owner.ledger
        with self.assertRaises(ValueError):h.host._index_lease.release()  # no bool or copied JSON is retirement
        self.assertEqual((await h.admit())['code'],'admitted')

    async def test_json_or_callable_retirement_cannot_replace_original_index_lease(self):
        h=await self.make()
        for fake in (dict(retired=True),lambda *_:True):
            with self.assertRaises(wire.PortError):
                create_dynamic_host(enabled=True,key=h.key,boot_ref=h.boot,ledger=h.host._store.ledger,
                    shared_lock=h.lock,configuration=lambda:h.config,parent_ports=h.parent_ports,model_call=h.model,
                    send=h.send,ledger_owner=fake)
        self.assertTrue(self.owner.snapshot()['backendAttached']);self.assertEqual((h.calls,len(h.parents)),(0,0))

    async def test_provider_ignoring_cancel_retains_index_until_actual_retirement_and_unknown(self):
        entered,release=asyncio.Event(),asyncio.Event();h=await self.make()
        async def pending():
            entered.set()
            try:await release.wait()
            except asyncio.CancelledError:await release.wait()
        h.model_hook=pending
        try:
            await h.admit();await h.rpc('execute',h.payload());await entered.wait();self.day='2026-10-31'
            r=await h.host.prepare_next_day();self.assertFalse(r['prepared']);self.assertEqual(r['reason'],'original_retirement_pending')
            self.assertTrue(self.owner.snapshot()['backendAttached']);self.assertTrue(h.lock.locked())
            self.assertEqual(self.owner._state['currentDay'],'2026-10-30')
            with self.assertRaises(index.QuotaIndexError):self.owner.catch_up_days()
        finally:release.set()
        for _ in range(40):
            r=await h.host.close()
            if r['closed']:break
            await asyncio.sleep(.005)
        self.assertTrue(r['closed']);self.assertFalse(h.lock.locked());self.assertEqual(h.calls,1)
        r=await h.host.prepare_next_day();self.assertFalse(r['prepared']);self.assertEqual(r['reason'],'index_unresolved_usage')
        self.assertEqual(self.owner._state['currentDay'],'2026-10-30')

    async def test_reply_writer_pending_blocks_even_without_provider_outstanding(self):
        entered,release=asyncio.Event(),asyncio.Event();h=await self.make();await h.admit()
        async def pending():entered.set();await release.wait()
        h.send_hook=pending
        try:
            raw=wire.canonical(dict(portVersion=wire.VERSION,**h.claim,sequence=1,operation='state',payload=dict(callId='1'*48)))
            await h.request('rpc',dict(parentRef=h.run,raw=raw));await entered.wait();self.day='2026-10-31'
            report=await h.host.prepare_next_day();self.assertFalse(report['prepared'])
            self.assertTrue(self.owner.snapshot()['backendAttached']);self.assertTrue(h.host._host.snapshot()['pending'])
            self.assertEqual(h.calls,0)
        finally:release.set()
        await asyncio.sleep(.01)
        self.assertTrue((await h.host.prepare_next_day())['prepared'])

    async def test_ready_send_cancel_keeps_original_startup_and_lease(self):
        entered,release=asyncio.Event(),asyncio.Event();h=self.construct()
        async def pending():entered.set();await release.wait()
        h.send_hook=pending;t=asyncio.create_task(h.host.start())
        try:
            await entered.wait();t.cancel()
            with self.assertRaises(asyncio.CancelledError):await t
            self.assertFalse((await h.host.close())['closed'])
            self.assertTrue(self.owner.snapshot()['backendAttached'])
        finally:release.set();await h.host._startup
        self.assertTrue((await h.host.close())['closed']);self.assertFalse(self.owner.snapshot()['backendAttached'])

    async def test_cancelled_close_waiter_keeps_original_shutdown_and_index_lease(self):
        h=await self.make();entered,release=asyncio.Event(),asyncio.Event();original=h.host._host.close
        async def slow():entered.set();await release.wait();return await original()
        with patch.object(h.host._host,'close',side_effect=slow):
            t=asyncio.create_task(h.host.close())
            try:
                await entered.wait();t.cancel()
                with self.assertRaises(asyncio.CancelledError):await t
                self.assertTrue(self.owner.snapshot()['backendAttached'])
                self.assertFalse(h.host._store.snapshot()['closed'])
            finally:release.set();await h.host._shutdown
        self.assertTrue(h.host.snapshot()['indexLeaseReleased']);self.assertFalse(self.owner.snapshot()['backendAttached'])

    async def test_index_close_request_retains_resources_until_original_host_is_retired(self):
        h=await self.make();self.assertFalse(self.owner.close());self.assertTrue(self.owner.snapshot()['cleanupPending'])
        self.assertFalse(h.host._store.snapshot()['closed']);self.assertTrue((await h.host.close())['closed'])
        self.assertTrue(self.owner.close());self.assertTrue(h.host._store.snapshot()['closed'])

    async def test_day_source_change_stops_new_admission_without_destroying_index(self):
        h=await self.make();self.day='2026-10-31'
        with self.assertRaises(backend.CrashBackendError):await h.request('root_accept',dict(proof=h.proof()))
        self.assertEqual((h.calls,len(h.parents)),(0,0));self.assertFalse(self.owner._failed)
        self.assertTrue((await h.host.prepare_next_day())['prepared'])

    async def test_configuration_change_revokes_original_backend_but_preserves_same_index(self):
        h=await self.make();h.config['policyRevision']='changed'
        with self.assertRaises(backend.CrashBackendError):await h.admit()
        self.assertTrue((await h.host.close())['closed']);self.assertFalse(self.owner.snapshot()['backendAttached'])
        self.assertEqual((h.calls,len(h.parents)),(0,0))

    async def test_fake_index_and_wrong_binding_cannot_borrow_or_close_original_owner(self):
        h=self.construct();h.binding['initialUsed']=1
        with self.assertRaises(backend.CrashBackendError):await h.host.start()
        self.assertFalse(self.owner.snapshot()['backendAttached']);self.assertFalse(self.owner.snapshot()['closed'])
        self.assertFalse(self.owner._failed)  # a rejected caller cannot poison a healthy original owner
        self.assertIsNotNone(self.owner.ledger)
        wrong=self.construct();wrong.path=self.root/'not-an-index-day.bin'
        with self.assertRaises(backend.CrashBackendError):await wrong.host.start()
        self.assertFalse(wrong.path.exists());self.assertFalse(self.owner._failed)
        good=await self.make();self.assertEqual((await good.admit())['code'],'admitted')
        with self.assertRaises(backend.CrashBackendError):
            backend.create_crash_backend(enabled=True,source=h.source,key=h.key,boot_ref=h.boot,shared_lock=h.lock,
                parent_ports=h.parent_ports,model_call=h.model,send=h.send,quota_owner=dict(original=True))


def _probe(path,stage):
    target='2026-11-02' if stage=='gap_first_active' else '2026-10-31'
    def stop(_owner,current):
        if current==stage or stage=='gap_first_active' and current=='active_published':os._exit(66)
    owner=owned_open(Path(path),target);index._checkpoint=stop
    owner.catch_up_days() if stage=='gap_first_active' else owner.archive_history()
    raise AssertionError('owned crash seam not reached')


if __name__=='__main__':
    if len(sys.argv)==4 and sys.argv[1]=='--owned-crash':_probe(sys.argv[2],sys.argv[3])
    else:unittest.main()
