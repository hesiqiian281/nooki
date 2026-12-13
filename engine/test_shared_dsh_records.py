"""Original QQ handler and desktop manager share records, never real DSH."""
import asyncio
import importlib
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from test_desktop_relation import Fixture,A,B,SCOPE
from core import config,dsh,dshlog,desktop_background_tasks as module,shared_dsh_tasks,personas,memory,jsonstore

UID='12345678'
class Finished(Exception):pass

class SharedDshChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.plugin=importlib.import_module('plugins.dsh_bridge')
    def setUp(self):
        Fixture.setUp(self)
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1'}))
        memory._cache['desktop_memory']={'version':1,'qq_links':{SCOPE:{
            'persona_id':A,'qq_user':UID,'pool_mode':'unified-v1','history_since':0}}}
        personas._cache['bindings']['private:'+UID]=A
        self.answer='完整合成任务结果。\n保留原始换行。';self.error=None;self.waiter=None;self.asks=0
        self.created=[];self.released=[];self.contexts=[];owner=self
        class Session:
            def __init__(self,task_id,generation=0,namespace='qq-dsh'):
                self.namespace=namespace;self.chat_key=task_id
                owner.contexts.append((task_id,generation,namespace))
                self.session_id='synthetic-'+task_id;self.busy=False;self.started=asyncio.Event();self.cancel=AsyncMock()
                self.request_cancel=AsyncMock(return_value=False)
            async def ensure(self):pass
            async def ask(self,prompt,image_urls=None,timeout=None,on_progress=None):
                owner.asks+=1;self.busy=True;self.started.set()
                if on_progress:await on_progress({'elapsed':1,'tool':'synthetic','tool_count':1,'text':'合成进度'})
                if owner.waiter:await owner.waiter.wait()
                self.busy=False
                if owner.error:raise owner.error
                return owner.answer
        self.sessions={}
        class Client:
            DshError=dsh.DshError;DshCancelled=dsh.DshCancelled
            available=AsyncMock(return_value=(True,'synthetic online'))
            @staticmethod
            def _events_mux_url(url):return 'ws://127.0.0.1/owned'
            @staticmethod
            def desktop_session_for(task_id):
                owner.created.append(task_id);return owner.sessions.setdefault(task_id,Session(task_id,namespace='desktop-background'))
            @staticmethod
            def release_desktop_session(task_id):owner.released.append(task_id)
        self.client=Client()
        self.manager=module.DesktopBackgroundTaskManager(self.directory/'original-background-tasks.json',self.client)
        def pin(obj,name,value):return self.stack.enter_context(patch.object(obj,name,value))
        original_session=Session
        def qq_session(key,generation=0,namespace='qq-dsh'):
            return self.sessions.setdefault(key,original_session(key,generation,namespace))
        pin(dsh,'DshSession',qq_session);pin(dsh,'_sessions',{});pin(dsh,'_generation',{})
        pin(module,'manager',self.manager)
        pin(config,'DSH_CWD','D:/synthetic-workspace');pin(config,'DSH_BASE_URL','http://127.0.0.1:3000')
        pin(dsh,'_PENDING_FILE',self.directory/'original-dsh-pending.json')
        pin(dshlog,'FILE',self.directory/'original-dsh-log.json');pin(dshlog,'_cache',None);pin(dshlog,'_running',{})
        pin(self.plugin.triggers,'strip',lambda text:(True,'合成任务正文'))
        for name in ('save_segments','save_images_with_problems','save_quoted'):
            pin(self.plugin.files,name,AsyncMock(return_value=([],[])))
        pin(self.plugin.files,'recent',lambda key:[])
        pin(self.plugin.files,'forget',lambda key:None)
        pin(self.plugin.forward,'read_event',AsyncMock(return_value={'text':'','saved':[]}))
        pin(self.plugin.tasks,'spawn',lambda coroutine,**kw:asyncio.create_task(coroutine))
        pin(self.plugin,'_interval',lambda:0.05)
    def ctx(self,message_id=123):
        async def finish(value):raise Finished(value)
        return SimpleNamespace(key='private:'+UID,is_group=False,user_id=UID,bot=object(),state={},
            event=SimpleNamespace(message_id=message_id,message=[],get_plaintext=lambda:'问DSH 合成任务正文'),
            send=AsyncMock(),finish=finish)
    async def test_actual_qq_handler_records_same_result_in_original_desktop_entry_and_dedups(self):
        ctx=self.ctx();await self.plugin.handle_bridge(ctx)
        self.assertEqual(self.asks,1);self.assertEqual(len(self.manager.tasks),1)
        row=next(iter(self.manager.tasks.values()))
        self.assertEqual((row['origin'],row['owner_scope'],row['status']),('qq_private',SCOPE,'completed'))
        self.assertEqual(row['result'],self.answer)
        self.assertEqual(ctx.send.await_args.args[0],self.answer)
        status=await self.manager.status(owner_scope=SCOPE)
        self.assertEqual(status['tasks'][0]['id'],row['id'])
        with self.assertRaises(Finished):await self.plugin.handle_bridge(self.ctx())
        self.assertEqual(self.asks,1)
    async def test_original_desktop_approvals_and_scope_still_required(self):
        denied=await self.manager.submit('合成桌面任务',False,True,owner_scope=SCOPE)
        self.assertFalse(denied['ok']);self.assertEqual(self.asks,0)
        good=await self.manager.submit('合成桌面任务',True,True,owner_scope=SCOPE)
        task_id=good['task']['id'];await self.manager.runners[task_id]
        row=self.manager.tasks[task_id]
        self.assertEqual((row['origin'],row['owner_scope'],row['status']),('desktop',SCOPE,'completed'))
        self.assertEqual(row['result'],self.answer)
        bad=await self.manager.submit('合成任务',True,True,owner_scope='group:1')
        self.assertFalse(bad['ok']);self.assertEqual(self.asks,1)
    async def test_unknown_transport_kept_not_failed_success_or_rerun(self):
        self.error=dsh.DshError('synthetic-disconnect')
        with self.assertRaises(Finished):await self.plugin.handle_bridge(self.ctx())
        row=next(iter(self.manager.tasks.values()))
        self.assertEqual(row['status'],'unknown');self.assertEqual(row['result'],'')
        with self.assertRaises(Finished):await self.plugin.handle_bridge(self.ctx())
        self.assertEqual(self.asks,1)
    async def test_restart_is_metadata_only_and_unknown_same_source_never_reexecutes(self):
        await self.manager.register_qq('a'*32,SCOPE,'合成任务')
        session=dsh.session_for('private:'+UID)
        self.manager.attach_qq_session('a'*32,session)
        before=list(self.created)
        cold=module.DesktopBackgroundTaskManager(self.manager.path,self.client)
        await cold.initialize()
        self.assertEqual(cold.tasks['a'*32]['status'],'interrupted')
        self.assertEqual(self.created,before)
        session.cancel.assert_not_awaited()
        again=await cold.register_qq('a'*32,SCOPE,'合成任务')
        self.assertFalse(again['created']);self.assertEqual(self.asks,0)
    async def test_cancellation_request_is_not_completion_and_record_is_same_id(self):
        self.waiter=asyncio.Event();ctx=self.ctx()
        task=asyncio.create_task(self.plugin.handle_bridge(ctx))
        while not self.sessions:await asyncio.sleep(0)
        session=next(iter(self.sessions.values()));await session.started.wait()
        row=next(iter(self.manager.tasks.values()));task_id=row['id']
        receipt=await self.manager.cancel(task_id)
        self.assertEqual(receipt['task']['status'],'cancelling')
        self.assertFalse(receipt['task']['cancel_acknowledged'])
        self.error=dsh.DshCancelled('synthetic-final-cancelled');self.waiter.set()
        with self.assertRaises(Finished):await task
        self.assertEqual(self.manager.tasks[task_id]['status'],'cancelled')
        self.assertEqual(self.asks,1)
    async def test_pending_shared_results_are_not_automatically_queried_or_sent(self):
        task_id=await shared_dsh_tasks.start(self.ctx(),'合成任务')
        session=shared_dsh_tasks.session_for('private:'+UID)
        shared_dsh_tasks.attach(task_id,session)
        self.assertIs(session,self.manager.sessions[task_id])
        dsh.mark_pending('private:'+UID,session.session_id,'合成预览',shared_task_id=task_id)
        with patch.object(dsh,'session_for',side_effect=AssertionError('must not query unknown task')):
            self.assertEqual(await dsh.recover_pending(),[])
        self.assertEqual(len(dsh.pending()),1);self.assertEqual(self.asks,0)
    async def test_result_limit_is_explicit_and_other_role_does_not_inherit(self):
        self.answer='合成结果'*6000
        await self.plugin.handle_bridge(self.ctx())
        row=next(iter(self.manager.tasks.values()))
        self.assertTrue(row['result_truncated']);self.assertEqual(len(row['result']),20000)
        self.assertEqual((await self.manager.status(owner_scope='desktop:local-user:persona:'+B))['tasks'],[])
        ctx=self.ctx();ctx.is_group=True
        self.assertIsNone(await shared_dsh_tasks.start(ctx,'群成员不能取得本机任务权限'))
    async def test_storage_failure_stops_before_original_executor(self):
        with patch.object(jsonstore,'dump',side_effect=OSError('synthetic-storage')):
            with self.assertRaises(Finished):await self.plugin.handle_bridge(self.ctx())
        self.assertEqual(self.asks,0);self.assertEqual(self.created,[])
    async def test_legacy_unassigned_records_remain_not_automatically_adopted(self):
        jsonstore.dump(self.manager.path,{'version':1,'tasks':[{
            'id':'b'*32,'status':'completed','prompt':'旧合成任务','result':'旧合成结果','scope':'D:/old'}]})
        await self.manager.initialize()
        row=self.manager.tasks['b'*32]
        self.assertEqual(row['origin'],'legacy_unassigned');self.assertEqual(row['owner_scope'],'')
        self.assertEqual(row['result'],'旧合成结果')
    async def test_changed_current_role_never_gets_previous_task_session(self):
        task_id=await shared_dsh_tasks.start(self.ctx(),'合成任务')
        first=shared_dsh_tasks.session_for('private:'+UID)
        self.assertIsNotNone(first)
        personas._cache['bindings']['private:'+UID]=B
        second=shared_dsh_tasks.session_for('private:'+UID)
        self.assertIsNot(first,second)
        self.assertNotEqual(first.chat_key,second.chat_key)
        self.assertEqual(self.manager.tasks[task_id]['owner_scope'],SCOPE)
    async def test_signed_original_onebot_id_is_accepted_and_still_deduped(self):
        task_id=await shared_dsh_tasks.start(self.ctx(-991),'合成任务')
        self.assertEqual(len(task_id),32)
        with self.assertRaises(shared_dsh_tasks.TaskNotStarted):
            await shared_dsh_tasks.start(self.ctx(-991),'合成任务')
        self.assertEqual(self.asks,0)
    async def test_registry_never_relabels_qq_as_desktop_executor(self):
        # Original factory with transport-free session double; no ensure/ask.
        with patch.object(self.manager,'dsh',dsh),patch.object(dsh,'_sessions',{}),patch.object(dsh,'_generation',{}):
            await shared_dsh_tasks.start(self.ctx(),'合成任务')
            session=dsh.session_for('private:'+UID)
            self.assertEqual(session.namespace,'qq-dsh')
            self.assertFalse(session.chat_key.startswith('desktop-background:'))
    def queue_file(self):
        file=self.directory/'synthetic-followup.txt';file.write_text('自有合成附件',encoding='utf-8')
        queue=[{'path':str(file),'name':'synthetic-followup.txt','kind':'file'}]
        self.stack.enter_context(patch.object(self.plugin.files,'recent',side_effect=lambda key:list(queue)))
        self.stack.enter_context(patch.object(self.plugin.files,'forget',side_effect=lambda key:queue.clear()))
        self.stack.enter_context(patch.object(self.plugin.files,'remember',side_effect=lambda key,items:queue.extend(items)))
        return queue
    async def test_existing_live_attachment_followup_keeps_qq_context_and_separate_task_result(self):
        ctx=self.ctx();await self.plugin.handle_bridge(ctx)
        before=dsh.session_for('private:'+UID);queue=self.queue_file();self.answer='补收附件的完整合成结果'
        await self.plugin._drain_live_attachments(ctx,'private:'+UID)
        self.assertEqual(self.asks,2) # Same original main + one attachment call; no classifier.
        self.assertIs(dsh.session_for('private:'+UID),before)
        self.assertEqual(before.namespace,'qq-dsh')
        self.assertEqual(queue,[])
        self.assertEqual(len(self.manager.tasks),2)
        self.assertTrue(all(r['status']=='completed' for r in self.manager.tasks.values()))
        self.assertEqual(max(self.manager.tasks.values(),key=lambda r:r['created_at'])['result'],self.answer)
    async def test_unknown_parent_stops_automatic_attachment_work_and_retains_files(self):
        ctx=self.ctx();self.error=dsh.DshError('synthetic-unknown')
        with self.assertRaises(Finished):await self.plugin.handle_bridge(ctx)
        queue=self.queue_file();await self.plugin._drain_live_attachments(ctx,'private:'+UID)
        self.assertEqual(self.asks,1);self.assertTrue(queue)
        self.assertEqual(len(self.manager.tasks),1)
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')
    async def test_role_change_while_preparing_task_never_reassigns_execution(self):
        async def switch(*args):
            personas._cache['bindings']['private:'+UID]=B
            return [],[]
        with patch.object(self.plugin.files,'save_quoted',side_effect=switch):
            with self.assertRaises(Finished):await self.plugin.handle_bridge(self.ctx())
        self.assertEqual(self.asks,0);self.assertEqual(self.manager.tasks,{})

