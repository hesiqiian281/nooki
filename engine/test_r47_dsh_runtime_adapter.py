"""Synthetic service I/O over the real isolated lease; never launches DSH."""
import asyncio
import dataclasses
import unittest
from unittest.mock import patch

from core.dsh_lifecycle import (Lifecycle,ServiceEvidence,OwnedProcess,StopEvidence,
                                ServiceFault,PROTOCOL)
from core.dsh_runtime_adapter import (RuntimeAdapter,RuntimeCheck,
                                      prepare_contract,launch_plan)
from core.dsh_service_lease import ServiceLease,LeaseError
from core import jsonstore
from test_desktop_relation import Fixture

URL='http://127.0.0.1:54329'


class FakeServiceIO:
    synthetic_only=True
    def __init__(self,contract):
        self.contract=contract;self.plan=launch_plan(contract);self.inspect_count=0
        self.start_count=0;self.stop_count=0;self.detach_count=0;self.external=None
        self.process=None;self.start_error=None;self.ready_error=None;self.inspect_error=None
        self.external_after=None;self.check_change={};self.stop_closed=True;self.foreign=False;self.identity_error=None
        self.gate=None;self.entered=None;self.business_calls=0
    def proof(self,instance='external-owned-by-user'):
        return ServiceEvidence(URL,instance,'0.2.1-rc.2',PROTOCOL,True,'slash-request')
    async def inspect(self,target):
        self.inspect_count+=1
        if self.inspect_error:raise self.inspect_error
        if self.external_after is not None and self.inspect_count>=self.external_after:return self.proof()
        return self.external
    async def runtime_check(self,plan):
        check=RuntimeCheck('0.2.1-rc.2',self.contract.node,self.contract.installed,
                           plan.runtime_fingerprint,plan.profile_sha256,14,())
        return dataclasses.replace(check,**self.check_change)
    async def start(self,plan,nonce):
        self.start_count+=1
        if self.entered:self.entered.set()
        if self.gate:await self.gate.wait()
        if self.start_error:raise self.start_error
        self.process=OwnedProcess(object(),'owned-service','birth-one',nonce)
        return self.process
    async def ready(self,process,nonce,target):
        if self.ready_error:raise self.ready_error
        return self.proof(process.instance_id)
    async def identity(self,process,nonce):
        if self.identity_error:raise self.identity_error
        if self.foreign:return OwnedProcess(object(),process.instance_id,'pid-reused',nonce)
        return self.process
    async def stop(self,process,nonce):
        self.stop_count+=1
        return StopEvidence(process.instance_id,nonce,self.stop_closed,self.stop_closed)
    async def detach(self,connection):self.detach_count+=1


class AdapterBoundaryChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        Fixture.setUp(self)
        self.lease_root=self.directory/'runtime-owned';self.lease_root.mkdir()
        self.pins=(('package.json','a'*64),)+tuple(('node_modules/owned/module-'+str(i)+'.js','b'*64) for i in range(13))
        self.contract=prepare_contract(node=str(self.directory/'public-node/node.exe'),
            installed=str(self.directory/'public-dsh'),endpoint_url=URL,
            owned_root=str(self.lease_root),profile_name='whale-owned-readonly',
            profile_sha256='c'*64,pins=self.pins)
        self.leases=[]
    def make(self,contract=None,io=None):
        contract=contract or self.contract;io=io or FakeServiceIO(contract)
        def lease_factory(target):
            lease=ServiceLease(self.lease_root,target,'owned-test-owner','owned-test-birth')
            self.leases.append(lease);return lease
        return RuntimeAdapter(contract,io,lease_factory),io
    async def owner(self,**kwargs):
        adapter,io=self.make(**kwargs);owner=Lifecycle(adapter,URL)
        self.addAsyncCleanup(owner.close)
        return owner,adapter,io

    async def test_contract_is_branded_and_model_json_or_equal_copy_cannot_launch(self):
        self.assertTrue(launch_plan(self.contract).synthetic_only)
        for bad in ({'approved':True,'path':str(self.directory)},dataclasses.replace(self.contract)):
            with self.assertRaises(ServiceFault):launch_plan(bad)
        adapter,io=self.make()
        with self.assertRaises(ServiceFault):RuntimeAdapter({'approved':True},io,lambda _:None)
        self.assertEqual(io.start_count,0)

    async def test_plan_is_isolated_and_not_full_web_or_arbitrary_environment(self):
        plan=launch_plan(self.contract);environment=dict(plan.environment)
        self.assertNotIn('web',plan.argv);self.assertNotIn('--from-default-profile',plan.argv)
        self.assertIn('--no-open',plan.argv);self.assertNotIn('PATH',environment)
        self.assertEqual(environment['DSH_HOME'],str(self.lease_root/'home'))
        self.assertEqual(environment['HOME'],environment['DSH_HOME'])
        self.assertEqual(plan.cwd,str(self.lease_root/'work'))
        self.assertFalse(any('KEY' in key or 'TOKEN' in key for key in environment))
        for name in ('web','desktop','headless','whale-owned-../../web'):
            with self.assertRaises(ValueError):prepare_contract(node=self.contract.node,installed=self.contract.installed,
                endpoint_url=URL,owned_root=str(self.lease_root),profile_name=name,
                profile_sha256='c'*64,pins=self.pins)

    async def test_contract_rejects_production_ports_credentials_external_or_new_version(self):
        base=dict(node=self.contract.node,installed=self.contract.installed,endpoint_url=URL,
                  owned_root=str(self.lease_root),profile_name='whale-owned-test',profile_sha256='c'*64,pins=self.pins)
        for change in ({'endpoint_url':'http://127.0.0.1:3080'},
                       {'endpoint_url':'http://127.0.0.1:18298'},
                       {'endpoint_url':'http://key:secret@127.0.0.1:54329'},
                       {'endpoint_url':'http://example.test:54329'},
                       {'endpoint_url':URL+'/?token=secret'},
                       {'version':'0.2.2-rc.3'},{'pins':self.pins[:-1]}):
            with self.subTest(change=change),self.assertRaises(ValueError):prepare_contract(**{**base,**change})

    async def test_real_backend_is_not_available_or_silently_selected(self):
        adapter,io=self.make();io.synthetic_only=False
        with self.assertRaises(ServiceFault):RuntimeAdapter(self.contract,io,lambda _:None)
        self.assertEqual(io.start_count,0)

    async def test_status_absence_does_not_acquire_lock_or_launch(self):
        adapter,io=self.make()
        self.assertIsNone(await adapter.inspect(URL))
        self.assertEqual(self.leases,[]);self.assertEqual(io.start_count,0)

    async def test_compatible_external_service_never_acquires_owner_or_stops(self):
        adapter,io=self.make();io.external=io.proof();owner=Lifecycle(adapter,URL)
        connection=await owner.ensure(allow_start=True)
        self.assertTrue(owner.validate(connection));self.assertEqual(owner.snapshot()['ownership'],'external')
        self.assertTrue((await owner.close())['closed'])
        self.assertEqual(self.leases,[]);self.assertEqual((io.start_count,io.stop_count,io.detach_count),(0,0,1))

    async def test_external_http_success_boolean_or_bad_auth_is_not_compatibility(self):
        for evidence in ({'httpStatus':200,'compatible':True},
                         ServiceEvidence(URL,'foreign','0.2.1-rc.2',PROTOCOL,False,'slash-request'),
                         ServiceEvidence(URL,'foreign','0.2.2-rc.3',PROTOCOL,True,'slash-request')):
            adapter,io=self.make();io.external=evidence
            with self.assertRaises(ServiceFault):await adapter.inspect(URL)
            self.assertEqual(self.leases,[]);self.assertEqual(io.start_count,0)

    async def test_start_uses_lease_and_runtime_then_exact_owner_can_close(self):
        owner,adapter,io=await self.owner()
        connection=await owner.ensure(allow_start=True)
        self.assertTrue(owner.validate(connection));self.assertEqual(len(self.leases),1)
        self.assertEqual(io.start_count,1)
        self.assertTrue((await owner.close())['closed']);self.assertEqual(io.stop_count,1)
        self.assertTrue((await owner.close())['closed']);self.assertEqual(io.stop_count,1)

    async def test_two_adapters_cannot_simultaneously_start_same_endpoint(self):
        first,one=self.make();second,two=self.make()
        a=Lifecycle(first,URL);b=Lifecycle(second,URL)
        self.addAsyncCleanup(a.close);self.addAsyncCleanup(b.close)
        one.gate=asyncio.Event();one.entered=asyncio.Event()
        task=asyncio.create_task(a.ensure(allow_start=True));await one.entered.wait()
        with self.assertRaises(Exception):await b.ensure(allow_start=True)
        self.assertEqual(two.start_count,0)
        one.gate.set();await task;self.assertEqual(one.start_count,1)

    async def test_external_service_appearing_after_lock_is_not_adopted(self):
        owner,adapter,io=await self.owner();io.external_after=2
        with self.assertRaises(Exception):await owner.ensure(allow_start=True)
        self.assertEqual(io.start_count,0);self.assertEqual(io.stop_count,0)

    async def test_runtime_pin_profile_or_tools_mismatch_blocks_spawn(self):
        for change in ({'runtime_fingerprint':'0'*64},{'exact_files':13},
                       {'profile_sha256':'d'*64},{'tools':('read_file','shell')}):
            adapter,io=self.make();io.check_change=change
            with self.subTest(change=change),self.assertRaises(ServiceFault):await adapter.start(URL,'1'*32)
            self.assertEqual(io.start_count,0)

    async def test_failed_start_is_unknown_and_another_owner_cannot_steal_record(self):
        adapter,io=self.make();io.start_error=TimeoutError('owned simulated start outcome unknown')
        with self.assertRaises(TimeoutError):await adapter.start(URL,'1'*32)
        self.assertEqual(io.start_count,1)
        with self.assertRaises(ServiceFault):await adapter.start(URL,'2'*32)
        other=ServiceLease(self.lease_root,URL,'other-test-owner','other-birth')
        with self.assertRaises(LeaseError):other.acquire()
        self.assertEqual(io.start_count,1)

    async def test_identity_change_cannot_stop_user_or_reused_pid(self):
        owner,adapter,io=await self.owner();await owner.ensure(allow_start=True);io.foreign=True
        self.assertFalse((await owner.close())['closed']);self.assertEqual(io.stop_count,0)
        self.assertEqual(owner.snapshot()['state'],'unknown')

    async def test_stop_unknown_retains_orphan_and_does_not_stop_twice(self):
        owner,adapter,io=await self.owner();await owner.ensure(allow_start=True);io.stop_closed=False
        self.assertFalse((await owner.close())['closed']);self.assertFalse((await owner.close())['closed'])
        self.assertEqual(io.stop_count,1)
        with self.assertRaises(LeaseError):ServiceLease(self.lease_root,URL,'other-owner','other-birth').acquire()

    async def test_identity_timeout_is_unknown_not_permission_to_stop_or_restart(self):
        owner,adapter,io=await self.owner();await owner.ensure(allow_start=True);io.identity_error=TimeoutError()
        self.assertFalse((await owner.close())['closed']);self.assertEqual(io.stop_count,0)
        with self.assertRaises(LeaseError):ServiceLease(self.lease_root,URL,'other-owner','other-birth').acquire()

    async def test_cancel_while_starting_closes_late_owned_handle_without_business(self):
        owner,adapter,io=await self.owner();io.gate=asyncio.Event();io.entered=asyncio.Event()
        task=asyncio.create_task(owner.ensure(allow_start=True));await io.entered.wait()
        self.assertFalse((await owner.cancel_start())['settled']);io.gate.set()
        with self.assertRaises(Exception):await task
        self.assertEqual(io.start_count,1);self.assertEqual(io.stop_count,1);self.assertEqual(io.business_calls,0)

    async def test_foreign_or_copied_process_handle_never_reaches_stop(self):
        owner,adapter,io=await self.owner();await owner.ensure(allow_start=True)
        foreign=dataclasses.replace(io.process,handle=object())
        with self.assertRaises(ServiceFault):await adapter.stop(foreign,io.process.owner_nonce)
        self.assertEqual(io.stop_count,0);self.assertTrue((await owner.close())['closed'])


