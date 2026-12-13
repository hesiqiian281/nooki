"""Owned metadata/OS-lock regressions. Real children are fixed Python fixtures."""
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from core.dsh_service_lease import ServiceLease,LeaseError
from core import jsonstore

URL='http://127.0.0.1:54321'
ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'.runtime-cache/r47-dsh-adapter-boundary-20261115/candidate-source/engine'
CHILD=ROOT/'scripts/fixtures/r47-dsh-lease-child.py'


class LeaseChecks(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup)
        self.directory=Path(self.temporary.name);self.leases=[]
        self.addCleanup(self._close)
    def _close(self):
        for lease in self.leases:lease.close_handle()
    def make(self,owner='owner-a',birth='birth-a',url=URL):
        lease=ServiceLease(self.directory,url,owner,birth);self.leases.append(lease);return lease

    def test_same_endpoint_has_one_os_owner_and_never_unlinks_lock(self):
        one=self.make();token=one.acquire();one.mark_starting(token);one.mark_owned(token,'owned-1','process-birth-1')
        lock=one.lock_path;before=lock.stat()
        two=self.make('owner-b','birth-b')
        with self.assertRaisesRegex(LeaseError,'lease_busy'):two.acquire()
        one.release(token,confirmed_closed=True)
        self.assertTrue(lock.exists());self.assertEqual((lock.stat().st_dev,lock.stat().st_ino),(before.st_dev,before.st_ino))
        three=self.make('owner-c','birth-c');next_token=three.acquire()
        self.assertEqual(three.snapshot()['state'],'claimed');three.release(next_token,confirmed_closed=True)

    def test_unknown_release_unlocks_handle_but_permanently_keeps_risk(self):
        one=self.make();token=one.acquire();one.mark_starting(token)
        one.mark_owned(token,'owned-1','process-birth-1')
        result=one.release(token,confirmed_closed=False)
        self.assertFalse(result['service_closed']);self.assertEqual(result['state'],'unknown')
        with self.assertRaisesRegex(LeaseError,'lease_token_invalid'):one.release(token,confirmed_closed=True)
        two=self.make('owner-b','birth-b')
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):two.acquire()
        self.assertEqual(json.loads(one.path.read_text(encoding='utf-8'))['state'],'unknown')

    def test_abandoned_active_record_is_orphaned_even_with_same_pid_like_identity(self):
        one=self.make();token=one.acquire();one.mark_starting(token);one.close_handle()
        two=self.make()
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):two.acquire()
        self.assertEqual(json.loads(one.path.read_text(encoding='utf-8'))['state'],'starting')

    def test_closed_record_allows_a_new_owner_without_reusing_token(self):
        one=self.make();old=one.acquire();one.release(old,confirmed_closed=True)
        two=self.make('owner-b','birth-b');new=two.acquire()
        self.assertIsNot(new,old)
        with self.assertRaisesRegex(LeaseError,'lease_token_invalid'):two.mark_starting(old)
        two.release(new,confirmed_closed=True)

    def test_model_boolean_or_equal_text_cannot_forge_lease_token(self):
        one=self.make();token=one.acquire()
        for forged in (object(),{'approved':True},True,None):
            with self.assertRaisesRegex(LeaseError,'lease_token_invalid'):one.mark_starting(forged)
        self.assertEqual(one.snapshot()['state'],'claimed');one.release(token,confirmed_closed=True)

    def test_tampered_nonce_or_owner_record_is_not_overwritten(self):
        one=self.make();token=one.acquire();original=json.loads(one.path.read_text(encoding='utf-8'))
        original['owner_birth']='different-birth';jsonstore.dump(one.path,original)
        with self.assertRaisesRegex(LeaseError,'lease_identity_changed'):one.mark_starting(token)
        self.assertEqual(json.loads(one.path.read_text(encoding='utf-8'))['owner_birth'],'different-birth')

    def test_storage_failure_stops_before_start_permission_and_retains_active_record(self):
        one=self.make();token=one.acquire()
        with patch.object(jsonstore,'dump',side_effect=OSError('owned simulated storage failure')):
            with self.assertRaisesRegex(LeaseError,'lease_storage_unknown'):one.mark_starting(token)
        one.close_handle()
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):self.make('owner-b','birth-b').acquire()

    def test_missing_main_with_backup_never_restores_old_closed_state(self):
        one=self.make();token=one.acquire();one.mark_starting(token);one.mark_owned(token,'owned-1','process-birth-1')
        one.close_handle();one.path.unlink()
        with self.assertRaisesRegex(LeaseError,'lease_storage_unknown'):self.make('owner-b','birth-b').acquire()
        self.assertFalse(one.path.exists())

    def test_corrupt_or_oversized_metadata_is_not_reset(self):
        for value in ('not-json','x'*5000):
            with self.subTest(value=len(value)):
                root=self.directory/str(len(value));root.mkdir()
                one=ServiceLease(root,URL,'owner-a','birth-a');self.leases.append(one)
                one.acquire();one.close_handle();one.path.write_text(value,encoding='utf-8')
                two=ServiceLease(root,URL,'owner-b','birth-b');self.leases.append(two)
                with self.assertRaises(LeaseError):two.acquire()
                self.assertEqual(one.path.read_text(encoding='utf-8'),value)

    def test_state_and_reason_types_are_validated_without_raw_error_echo(self):
        one=self.make();one.acquire();record=json.loads(one.path.read_text(encoding='utf-8'));one.close_handle()
        record['state']=['owned'];one.path.write_text(json.dumps(record),encoding='utf-8')
        with self.assertRaisesRegex(LeaseError,'lease_invalid'):self.make('owner-b','birth-b').acquire()

    def test_endpoints_are_normalized_and_cannot_select_private_targets(self):
        one=self.make(url=URL+'/');token=one.acquire()
        with self.assertRaisesRegex(LeaseError,'lease_busy'):self.make('owner-b','birth-b').acquire()
        for url in ('https://example.invalid:3080','http://user:secret@127.0.0.1:3080',
                    'http://127.0.0.1:3080/?token=secret','http://127.0.0.1:3080/api/health'):
            with self.assertRaisesRegex(LeaseError,'lease_invalid'):self.make(url=url)
        self.assertNotIn('nonce',one.snapshot());one.release(token,confirmed_closed=True)

    def test_another_endpoint_has_an_independent_lifecycle_lock(self):
        one=self.make();first=one.acquire()
        two=self.make('owner-b','birth-b','http://127.0.0.1:54322');second=two.acquire()
        self.assertNotEqual(one.lock_path,two.lock_path)
        one.release(first,confirmed_closed=True);two.release(second,confirmed_closed=True)

    def test_replaced_lock_identity_never_becomes_same_owner(self):
        one=self.make();token=one.acquire()
        # A deterministic identity mismatch without deleting an actual locked
        # inode or depending on Windows rename permissions.
        one._file_id=(one._file_id[0],one._file_id[1]+1)
        with self.assertRaisesRegex(LeaseError,'lease_identity_changed'):one.mark_starting(token)


