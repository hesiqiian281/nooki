"""Synthetic adapter only: no service, process, socket or business dispatch."""
import asyncio
import unittest
from core.dsh_lifecycle import (Lifecycle, LifecycleError, ServiceFault, ServiceEvidence,
                                OwnedProcess, StopEvidence, Connection, PROTOCOL, endpoint)

URL='http://127.0.0.1:54321'

class FakeAdapter:
    def __init__(self,external=False):
        self.external=external;self.inspect_count=0;self.start_count=0;self.stop_count=0
        self.ready_count=0;self.detach_count=0;self.start_gate=None;self.entered=None
        self.inspect_error=None;self.start_error=None;self.ready_error=None
        self.version='0.2.1-rc.2';self.auth=True;self.stop_closed=True;self.same_identity=True
        self.process=None;self.now=None;self.business_calls=0;self.stop_gate=None;self.stop_entered=None
    def proof(self,instance='external-1'):
        return ServiceEvidence(URL,instance,self.version,PROTOCOL,self.auth,'slash-request')
    async def inspect(self,url):
        self.inspect_count+=1
        if self.inspect_error:raise self.inspect_error
        return self.proof() if self.external else None
    async def start(self,url,nonce):
        self.start_count+=1
        if self.entered:self.entered.set()
        if self.start_gate:await self.start_gate.wait()
        if self.start_error:raise self.start_error
        self.process=OwnedProcess(object(),'owned-1','birth-1',nonce)
        return self.process
    async def ready(self,process,nonce,url):
        self.ready_count+=1
        if self.ready_error:raise self.ready_error
        if self.now:self.now[0]+=20
        return self.proof(process.instance_id)
    async def identity(self,process,nonce):
        if not self.same_identity:return OwnedProcess(object(),'owned-1','reused-pid',nonce)
        return self.process
    async def stop(self,process,nonce):
        self.stop_count+=1
        if self.stop_entered:self.stop_entered.set()
        if self.stop_gate:await self.stop_gate.wait()
        return StopEvidence(process.instance_id,nonce,self.stop_closed,self.stop_closed)
    async def detach(self,connection):self.detach_count+=1


