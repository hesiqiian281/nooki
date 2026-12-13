"""Synthetic R28 runtime integration checks; no supplier, key or live profile."""
import asyncio
import base64
import io
import json
import os
import sys
import tempfile
import time
import unittest
from contextlib import ExitStack, contextmanager
from dataclasses import replace
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from core import r28_runtime as runtime
from core.r28_proactive_generation import GenerationRequest, GenerationResult


class RuntimeChecks(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.now=1800000000.0;self.hour=12
        (self.root/'builtin').mkdir()
        import core
        fake_config=ModuleType('core.config');fake_config.DATA_DIR=self.root/'synthetic-config'
        config_modules=patch.dict(sys.modules,{'core.config':fake_config});config_modules.start();self.addCleanup(config_modules.stop)
        config_attr=patch.object(core,'config',fake_config,create=True);config_attr.start();self.addCleanup(config_attr.stop)
        self.resting=False;self.configured=True;self.binding=None;self.posts=0
        self.a=SimpleNamespace(persona_id='p_1234abcd',scope='desktop:local-user:persona:p_1234abcd',card={'name':'合成角色'})
        self.b=SimpleNamespace(persona_id='p_5678abcd',scope='desktop:local-user:persona:p_5678abcd',card={'name':'另一个合成角色'})
        self.identities={self.a.persona_id:self.a,self.b.persona_id:self.b}
        original=time.localtime
        def local(stamp=None):
            parts=list(original(self.now if stamp is None else stamp));parts[3]=self.hour
            return time.struct_time(parts)
        # Only runtime's hour adapter is synthetic. Replacing the global
        # localtime breaks datetime's native timezone-offset calculation.
        self.local_patch=patch.object(runtime,'time',SimpleNamespace(localtime=local,strftime=time.strftime,time=lambda:self.now))
        self.local_patch.start();self.addCleanup(self.local_patch.stop)
        self.time_patch=patch.object(time,'time',lambda:self.now);self.time_patch.start();self.addCleanup(self.time_patch.stop)
        self.host=self.make_host()
        # The initial repro can run against the old constructor as well.
        self.host.resting=lambda identity:self.resting
        self.host.update_view(self.a,1,True,False)

    def make_host(self,store=None,**kwargs):
        options=dict(builtin_root=self.root/'builtin',builtin_manifest={},clock=lambda:self.now,
            resolve_identity=lambda pid:self.identities[pid],binding=lambda identity:self.binding,
            configured=lambda:self.configured,model_snapshot=lambda:('fake-official','fake-model'))
        options.update(kwargs)
        return runtime.DailyHost(store or self.root/'daily',**options)

    async def provider(self,p,request):
        self.posts+=1
        return GenerationResult('一条合成候选。',8,'deepseek-flash')

    def enable(self):
        self.host.generator.provider=self.provider
        self.host.configure_generation(self.a,True)

    def test_public_enable_cannot_bypass_native_consent(self):
        try:self.host.configure(self.a,True)
        except ValueError:pass
        self.assertFalse(self.host.proactive.status(runtime.r27_daily_host.principal(self.a))['enabled'])

    def test_sleeping_is_trusted_not_hardcoded(self):
        self.resting=True
        self.assertTrue(self.host.snapshot(runtime.r27_daily_host.principal(self.a)).sleeping)

    async def test_generation_can_finish_after_view_45_seconds(self):
        self.enable()
        async def slow(p,request):
            self.now+=80
            return await self.provider(p,request)
        self.host.generator.provider=slow
        result=await self.host.tick(self.a)
        self.assertEqual(result['status'],'queued')
        self.assertEqual(len(self.host.pending(self.a)['items']),1)

    async def client(self,*,resolver=None,remote=False):
        import httpx
        from fastapi import FastAPI
        from fastapi.responses import JSONResponse
        app=FastAPI()
        async def read_json(request,limit):
            raw=await request.body()
            if len(raw)>limit:return None,JSONResponse({'error':'large'},status_code=400)
            try:return json.loads(raw),None
            except (ValueError,UnicodeError):return None,JSONResponse({'error':'json'},status_code=400)
        auth=lambda request:request.headers.get('x-owned')=='yes'
        resolve=resolver or self.host.resolve_identity
        runtime.r27_daily_host.register_routes(app,host=self.host,authorized=auth,read_json=read_json,resolve_identity=resolve)
        runtime.register_routes(app,host=self.host,authorized=auth,read_json=read_json,resolve_identity=resolve,host_secret='synthetic-host-secret')
        transport=httpx.ASGITransport(app=app,client=('203.0.113.8' if remote else '127.0.0.1',12345))
        client=httpx.AsyncClient(transport=transport,base_url='http://synthetic.local',headers={'x-owned':'yes'})
        self.addAsyncCleanup(client.aclose)
        return client

    async def test_target_rejects_invalid_pid_even_with_fallback_resolver(self):
        client=await self.client(resolver=lambda pid:self.a)
        for pid in ('bad',self.b.persona_id):
            response=await client.get('/app/api/r28/delivery-target',params={'persona_id':pid})
            self.assertEqual(response.status_code,409)

    def test_resting_callback_defaults_closed_and_production_adapter_is_role_scoped(self):
        cold=self.make_host(store=self.root/'cold')
        self.assertTrue(cold.snapshot(runtime.r27_daily_host.principal(self.a)).sleeping)
        bad=self.make_host(store=self.root/'bad',resting=lambda identity:None)
        with self.assertRaises(ValueError):bad.snapshot(runtime.r27_daily_host.principal(self.a))
        fake=ModuleType('core.life');seen=[]
        fake.is_resting_now=lambda **kwargs:seen.append(kwargs) or True
        import core
        with patch.dict(sys.modules,{'core.life':fake}),patch.object(core,'life',fake,create=True):
            self.assertTrue(runtime._life_resting(self.a))
        self.assertEqual(seen,[{'persona':self.a.persona_id}])

    async def test_normal_auth_cannot_enable_private_generation_or_legacy_switch(self):
        client=await self.client()
        payload={'personaId':self.a.persona_id,'enabled':True}
        self.assertEqual((await client.post('/app/api/r28/proactive/config',json=payload)).status_code,403)
        self.assertEqual((await client.post('/app/api/r27/proactive/config',json=payload)).status_code,409)
        self.assertFalse(self.host.status(self.a)['generation']['runtime_permit'])
        good=await client.post('/app/api/r28/proactive/config',json=payload,headers={'x-dsh-host-token':'synthetic-host-secret'})
        self.assertEqual(good.status_code,200)
        self.assertTrue(good.json()['generation']['runtime_permit'])
        payload['enabled']=False
        off=await client.post('/app/api/r27/proactive/config',json=payload)
        self.assertEqual(off.status_code,200);self.assertFalse(off.json()['generation']['runtime_permit'])

    async def test_build_is_public_to_authorized_loopback_and_has_no_identity_or_config_reads(self):
        def forbidden(*args):raise AssertionError('build must not resolve identity')
        client=await self.client(resolver=forbidden)
        with patch.object(self.host,'configured',side_effect=AssertionError('configuration read')):
            result=await client.get('/app/api/r28/build')
        self.assertEqual(result.json(),{'revision':'ph1-r28-unified-daily','schedulerOwner':'r28-desktop','qqSenderEnabled':False})
        self.assertEqual((await client.get('/app/api/r28/build?extra=1')).status_code,409)
        self.assertEqual((await client.get('/app/api/r28/build',headers={'x-owned':'no'})).status_code,401)
        remote=await self.client(remote=True)
        self.assertEqual((await remote.get('/app/api/r28/build')).status_code,401)

    async def test_routes_require_exact_schema_current_identity_and_view(self):
        client=await self.client();headers={'x-dsh-host-token':'synthetic-host-secret'}
        valid={'personaId':self.a.persona_id,'viewEpoch':2,'visible':True,'chatting':False}
        for edit in ({'extra':1},{'viewEpoch':True},{'visible':1},{'personaId':'other'},{'viewEpoch':0}):
            result=await client.post('/app/api/r28/view',json={**valid,**edit},headers=headers)
            self.assertEqual(result.status_code,409)
        good=await client.get('/app/api/r28/delivery-target',params={'persona_id':self.a.persona_id})
        self.assertEqual(good.status_code,200);self.assertFalse(good.json()['qqAvailable'])
        self.assertEqual((await client.get('/app/api/r28/delivery-target?persona_id='+self.a.persona_id+'&persona_id='+self.a.persona_id)).status_code,409)
        self.assertEqual((await client.post('/app/api/r28/proactive/tick',json={'personaId':self.b.persona_id},headers=headers)).status_code,409)

    async def test_empty_asset_label_clears_model_selection_and_preserves_safe_preview(self):
        from PIL import Image
        from core.r28_sticker_protocol import capture_catalog
        stream=io.BytesIO();Image.new('RGB',(2,2),(12,34,56)).save(stream,format='PNG')
        item=self.host.import_asset(self.a,base64.b64encode(stream.getvalue()).decode())['asset_id']
        client=await self.client();headers={'x-dsh-host-token':'synthetic-host-secret'}
        url='/app/api/r28/sticker/label';data={'personaId':self.a.persona_id,'assetId':item,'label':'  合成点头  '}
        self.assertEqual((await client.post(url,json=data)).status_code,403)
        result=await client.post(url,json=data,headers=headers)
        self.assertEqual(result.json()['label'],'合成点头')
        self.assertEqual(capture_catalog(self.host,self.a,epoch=1,turn_id='turn1').items,((item,'合成点头'),))
        data['label']='   ';result=await client.post(url,json=data,headers=headers)
        self.assertEqual(result.json()['label'],'')
        self.assertEqual(capture_catalog(self.host,self.a,epoch=1,turn_id='turn2').items,())
        self.assertEqual(self.host.asset(self.a,item)['mime'],'image/png')
        for label in ('x'*41,'bad\nlabel',True):
            with self.assertRaises(ValueError):self.host.label_asset(self.a,item,label)
        with self.assertRaises(ValueError):self.host.label_asset(self.b,item,'other role')

    async def test_view_heartbeat_does_not_reset_idle_and_lease_has_a_bound(self):
        self.enable();p=runtime.r27_daily_host.principal(self.a)
        before=self.host.generator._change(p,lambda row:(row,False))
        self.now+=20;self.host.update_view(self.a,1,True,False)
        after=self.host.generator._change(p,lambda row:(row,False))
        self.assertEqual(before['epoch'],after['epoch']);self.assertEqual(before['last_activity'],after['last_activity'])
        self.assertEqual((await self.host.tick(self.a))['status'],'queued')
        self.now+=136
        self.assertTrue(self.host.snapshot(p).chatting)
        self.assertEqual(self.host.pending(self.a)['items'],[])

    async def test_hide_busy_or_new_epoch_discards_inflight_and_pending_candidates(self):
        for index,(visible,busy,epoch) in enumerate(((False,False,1),(True,True,2),(True,False,2))):
            with self.subTest(visible=visible,busy=busy,epoch=epoch):
                self.host=self.make_host(store=self.root/('view'+str(index)),resting=lambda identity:False)
                self.host.update_view(self.a,1,True,False);self.enable()
                async def changed(p,request):
                    self.host.update_view(self.a,epoch,visible,busy)
                    return await self.provider(p,request)
                self.host.generator.provider=changed
                self.assertEqual((await self.host.tick(self.a))['status'],'discarded')
                self.assertEqual(self.host.pending(self.a)['items'],[])
                self.assertIsNone(self.host._view_lease)

    async def test_switch_away_and_back_requires_new_native_permit(self):
        self.enable();self.host.update_view(self.b,2,True,False)
        self.host.update_view(self.a,3,True,False)
        self.assertFalse(self.host.status(self.a)['generation']['runtime_permit'])
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        self.assertEqual(self.posts,0)

    async def test_reboot_does_not_restore_permit_or_reset_calls(self):
        self.enable();self.assertEqual((await self.host.tick(self.a))['status'],'queued')
        old=self.host.status(self.a)['generation'];self.assertEqual(old['calls_24h'],1)
        cold=self.make_host(resting=lambda identity:False,provider=self.provider)
        cold.update_view(self.a,1,True,False)
        current=cold.status(self.a)['generation']
        self.assertFalse(current['runtime_permit']);self.assertEqual(current['calls_24h'],1)
        self.assertEqual(current['reserved_risk_micros_24h'],2106752)
        self.assertEqual((await cold.tick(self.a))['status'],'suppressed')

    async def test_linked_desktop_activity_is_bounded_not_hidden_eligibility(self):
        self.binding={'pool_mode':'unified-v1','qq_user':123456}
        with patch.object(runtime,'_daily',self.host):
            self.assertTrue(runtime.linked_desktop_busy('user',123456))
            self.host.update_view(self.a,2,False,False)
            self.assertFalse(runtime.linked_desktop_busy('user',123456))
            self.host.update_view(self.a,3,False,True)
            self.assertTrue(runtime.linked_desktop_busy('user',123456))
            self.now+=46;self.assertFalse(runtime.linked_desktop_busy('user',123456))
            p=runtime.r27_daily_host.principal(self.a);self.host.generator._running[p.key()]=asyncio.current_task()
            try:self.assertTrue(runtime.linked_desktop_busy('user',123456))
            finally:self.host.generator._running.clear()
            self.assertFalse(runtime.linked_desktop_busy('user',999999))

    @contextmanager
    def fake_official_modules(self,post,**replacements):
        import core
        modules={}
        defaults={'llm':{'_post':post},'config':{'API_KEY':'offline-placeholder'},
            'prompt':{'system_prompt':lambda **kwargs:'Synthetic A; '+kwargs['context']},
            'personas':{'render':lambda card:'Synthetic persona'},
            'chatlog':{'recent':lambda *args,**kwargs:[],'recalled':lambda row:False},
            'r24_dsh':{'configured':lambda:self.configured,'snapshot':lambda:('fake-official','fake-model')}}
        defaults.update(replacements)
        for name,attrs in defaults.items():
            mod=ModuleType('core.'+name);mod.__dict__.update(attrs);modules[name]=mod
        with ExitStack() as stack:
            stack.enter_context(patch.dict(sys.modules,{'core.'+name:mod for name,mod in modules.items()}))
            for name,mod in modules.items():stack.enter_context(patch.object(core,name,mod,create=True))
            stack.enter_context(patch.object(runtime,'_daily',self.host))
            yield modules

    def valid_raw(self):
        return {'model':'deepseek-flash','choices':[{'finish_reason':'stop','message':{'content':'一条合成候选。'}}],
            'usage':{'prompt_tokens':10,'completion_tokens':8,'total_tokens':18}}

    async def test_official_adapter_uses_bounded_single_post_and_full_live_guard(self):
        seen=[]
        async def fake_post(model,messages,**kwargs):
            kwargs['r24_guard']();seen.append((model,messages,kwargs));return self.valid_raw()
        self.enable();self.host.generator.provider=runtime.official_provider
        with self.fake_official_modules(fake_post):
            self.assertEqual((await self.host.tick(self.a))['status'],'queued')
        self.assertEqual(len(seen),1)
        model,messages,args=seen[0]
        self.assertEqual(model,'deepseek-flash');self.assertEqual(args['max_tokens'],1200)
        self.assertEqual(args['retry_limit'],0);self.assertTrue(args['r24_raw'])
        self.assertIn('280',messages[0]['content']);self.assertIn('280',messages[-1]['content'])

    async def test_official_guard_rechecks_all_conditions_after_fake_semaphore_wait(self):
        changes=('cancel','disable','quiet','resting','binding','role','cross_activity','policy','expiry','view_busy','model')
        for index,change in enumerate(changes):
            with self.subTest(change=change):
                self.now=1800000000.0;self.hour=12;self.resting=False;self.binding=None;self.configured=True
                self.host=self.make_host(store=self.root/('guard'+str(index)),resting=lambda identity:self.resting)
                self.host.update_view(self.a,1,True,False);self.enable();p=runtime.r27_daily_host.principal(self.a)
                entered=asyncio.Event();release=asyncio.Event();sent=[]
                async def fake_post(model,messages,**kwargs):
                    kwargs['r24_guard']();entered.set();await release.wait()
                    kwargs['r24_guard']();sent.append(True);return self.valid_raw()
                self.host.generator.provider=runtime.official_provider
                with self.fake_official_modules(fake_post):
                    task=asyncio.create_task(self.host.tick(self.a));await entered.wait()
                    if change=='cancel':self.host.cancel(self.a)
                    elif change=='disable':self.host.configure_generation(self.a,False)
                    elif change=='quiet':self.hour=23
                    elif change=='resting':self.resting=True
                    elif change=='binding':self.binding={'pool_mode':'unified-v1','qq_user':222222}
                    elif change=='role':self.host.update_view(self.b,2,True,False)
                    elif change=='cross_activity':self.host.generator.activity(p,channel='qq_private',source_id='q1',busy_for=120)
                    elif change=='policy':self.host.proactive.configure(p,enabled=False)
                    elif change=='expiry':self.now+=121
                    elif change=='view_busy':self.host.update_view(self.a,2,True,True)
                    elif change=='model':self.configured=False
                    release.set();self.assertEqual((await task)['status'],'unknown')
                self.assertEqual(sent,[])
                state=self.host.generator.status(p)
                self.assertEqual(state['calls_24h'],1);self.assertEqual(state['reserved_risk_micros_24h'],2106752)
                self.assertTrue(state['faulted']);self.assertFalse(state['inflight'])

    async def test_official_guard_rejects_forged_request_before_imports(self):
        self.enable();p=runtime.r27_daily_host.principal(self.a)
        request=GenerationRequest('a'*32,'deepseek-flash',1200,self.now+120)
        with patch.object(runtime,'_daily',self.host),self.assertRaises(ValueError):
            await runtime.official_provider(p,request)

    async def test_official_adapter_rejects_changed_usage_and_truncation_without_retry(self):
        raw=self.valid_raw();raw['choices'][0]['finish_reason']='length';seen=[]
        async def fake_post(*args,**kwargs):seen.append(True);return raw
        self.enable();self.host.generator.provider=runtime.official_provider
        with self.fake_official_modules(fake_post):self.assertEqual((await self.host.tick(self.a))['status'],'unknown')
        self.assertEqual(len(seen),1);self.assertTrue(self.host.status(self.a)['generation']['faulted'])

    def capability(self):
        return runtime.CapabilityHost(self.root/'capability',clock=lambda:self.now,live=lambda *args:True,memory_search=lambda *args:'synthetic')

    async def propose(self,host,rid='r1',mid='a'*32):
        action='<whale_action>'+json.dumps({'tool':'reminder.create','args':{'when':'明天7:00','text':'上课'}},ensure_ascii=False)+'</whale_action>'
        _,card,_=await host.observe(self.a,rid,mid,'明天7:00提醒我上课',action)
        self.assertEqual(card['status'],'pending');return card

    async def test_capability_freezes_context_and_rejects_change_before_execution(self):
        host=self.capability();p=runtime.r27_daily_host.principal(self.a)
        original=host.inbox.context(p);self.assertEqual(original.binding_revision,'not-dependent')
        card=await self.propose(host)
        host.inbox.context_provider=lambda principal:replace(original,permission_revision='changed')
        result=await host.decision(self.a,card['proposalId'],'approve')
        self.assertEqual(result['capability']['status'],'expired');self.assertEqual(host.inbox.list_reminders(p),[])
        self.assertNotIn(card['proposalId'],host.pending)

    async def test_capability_cancel_timeout_and_wrong_persona_do_not_commit(self):
        host=self.capability();card=await self.propose(host)
        self.assertFalse((await host.decision(self.b,card['proposalId'],'approve'))['ok'])
        self.assertEqual((await host.decision(self.a,card['proposalId'],'cancel'))['capability']['status'],'cancelled')
        card=await self.propose(host,'r2','b'*32);self.now+=121
        self.assertEqual((await host.decision(self.a,card['proposalId'],'approve'))['capability']['status'],'expired')
        self.assertEqual(host.inbox.list_reminders(runtime.r27_daily_host.principal(self.a)),[])

    async def test_lifecycle_invalidates_pending_but_preserves_committed_local_reminders(self):
        for index,reason in enumerate(('clear','unbind','recall','switch')):
            with self.subTest(reason=reason):
                host=runtime.CapabilityHost(self.root/('cap'+str(index)),clock=lambda:self.now,live=lambda *args:True,memory_search=lambda *args:'')
                committed=await self.propose(host,'done','a'*32)
                self.assertEqual((await host.decision(self.a,committed['proposalId'],'approve'))['capability']['status'],'completed')
                pending=await self.propose(host,'pending','b'*32)
                host.lifecycle(self.a,reason,'b'*32 if reason=='recall' else None)
                self.assertFalse((await host.decision(self.a,pending['proposalId'],'approve'))['ok'])
                items=host.inbox.list_reminders(runtime.r27_daily_host.principal(self.a))
                self.assertEqual(len(items),1);self.assertEqual(items[0]['status'],'scheduled')
                self.assertTrue(all(part['state']=='queued' for part in items[0]['deliveries']))

    async def test_global_lifecycle_hook_requires_flag_and_revokes_runtime_and_pending(self):
        self.enable();cap=self.capability();card=await self.propose(cap)
        with patch.object(runtime,'_daily',self.host),patch.object(runtime,'_capability',cap),patch.dict(os.environ,{'WHALE_R28_UNIFIED':'0'}):
            self.assertFalse(runtime.note_lifecycle(self.a.persona_id,'clear'))
            self.assertTrue(self.host.status(self.a)['generation']['runtime_permit'])
            os.environ['WHALE_R28_UNIFIED']='1'
            self.assertFalse(runtime.note_lifecycle(self.a.persona_id,'recall'))
            self.assertFalse(runtime.note_lifecycle('invalid','clear'))
            self.assertTrue(runtime.note_lifecycle(self.a.persona_id,'clear'))
            self.assertFalse(self.host.status(self.a)['generation']['runtime_permit'])
            self.assertNotIn(card['proposalId'],cap.pending)
            self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
            self.host.update_view(self.a,2,True,False)
            self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        with patch.object(runtime,'_daily',None),patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1'}):
            self.assertFalse(runtime.note_lifecycle(self.a.persona_id,'clear'))

    async def test_recall_by_request_id_is_selective_and_unbind_requires_regrant(self):
        self.enable();cap=self.capability();one=await self.propose(cap,'one','a'*32);two=await self.propose(cap,'two','b'*32)
        with patch.object(runtime,'_daily',self.host),patch.object(runtime,'_capability',cap),patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1'}):
            self.assertTrue(runtime.note_lifecycle(self.a.persona_id,'recall','one'))
            self.assertNotIn(one['proposalId'],cap.pending);self.assertIn(two['proposalId'],cap.pending)
            self.assertTrue(runtime.note_lifecycle(self.a.persona_id,'unbind'))
            self.assertNotIn(two['proposalId'],cap.pending)
        self.assertFalse(self.host.status(self.a)['generation']['runtime_permit'])


if __name__=='__main__':unittest.main()
