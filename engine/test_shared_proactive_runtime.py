"""Actual original Host + QQ scheduler + HTTP seam, with owned synthetic files."""
import asyncio
import copy
import importlib
import json
import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch

from test_desktop_relation import Fixture,A,B,SCOPE
from core import r28_runtime as runtime,shared_proactive as shared,llm,config,personas,memory,chatlog,usage,persona_chat_context

UID='12345678'

class SharedRuntimeChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.plugin=importlib.import_module('plugins.proactive')
    def setUp(self):
        Fixture.setUp(self)
        self.now=time.mktime((2026,11,14,12,0,0,0,0,-1));self.posts=[];self.responses=[]
        self.before_post=None;self.during_post=None
        self.link={'persona_id':A,'qq_user':UID,'pool_mode':'unified-v1','history_since':0}
        memory._cache['desktop_memory']={'version':1,'qq_links':{SCOPE:self.link}}
        personas._cache['bindings']['private:'+UID]=A
        personas._cache['bindings']['desktop:local-user:persona:'+B]=B
        self.bot=SimpleNamespace(self_id='87654321',send_private_msg=AsyncMock(return_value={'message_id':42}))
        def pin(obj,name,value):return self.stack.enter_context(patch.object(obj,name,value))
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1'}))
        pin(self.plugin,'_data',{'users':[UID],'groups':[],'schedules':{},'next':{},'blocked':[]})
        pin(self.plugin,'STORE',self.directory/'original-qq-proactive.json')
        pin(self.plugin,'get_bots',lambda:{'owned':self.bot})
        pin(self.plugin,'is_enabled',lambda:True)
        pin(self.plugin,'_quiet_now',lambda:False)
        pin(self.plugin.life,'is_resting_now',lambda **kw:False)
        pin(self.plugin.life,'context',lambda **kw:'')
        pin(self.plugin.schedule,'is_busy',lambda s:False)
        pin(self.plugin.clock,'context',lambda *args:'')
        pin(self.plugin.memory_review,'context',lambda *args:'')
        pin(self.plugin.countdown,'context',lambda *args:'')
        pin(self.plugin.dialog,'last_active',lambda *args:0)
        pin(config,'API_KEY','owned-fake-key')
        pin(config,'BASE_URL','https://synthetic.invalid/v1')
        pin(config,'MODEL','owned-current-model')
        pin(config,'MAX_TOKENS',1200)
        pin(config,'LLM_RETRIES',2)
        pin(config,'SAMPLING_EXTRAS',True)
        pin(config,'TEMPERATURE',1.05)
        pin(usage,'over_budget',lambda:False)
        pin(usage,'record',lambda *args:None)
        builtin=self.directory/'builtin';builtin.mkdir()
        from core import persona_memory_link
        self.host=runtime.DailyHost(self.directory/'original-daily',builtin_root=builtin,builtin_manifest={},
            clock=lambda:self.now,resolve_identity=lambda pid:self.identity if pid==A else self.other(),
            binding=persona_memory_link.binding,resting=lambda ident:False,configured=lambda:False)
        pin(runtime,'_daily',self.host)
        self.host.update_view(self.identity,1,True,False)
        pin(time,'time',lambda:self.now)
        httpx=llm.httpx;owner=self
        self.original_client=httpx.AsyncClient
        class Client:
            def __init__(self,**kwargs):pass
            async def __aenter__(self):return self
            async def __aexit__(self,*args):pass
            async def post(self,url,**kwargs):
                if owner.before_post:owner.before_post()
                owner.posts.append(copy.deepcopy(kwargs['json']))
                if owner.during_post:await owner.during_post()
                body=owner.responses.pop(0) if owner.responses else {
                    'choices':[{'finish_reason':'stop','message':{'content':json.dumps({'worth':True,'text':'合成运输结果，不是自然度验收。'})}}],
                    'usage':{'prompt_tokens':10,'completion_tokens':12,'total_tokens':22}}
                status=body.pop('_status',200)
                return httpx.Response(status,json=body,request=httpx.Request('POST',url))
        pin(httpx,'AsyncClient',Client)
    def other(self):
        from core.desktop_relation import capture
        return capture('desktop:local-user:persona:'+B)
    def focus(self,value=True):
        self.host.update_view(self.identity,1,True,False,focused=value)
        self.now+=1801
        self.host.update_view(self.identity,1,True,False,focused=value)
    def test_bound_status_uses_original_shared_policy_not_narration_permit(self):
        state=self.host.status(self.identity)
        self.assertTrue(state['policy'].get('sharedOwner'),state)
        self.assertFalse(state['generation']['runtime_permit'])
        self.assertEqual(state['policy']['cooldown'],10800)
        self.assertEqual(state['policy']['max_per_day'],2)
        # Existing QQ authorization inherits ordinary enabled preference.
        self.assertTrue(state['policy']['enabled'])
        self.host.configure_generation(self.identity,False)
        self.assertFalse(self.host.status(self.identity)['policy']['enabled'])
        self.assertEqual(self.host.permits,{})
    async def test_both_actual_ticks_one_http_and_desktop_ack_durable_once(self):
        self.focus()
        entered=asyncio.Event();release=asyncio.Event()
        async def held():entered.set();await release.wait()
        self.during_post=held
        task=asyncio.create_task(self.host.tick(self.identity));await entered.wait()
        await self.plugin.tick()
        self.assertEqual(len(self.posts),1);release.set()
        self.assertEqual((await task)['status'],'queued')
        self.bot.send_private_msg.assert_not_awaited()
        item=self.host.pending(self.identity)['items'][0]
        receipt=self.host.acknowledge(self.identity,item['event_id'])
        self.assertEqual(receipt['status'],'presented')
        self.assertEqual(receipt['historyStatus']['status'],'recorded')
        self.assertEqual(self.host.acknowledge(self.identity,item['event_id'])['status'],'not_found')
        chatlog.reload();rows=chatlog.recent(SCOPE,for_model=False,include_meta=True)
        self.assertEqual(len(rows),1);self.assertEqual(rows[0]['content'],item['text'])
    async def test_hidden_or_visible_unfocused_goes_only_original_authorized_qq(self):
        self.focus(False)
        await self.plugin.tick()
        self.assertEqual(len(self.posts),1)
        self.bot.send_private_msg.assert_awaited_once()
        self.assertEqual(self.host.pending(self.identity)['items'],[])
        await self.plugin.bubble_now('user',UID)
        self.assertEqual(len(self.posts),1);self.assertEqual(self.bot.send_private_msg.await_count,1)
    async def test_no_qq_permission_does_not_invent_sender_or_spend(self):
        self.focus(False);self.plugin._data['users']=[]
        self.assertEqual((await self.host.tick(self.identity))['status'],'suppressed')
        self.assertEqual(self.posts,[])
        self.host.configure_generation(self.identity,True)
        self.focus(True)
        self.assertEqual((await self.host.tick(self.identity))['status'],'queued')
        self.bot.send_private_msg.assert_not_awaited()
    async def test_unknown_qq_receipt_never_reroutes_or_retries(self):
        self.focus(False);self.bot.send_private_msg.return_value={}
        self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.focus(True)
        self.assertEqual((await self.host.tick(self.identity))['status'],'cooldown_or_changed')
        self.assertEqual(len(self.posts),1)
        self.assertEqual(self.host.pending(self.identity)['items'],[])
    async def test_single_current_model_global_budget_no_retry_or_fallback(self):
        self.focus();self.responses=[{'_status':400,'error':'synthetic'}]
        self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.assertEqual(len(self.posts),1)
        request=self.posts[0]
        self.assertEqual((request['model'],request['max_tokens'],request['temperature']),('owned-current-model',1200,1.05))
        self.assertEqual(request['response_format'],{'type':'json_object'})
        self.assertNotIn('tools',request);self.assertNotIn('thinking',request)
        self.assertIn('本轮主动相处任务',request['messages'][0]['content'])
        self.assertNotIn('只输出消息本身',request['messages'][0]['content'])
    async def test_global_budget_prevents_http(self):
        self.focus()
        with patch.object(usage,'over_budget',return_value=True):
            self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.assertEqual(self.posts,[])
    async def test_activity_at_either_end_during_model_discards(self):
        for channel in ('desktop','qq'):
            if channel=='qq':self.now+=10801
            self.focus()
            async def active():
                if channel=='desktop':self.host.activity(self.identity)
                else:runtime.note_qq_activity('private:'+UID,A,'owned-message')
            self.during_post=active
            self.assertEqual((await self.host.tick(self.identity))['status'],'discarded')
            self.assertEqual(self.host.pending(self.identity)['items'],[])
        self.bot.send_private_msg.assert_not_awaited()
    async def test_model_can_decline_without_send_and_truncation_is_unknown(self):
        self.focus();self.responses=[{'choices':[{'finish_reason':'stop','message':{'content':'{"worth":false,"text":null}'}}],
            'usage':{'prompt_tokens':1,'completion_tokens':1,'total_tokens':2}}]
        self.assertEqual((await self.host.tick(self.identity))['status'],'declined')
        self.now+=10801;self.focus()
        self.responses=[{'choices':[{'finish_reason':'length','message':{'content':'{"worth":true,"text":"不可投递"}'}}],
            'usage':{'prompt_tokens':1,'completion_tokens':1200,'total_tokens':1201}}]
        self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.assertEqual(len(self.posts),2);self.bot.send_private_msg.assert_not_awaited()
    async def test_pending_loses_focus_no_cross_end_second_delivery(self):
        self.focus();await self.host.tick(self.identity)
        self.host.update_view(self.identity,1,True,False,focused=False)
        self.assertEqual(self.host.pending(self.identity)['items'],[])
        await self.plugin.tick()
        self.assertEqual(len(self.posts),1);self.bot.send_private_msg.assert_not_awaited()
    async def test_durable_history_failure_is_unknown_not_success(self):
        self.focus();await self.host.tick(self.identity)
        item=self.host.pending(self.identity)['items'][0]
        with patch.object(self.host,'history_recorder',side_effect=OSError('synthetic-disk')):
            receipt=self.host.acknowledge(self.identity,item['event_id'])
        self.assertFalse(receipt['ok']);self.assertEqual(receipt['status'],'unknown')
        self.assertEqual(self.host.pending(self.identity)['items'],[])
    async def test_shutdown_cancels_own_generation_never_sends_late(self):
        self.focus();entered=asyncio.Event()
        async def held():entered.set();await asyncio.Event().wait()
        self.during_post=held
        task=asyncio.create_task(self.host.tick(self.identity));await entered.wait()
        await shared.close(self.host)
        self.assertTrue(task.cancelled());self.assertEqual(self.host._shared_tasks,set())
        self.assertEqual(self.host.pending(self.identity)['items'],[])
        self.bot.send_private_msg.assert_not_awaited()
    def test_group_other_role_unlinked_still_isolated(self):
        self.assertIsNone(shared.from_qq(self.host,'group',UID))
        self.assertIsNone(shared.peer(self.host,self.other()))
        self.assertFalse(self.host.status(self.other())['policy'].get('sharedOwner',False))
    async def test_actual_private_view_route_preserves_host_auth_and_closed_default(self):
        from fastapi import FastAPI
        from fastapi.responses import JSONResponse
        import httpx
        app=FastAPI()
        async def body(request,limit):
            raw=await request.body()
            if len(raw)>limit:return None,JSONResponse({'error':'large'},status_code=400)
            return json.loads(raw),None
        runtime.register_routes(app,host=self.host,authorized=lambda r:True,read_json=body,
            resolve_identity=self.host.resolve_identity,host_secret='owned-host-secret')
        payload={'personaId':A,'viewEpoch':1,'visible':True,'chatting':False,'focused':True}
        async with self.original_client(transport=httpx.ASGITransport(app=app),base_url='http://owned.local') as client:
            self.assertEqual((await client.post('/app/api/r28/view',json=payload)).status_code,403)
            headers={'x-dsh-host-token':'owned-host-secret'}
            self.assertEqual((await client.post('/app/api/r28/view',json=payload,headers=headers)).status_code,200)
            self.assertTrue(shared.present(self.host,self.identity))
            del payload['focused']
            self.assertEqual((await client.post('/app/api/r28/view',json=payload,headers=headers)).status_code,200)
            self.assertFalse(shared.present(self.host,self.identity))
            payload['focused']='yes'
            self.assertEqual((await client.post('/app/api/r28/view',json=payload,headers=headers)).status_code,409)
    async def test_zero_usage_and_sensitive_echo_are_not_presented(self):
        self.focus()
        self.responses=[{'choices':[{'finish_reason':'stop','message':{'content':'{"worth":true,"text":"合成正文"}'}}],
            'usage':{'prompt_tokens':0,'completion_tokens':0,'total_tokens':0}}]
        self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.now+=10801;self.focus()
        self.responses=[{'choices':[{'finish_reason':'stop','message':{'content':'{"worth":true,"text":"owned-fake-key"}'}}],
            'usage':{'prompt_tokens':1,'completion_tokens':1,'total_tokens':2}}]
        self.assertEqual((await self.host.tick(self.identity))['status'],'unknown')
        self.assertEqual(self.host.pending(self.identity)['items'],[])
        self.bot.send_private_msg.assert_not_awaited()
    async def test_only_confirmed_shared_events_cross_with_role_time_and_no_fake_user_pair(self):
        self.focus(False);await self.host.tick(self.identity)
        projected=persona_chat_context.for_desktop(self.identity)
        self.assertIn('合成运输结果',projected)
        self.assertIn('主机已确认的主动接话，不是用户问题的答复',projected)
        self.assertIn('QQ 私聊',projected);self.assertIn('来源时间',projected)
        rows=chatlog.recent('private:'+UID,for_model=False,include_meta=True)
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['meta']['qq_message_id'],'42')
        self.assertEqual(rows[0]['meta']['qq_self_id'],'87654321')
        # Untagged old bubbles remain excluded; recalled shared rows remain excluded.
        chatlog.append('private:'+UID,'assistant','旧未核实主动正文',kind='proactive',meta={'persona_id':A})
        self.assertNotIn('旧未核实主动正文',persona_chat_context.for_desktop(self.identity))
        chatlog._load()['private:'+UID]['messages'][0]['meta']['desktop_recalled']=True
        self.assertNotIn('合成运输结果',persona_chat_context.for_desktop(self.identity))
    async def test_desktop_recorded_event_crosses_to_qq_without_unread_resend(self):
        self.focus();await self.host.tick(self.identity)
        item=self.host.pending(self.identity)['items'][0]
        self.assertEqual(self.host.acknowledge(self.identity,item['event_id'])['status'],'presented')
        block=persona_chat_context.for_qq('private:'+UID,UID,persona_id=A)
        self.assertIn(item['text'],block);self.assertIn('通道：桌面',block)
        self.bot.send_private_msg.assert_not_awaited()
    async def test_clear_during_confirmed_qq_send_does_not_restore_old_history(self):
        self.focus(False)
        async def send(**kwargs):
            self.host.lifecycle(self.identity,'clear','synthetic-clear')
            return {'message_id':42}
        self.bot.send_private_msg.side_effect=send
        result=await self.host.tick(self.identity)
        self.assertEqual(result['status'],'presented')
        self.assertEqual(result['historyStatus'],'skipped_context_changed')
        self.assertEqual(chatlog.recent('private:'+UID,for_model=False),[])
        self.bot.send_private_msg.assert_awaited_once()
