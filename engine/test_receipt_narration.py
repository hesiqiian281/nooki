import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from core.receipt_narration import Narrator, templates, render, metadata, due_text
from core.desktop_daily_delivery import Principal
from core.desktop_proactive_outbox import ProactiveOutbox
from core.r28_proactive_generation import ControlledGenerator, HostState

T='好，这份{{status}}：{{when}}，在{{target}}，{{task}}。{{limit}}'
RAW=json.dumps({'registered':T,'due':T})
class ReceiptTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.now=1800000000.;self.p=Principal('local-user','p_12345678','desktop:local-user:persona:p_12345678')
        self.identity=SimpleNamespace(persona_id=self.p.persona,scope=self.p.scope,card={'id':self.p.persona})
        self.state=HostState(self.p.key(),self.p.persona,'binding1',12,False,False);self.calls=[]
        self.g=ControlledGenerator(ProactiveOutbox(Path(self.temp.name)/'out.json'),Path(self.temp.name)/'ledger.json',snapshot=lambda _p:self.state,clock=lambda:self.now)
        self.h=SimpleNamespace(generator=self.g,clock=lambda:self.now,view={'personaId':self.p.persona,'visible':True,'chatting':False,'seen':self.now},configured=lambda:True,model_snapshot=lambda:'same')
        async def provider(_identity,request):
            request.guard();self.calls.append(request);return RAW
        self.n=Narrator(self.h,provider=provider)
        self.data={'status':'已登记','when':'2026-11-14 12:00','target':'本机桌面','task':'合成事项','limit':'合成限制'}
    async def test_default_no_authority_no_calls(self):
        self.assertIsNone(await self.n.narrate(self.identity,'event',self.data));self.assertEqual(self.calls,[])
    async def test_single_call_shared_ledger_and_event_dedup(self):
        self.n.configure(self.identity,True)
        self.assertEqual(await self.n.narrate(self.identity,'event',self.data),json.loads(RAW))
        self.assertIsNone(await self.n.narrate(self.identity,'event',self.data))
        self.assertEqual(len(self.calls),1);self.assertEqual(self.g.status(self.p)['calls_24h'],1)
        self.assertEqual(self.g.status(self.p)['reserved_risk_micros_24h'],2106752)
    async def test_shared_two_attempt_cap_and_restart_no_consent(self):
        self.n.configure(self.identity,True)
        for event in ['a','b']:await self.n.narrate(self.identity,event,self.data)
        self.assertIsNone(await self.n.narrate(self.identity,'c',self.data));self.assertEqual(len(self.calls),2)
        restarted=Narrator(self.h,provider=self.n.provider);self.assertIsNone(await restarted.narrate(self.identity,'d',self.data))
    async def test_failure_retains_risk_faults_and_no_retry(self):
        self.n.configure(self.identity,True)
        async def bad(*_):self.calls.append('failure');raise ValueError('synthetic')
        self.n.provider=bad;self.assertIsNone(await self.n.narrate(self.identity,'a',self.data))
        self.assertIsNone(await self.n.narrate(self.identity,'b',self.data));self.assertEqual(len(self.calls),1)
        self.assertEqual(self.g.status(self.p)['reserved_risk_micros_24h'],2106752)
    async def test_config_or_role_change_revokes_before_send(self):
        self.n.configure(self.identity,True);self.h.model_snapshot=lambda:'changed'
        self.assertIsNone(await self.n.narrate(self.identity,'a',self.data));self.assertEqual(self.calls,[])
    async def test_timeout_is_three_seconds_and_original_cancel_propagates(self):
        self.n.configure(self.identity,True)
        async def inspect(_identity,request):
            self.assertLessEqual(request.deadline-self.now,3);raise asyncio.CancelledError()
        self.n.provider=inspect
        with self.assertRaises(asyncio.CancelledError):await self.n.narrate(self.identity,'a',self.data)
    def test_slots_keep_exact_facts_no_recursive_substitution(self):
        data=dict(self.data,task='line1\n    {{when}}\nline3')
        out=render(templates(RAW)['registered'],data);self.assertIn(data['task'],out)
        for value in self.data.values():self.assertIn(value,render(T,self.data))
        for bad in [T.replace('{{when}}','明天'),T+'执行成功',T+'https://x',T+'{{other}}',T+'\u202e']:
            with self.subTest(bad=bad),self.assertRaises(ValueError):templates(json.dumps({'registered':bad,'due':T}))
    def test_cached_due_preserves_original_host_details_and_invalidates_edit_role(self):
        item={'id':'r_x','scope':self.p.scope,'persona_id':self.p.persona,'delivery_channel':'desktop','text':'合成','at':'2026-11-14T12:00'}
        item['receipt_voice']=metadata(item,self.identity.card,templates(RAW))
        body='提醒：合成\n（迟到及原始日期说明）'
        self.assertIn(body,due_text(item,self.identity.card,'2026-11-14 12:00',body))
        self.assertEqual(due_text(item,{'id':'other'},'later',body),body)
        item['text']='edited';self.assertEqual(due_text(item,self.identity.card,'later',body),body)
