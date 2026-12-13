"""Original HTTP bridge + original task manager, synthetic adapter/HTTP only."""
import asyncio
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
import httpx
from core import config,dsh,desktop_background_tasks as background
from core.dsh_lifecycle import Lifecycle
from test_desktop_relation import Fixture,A,SCOPE
from test_r47_dsh_lifecycle import FakeAdapter,URL
from test_r47_dsh_record_repair import CommittedHistory,TEXT,SUMMARY


class BaselineHistoryChecks(CommittedHistory,Fixture,unittest.TestCase):
    def test_original_natural_finish_must_not_add_second_user(self):
        from core import r24_work_history
        self.stack.enter_context(patch.object(config,'CHATLOG_ENABLED',True))
        self.seed()
        r24_work_history.append_verified(A,TEXT,SUMMARY,'source-1')
        self.assertEqual(sum(row['role']=='user' for row in self.rows()),1)


class ManagedBridgeChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        Fixture.setUp(self)
        for name,value in (('_LIFECYCLE',None),('_MANAGED_CONNECTION',None),('_AVAIL_CACHE',(0,(True,'old online'))),
                           ('_APPROVAL_GUARD_TASK',None),('_sessions',{}),('_desktop_sessions',{})):
            if hasattr(dsh,name):self.stack.enter_context(patch.object(dsh,name,value))
        self.stack.enter_context(patch.object(config,'DSH_BASE_URL',URL))
        self.stack.enter_context(patch.object(config,'DSH_CWD','D:/owned-synthetic-scope'))
        self.headers=self.stack.enter_context(patch.object(dsh.dshauth,'headers',return_value={'cookie':'owned-fake'}))
        self.forget=self.stack.enter_context(patch.object(dsh.dshauth,'forget',side_effect=AssertionError('do not change real credential cache')))
        self.http=AsyncMock();self.http.__aenter__.return_value=self.http
        self.http.post.side_effect=lambda url,**kwargs:httpx.Response(200,json={'result':{'ok':True,'value':{'queued':True}}},request=httpx.Request('POST',url))
        self.stack.enter_context(patch.object(dsh.httpx,'AsyncClient',return_value=self.http))
        self.adapter=FakeAdapter();self.owner=Lifecycle(self.adapter,URL);dsh.install_lifecycle(self.owner)
        self.manager=background.DesktopBackgroundTaskManager(self.directory/'same-background-tasks.json',dsh)

    async def asyncTearDown(self):
        await dsh.shutdown_service()

    async def test_status_and_unapproved_submission_start_nothing_and_do_not_probe_sessions(self):
        status=await self.manager.status(force=True)
        self.assertFalse(status['available']);self.assertEqual(status['lifecycle']['state'],'absent')
        self.assertEqual(self.adapter.inspect_count,1)
        for body,scope in ((False,True),(True,False)):
            self.assertFalse((await self.manager.submit('合成任务',body,scope,owner_scope=SCOPE))['ok'])
        self.assertEqual(self.adapter.start_count,0);self.headers.assert_not_called();self.http.post.assert_not_awaited()
        self.assertFalse(await dsh.DshSession('owned-cancel').cancel());self.assertEqual(self.adapter.start_count,0)

    async def test_confirmed_original_manager_submissions_start_once_and_share_task_store(self):
        self.adapter.start_gate=asyncio.Event();self.adapter.entered=asyncio.Event()
        with patch.object(self.manager,'_run',new=AsyncMock()):
            first=asyncio.create_task(self.manager.submit('合成任务一',True,True,owner_scope=SCOPE))
            await self.adapter.entered.wait()
            second=asyncio.create_task(self.manager.submit('合成任务二',True,True,owner_scope=SCOPE))
            await asyncio.sleep(0);self.adapter.start_gate.set()
            results=await asyncio.gather(first,second)
            await asyncio.gather(*self.manager.runners.values())
        self.assertEqual(sum(row['ok'] for row in results),1);self.assertEqual(self.adapter.start_count,1)
        self.assertEqual(len(self.manager.tasks),1);self.assertTrue(self.manager.path.exists())
        self.http.post.assert_not_awaited()

    async def test_original_rpc_uses_only_attested_dialect_and_preserves_current_input(self):
        await dsh.prepare_service(confirmed=True)
        raw='合成原话\n代码缩进    保留'
        value=await dsh.DshSession('owned-rpc')._rpc('session.prompt',{'sessionId':'owned-session','prompt':raw})
        self.assertEqual(value,{'queued':True}) # queue acceptance is not a business receipt
        self.http.post.assert_awaited_once()
        args=self.http.post.await_args
        self.assertEqual(args.args[0],URL+'/api/session/prompt')
        self.assertEqual(args.kwargs['json']['payload'],{'args':{'request':{'sessionId':'owned-session','prompt':raw}}})

    async def test_404_argument_error_does_not_try_other_business_payloads(self):
        await dsh.prepare_service(confirmed=True)
        self.http.post.side_effect=lambda url,**kw:httpx.Response(404,request=httpx.Request('POST',url))
        with self.assertRaises(dsh.DshError):await dsh.DshSession('owned-404')._rpc('session.prompt',{'prompt':'owned'})
        self.http.post.assert_awaited_once()
        with self.assertRaises(dsh.DshError):await dsh.prepare_service(confirmed=True)
        self.assertEqual(self.adapter.start_count,1)

    async def test_accepted_then_disconnect_is_unknown_in_original_manager_and_never_resent(self):
        calls=[]
        async def post(url,**kw):
            calls.append(url)
            if url.endswith('/session/prompt'):raise httpx.ReadTimeout('owned accepted response lost')
            return httpx.Response(200,json={'result':{'ok':True,'value':{}}},request=httpx.Request('POST',url))
        self.http.post.side_effect=post
        session=dsh.DshSession('owned-original-manager')
        fake=SimpleNamespace(session_id=session.session_id,ensure=session.ensure,
            ask=lambda text,**kw:session._rpc('session.prompt',{'sessionId':session.session_id,'prompt':text}),
            request_cancel=session.request_cancel)
        with patch.object(dsh,'desktop_session_for',return_value=fake):
            submitted=await self.manager.submit('仅这一次合成原话',True,True,owner_scope=SCOPE)
            self.assertTrue(submitted['ok']);tid=submitted['task']['id'];await self.manager.runners[tid]
        self.assertEqual(self.manager.tasks[tid]['status'],'unknown')
        self.assertEqual(sum(url.endswith('/session/prompt') for url in calls),1)
        self.assertFalse((await self.manager.submit('不应补发',True,True,owner_scope=SCOPE))['ok'])
        self.assertFalse(await session.cancel());self.assertEqual(self.adapter.start_count,1)
        self.assertEqual(sum(url.endswith('/session/prompt') for url in calls),1)
        self.assertEqual(len(self.manager.tasks),1)

    async def test_auth_failure_does_not_forget_or_replace_existing_credentials(self):
        await dsh.prepare_service(confirmed=True)
        self.http.post.side_effect=lambda url,**kw:httpx.Response(401,request=httpx.Request('POST',url))
        with self.assertRaises(dsh.DshError):await dsh.DshSession('owned-auth')._rpc('session.prompt',{})
        self.forget.assert_not_called();self.http.post.assert_awaited_once()
        self.assertFalse((await dsh.available(force=True))[0]);self.assertEqual(self.adapter.start_count,1)

    async def test_endpoint_or_instance_change_blocks_rpc_and_original_approval_response(self):
        await dsh.prepare_service(confirmed=True)
        session=dsh.DshSession('owned-change')
        with patch.object(config,'DSH_BASE_URL','http://127.0.0.1:54322'):
            with self.assertRaises(dsh.DshError):await session._rpc('session.prompt',{})
            with self.assertRaises(dsh.DshError):await session._respond('owned-approval','approval/requested',{'sessionId':session.session_id})
        self.http.post.assert_not_awaited();self.headers.assert_not_called()
        self.assertFalse((await dsh.available(force=True))[0])

    async def test_existing_online_caches_cannot_hide_managed_faults(self):
        await dsh.prepare_service(confirmed=True)
        self.assertTrue((await self.manager.status())['available'])
        self.owner.mark_unknown(dsh._MANAGED_CONNECTION)
        status=await self.manager.status()
        self.assertFalse(status['available']);self.assertEqual(status['lifecycle']['state'],'unknown')
        self.headers.assert_not_called();self.http.post.assert_not_awaited()

    async def test_existing_manager_shutdown_closes_owned_once_and_never_stops_external(self):
        await dsh.prepare_service(confirmed=True);await self.manager.shutdown()
        self.assertEqual(self.adapter.stop_count,1)
        await self.manager.shutdown();self.assertEqual(self.adapter.stop_count,1)
        # A new isolated fixture composition, not a replacement of this owner.
        with patch.object(dsh,'_LIFECYCLE',None),patch.object(dsh,'_MANAGED_CONNECTION',None):
            external=FakeAdapter(True);owner=Lifecycle(external,URL);dsh.install_lifecycle(owner)
            await dsh.prepare_service(confirmed=True);await self.manager.shutdown()
            self.assertEqual(external.stop_count,0);self.assertEqual(external.detach_count,1)

    async def test_model_dictionary_cannot_install_a_second_owner(self):
        with self.assertRaises(dsh.DshError):dsh.install_lifecycle({'compatible':True,'approved':True})
        with self.assertRaises(dsh.DshError):dsh.install_lifecycle(Lifecycle(FakeAdapter(),URL))
        self.assertEqual(self.adapter.start_count,0)


class CleanupContractCheck(ManagedBridgeChecks):
    async def asyncTearDown(self):
        await self.owner.close()  # only fake cleanup; deliberately unconfirmed

    async def test_original_shutdown_must_report_unconfirmed_close_and_keep_owner(self):
        await dsh.prepare_service(confirmed=True)
        connection=dsh._MANAGED_CONNECTION;self.adapter.stop_closed=False
        with self.assertRaisesRegex(dsh.DshError,'cleanup_unconfirmed'):
            await self.manager.shutdown()
        self.assertIs(dsh._MANAGED_CONNECTION,connection)
        self.assertEqual(dsh.managed_status()['state'],'unknown')
        self.assertFalse((await self.manager.status(force=True))['available'])
        with self.assertRaisesRegex(dsh.DshError,'cleanup_unconfirmed'):
            await dsh.shutdown_service()
        self.assertEqual(self.adapter.stop_count,1)