class AdapterStorageFailureChecks(AdapterBoundaryChecks):
    async def asyncTearDown(self):
        # Preserve the failing assertion without leaking an owned test FD into
        # TemporaryDirectory cleanup. This does not mark the service closed.
        for lease in self.leases:lease.close_handle()

    def assert_orphaned(self,lease):
        self.assertIsNone(lease._fd)
        self.assertNotEqual(lease.snapshot()['state'],'closed')
        other=ServiceLease(self.lease_root,URL,'after-storage-fault','other-birth')
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):other.acquire()

    async def test_mark_starting_storage_failure_releases_only_local_fd_without_spawn(self):
        adapter,io=self.make();original=jsonstore.dump;count=0
        def fail_second(file,*args,**kwargs):
            nonlocal count
            count+=1
            if count==2:raise OSError('owned mark_starting persistence failure')
            return original(file,*args,**kwargs)
        with patch.object(jsonstore,'dump',side_effect=fail_second):
            with self.assertRaises(ServiceFault):await adapter.start(URL,'1'*32)
        self.assertEqual(io.start_count,0);self.assertEqual(len(self.leases),1)
        self.assert_orphaned(self.leases[0])

    async def test_mark_owned_storage_failure_keeps_known_handle_for_exact_stop(self):
        adapter,io=self.make();owner=Lifecycle(adapter,URL);self.addAsyncCleanup(owner.close)
        original=jsonstore.dump;broken=False
        def fail_owned(file,value,*args,**kwargs):
            nonlocal broken
            if value.get('state')=='owned':broken=True
            if broken:raise OSError('owned mark_owned persistence failure')
            return original(file,value,*args,**kwargs)
        with patch.object(jsonstore,'dump',side_effect=fail_owned):
            with self.assertRaises(Exception):await owner.ensure(allow_start=True)
            self.assertEqual(io.start_count,1);self.assertIsNotNone(io.process)
            self.assertIs(owner._owned,io.process)
            self.assertFalse(owner.validate(owner._connection))
            result=await owner.close()
        self.assertFalse(result['closed']);self.assertEqual(io.stop_count,1)
        self.assert_orphaned(self.leases[0])
        with self.assertRaises(Exception):await owner.ensure(allow_start=True)
        self.assertEqual(io.start_count,1)

    async def test_identity_unknown_plus_metadata_failure_never_stops_or_leaks_fd(self):
        adapter,io=self.make();owner=Lifecycle(adapter,URL);self.addAsyncCleanup(owner.close)
        await owner.ensure(allow_start=True);io.identity_error=TimeoutError('owned identity lost')
        with patch.object(jsonstore,'dump',side_effect=OSError('owned metadata unavailable')):
            result=await owner.close()
        self.assertFalse(result['closed']);self.assertEqual(io.stop_count,0)
        self.assert_orphaned(self.leases[0])
        with self.assertRaises(Exception):await owner.ensure(allow_start=True)
        self.assertEqual(io.start_count,1)

    async def test_stop_unknown_plus_metadata_failure_is_not_closed_or_retried(self):
        adapter,io=self.make();owner=Lifecycle(adapter,URL);self.addAsyncCleanup(owner.close)
        await owner.ensure(allow_start=True);original_stop=io.stop
        async def stop_then_unknown(process,nonce):
            await original_stop(process,nonce)
            raise TimeoutError('owned stop response lost')
        io.stop=stop_then_unknown
        with patch.object(jsonstore,'dump',side_effect=OSError('owned metadata unavailable')):
            result=await owner.close()
        self.assertFalse(result['closed']);self.assertEqual(io.stop_count,1)
        self.assertFalse((await owner.close())['closed']);self.assertEqual(io.stop_count,1)
        self.assert_orphaned(self.leases[0])

    async def test_successful_stop_with_failed_closed_record_never_caches_true_receipt(self):
        adapter,io=self.make();owner=Lifecycle(adapter,URL);self.addAsyncCleanup(owner.close)
        await owner.ensure(allow_start=True);process=io.process;original=jsonstore.dump
        def fail_closed(file,value,*args,**kwargs):
            if value.get('state')=='closed':raise OSError('owned closed record not durable')
            return original(file,value,*args,**kwargs)
        with patch.object(jsonstore,'dump',side_effect=fail_closed):
            result=await owner.close()
        self.assertFalse(result['closed']);self.assertEqual(io.stop_count,1)
        with self.assertRaises(ServiceFault):await adapter.stop(process,process.owner_nonce)
        self.assertEqual(io.stop_count,1);self.assert_orphaned(self.leases[0])
