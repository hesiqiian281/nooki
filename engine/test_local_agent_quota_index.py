"""Owned Windows directories, original v2 files and bounded process crashes."""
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
from core.local_agent_append_ledger import _canonical
from core.local_agent_crash_store import CONTRACT,open_crash_store

ROOT=Path(__file__).resolve().parent.parent
BASE=dict(domainId='d'*48,epoch=1,day='2026-10-30',limit=100,cutoverDay='2026-10-30',cutoverId='c'*48,initialUsed=17)


def owned_open(path,day,mode='recover',**change):
    return index.open_quota_index(**(dict(enabled=True,contract=CONTRACT,host_root=path,policy=BASE|dict(day=day),
        timezone='Asia/Hong_Kong',day_source=lambda:day,mode=mode,clock=lambda:10.)|change))


class IndexTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='quota-index-owned-',dir=ROOT/'.runtime-cache')
        self.root=Path(self.temp.name)/'pool';self.day='2026-10-30';self.owners=[]
        self.addCleanup(self.temp.cleanup);self.addCleanup(self.cleanup)

    def cleanup(self):
        for owner in reversed(self.owners):owner.close()

    def open(self,mode='recover',**change):
        owner=owned_open(self.root,self.day,mode,day_source=lambda:self.day,**change)
        self.owners.append(owner);return owner

    def seed(self,consume=True):
        owner=self.open('create')
        if consume:self.consume(owner)
        self.assertTrue(owner.close());return owner

    def consume(self,owner,number=1):
        ledger=owner.ledger;t=self.reserve(ledger,number);ledger.dispatch(t)
        ledger.settle(t,request_hash='b'*64,usage_day=owner._state['currentDay'],receipt_id=f'{number:064x}',
            prompt_tokens=10,completion_tokens=5,total_tokens=15)

    def reserve(self,ledger,number=1):
        return ledger.reserve(parent_id='a'*48,attempt_id=f'{number:048x}',participant='local_candidate',
            input_bound=20,output_cap=40,expires_at_ms=ledger._clock()+10000,request_hash='b'*64)

    def rewrite(self,change):
        p=self.root/'index.json';envelope=json.loads(p.read_bytes());change(envelope['payload'])
        envelope['sha256']=hashlib.sha256(_canonical(envelope['payload'])).hexdigest();p.write_bytes(_canonical(envelope))

    def test_default_off_does_not_read_any_ports_and_nonbool_rejected(self):
        with patch.object(index.os,'open',side_effect=AssertionError()):
            self.assertIsNone(index.open_quota_index(host_root=object(),policy=object(),day_source=object()))
        for value in (1,0,None,'true'):
            with self.assertRaises(index.QuotaIndexError):index.open_quota_index(enabled=value)
        self.assertFalse(self.root.exists())

    def test_contract_policy_timezone_day_and_mode_validate_before_creating_root(self):
        changes=[dict(contract='strong'),dict(policy=BASE|dict(epoch=True)),dict(policy=BASE|dict(initialUsed=None)),
            dict(timezone=None),dict(timezone='UTC'),dict(mode='auto'),dict(policy=BASE|dict(day='2026-10-31'))]
        for change in changes:
            with self.subTest(change=change),self.assertRaises(index.QuotaIndexError):self.open(**(dict(mode='create')|change))
            self.assertFalse(self.root.exists())

    def test_recover_missing_root_or_index_does_not_create_balance(self):
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertFalse(self.root.exists());self.root.mkdir()
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertEqual(list(self.root.iterdir()),[])

    def test_explicit_creation_requires_new_directory_and_preserves_existing_content(self):
        self.root.mkdir();marker=self.root/'user.bin';marker.write_bytes(b'owned-marker')
        with self.assertRaises(index.QuotaIndexError):self.open('create')
        self.assertEqual(marker.read_bytes(),b'owned-marker')

    def test_relative_unc_ads_and_parent_alias_roots_are_rejected_before_creation(self):
        for path in ('relative',r'\\server\share\pool',str(self.root)+':stream',self.root/'..'/'alias'):
            with self.subTest(path=str(path)),self.assertRaises(index.QuotaIndexError):self.open('create',host_root=path)
        self.assertFalse(self.root.exists());self.assertFalse((Path(self.temp.name)/'alias').exists())

    def test_hardlinked_lease_index_or_day_are_rejected_without_deleting_either_name(self):
        for name in ('owner.lock','index.json','day-2026-10-30.bin'):
            with self.subTest(name=name):
                self.root=Path(self.temp.name)/name.replace('.','-');self.seed()
                link=Path(self.temp.name)/('alias-'+name);os.link(self.root/name,link)
                with self.assertRaises(index.QuotaIndexError):self.open()
                self.assertTrue(link.exists());self.assertTrue((self.root/name).exists())

    def test_exhausted_and_unlimited_days_keep_original_totals_when_switching(self):
        for limit,initial in ((100,100),(0,17)):
            with self.subTest(limit=limit):
                self.root=Path(self.temp.name)/f'limit-{limit}';self.day='2026-10-30'
                p=BASE|dict(limit=limit,initialUsed=initial)
                owner=self.open('create',policy=p)
                self.assertEqual(owner.snapshot()['assessment']['observedUsed'],initial)
                self.day='2026-10-31';self.assertTrue(owner.advance_day())
                r=owner.snapshot()['assessment'];self.assertEqual([d['used'] for d in r['days']],[initial,0])
                self.assertEqual(r['remainingTokens'],100 if limit else None)
                owner.close()

    def test_actual_v2_baseline_and_consumption_survive_cold_recovery(self):
        self.seed();owner=self.open();r=owner.snapshot()
        self.assertEqual((r['currentDay'],r['assessment']['observedUsed'],r['assessment']['remainingTokens']),('2026-10-30',32,68))
        self.assertFalse(r['runtimeAdmissionAllowed']);self.assertFalse(r['antiRollbackGuaranteed'])

    def test_original_native_volume_identity_is_not_a_js_budget_integer(self):
        owner=self.open('create');entry=owner._state['entries'][0]
        self.assertEqual(entry['fileId'],list(owner._stores[0]._file_id))
        native=[2**64-1,2**128-1]
        owner._state['entries'][0]['fileId']=native
        owner._validate_state()  # identity shape, not a claim that this is the original file
        owner._state['entries'][0]['fileId']=list(owner._stores[0]._file_id)
        owner.close();self.rewrite(lambda v:v['entries'][0].update(fileId=native))
        with self.assertRaises(index.QuotaIndexError):self.open()  # exact original identity still required

    def intent(self,owner):
        self.day='2026-10-31'
        def fail(_owner,stage):
            if stage=='intent_published':raise OSError('owned-publish-stop')
        with patch.object(index,'_checkpoint',side_effect=fail),self.assertRaises(index.QuotaIndexError):owner.advance_day()
        owner.close();self.assertIsNotNone(json.loads((self.root/'index.json').read_bytes())['payload']['pending'])

    def test_torn_pending_new_day_is_preserved_not_overwritten(self):
        owner=self.open('create');self.consume(owner);self.intent(owner)
        p=self.root/'day-2026-10-31.bin';p.write_bytes(b'\x00')
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertEqual(p.read_bytes(),b'\x00')

    def test_pending_new_day_with_even_cancelled_attempt_is_not_empty_genesis(self):
        owner=self.open('create');self.intent(owner)
        s=open_crash_store(enabled=True,contract=CONTRACT,host_path=self.root/'day-2026-10-31.bin',
            binding=owner._binding('2026-10-31'),mode='create',clock=lambda:10.)
        try:t=self.reserve(s.ledger);s.ledger.cancel(t)
        finally:s.close()
        raw=(self.root/'day-2026-10-31.bin').read_bytes()
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertEqual((self.root/'day-2026-10-31.bin').read_bytes(),raw)

    def test_pending_old_head_changed_and_sealed_history_changed_are_refused(self):
        owner=self.open('create');self.consume(owner);self.intent(owner)
        def change_old():
            s=open_crash_store(enabled=True,contract=CONTRACT,host_path=self.root/'day-2026-10-30.bin',
                binding=owner._binding('2026-10-30'),clock=lambda:10.)
            try:t=self.reserve(s.ledger,2);s.ledger.cancel(t)
            finally:s.close()
        change_old()
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.root=Path(self.temp.name)/'sealed';self.day='2026-10-30'
        owner=self.open('create');self.consume(owner);self.day='2026-10-31';owner.advance_day();owner.close()
        change_old()
        with self.assertRaises(index.QuotaIndexError):self.open()

    def test_metadata_close_failure_retains_original_fd_and_lease(self):
        owner=self.open('create');original=index.os.close
        def fail_metadata(fd):
            if fd in owner._metadata_fds:raise OSError('owned-close-fault')
            return original(fd)
        try:
            with patch.object(index.os,'close',side_effect=fail_metadata):
                with self.assertRaises(index.QuotaIndexError):owner.snapshot()
                self.assertFalse(owner.close());self.assertTrue(owner.snapshot()['cleanupPending'])
            self.assertEqual(len(owner._metadata_fds),1)
            with self.assertRaises(index.QuotaIndexError):self.open()
        finally:
            # TEST-ONLY disposal of the deliberately failing original descriptor.
            for fd in tuple(owner._metadata_fds):original(fd)
            owner._metadata_fds.clear();owner._foreign_pending=False;owner.close()

    def test_original_lease_close_failure_is_pending_and_not_automatically_retried(self):
        owner=self.open('create');fd=owner._lease;original=index.os.close;calls=[]
        def fail(fd_value):
            if fd_value==fd:calls.append(fd_value);raise OSError('owned-lease-close')
            return original(fd_value)
        try:
            with patch.object(index.os,'close',side_effect=fail):
                self.assertFalse(owner.close());self.assertFalse(owner.close())
            self.assertEqual(calls,[fd]);self.assertTrue(owner.snapshot()['cleanupPending'])
            with self.assertRaises(index.QuotaIndexError):self.open()
        finally:
            original(fd);owner._lease=None;owner._closed=True  # TEST-ONLY retained-handle disposal

    def test_adjacent_day_publishes_once_seals_old_head_and_retires_old_tickets(self):
        owner=self.open('create');self.consume(owner);old=owner.ledger
        before=owner._stores[0]._read();self.day='2026-10-31'
        with self.assertRaisesRegex(index.QuotaIndexError,'switch_required'):_=owner.ledger
        self.assertTrue(owner.advance_day());self.assertFalse(owner.advance_day())
        with self.assertRaises(ValueError):self.reserve(old,2)
        self.assertEqual(owner._stores[0]._read(),before)
        r=owner.snapshot();self.assertEqual(r['assessment']['observedUsed'],0)
        self.assertEqual([d['used'] for d in r['assessment']['days']],[32,0])
        self.assertIsNotNone(owner._state['entries'][0]['sealedHead'])
        self.consume(owner,2);owner.close();recovered=self.open()
        self.assertEqual([d['used'] for d in recovered.snapshot()['assessment']['days']],[32,15])

    def test_held_and_unknown_usage_block_without_intent_or_next_file(self):
        for dispatched in (False,True):
            with self.subTest(dispatched=dispatched):
                self.root=Path(self.temp.name)/str(dispatched);self.day='2026-10-30'
                owner=self.open('create');ledger=owner.ledger;t=self.reserve(ledger)
                if dispatched:ledger.dispatch(t)
                before=(self.root/'index.json').read_bytes();self.day='2026-10-31'
                with self.assertRaisesRegex(index.QuotaIndexError,'unresolved'):owner.advance_day()
                self.assertEqual((self.root/'index.json').read_bytes(),before)
                self.assertFalse((self.root/'day-2026-10-31.bin').exists())
                owner.close()

    def test_explicit_original_cancel_then_switch_does_not_refund_consumption(self):
        owner=self.open('create');self.consume(owner);ledger=owner.ledger;t=self.reserve(ledger,2)
        self.day='2026-10-31'
        with self.assertRaises(index.QuotaIndexError):owner.advance_day()
        ledger.cancel(t)  # original private ticket, no index-generated cancel/refund
        self.assertTrue(owner.advance_day());self.assertEqual(owner.snapshot()['assessment']['days'][0]['used'],32)

    def test_cold_unknown_remains_held_and_cannot_be_switched_away(self):
        owner=self.open('create');ledger=owner.ledger;t=self.reserve(ledger);ledger.dispatch(t);owner.close()
        self.day='2026-10-31';owner=self.open()
        self.assertEqual(owner.snapshot()['assessment']['state'],'unknown_usage')
        with self.assertRaisesRegex(index.QuotaIndexError,'unresolved'):owner.advance_day()

    def test_day_gap_is_explicit_block_not_automatic_empty_history(self):
        owner=self.open('create');self.day='2026-11-01'
        with self.assertRaisesRegex(index.QuotaIndexError,'day_gap'):owner.advance_day()
        self.assertEqual(owner._state['currentDay'],'2026-10-30')
        self.assertFalse((self.root/'day-2026-10-31.bin').exists())

    def test_backward_clock_same_boot_and_cold_old_date_are_rejected(self):
        owner=self.open('create');self.day='2026-10-31';owner.advance_day();self.day='2026-10-30'
        with self.assertRaises(index.QuotaIndexError):owner.snapshot()
        self.assertTrue(owner._failed);owner.close()
        with self.assertRaises(index.QuotaIndexError):self.open()

    def test_second_owner_cannot_steal_original_lease_or_close_first(self):
        owner=self.open('create')
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.consume(owner);self.assertEqual(owner.snapshot()['assessment']['observedUsed'],32)

    def test_missing_committed_day_file_and_wrong_identity_never_recreate(self):
        self.seed();p=self.root/'day-2026-10-30.bin';raw=p.read_bytes();p.unlink()
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertFalse(p.exists());p.write_bytes(raw)
        with self.assertRaises(index.QuotaIndexError):self.open()

    def test_torn_or_duplicate_or_noncanonical_index_rejected_without_repair(self):
        self.seed();p=self.root/'index.json';before=p.read_bytes()
        for raw in (before[:-1],b'{"payload":{},"payload":{},"sha256":"x"}',b' '+before):
            p.write_bytes(raw)
            with self.assertRaises(index.QuotaIndexError):self.open()
            self.assertEqual(p.read_bytes(),raw)
        p.write_bytes(before)

    def test_changed_policy_cutover_or_timezone_cannot_reset_or_rebind(self):
        self.seed();before=(self.root/'index.json').read_bytes()
        for change in (dict(epoch=2),dict(limit=101),dict(initialUsed=0),dict(cutoverId='e'*48),dict(domainId='f'*48)):
            with self.assertRaises(index.QuotaIndexError):self.open(policy=BASE|change)
            self.assertEqual((self.root/'index.json').read_bytes(),before)

    def test_rehashed_manifest_gap_bad_id_and_illegal_pending_are_rejected(self):
        self.seed();p=self.root/'index.json';before=p.read_bytes()
        mutations=[lambda v:v['entries'][0].update(day='2026-10-31'),
            lambda v:v['entries'][0].update(fileId=[True,1]),
            lambda v:v.update(pending=dict(nextDay='2026-11-01',previousHead='a'*64)),
            lambda v:v.update(extra=True)]
        for mutate in mutations:
            self.rewrite(mutate)
            with self.assertRaises(index.QuotaIndexError):self.open()
            p.write_bytes(before)

    def test_unknown_files_in_owned_namespace_do_not_get_scanned_or_deleted(self):
        self.seed();extra=self.root/'unexpected.bin';extra.write_bytes(b'owned-counterexample')
        with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertEqual(extra.read_bytes(),b'owned-counterexample')

    def test_stale_metadata_staging_slot_is_not_a_committed_day(self):
        self.seed();(self.root/'index.tmp').write_bytes(b'partial metadata')
        self.day='2026-10-31';owner=self.open();self.assertTrue(owner.advance_day())
        self.assertFalse((self.root/'index.tmp').exists())

    def test_reentry_and_wrong_thread_cannot_switch_or_close(self):
        owner=self.open('create');errors=[]
        def other():
            try:owner.close()
            except Exception as error:errors.append(type(error))
        t=threading.Thread(target=other);t.start();t.join();self.assertEqual(errors,[index.QuotaIndexError])
        owner._day_source=lambda:owner.snapshot()
        with self.assertRaises(index.QuotaIndexError):owner.snapshot()
        self.assertTrue(owner._failed)

    def test_mutated_return_values_do_not_change_index_or_original_ledger(self):
        owner=self.open('create');r=owner.snapshot();r['assessment']['days'][0]['used']=999
        self.assertEqual(owner.snapshot()['assessment']['observedUsed'],17)

    def test_live_index_byte_change_is_sticky_and_no_fallback(self):
        owner=self.open('create');p=self.root/'index.json';p.write_bytes(b'bad')
        with self.assertRaises(index.QuotaIndexError):owner.snapshot()
        self.assertTrue(owner._failed);self.assertEqual(p.read_bytes(),b'bad')

    def test_short_write_flush_and_replace_faults_preserve_old_day(self):
        for kind in ('short','flush','replace'):
            with self.subTest(kind=kind):
                self.root=Path(self.temp.name)/kind;self.day='2026-10-30';owner=self.open('create');self.consume(owner)
                raw=(self.root/'index.json').read_bytes();self.day='2026-10-31';original=index.os.write
                patches={'short':patch.object(index.os,'write',side_effect=lambda fd,b:original(fd,b[:1])),
                    'flush':patch.object(index.os,'fsync',side_effect=OSError('owned-fault')),
                    'replace':patch.object(index.os,'replace',side_effect=OSError('owned-fault'))}
                with patches[kind],self.assertRaises(index.QuotaIndexError):owner.advance_day()
                self.assertEqual((self.root/'index.json').read_bytes(),raw);self.assertTrue(owner._failed);owner.close()
                recovered=self.open();self.assertEqual(recovered.snapshot()['assessment']['observedUsed'],32)
                self.assertTrue(recovered.advance_day());recovered.close()

    def test_original_store_close_failure_retains_lease_and_reports_pending(self):
        owner=self.open('create');s=owner._stores[0]
        with patch.object(s,'close',return_value=False):
            self.assertFalse(owner.close());self.assertTrue(owner.snapshot()['cleanupPending'])
            with self.assertRaises(index.QuotaIndexError):self.open()
        self.assertTrue(owner.close())  # observing an unchanged original store; no injected fd retry

    def test_calendar_capacity_blocks_instead_of_replacing_history(self):
        owner=self.open('create')
        for i in range(1,32):
            self.day=(date(2026,10,30)+timedelta(days=i)).isoformat();self.assertTrue(owner.advance_day())
        self.day=(date(2026,10,30)+timedelta(days=32)).isoformat();raw=(self.root/'index.json').read_bytes()
        with self.assertRaisesRegex(index.QuotaIndexError,'archive_required'):owner.advance_day()
        self.assertEqual(len(owner._state['entries']),32);self.assertEqual((self.root/'index.json').read_bytes(),raw)

    def test_all_production_authority_flags_remain_false(self):
        owner=self.open('create');r=owner.snapshot()
        for key in ('runtimeAdmissionAllowed','productionReady','inventoryComplete','wholeDayAccountUsageVerified',
                    'antiRollbackGuaranteed','providerExitObserved','applicationCoverageComplete','formalAgentConnected',
                    'automaticCalendarRolloverImplemented'):
            self.assertIs(r[key],False);self.assertIs(index.contract_status()[key],False)

    def test_actual_child_crash_at_each_switch_boundary_preserves_consumption_once(self):
        stages=('old_retired','intent_staged','intent_published','next_created','active_staged','active_published')
        for stage in stages:
            with self.subTest(stage=stage):
                self.root=Path(self.temp.name)/stage;self.day='2026-10-30';self.seed();self.day='2026-10-31'
                p=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--owned-crash',str(self.root),stage],
                    cwd=ROOT/'engine',capture_output=True,timeout=20)
                self.assertEqual(p.returncode,77,p.stderr.decode(errors='replace'))
                recovered=self.open()
                if recovered._state['currentDay']=='2026-10-30':self.assertTrue(recovered.advance_day())
                r=recovered.snapshot();self.assertEqual([d['used'] for d in r['assessment']['days']],[32,0])
                self.assertFalse(recovered.advance_day());recovered.close()
                print(json.dumps(dict(ownedQuotaIndexCrash=True,stage=stage,childExit=p.returncode,oldUsed=32,newUsed=0,realApiCalls=0)))

    def test_initialization_crash_does_not_adopt_unpublished_baseline(self):
        for stage in ('initialized_ledger','initial_staged','initial_published'):
            with self.subTest(stage=stage):
                self.root=Path(self.temp.name)/stage
                p=subprocess.run([sys.executable,str(Path(__file__).resolve()),'--owned-init-crash',str(self.root),stage],
                    cwd=ROOT/'engine',capture_output=True,timeout=20)
                self.assertEqual(p.returncode,77,p.stderr.decode(errors='replace'))
                if stage=='initial_published':self.assertEqual(self.open().snapshot()['assessment']['observedUsed'],17)
                else:
                    with self.assertRaises(index.QuotaIndexError):self.open()
                    with self.assertRaises(index.QuotaIndexError):self.open('create')
                    self.assertTrue((self.root/'day-2026-10-30.bin').exists())


def _owned_probe(path,stage,initial):
    def stop(_owner,current):
        if current==stage:os._exit(77)
    index._checkpoint=stop
    owner=owned_open(Path(path),'2026-10-30' if initial else '2026-10-31','create' if initial else 'recover')
    if not initial:owner.advance_day()
    raise AssertionError('owned checkpoint did not execute')


if __name__=='__main__':
    if len(sys.argv)==4 and sys.argv[1] in {'--owned-crash','--owned-init-crash'}:
        _owned_probe(sys.argv[2],sys.argv[3],sys.argv[1]=='--owned-init-crash')
    else:unittest.main()
