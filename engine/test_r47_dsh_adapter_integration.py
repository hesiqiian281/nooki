"""Original bridge/task store with RuntimeAdapter, real owned OS lease, fake I/O."""
import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
import httpx
from core import config,dsh,desktop_background_tasks as background
from core.dsh_lifecycle import Lifecycle
from core.dsh_runtime_adapter import RuntimeAdapter,prepare_contract,launch_plan
from core.dsh_service_lease import ServiceLease,LeaseError
from test_r47_dsh_runtime_adapter import FakeServiceIO,URL
from test_desktop_relation import Fixture,SCOPE


class AdapterIntegrationChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        Fixture.setUp(self)
        for key,value in (('_LIFECYCLE',None),('_MANAGED_CONNECTION',None),('_APPROVAL_GUARD_TASK',None),
                          ('_sessions',{}),('_AVAIL_CACHE',(0,(True,'stale online')))):
            self.stack.enter_context(patch.object(dsh,key,value))
        self.stack.enter_context(patch.object(config,'DSH_BASE_URL',URL))
        self.stack.enter_context(patch.object(config,'DSH_CWD','D:/synthetic-approved-scope'))
        self.headers=self.stack.enter_context(patch.object(dsh.dshauth,'headers',return_value={'cookie':'owned-fake-cookie'}))
        self.http=AsyncMock();self.http.__aenter__.return_value=self.http
        self.http.post.side_effect=lambda url,**kw:httpx.Response(200,json={'result':{'ok':True,'value':{'accepted':True}}},request=httpx.Request('POST',url))
        self.stack.enter_context(patch.object(dsh.httpx,'AsyncClient',return_value=self.http))
        self.root=self.directory/'owned-service';self.root.mkdir()
        self.contract=prepare_contract(node=str(self.directory/'synthetic-node.exe'),installed=str(self.directory/'synthetic-runtime'),
            endpoint_url=URL,owned_root=str(self.root),profile_name='whale-owned-integration',profile_sha256='d'*64,
            pins=(('package.json','a'*64),)+tuple(('node_modules/fixture-'+str(i)+'.js','b'*64) for i in range(13)))
        self.io=FakeServiceIO(self.contract);self.leases=[]
        def lease_factory(target):
            lease=ServiceLease(self.root,target,'backend-fixture','backend-birth');self.leases.append(lease);return lease
        self.adapter=RuntimeAdapter(self.contract,self.io,lease_factory)
        self.owner=Lifecycle(self.adapter,URL);dsh.install_lifecycle(self.owner)
        self.manager=background.DesktopBackgroundTaskManager(self.directory/'original-manager.json',dsh)

    async def asyncTearDown(self):
        try:await dsh.shutdown_service()
        finally:
            for lease in self.leases:lease.close_handle()

    async def test_original_status_and_denied_task_do_not_take_lease_or_launch(self):
        state=await self.manager.status(force=True)
        self.assertFalse(state['available']);self.assertEqual(state['lifecycle']['state'],'absent')
        self.assertFalse((await self.manager.submit('合成原话',False,True,owner_scope=SCOPE))['ok'])
        self.assertEqual(self.leases,[]);self.assertEqual(list(self.root.iterdir()),[])
        self.assertEqual(self.io.start_count,0);self.headers.assert_not_called();self.http.post.assert_not_awaited()

    async def test_approved_manager_uses_same_store_and_one_leased_start(self):
        self.io.gate=asyncio.Event();self.io.entered=asyncio.Event()
        with patch.object(self.manager,'_run',new=AsyncMock()):
            one=asyncio.create_task(self.manager.submit('合成任务一',True,True,owner_scope=SCOPE));await self.io.entered.wait()
            two=asyncio.create_task(self.manager.submit('合成任务二',True,True,owner_scope=SCOPE))
            await asyncio.sleep(0);self.io.gate.set();result=await asyncio.gather(one,two)
            await asyncio.gather(*self.manager.runners.values())
        self.assertEqual(sum(item['ok'] for item in result),1);self.assertEqual(len(self.manager.tasks),1)
        self.assertEqual(self.io.start_count,1);self.assertEqual(len(self.leases),1)
        self.assertEqual(self.leases[0].snapshot()['state'],'owned')
        with self.assertRaisesRegex(LeaseError,'lease_busy'):
            ServiceLease(self.root,URL,'other-backend','other-birth').acquire()
        self.assertTrue(launch_plan(self.contract).synthetic_only)

    async def test_accepted_then_lost_original_rpc_keeps_unknown_and_does_not_resubmit(self):
        seen=[]
        async def post(url,**kwargs):
            seen.append(url)
            if url.endswith('/session/prompt'):raise httpx.ReadTimeout('synthetic accepted reply lost')
            return httpx.Response(200,json={'result':{'ok':True,'value':{}}},request=httpx.Request('POST',url))
        self.http.post.side_effect=post
        native=dsh.DshSession('adapter-original-session')
        task_session=SimpleNamespace(session_id=native.session_id,ensure=native.ensure,
            ask=lambda text,**kw:native._rpc('session.prompt',{'sessionId':native.session_id,'requestId':'owned-one','mode':'queue','content':[{'type':'text','text':text}]}),
            request_cancel=native.request_cancel)
        with patch.object(dsh,'desktop_session_for',return_value=task_session):
            result=await self.manager.submit('这条原话只发送一次\n保留换行。',True,True,owner_scope=SCOPE)
            self.assertTrue(result['ok']);tid=result['task']['id'];await self.manager.runners[tid]
        self.assertEqual(self.manager.tasks[tid]['status'],'unknown')
        self.assertEqual(sum(url.endswith('/session/prompt') for url in seen),1)
        self.assertFalse((await self.manager.submit('不能自动补发',True,True,owner_scope=SCOPE))['ok'])
        self.assertEqual(self.io.start_count,1);self.assertEqual(len(self.manager.tasks),1)

    async def test_external_state_in_original_manager_never_becomes_a_local_process(self):
        self.io.external=self.io.proof()
        state=await self.manager.status(force=True)
        self.assertTrue(state['available']);self.assertEqual(state['lifecycle']['ownership'],'external')
        await self.manager.shutdown()
        self.assertEqual((self.io.start_count,self.io.stop_count,self.io.detach_count),(0,0,1))
        self.assertEqual(self.leases,[]);self.assertEqual(list(self.root.iterdir()),[])
        self.http.post.assert_not_awaited()

    async def test_simulated_crash_retains_orphan_and_rejects_new_owner(self):
        await dsh.prepare_service(confirmed=True)
        process=self.io.process;self.owner.notify_exit(process.handle,process.owner_nonce)
        self.leases[0].close_handle() # mimic OS release after the backend dies
        with self.assertRaisesRegex(LeaseError,'lease_orphaned'):
            ServiceLease(self.root,URL,'new-backend','new-birth').acquire()
        self.assertFalse((await self.manager.status(force=True))['available'])
        self.assertEqual(self.io.start_count,1);self.assertEqual(self.io.stop_count,0)
        # Stop is deliberately unconfirmed after losing our exact lease token.
        with self.assertRaises(dsh.DshError):await dsh.shutdown_service()
        self.stack.enter_context(patch.object(dsh,'_LIFECYCLE',None))


class WireBoundaryChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    """Confirm current limits against fixed public rc.2 contracts; do not adapt."""
    def setUp(self):
        Fixture.setUp(self)
        self.stack.enter_context(patch.object(dsh,'_LIFECYCLE',None))
        self.stack.enter_context(patch.object(dsh,'_sessions',{}))

    async def test_current_event_carrier_is_not_the_rc2_remote_mux_contract(self):
        current=dsh._events_mux_url(URL)
        required=URL.replace('http://','ws://')+'/api/remote.mux'
        self.assertTrue(current.endswith('/api/events.mux'))
        self.assertNotEqual(current,required) # known unadapted boundary, not acceptance

    async def test_new_waterfall_frame_is_not_silently_an_old_approval(self):
        frame={'type':'waterfall','event':'approval/request','eventId':'synthetic-event',
               'agentId':'synthetic-session','request':{'tool':'synthetic','callId':'synthetic-call'}}
        self.assertFalse(await dsh._dispatch_approval_frame(frame))

    async def test_original_ask_already_keeps_required_prompt_fields_and_original_text(self):
        session=dsh.DshSession('owned-wire-contract')
        session.ensure=AsyncMock()
        session._rpc=AsyncMock(side_effect=dsh.DshError('owned capture stops before any server'))
        original='合成原话\n    代码缩进保持'
        with patch.object(dsh,'_desktop_mode',return_value=False),self.assertRaises(dsh.DshError):
            await session.ask(original)
        session._rpc.assert_awaited_once()
        method,request,rpc_id=session._rpc.await_args.args
        self.assertEqual(method,'session.prompt');self.assertEqual(request['requestId'],rpc_id)
        self.assertEqual(set(request),{'requestId','sessionId','mode','content'})
        self.assertEqual(request['mode'],'queue');self.assertEqual(request['content'],[{'type':'text','text':original}])

    async def test_current_ensure_does_not_yet_adopt_server_returned_session_id(self):
        session=dsh.DshSession('owned-create-contract');initial=session.session_id
        session._rpc=AsyncMock(return_value={'sessionId':'server-returned-different-session'})
        await session.ensure()
        self.assertEqual(session.session_id,initial)
        self.assertNotEqual(session.session_id,'server-returned-different-session')