class LeaseProcessChecks(unittest.TestCase):
    def setUp(self):
        self.temporary=tempfile.TemporaryDirectory();self.addCleanup(self.temporary.cleanup)
        self.directory=Path(self.temporary.name)
    def _reap(self,child):
        if child.poll() is None:
            try:child.communicate('close\n',timeout=3)
            except (OSError,subprocess.TimeoutExpired):
                child.kill();child.communicate(timeout=3) # only this held fixture
    def _spawn(self,owner):
        # Strict parent runner admits only this exact reviewed caller/argv.
        argv=[sys.executable,'-I','-B',str(CHILD),str(SOURCE),str(self.directory),URL,owner,'birth-'+owner,'hold']
        environment={k:os.environ[k] for k in ('SystemRoot','WINDIR','PATH') if k in os.environ}
        environment.update(HOME=str(self.directory),USERPROFILE=str(self.directory),TEMP=str(self.directory),TMP=str(self.directory),PYTHONDONTWRITEBYTECODE='1')
        child=subprocess.Popen(argv,cwd=self.directory,env=environment,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,text=True,encoding='utf-8',creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.addCleanup(self._reap,child);return child

    def test_real_children_contend_without_double_start(self):
        a=self._spawn('child-a');b=self._spawn('child-b')
        outputs=[json.loads(a.stdout.readline()),json.loads(b.stdout.readline())]
        proof=self.directory.parent/'r47-lease-real-child-race.json'
        proof.write_text(json.dumps({'scope':'fixed_synthetic_python_fixture_no_dsh','initial_outputs':outputs}),encoding='utf-8')
        self.assertEqual(sum(value.get('state')=='owned' for value in outputs),1)
        self.assertEqual(sum(value.get('error')=='lease_busy' for value in outputs),1)
        winner=a if outputs[0].get('state')=='owned' else b;loser=b if winner is a else a
        winner.communicate('close\n',timeout=10);loser.communicate(timeout=10)
        proof.write_text(json.dumps({'scope':'fixed_synthetic_python_fixture_no_dsh','initial_outputs':outputs,
            'winner_exit':winner.returncode,'loser_exit':loser.returncode,'real_dsh_starts':0}),encoding='utf-8')
        self.assertEqual(winner.returncode,0);self.assertEqual(loser.returncode,3)
        new=ServiceLease(self.directory,URL,'parent','parent-birth')
        token=new.acquire();new.release(token,confirmed_closed=True)

    def test_crashed_child_releases_os_lock_but_cannot_be_stolen(self):
        child=self._spawn('child-crash');ready=json.loads(child.stdout.readline());self.assertEqual(ready['state'],'owned')
        child.communicate('crash\n',timeout=10);self.assertEqual(child.returncode,23)
        new=ServiceLease(self.directory,URL,'parent','parent-birth')
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):new.acquire()
        record=json.loads(new.path.read_text(encoding='utf-8'));self.assertEqual(record['state'],'owned')
        proof=self.directory.parent/'r47-lease-real-child-crash.json'
        proof.write_text(json.dumps({'scope':'fixed_synthetic_python_fixture_no_dsh','initial_output':ready,
            'crash_exit':child.returncode,'after_crash_state':record['state'],'next_acquire':'lease_orphaned',
            'lock_file_retained':new.lock_path.exists(),'real_dsh_starts':0}),encoding='utf-8')
