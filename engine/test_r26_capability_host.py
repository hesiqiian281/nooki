import json
import tempfile
import time
import unittest
from pathlib import Path
from types import SimpleNamespace
from core.r26_capability_host import Host, principal

A='p_12345678'
class HostTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.now=time.time();self.live=True
        self.identity=SimpleNamespace(persona_id=A,scope='desktop:local-user:persona:'+A)
        self.host=Host(Path(self.tmp.name),clock=lambda:self.now,live=lambda *a:self.live,memory_search=lambda *a:'只返回本角色已允许记忆')
    def action(self,tool,args):
        return '已办好<whale_action>'+json.dumps({'tool':tool,'args':args},ensure_ascii=False)+'</whale_action>'
    async def observe(self,tool,args,rid='r1'):
        return await self.host.observe(self.identity,rid,'a'*32,'明天7:00提醒我上课',self.action(tool,args))
    async def test_create_requires_confirmation_and_no_false_success(self):
        reply,card,dsh=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        self.assertEqual(card['status'],'pending');self.assertNotIn('已办好',reply)
        self.assertEqual(self.host.inbox.list_reminders(principal(self.identity)),[])
        result=await self.host.decision(self.identity,card['proposalId'],'approve')
        self.assertEqual(result['capability']['status'],'completed')
        self.assertEqual(len(self.host.inbox.list_reminders(principal(self.identity))),1)
        again=await self.host.decision(self.identity,card['proposalId'],'approve')
        self.assertFalse(again['ok'])
    async def test_recalled_source_blocks_confirmation(self):
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        self.live=False
        result=await self.host.decision(self.identity,card['proposalId'],'approve')
        self.assertEqual(result['capability']['status'],'expired')
        self.assertEqual(self.host.inbox.list_reminders(principal(self.identity)),[])
    async def test_other_role_cannot_confirm(self):
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        other=SimpleNamespace(persona_id='p_87654321',scope='desktop:local-user:persona:p_87654321')
        self.assertFalse((await self.host.decision(other,card['proposalId'],'approve'))['ok'])
    async def test_cancel_and_deadline_have_no_write(self):
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        r=await self.host.decision(self.identity,card['proposalId'],'cancel')
        self.assertEqual(r['capability']['status'],'cancelled')
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'},'r2')
        self.now+=121
        self.assertEqual((await self.host.decision(self.identity,card['proposalId'],'approve'))['capability']['status'],'expired')
    async def test_readonly_receipt_and_dsh_never_execute(self):
        _,card,_=await self.observe('memory.search',{'query':'爱好'})
        self.assertEqual(card['status'],'completed');self.assertIn('本角色',card['detail'])
        reply,card,dsh=await self.observe('dsh.inspect',{'kind':'qq_process'},'r2')
        self.assertIsNone(card);self.assertEqual(dsh,{'kind':'qq_process'})
    async def test_malformed_marker_not_echoed(self):
        reply,card,_=await self.host.observe(self.identity,'r1','a'*32,'用户原话','<whale_action>SECRET invalid</whale_action>')
        self.assertEqual(card['status'],'failed');self.assertNotIn('SECRET',reply)
    async def test_plain_chat_no_effect(self):
        self.assertEqual(await self.host.observe(self.identity,'r1','a'*32,'用户原话','随便聊聊'),('随便聊聊',None,None))
    async def test_restart_pending_not_restored(self):
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        again=Host(Path(self.tmp.name),clock=lambda:self.now,live=lambda *a:True)
        self.assertFalse((await again.decision(self.identity,card['proposalId'],'approve'))['ok'])

    async def test_authenticated_routes_use_ui_camelcase_and_presented_ack(self):
        import httpx
        from fastapi import FastAPI
        from unittest.mock import patch
        from core import r26_capability_host as module
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        app=FastAPI()
        async def read(request,limit):return await request.json(),None
        def resolve(pid):
            if pid!=A:raise ValueError('wrong persona')
            return self.identity
        module.register_routes(app,authorized=lambda req:req.headers.get('authorization')=='test',read_json=read,resolve_identity=resolve)
        with patch.object(module,'get_host',return_value=self.host),patch.object(module,'enabled',return_value=True),patch.object(module.time,'time',side_effect=lambda:self.now):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
                data={'personaId':A,'proposalId':card['proposalId'],'decision':'approve'}
                self.assertEqual((await client.post('/app/api/capability/decision',json=data)).status_code,401)
                result=await client.post('/app/api/capability/decision',json=data,headers={'authorization':'test'})
                self.assertEqual(result.json()['capability']['status'],'completed')
                self.now=self.host.inbox.list_reminders(principal(self.identity))[0]['due_at']+1
                listed=(await client.get('/app/api/daily-inbox?persona_id='+A,headers={'authorization':'test'})).json()
                self.assertEqual(len(listed['items']),1)
                item=listed['items'][0]
                ack=(await client.post('/app/api/daily-inbox/ack',json={'personaId':A,'id':item['id']},headers={'authorization':'test'})).json()
                self.assertTrue(ack['acknowledged'])
                self.assertEqual((await client.get('/app/api/daily-inbox?persona_id='+A,headers={'authorization':'test'})).json()['items'],[])

    async def test_post_save_journal_failure_is_unknown_not_expired(self):
        from unittest.mock import patch
        _,card,_=await self.observe('reminder.create',{'when':'明天7:00','text':'上课'})
        with patch.object(self.host.router.journal,'finish',side_effect=OSError('synthetic disk failure')):
            result=await self.host.decision(self.identity,card['proposalId'],'approve')
        self.assertEqual(result['capability']['status'],'unknown')
        self.assertEqual(len(self.host.inbox.list_reminders(principal(self.identity))),1)

    async def test_natural_dsh_source_fails_closed_after_backend_restart(self):
        from unittest.mock import patch
        from core import r26_capability_host as module
        await self.observe('dsh.inspect',{'kind':'qq_process'})
        with patch.object(module,'enabled',return_value=True),patch.object(module,'get_host',return_value=self.host):
            self.assertTrue(module.validate_known_dsh_source(A,'r1','明天7:00提醒我上课',require_known=True))
            self.host.turn_records.clear()
            self.assertFalse(module.validate_known_dsh_source(A,'r1','明天7:00提醒我上课',require_known=True))
            self.assertTrue(module.validate_known_dsh_source(A,'legacy','检查QQ',require_known=False))