class ReadonlyRecordChecks(SharedDshChecks):
    # Runner selects only this class's explicitly declared tests.
    def setUp(self):
        super().setUp()
        from core import r24_dsh,r26_capability_host,r24_work_history
        self.r24=r24_dsh
        for name,value in (('TASKS',{}),('CONTEXTS',{}),('SEEN',set()),('SCOPE_RESOLVER',None)):
            self.stack.enter_context(patch.object(r24_dsh,name,value))
        self.stack.enter_context(patch.object(shared_dsh_tasks,'_readonly',{}))
        for name,value in (('PROVIDER','deepseek'),('MODEL','deepseek-flash'),('BASE_URL','https://api.deepseek.com'),('API_KEY','owned-fake-key')):
            self.stack.enter_context(patch.object(config,name,value))
        self.known=self.stack.enter_context(patch.object(r26_capability_host,'validate_known_dsh_source',return_value=True))
        self.stack.enter_context(patch.object(r24_work_history,'append_verified',return_value={'historyStatus':'recorded'}))
        class Broker:
            def __init__(self,path):self.rows=[{'status':'settled'},{'status':'settled'}];self.closed=False;self.stopped=False
            def authorize(self,**kwargs):pass
            def set_key(self,key):
                if key!='owned-fake-key':raise AssertionError('only synthetic credential allowed')
            async def settle_close(self):self.closed=True;return {'closed':True}
        self.stack.enter_context(patch.object(r24_dsh,'SharedBroker',Broker))
        self.stack.enter_context(patch.dict(os.environ,{'R24_DSH_HOST_TOKEN':'owned-host-secret'}))
    async def api(self):
        import httpx
        from fastapi import FastAPI
        app=FastAPI()
        async def read(request,limit):
            raw=await request.body()
            if len(raw)>limit:raise ValueError('large')
            return json.loads(raw),None
        self.r24.register(app,lambda req:req.headers.get('x-owned')=='yes',read,lambda fn:None,
            lambda pid:SCOPE if pid==A else None)
        client=httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://owned.local',
            headers={'x-owned':'yes','x-dsh-host-token':'owned-host-secret'})
        self.addAsyncCleanup(client.aclose);return client
    def body(self):
        import time
        return {'task_id':'owned-native-check','target_id':'owned-target','operation':'directory_count',
            'expires_at':time.time()+100,'budget_cny':'6',
            'context':{'persona_id':A,'request_id':'owned-source','user_text':'检查这个合成目录的文件数量','natural_source_required':True}}
    async def test_original_host_approval_source_and_currency_broker_remain_required(self):
        client=await self.api();body=self.body()
        response=await client.post('/app/api/dsh-readonly/begin',json=body,headers={'x-dsh-host-token':'wrong'})
        self.assertEqual(response.status_code,403);self.assertEqual(self.manager.tasks,{})
        self.known.return_value=False
        response=await client.post('/app/api/dsh-readonly/begin',json=body)
        self.assertEqual(response.status_code,400);self.assertEqual(self.manager.tasks,{})
    async def test_original_verified_finish_populates_same_record_and_private_progress(self):
        client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        self.assertTrue(started['ok'],started)
        row=next(iter(self.manager.tasks.values()))
        self.assertEqual((row['origin'],row['owner_scope'],row['status']),('desktop_readonly',SCOPE,'running'))
        self.assertEqual(self.created,[]) # Metadata cannot instantiate another executor.
        self.assertFalse((await self.manager.cancel(row['id']))['ok'])
        finished=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertTrue(finished['ok'],finished)
        self.assertEqual(self.manager.tasks[row['id']]['status'],'completed')
        self.assertIn('3 个文件',self.manager.tasks[row['id']]['result'])
        self.assertNotIn(started['token'],self.manager.path.read_text(encoding='utf-8'))
        ctx=self.ctx()
        with self.assertRaises(Finished) as caught:await self.plugin.handle_progress(ctx)
        self.assertIn('3 个文件',str(caught.exception))
    async def test_unknown_native_step_stops_later_posts_and_is_not_rerun(self):
        from core import llm
        client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        token=started['token']
        with patch.object(llm,'_post',new_callable=AsyncMock) as model:
            self.assertEqual((await client.post('/app/api/dsh-readonly/model',json={'token':token,'payload':{}})).status_code,400)
            self.assertEqual((await client.post('/app/api/dsh-readonly/model',json={'token':token,'payload':{}})).status_code,400)
            model.assert_not_awaited()
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')
        again=await client.post('/app/api/dsh-readonly/begin',json=self.body())
        self.assertEqual(again.status_code,400)
        self.assertEqual(len(self.manager.tasks),1)
    async def test_native_end_without_facts_is_unknown_and_group_has_no_progress_grant(self):
        client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        await client.post('/app/api/dsh-readonly/finish',json={'token':started['token']})
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')
        ctx=self.ctx();ctx.is_group=True
        self.assertIsNone(shared_dsh_tasks.qq_status(ctx))