class LifecycleChecks(unittest.IsolatedAsyncioTestCase):
    def make(self,external=False):
        adapter=FakeAdapter(external);return Lifecycle(adapter,URL),adapter

    async def test_status_does_not_start_and_explicit_start_reuses_one_owner(self):
        manager,adapter=self.make()
        with self.assertRaisesRegex(LifecycleError,'not_running'):await manager.ensure()
        self.assertEqual(adapter.start_count,0)
        connection=await manager.ensure(allow_start=True)
        self.assertTrue(manager.validate(connection));self.assertEqual(adapter.start_count,1)
        self.assertIs(await manager.ensure(allow_start=True),connection)
        self.assertEqual((await manager.close())['closed'],True);self.assertEqual(adapter.stop_count,1)

    async def test_concurrent_starts_are_single_flight(self):
        manager,adapter=self.make();adapter.start_gate=asyncio.Event();adapter.entered=asyncio.Event()
        first=asyncio.create_task(manager.ensure(allow_start=True));await adapter.entered.wait()
        second=asyncio.create_task(manager.ensure(allow_start=True));await asyncio.sleep(0)
        adapter.start_gate.set();a,b=await asyncio.gather(first,second)
        self.assertIs(a,b);self.assertEqual(adapter.start_count,1);await manager.close()

    async def test_external_compatible_service_never_becomes_owned_or_stopped(self):
        manager,adapter=self.make(True);connection=await manager.ensure(allow_start=True)
        self.assertEqual(manager.snapshot()['ownership'],'external');self.assertTrue(manager.validate(connection))
        self.assertTrue((await manager.close())['closed']);self.assertEqual(adapter.stop_count,0)
        self.assertEqual(adapter.start_count,0);self.assertEqual(adapter.detach_count,1)

    async def test_http_success_or_model_boolean_is_not_compatibility_evidence(self):
        manager,adapter=self.make(True)
        async def forged(url):return {'httpStatus':200,'compatible':True,'approved':True}
        adapter.inspect=forged
        with self.assertRaisesRegex(LifecycleError,'invalid_evidence'):await manager.ensure(allow_start=True)
        self.assertEqual(adapter.start_count,0);self.assertEqual(adapter.stop_count,0)

    async def test_external_wrong_version_or_auth_is_sticky_no_fallback(self):
        for kind in ('version','auth'):
            manager,adapter=self.make(True)
            if kind=='version':adapter.version='0.2.2-rc.3'
            else:adapter.auth=False
            for repeat in range(2):
                with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
            self.assertEqual(adapter.inspect_count,1);self.assertEqual(adapter.start_count,0)

    async def test_connect_auth_origin_timeout_failures_do_not_fallback_start(self):
        for error in (ServiceFault('connection_failed'),ServiceFault('auth_failed'),ServiceFault('origin_rejected'),TimeoutError()):
            manager,adapter=self.make();adapter.inspect_error=error
            for repeat in range(2):
                with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
            self.assertEqual(adapter.start_count,0);self.assertEqual(adapter.business_calls,0)

    async def test_bind_conflict_and_start_failure_never_retry(self):
        for error in (ServiceFault('port_conflict'),TimeoutError(),OSError('owned simulated failure')):
            manager,adapter=self.make();adapter.start_error=error
            for repeat in range(2):
                with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
            self.assertEqual(adapter.start_count,1)
            self.assertFalse((await manager.close())['closed']) # no trustworthy handle

    async def test_ready_timeout_keeps_owner_and_blocks_restart_until_close(self):
        manager,adapter=self.make();adapter.ready_error=TimeoutError()
        with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
        with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
        self.assertEqual(adapter.start_count,1);self.assertEqual(manager.snapshot()['state'],'unknown')
        self.assertTrue((await manager.close())['closed']);self.assertEqual(adapter.stop_count,1)

    async def test_fake_clock_deadline_does_not_accept_late_ready(self):
        now=[10];adapter=FakeAdapter();adapter.now=now
        manager=Lifecycle(adapter,URL,clock=lambda:now[0],startup_timeout=5)
        with self.assertRaisesRegex(LifecycleError,'startup_timeout'):await manager.ensure(allow_start=True)
        self.assertEqual(manager.snapshot()['state'],'unknown');self.assertTrue((await manager.close())['closed'])

    async def test_cancel_during_start_waits_for_late_handle_and_cleans_exact_owner(self):
        manager,adapter=self.make();adapter.start_gate=asyncio.Event();adapter.entered=asyncio.Event()
        started=asyncio.create_task(manager.ensure(allow_start=True));await adapter.entered.wait()
        pending=await manager.cancel_start();self.assertFalse(pending['settled']);self.assertEqual(adapter.stop_count,0)
        adapter.start_gate.set()
        with self.assertRaisesRegex(LifecycleError,'cancelled'):await started
        self.assertEqual(adapter.stop_count,1);self.assertEqual(adapter.ready_count,0)
        with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)

    async def test_close_during_start_drains_late_handle_once(self):
        manager,adapter=self.make();adapter.start_gate=asyncio.Event();adapter.entered=asyncio.Event()
        started=asyncio.create_task(manager.ensure(allow_start=True));await adapter.entered.wait()
        closing=asyncio.create_task(manager.close());await asyncio.sleep(0)
        self.assertFalse(closing.done());adapter.start_gate.set()
        with self.assertRaises(LifecycleError):await started
        self.assertTrue((await closing)['closed']);self.assertTrue((await manager.close())['closed'])
        self.assertEqual(adapter.stop_count,1)

    async def test_owner_deadline_returns_without_cancelling_late_start(self):
        adapter=FakeAdapter();adapter.start_gate=asyncio.Event();adapter.entered=asyncio.Event()
        async def timer(task,timeout,phase):
            if phase=='start':
                await adapter.entered.wait();raise TimeoutError()
            return await asyncio.shield(task)
        manager=Lifecycle(adapter,URL,waiter=timer)
        with self.assertRaisesRegex(LifecycleError,'startup_timeout'):await manager.ensure(allow_start=True)
        self.assertEqual(manager.snapshot()['state'],'unknown');self.assertFalse(manager._startup.done())
        with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
        adapter.start_gate.set()
        with self.assertRaisesRegex(LifecycleError,'startup_timeout'):await manager._startup
        self.assertEqual(adapter.ready_count,0);self.assertEqual(adapter.stop_count,1)
        self.assertTrue((await manager.close())['closed']);self.assertEqual(adapter.start_count,1)

    async def test_close_deadline_retains_late_handle_cleanup_without_restart(self):
        adapter=FakeAdapter();adapter.start_gate=asyncio.Event();adapter.entered=asyncio.Event()
        async def timer(task,timeout,phase):
            if phase=='close_start':raise TimeoutError()
            return await asyncio.shield(task)
        manager=Lifecycle(adapter,URL,waiter=timer)
        started=asyncio.create_task(manager.ensure(allow_start=True));await adapter.entered.wait()
        closed=await manager.close();self.assertFalse(closed['closed']);self.assertEqual(closed['reason'],'cleanup_unknown')
        self.assertFalse(manager._startup.done());adapter.start_gate.set()
        with self.assertRaisesRegex(LifecycleError,'cleanup_unknown'):await started
        self.assertEqual(adapter.ready_count,0);self.assertEqual(adapter.stop_count,1)
        self.assertFalse((await manager.close())['closed']) # original uncertain close is retained
        self.assertEqual(adapter.start_count,1)

    async def test_stop_deadline_is_unknown_and_late_stop_is_not_issued_twice(self):
        adapter=FakeAdapter();adapter.stop_gate=asyncio.Event();adapter.stop_entered=asyncio.Event()
        async def timer(task,timeout,phase):
            if phase=='close_owned':
                await adapter.stop_entered.wait();raise TimeoutError()
            return await asyncio.shield(task)
        manager=Lifecycle(adapter,URL,waiter=timer);await manager.ensure(allow_start=True)
        result=await manager.close();self.assertFalse(result['closed']);self.assertEqual(result['reason'],'cleanup_unknown')
        self.assertEqual(adapter.stop_count,1);self.assertFalse(manager._stop_task.done())
        adapter.stop_gate.set();self.assertTrue(await manager._stop_task)
        self.assertFalse((await manager.close())['closed']);self.assertEqual(adapter.stop_count,1)

    async def test_changed_birth_or_handle_prevents_stop(self):
        manager,adapter=self.make();await manager.ensure(allow_start=True);adapter.same_identity=False
        result=await manager.close();self.assertFalse(result['closed']);self.assertEqual(result['reason'],'ownership_changed')
        self.assertEqual(adapter.stop_count,0);self.assertEqual(manager.snapshot()['state'],'unknown')

    async def test_unconfirmed_cleanup_is_unknown_and_not_retried(self):
        manager,adapter=self.make();await manager.ensure(allow_start=True);adapter.stop_closed=False
        self.assertFalse((await manager.close())['closed']);self.assertFalse((await manager.close())['closed'])
        self.assertEqual(adapter.stop_count,1);self.assertEqual(manager.snapshot()['state'],'unknown')

    async def test_crash_or_unknown_result_invalidates_tickets_without_restart(self):
        for reason in ('crash','result'):
            manager,adapter=self.make();connection=await manager.ensure(allow_start=True)
            if reason=='crash':
                self.assertFalse(manager.notify_exit(object(),adapter.process.owner_nonce))
                self.assertTrue(manager.notify_exit(adapter.process.handle,adapter.process.owner_nonce))
            else:self.assertTrue(manager.mark_unknown(connection))
            self.assertFalse(manager.validate(connection))
            with self.assertRaises(LifecycleError):await manager.ensure(allow_start=True)
            self.assertEqual(adapter.start_count,1);self.assertEqual(adapter.business_calls,0)

    async def test_equal_value_connection_is_not_an_authority_ticket(self):
        manager,adapter=self.make(True);connection=await manager.ensure()
        copied=Connection(connection.endpoint,connection.instance_id,connection.generation,connection.dialect)
        self.assertFalse(manager.validate(copied));self.assertFalse(manager.mark_unknown(copied))
        self.assertTrue(manager.validate(connection));await manager.close()

    async def test_unknown_external_connection_is_detached_without_stopping_service(self):
        manager,adapter=self.make(True);connection=await manager.ensure()
        self.assertTrue(manager.mark_unknown(connection));self.assertFalse(manager.validate(connection))
        self.assertTrue((await manager.close())['closed'])
        self.assertEqual(adapter.detach_count,1);self.assertEqual(adapter.stop_count,0)

    async def test_endpoint_and_snapshot_exclude_credentials_and_arbitrary_targets(self):
        for value in ('http://example.test:3080','http://127.0.0.1:3080/?token=secret',
                      'http://name:secret@127.0.0.1:3080','http://127.0.0.1:3080/api/health','http://localhost:3080'):
            with self.assertRaises(ValueError):endpoint(value)
        self.assertEqual(endpoint('http://[::1]:54321/'),'http://[::1]:54321')
        manager,adapter=self.make();await manager.ensure(allow_start=True)
        self.assertEqual(set(manager.snapshot()),{'state','reason','ownership','generation','endpoint'})
        self.assertNotIn(adapter.process.owner_nonce,str(manager.snapshot()));await manager.close()
