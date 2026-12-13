"""Owned ordinary files and explicitly owned subprocess crashes; no real data."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch

from core import local_agent_crash_store as crash
from core import local_agent_append_ledger as append
from test_local_agent_append_ledger import FilePorts

ROOT=Path(__file__).resolve().parent.parent
BINDING=dict(domainId='d'*48,epoch=1,usageDay='2026-10-29',configuredLimit=100,initialUsed=0,revision=crash.CONTRACT)


class CrashStoreTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='crash-store-owned-',dir=ROOT/'.runtime-cache')
        self.path=Path(self.temp.name)/'ledger.bin';self.stores=[];self.clock=10.0
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.close_all)

    def close_all(self):
        for store in reversed(self.stores):store.close()

    def open(self,mode='recover',**change):
        args=dict(enabled=True,contract=crash.CONTRACT,host_path=self.path,binding=dict(BINDING),mode=mode,clock=lambda:self.clock)
        args.update(change);s=crash.open_crash_store(**args);self.stores.append(s);return s

    def reserve(self,s,attempt='b',**change):
        return s.ledger.reserve(**(dict(parent_id='a'*48,attempt_id=attempt*48,participant='local_candidate',
            input_bound=20,output_cap=40,expires_at_ms=s.now_ms()+10000,request_hash='c'*64)|change))

    def settle(self,s,t):
        return s.ledger.settle(t,request_hash='c'*64,usage_day=BINDING['usageDay'],receipt_id='e'*64,
            prompt_tokens=10,completion_tokens=5,total_tokens=15)

    def seed(self):
        s=self.open('create');self.assertTrue(s.close());return self.path.read_bytes()

    def test_default_off_no_path_policy_or_clock_access(self):
        class Poison:
            def __fspath__(self):raise AssertionError('disabled path read')
        with patch.object(crash.os,'open',side_effect=AssertionError('disabled file open')):
            self.assertIsNone(crash.open_crash_store(host_path=Poison(),binding=object(),clock=object()))
        for value in (0,1,None,'true'):
            with self.assertRaises(crash.CrashStoreError):crash.open_crash_store(enabled=value)
        self.assertFalse(self.path.exists())

    def test_explicit_weak_contract_complete_binding_before_file_creation(self):
        changes=[dict(contract=None),dict(contract='strong-windows'),dict(mode='auto'),dict(mode=True),
            dict(binding={}),dict(binding=BINDING|dict(revision='owned-v1')),dict(binding=BINDING|dict(epoch=True)),
            dict(binding=BINDING|dict(configuredLimit=True)),dict(binding=BINDING|dict(initialUsed=-1)),
            dict(binding=BINDING|dict(domainId='x')),dict(binding=BINDING|dict(usageDay='2026-02-30'))]
        for change in changes:
            with self.subTest(change=change),self.assertRaises(crash.CrashStoreError):self.open(**(dict(mode='create')|change))
            self.assertFalse(self.path.exists())

    def test_recovery_missing_file_never_initializes_or_creates_parent(self):
        with self.assertRaises(crash.CrashStoreError):self.open()
        self.assertFalse(self.path.exists())
        with self.assertRaises(crash.CrashStoreError):self.open(host_path=self.path/'missing'/'ledger.bin')
        self.assertFalse(self.path.exists())

    def test_explicit_create_is_exclusive_and_never_overwrites(self):
        data=self.seed()
        with self.assertRaises(crash.CrashStoreError):self.open('create')
        self.assertEqual(self.path.read_bytes(),data)

    def test_empty_recovery_is_refused_without_genesis_fallback(self):
        self.path.touch()
        with self.assertRaises(crash.CrashStoreError):self.open()
        self.assertEqual(self.path.read_bytes(),b'')

    def test_create_has_original_v2_and_weak_guarantees_only(self):
        s=self.open('create');state=s.snapshot()
        self.assertIs(type(s.ledger),append._Ledger)
        self.assertEqual(state['ledger']['formatVersion'],2)
        for key in ('antiRollbackGuaranteed','strongProfileSupported','productionReady','applicationCoverageComplete',
                    'accountGlobalCoverage','formalAgentConnected'):self.assertIs(state[key],False)
        self.assertFalse(os.get_inheritable(s._fd));self.assertNotIn(str(self.path),repr(s))

    def test_original_strong_windows_factory_does_not_accept_weak_store(self):
        from core.local_agent_append_windows import open_owned_windows_ledger,WindowsAppendError
        s=self.open('create')
        with self.assertRaises(WindowsAppendError):open_owned_windows_ledger(enabled=True,host_path=s)
        self.assertFalse(s.snapshot()['strongProfileSupported'])

    def test_cold_replay_exact_settled_usage_and_original_attempt_tombstone(self):
        s=self.open('create');t=self.reserve(s);s.ledger.dispatch(t);self.settle(s,t);s.close()
        data=self.path.read_bytes();self.clock=0.0;r=self.open()
        self.assertEqual(r._read(),data)
        state=r.snapshot()['ledger'];self.assertEqual((state['committedTokens'],state['reservedTokens'],state['settledAttempts']),(15,0,1))
        with self.assertRaises(append.AppendLedgerError):self.reserve(r)
        with self.assertRaises(append.AppendLedgerError):self.settle(r,t)
        self.assertEqual(r.snapshot()['ledger']['committedTokens'],15)

    def test_dispatched_without_settlement_stays_unknown_after_expiry_and_restarts(self):
        s=self.open('create');t=self.reserve(s);s.ledger.dispatch(t);s.close()
        for _ in range(2):
            self.clock=0;r=self.open();state=r.snapshot()['ledger']
            self.assertTrue(state['usageUnknown']);self.assertEqual(state['reservedTokens'],60)
            with self.assertRaisesRegex(append.AppendLedgerError,'usage_unknown'):self.reserve(r,'f')
            r.close()

    def test_orphan_reserved_retains_hold_and_cannot_reuse_old_ticket(self):
        s=self.open('create');t=self.reserve(s);s.close();self.clock=0;r=self.open()
        self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)
        with self.assertRaises(append.AppendLedgerError):r.ledger.dispatch(t)
        with self.assertRaises(append.AppendLedgerError):r.ledger.cancel(t)
        with self.assertRaisesRegex(append.AppendLedgerError,'exhausted'):self.reserve(r,'f')
        self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)

    def test_persistent_unknown_event_not_refunded_or_reissued(self):
        s=self.open('create');t=self.reserve(s);s.ledger.dispatch(t);s.ledger.cancel(t);s.close();r=self.open()
        self.assertTrue(r.snapshot()['ledger']['usageUnknown'])
        self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)
        with self.assertRaises(append.AppendLedgerError):self.reserve(r,'f')

    def test_changed_domain_day_epoch_limit_and_initial_used_refuse_original_file(self):
        data=self.seed()
        for change in (dict(domainId='f'*48),dict(epoch=2),dict(usageDay='2026-10-30'),dict(configuredLimit=101),dict(initialUsed=1)):
            with self.subTest(change=change),self.assertRaises(crash.CrashStoreError):self.open(binding=BINDING|change)
            self.assertEqual(self.path.read_bytes(),data)
        self.assertTrue(self.open().close())

    def test_old_day_unknown_cannot_be_washed_by_new_day_policy(self):
        s=self.open('create');t=self.reserve(s);s.ledger.dispatch(t);s.close();data=self.path.read_bytes()
        with self.assertRaises(crash.CrashStoreError):self.open(binding=BINDING|dict(usageDay='2026-10-30'))
        self.assertEqual(self.path.read_bytes(),data);self.assertTrue(self.open().snapshot()['ledger']['usageUnknown'])

    def test_v1_and_unrelated_v2_are_never_auto_migrated(self):
        for version in (1,2):
            path=Path(self.temp.name)/f'legacy{version}.bin';p=FilePorts(path)
            p.b['binding'].update(BINDING if version==1 else BINDING|dict(revision='owned-v1'))
            g=append.open_append_ledger(enabled=True,settlement_enabled=version==2,**p.args());g.close()
            data=path.read_bytes()
            with self.assertRaises(crash.CrashStoreError):self.open(host_path=path)
            self.assertEqual(path.read_bytes(),data)

    def test_partial_hash_corruption_oversize_and_duplicate_keys_do_not_truncate(self):
        valid=self.seed();event=json.loads(valid[4:-32]);raw=json.dumps(event).encode()
        bad=[valid[:-1],valid[:2],valid+b'x',valid[:-1]+bytes([valid[-1]^1]),b'x'*(append.MAX_BYTES+1),
             struct.pack('>I',len(raw))+raw+hashlib.sha256(raw).digest()]
        duplicate=b'{"atMs":0,"atMs":1}';bad.append(struct.pack('>I',len(duplicate))+duplicate+hashlib.sha256(duplicate).digest())
        for data in bad:
            self.path.write_bytes(data)
            with self.subTest(size=len(data)),self.assertRaises(crash.CrashStoreError):self.open()
            self.assertEqual(self.path.read_bytes(),data)
        self.path.write_bytes(valid);self.assertTrue(self.open().close())

    def test_original_semantic_decoder_rejects_valid_checksum_bad_transition(self):
        valid=self.seed();event=json.loads(valid[4:-32]);event['op']='settle';invalid=append._frame(event)
        self.path.write_bytes(invalid)
        with self.assertRaises(crash.CrashStoreError):self.open()
        self.assertEqual(self.path.read_bytes(),invalid)

    def test_attempt_capacity_survives_cold_replay(self):
        s=self.open('create')
        for i in range(64):
            t=s.ledger.reserve(parent_id='a'*48,attempt_id=f'{i:048x}',participant='desktop_chat',
                input_bound=0,output_cap=1,expires_at_ms=s.now_ms()+10000,request_hash='c'*64)
            s.ledger.cancel(t)
        s.close();r=self.open();data=r._read()
        with self.assertRaisesRegex(append.AppendLedgerError,'capacity'):self.reserve(r)
        self.assertEqual(r._read(),data)

    def test_monotonic_clock_rebased_only_for_ledger_not_old_permits(self):
        s=self.open('create');self.clock+=100;t=self.reserve(s);s.ledger.dispatch(t);s.close()
        self.clock=0;r=self.open();self.assertGreaterEqual(r.now_ms(),100001)
        with self.assertRaises(append.AppendLedgerError):r.ledger.dispatch(t)
        self.assertTrue(r.snapshot()['ledger']['usageUnknown'])

    def test_clock_reversal_and_invalid_clock_fail_closed(self):
        s=self.open('create');self.clock=9
        with self.assertRaisesRegex(crash.CrashStoreError,'clock_invalid'):s.now_ms()
        with self.assertRaises(append.AppendLedgerError):s.ledger.reserve(parent_id='a'*48,attempt_id='b'*48,
            participant='local_candidate',input_bound=20,output_cap=40,expires_at_ms=10000,request_hash='c'*64)
        s.close();data=self.path.read_bytes()
        for value in (True,float('nan'),float('inf'),-1):
            with self.assertRaises(crash.CrashStoreError):self.open(clock=lambda:value)
            self.assertEqual(self.path.read_bytes(),data)

    def test_same_process_duplicate_writer_and_alias_are_refused_without_unlocking_owner(self):
        s=self.open('create')
        for _ in range(2):
            with self.assertRaises(crash.CrashStoreError):self.open()
        self.reserve(s);self.assertTrue(s.close());r=self.open();self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)

    def test_hardlink_path_refused_and_original_owner_not_replaced(self):
        self.seed();alias=Path(self.temp.name)/'alias.bin';os.link(self.path,alias)
        try:
            for path in (alias,self.path):
                with self.assertRaises(crash.CrashStoreError):self.open(host_path=path)
        finally:alias.unlink()
        self.assertTrue(self.open().close())

    def test_relative_ads_directory_and_unc_targets_refused(self):
        for path in ('relative.bin',str(self.path)+':stream',Path(self.temp.name),'\\\\owned-invalid\\share\\ledger.bin'):
            with self.subTest(path=path),self.assertRaises(crash.CrashStoreError):self.open('create',host_path=path)
        self.assertFalse(self.path.exists())

    def test_closed_or_foreign_thread_cannot_mutate_or_close_owner(self):
        s=self.open('create');errors=[]
        def foreign():
            try:s.close()
            except crash.CrashStoreError:errors.append('close_denied')
            try:s.now_ms()
            except crash.CrashStoreError:errors.append('clock_denied')
        t=threading.Thread(target=foreign);t.start();t.join(2);self.assertFalse(t.is_alive())
        self.assertEqual(errors,['close_denied','clock_denied']);self.reserve(s);s.close()
        with self.assertRaises(crash.CrashStoreError):s.now_ms()

    def test_close_is_once_and_failed_close_keeps_original_fd_without_retry(self):
        s=self.open('create');fd=s._fd;actual_close=os.close
        with patch.object(crash,'_RETAINED',[]),patch.object(crash.os,'close',side_effect=OSError('PRIVATE_RAW')) as close:
            self.assertFalse(s.close());self.assertFalse(s.close());self.assertEqual(close.call_count,1)
            self.assertTrue(s.snapshot()['cleanupPending']);self.assertIs(crash._RETAINED[0],s)
        # Explicit fixture disposal; NEVER a product close receipt.
        actual_close(fd);self.assertFalse(s.snapshot()['closed'])
        self.assertTrue(self.open().close())

    def test_short_write_is_not_repaired_and_bad_tail_stays_refused(self):
        s=self.open('create');write=os.write
        with patch.object(crash.os,'write',side_effect=lambda fd,data:write(fd,data[:7])) as call:
            with self.assertRaises(append.AppendLedgerError):self.reserve(s)
            self.assertEqual(call.call_count,1)
        self.assertTrue(s.snapshot()['ledger']['usageUnknown']);s.close();data=self.path.read_bytes()
        with self.assertRaises(crash.CrashStoreError):self.open()
        self.assertEqual(self.path.read_bytes(),data)

    def test_full_write_then_exception_preserves_complete_reservation_on_recovery(self):
        s=self.open('create');write=os.write
        def lost(fd,data):write(fd,data);raise OSError('PRIVATE_RAW')
        with patch.object(crash.os,'write',side_effect=lost):
            with self.assertRaises(append.AppendLedgerError):self.reserve(s)
        s.close();r=self.open();self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)

    def test_dispatch_flush_failure_before_or_after_fsync_never_refunds_intent(self):
        for after in (False,True):
            path=Path(self.temp.name)/f'flush{after}.bin';s=self.open('create',host_path=path);t=self.reserve(s);fsync=os.fsync
            def lost(fd):
                if after:fsync(fd)
                raise OSError('PRIVATE_RAW')
            with patch.object(crash.os,'fsync',side_effect=lost):
                with self.assertRaises(append.AppendLedgerError):s.ledger.dispatch(t)
            self.assertTrue(s.snapshot()['ledger']['usageUnknown']);s.close();r=self.open(host_path=path)
            self.assertTrue(r.snapshot()['ledger']['usageUnknown']);self.assertEqual(r.snapshot()['ledger']['reservedTokens'],60)

    def test_settlement_progress_ack_lost_is_charged_once_on_recovery(self):
        s=self.open('create');t=self.reserve(s);s.ledger.dispatch(t);advance=s._advance
        def lost(*args):advance(*args);raise OSError('PRIVATE_RAW')
        with patch.object(s,'_advance',side_effect=lost):
            # Original ledger captures the bound callback, not a later attribute.
            with patch.object(s.ledger,'_advance',side_effect=lost):
                with self.assertRaises(append.AppendLedgerError):self.settle(s,t)
        s.close();r=self.open();self.assertEqual(r.snapshot()['ledger']['committedTokens'],15)
        with self.assertRaises(append.AppendLedgerError):self.settle(r,t)
        self.assertEqual(r.snapshot()['ledger']['committedTokens'],15)

    def test_failed_construction_closes_fd_and_retains_failed_close_without_retry(self):
        self.path.touch();actual_close=os.close
        with patch.object(crash,'_RETAINED',[]) as retained,patch.object(crash.os,'close',side_effect=OSError('PRIVATE_RAW')) as close:
            with self.assertRaisesRegex(crash.CrashStoreError,'^crash_open_unproven$'):self.open()
            self.assertEqual(close.call_count,1);self.assertEqual(len(retained),1);fd=retained[0]._fd
        actual_close(fd)  # fixture disposal only

    def test_legal_old_snapshot_rollback_is_explicitly_not_guaranteed(self):
        old=self.seed();s=self.open();t=self.reserve(s);s.ledger.dispatch(t);self.settle(s,t);s.close()
        self.path.write_bytes(old);r=self.open()
        self.assertEqual(r.snapshot()['ledger']['committedTokens'],0)
        self.assertFalse(r.snapshot()['antiRollbackGuaranteed'])  # limitation, NOT a strong-safety pass

    def test_open_failure_exposes_finite_stage_and_real_cleanup_state_only(self):
        self.path.touch()
        with self.assertRaises(crash.CrashStoreError) as empty:self.open()
        self.assertEqual(empty.exception.reason_code,'crash_recovery_empty')
        self.assertFalse(empty.exception.cleanup_pending)
        self.path.unlink();owner=self.open('create')
        with self.assertRaises(crash.CrashStoreError) as busy:self.open()
        self.assertEqual(busy.exception.reason_code,'crash_lock_unavailable')
        self.assertFalse(busy.exception.cleanup_pending)
        self.assertNotIn(str(self.path),str(busy.exception));self.assertTrue(owner.close())

    def child(self,stage):
        child=subprocess.Popen([sys.executable,str(ROOT/'scripts/local-agent-crash-store-fixture.py'),
            '--owned-crash-store',str(self.path),stage],cwd=ROOT,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW,text=True,encoding='utf-8')
        def dispose():
            if child.poll() is None:child.kill()
            child.communicate(timeout=5)
        self.addCleanup(dispose);return child

    def ready(self,child):
        # A bounded helper thread avoids hanging on a broken owned child.
        lines=[];reader=threading.Thread(target=lambda:lines.append(child.stdout.readline()),daemon=True)
        reader.start();reader.join(5)
        if reader.is_alive():child.kill();reader.join(2);self.fail('owned child startup timeout')
        self.assertTrue(lines and lines[0], 'owned child exited before ready')
        return json.loads(lines[0])

    def test_actual_second_process_refused_then_original_exit_releases_same_file(self):
        self.seed();child=self.child('hold');state=self.ready(child)
        self.assertTrue(state['state']['lockOwned'])
        with self.assertRaises(crash.CrashStoreError):self.open()
        child.kill();_,err=child.communicate(timeout=5);self.assertEqual(err,'');self.assertIsNotNone(child.returncode)
        r=self.open();self.assertEqual(r.snapshot()['ledger']['committedTokens'],0)

    def test_actual_process_kill_after_reserve_dispatch_settle_preserves_original_state(self):
        for stage,committed,hold,unknown in [('reserve',0,60,False),('dispatch',0,60,True),('settle',15,0,False)]:
            with self.subTest(stage=stage):
                if self.path.exists():self.path.unlink()  # this test's own CLOSED fixture only
                self.seed();child=self.child(stage);ready=self.ready(child);self.assertEqual(ready['stage'],stage)
                child.kill();_,err=child.communicate(timeout=5);self.assertEqual(err,'')
                r=self.open();actual=r.snapshot()['ledger']
                self.assertEqual((actual['committedTokens'],actual['reservedTokens'],actual['usageUnknown']),(committed,hold,unknown))
                self.assertEqual(actual['attempts'],1);self.assertTrue(r.close())
                print(json.dumps(dict(ownedCrashProbe=True,stage=stage,actualChildExit=child.returncode,
                    committedTokens=committed,reservedTokens=hold,usageUnknown=unknown,attempts=1,realApiCalls=0)))

    def test_actual_process_settle_without_ack_or_finally_recovers_once(self):
        self.seed();child=self.child('settle_lost_ack');out,err=child.communicate(timeout=5)
        self.assertEqual((child.returncode,out,err),(7,'',''))
        r=self.open();self.assertEqual((r.snapshot()['ledger']['committedTokens'],r.snapshot()['ledger']['settledAttempts']),(15,1))
        with self.assertRaises(append.AppendLedgerError):self.reserve(r)


class CrashOriginalRootTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        from core import local_agent_acceptance as admission
        isolated=patch.object(admission,'_BOOTS',set());isolated.start();self.addCleanup(isolated.stop)
        self.temp=tempfile.TemporaryDirectory(prefix='crash-store-owned-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup);self.path=Path(self.temp.name)/'ledger.bin';self.mono=0.0

    def store(self,mode):
        s=crash.open_crash_store(enabled=True,contract=crash.CONTRACT,host_path=self.path,
            binding=BINDING|dict(configuredLimit=50000),mode=mode,clock=lambda:self.mono)
        self.addCleanup(s.close);return s

    async def root(self,store):
        from test_local_agent_root_tasks import RootHarness
        h=RootHarness(actual_app=True);h.ledger.close();h.ledger=store.ledger
        # Explicit owned clock-domain mapping; no original task deadline is renewed.
        h.mono=store.now_ms()/1000
        self.addAsyncCleanup(h.shutdown)
        await h.accept();await h.admit();return h

    async def test_original_app_factory_parent_meter_service_same_ledger_across_cold_boot(self):
        s=self.store('create');self.mono=1.0;h=await self.root(s)
        self.assertEqual((await h.rpc('execute',h.payload()))['code'],'accepted');await h.settled()
        self.assertEqual((h.calls,h.parents[0][0].requests),(1,1))
        self.assertIs(h.parents[0][2]._ledger,s.ledger)
        self.assertIs(h.producer._registry._receiver._row['service'].budget,h.parents[0][0])
        used=h.used;await h.shutdown();self.assertTrue(s.close())
        self.mono=0.0;r=self.store('recover');second=await self.root(r)
        self.assertEqual(r.snapshot()['ledger']['committedTokens'],used)
        self.assertEqual((await second.rpc('execute',second.payload()))['code'],'accepted');await second.settled()
        self.assertEqual((second.calls,second.parents[0][0].requests),(1,1))
        self.assertEqual(r.snapshot()['ledger']['committedTokens'],used+second.used)
        self.assertEqual(r.snapshot()['ledger']['settledAttempts'],2)
        await second.shutdown();self.assertTrue(r.close())
        self.assertFalse(h.lock.locked());self.assertFalse(second.lock.locked())
        print(json.dumps(dict(ownedCrashRootProbe=True,originalRoots=2,modelCalls=2,budgetRequests=[1,1],
            committedTokens=used+second.used,settledAttempts=2,originalServiceObjects=True,productionReady=False)))

    async def test_original_service_lost_fake_response_persists_unknown_and_releases_root(self):
        s=self.store('create');self.mono=1.0;h=await self.root(s)
        async def lost():raise ConnectionError('OWNED_PRIVATE')
        h.model_hook=lost
        self.assertEqual((await h.rpc('execute',h.payload()))['code'],'accepted');await h.settled()
        await h.shutdown();self.assertTrue(s.close());self.assertFalse(h.lock.locked())
        self.mono=0.0;r=self.store('recover');state=r.snapshot()['ledger']
        self.assertEqual((state['committedTokens'],state['attempts']),(0,1))
        self.assertTrue(state['usageUnknown']);self.assertGreater(state['reservedTokens'],0)
        with self.assertRaises(append.AppendLedgerError):r.ledger.reserve(parent_id='a'*48,attempt_id='f'*48,
            participant='local_candidate',input_bound=1,output_cap=1,expires_at_ms=r.now_ms()+1000,request_hash='c'*64)
        self.assertEqual(h.calls,1)
