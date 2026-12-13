"""R39 actual desktop/host chain and finite presentation boundaries, offline only."""
import json
import os
import re
import sys
import unittest
from dataclasses import fields
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
from test_r35_shared_settings import SettingsChecks
from test_r34_reply_protocol import envelope
from test_desktop_relation import A,B

ARTIFACTS=Path(os.environ['BOT_DATA_DIR']).parent/'receipt-results'
ARTIFACTS.mkdir(exist_ok=True)
NAME='candidate-ph1-r38-qq-message-boundaries' if '--baseline' in sys.argv else 'candidate-ph1-r39-inline-receipts'
ENGINE=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1'/NAME/'bundle/win-unpacked/resources/engine'


def model_wire(payload,*,reply='合成待核对正文。',action=None,style='brief',receipt=True):
    value=json.loads(envelope(reply,action=action))
    if receipt:
        matches=re.findall(r'receipt=\{"key":"([a-f0-9]{32})"',payload['messages'][0]['content'])
        value['receipt']={'key':matches[-1] if matches else '0'*32,'style':style}
    return json.dumps(value,ensure_ascii=False)


class ActualReceiptChecks(SettingsChecks):
    @classmethod
    def setUpClass(cls):
        super().setUpClass();assert Path(cls.app.__file__).resolve().is_relative_to(ENGINE)
    def setUp(self):
        super().setUp();self.evidence=[]
    def tearDown(self):
        (ARTIFACTS/(self._testMethodName+'.json')).write_text(json.dumps(self.evidence,ensure_ascii=False,default=str),encoding='utf-8')
    async def turn(self,text,raw,**kwargs):
        result,client,payload=await self.http_turn(text,raw,**kwargs)
        self.evidence.append({'user':text,'wire':payload,'result':result,'httpPosts':client.post.await_count})
        return result,client,payload
    def no_narrator(self):
        from core import receipt_narration
        for name in ('registered','limited'):
            self.stack.enter_context(patch.object(receipt_narration,name,AsyncMock(side_effect=AssertionError('extra narrator forbidden'))))

    async def test_empty_list_gets_same_call_style_and_exact_hard_receipt(self):
        host=self.host();self.no_narrator()
        result,client,payload=await self.turn('看看本机提醒列表。',lambda p:model_wire(p,action={'tool':'reminder.list','args':{}}))
        self.assertEqual(result.get('capability',{}).get('status'),'completed',result)
        self.assertTrue(result['text'].startswith('嗯，当前角色暂无本机提醒'),result)
        self.assertEqual(result['capability']['detail'],'这个角色暂无本机提醒；没有查询QQ提醒。')
        client.post.assert_awaited_once();self.assertEqual(payload['max_tokens'],1200)
        self.assertEqual(payload['thinking'],{'type':'disabled'});self.assertEqual(payload['response_format'],{'type':'json_object'})
        key=re.findall(r'receipt=\{"key":"([a-f0-9]{32})"',payload['messages'][0]['content'])[-1]
        from core import chatlog
        self.assertNotIn(key,json.dumps(result));self.assertNotIn(key,json.dumps(chatlog.recent(self.identity.scope,for_model=False)))
        rec=next(iter(host.turn_records.values()))
        self.assertIsNone(host._inline_lead(rec,self.identity,'initial'),'the same presentation stage is single-use')

    async def test_list_count_comes_from_original_store_without_sending_titles_back(self):
        from core import r26_capability_host
        host=self.host();self.no_narrator();principal=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(principal,'五分钟后','PRIVATE_HOST_RESULT_DO_NOT_TRANSMIT','a'*64,now=host.clock(),
            source_id='owned-setup',source_proof='b'*64)
        result,client,payload=await self.turn('列出这个角色的本机提醒。',lambda p:model_wire(p,action={'tool':'reminder.list','args':{}},style='present'))
        self.assertEqual(result['capability']['status'],'completed');self.assertIn('查到 1 条',result['text'])
        self.assertIn('PRIVATE_HOST_RESULT_DO_NOT_TRANSMIT',result['capability']['detail'])
        self.assertNotIn('PRIVATE_HOST_RESULT_DO_NOT_TRANSMIT',json.dumps(payload));client.post.assert_awaited_once()

    async def test_invalid_optional_template_falls_back_without_rejecting_action_or_extra_call(self):
        self.host();self.no_narrator()
        result,client,_=await self.turn('看看本机提醒列表。',lambda p:model_wire(p,action={'tool':'reminder.list','args':{}},style='已经成功执行<script>'))
        self.assertEqual(result['capability']['status'],'completed',result)
        self.assertEqual(result['text'],'查到的结果在下面');self.assertNotIn('receiptLead',result['capability'])
        self.assertNotIn('<script>',json.dumps(result));client.post.assert_awaited_once()

    async def test_ordinary_work_reply_and_multiline_code_are_not_rewritten(self):
        self.host();code='这是完整代码。\n\n```python\ndef double(x):\n    return x * 2\n\nassert double(3) == 6\n```'
        result,client,_=await self.turn('认真解释这个小函数。',lambda p:model_wire(p,reply=code,action=None,receipt=False))
        self.assertEqual(result['text'],code);client.post.assert_awaited_once()
        from core import chatlog
        chatlog.flush();chatlog.reload();self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['content'],code)

    async def test_create_uses_original_real_receipt_without_old_paid_narrator(self):
        from core import reminders
        self.host();self.no_narrator()
        result,client,_=await self.turn('两分钟提醒我去喝水',lambda p:model_wire(p,reply='模型不能冒充已做完。',action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result['capability']['status'],'completed',result);self.assertTrue(result['text'].startswith('嗯，'),result)
        self.assertEqual(result['capability']['receiptLead'],'嗯，');self.assertNotIn('嗯，',result['capability']['detail'])
        self.assertEqual(len(reminders.all_items()),1);self.assertNotIn('receipt_voice',reminders.all_items()[0]);client.post.assert_awaited_once()

    async def test_disabled_create_keeps_failed_hard_fields_and_does_not_use_narrator(self):
        from core import reminders
        self.host();self.no_narrator()
        with patch.object(reminders,'enabled',return_value=False):
            result,client,_=await self.turn('两分钟提醒我去喝水',lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result['capability']['status'],'failed');self.assertEqual(result['text'],'嗯，提醒功能现在关着，这次没有登记。')
        self.assertIn('没有创建或自动重试',result['capability']['detail']);self.assertEqual(reminders.all_items(),[]);client.post.assert_awaited_once()

    async def test_cancel_consumes_original_ticket_and_keeps_status_detail_exact(self):
        from core import reminders
        host=self.host();self.no_narrator()
        result,client,_=await self.turn('先核对五分钟后的喝水提醒，确认再登记。',lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'五分钟后','text':'喝水'}}))
        card=result['capability'];self.assertEqual(card['status'],'pending');self.assertNotIn('receiptLead',card)
        wrong=await host.decision(SimpleNamespace(scope='desktop:local-user:persona:'+B,persona_id=B),card['proposalId'],'approve')
        self.assertFalse(wrong['ok']);self.assertEqual(reminders.all_items(),[])
        cancelled=await host.decision(self.identity,card['proposalId'],'cancel')
        self.assertEqual(cancelled['capability']['status'],'cancelled');self.assertEqual(cancelled['capability']['detail'],'已取消，没有保存。')
        self.assertEqual(cancelled['capability']['receiptLead'],'嗯，')
        self.assertFalse((await host.decision(self.identity,card['proposalId'],'approve'))['ok'])
        self.assertEqual(reminders.all_items(),[]);client.post.assert_awaited_once();self.evidence.append({'cancelled':cancelled})

    async def test_uncertain_persistence_stays_unknown_and_reentry_does_not_retry(self):
        from core import reminders
        host=self.host();self.no_narrator()
        raw=lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}})
        with patch.object(host.router.journal,'finish',side_effect=OSError('owned settle failure')):
            result,one,_=await self.turn('两分钟提醒我去喝水',raw,request_id='owned-inline-unknown')
        self.assertEqual(result['capability']['status'],'unknown');self.assertNotIn('receiptLead',result['capability'])
        self.assertIn('未确认',result['text']);self.assertEqual(len(reminders.all_items()),1)
        again,two,_=await self.turn('两分钟提醒我去喝水','not used',request_id='owned-inline-unknown')
        self.assertEqual(again['capability']['status'],'unknown');one.post.assert_awaited_once();two.post.assert_not_awaited()

    async def test_truncated_main_completion_never_uses_template_or_executes(self):
        from core import reminders
        self.host();self.no_narrator()
        result,client,_=await self.turn('两分钟提醒我去喝水',lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}),finish='length')
        self.assertEqual(result['reply_protocol']['code'],'completion_length');self.assertEqual(reminders.all_items(),[])
        self.assertNotIn('receiptLead',result.get('capability',{}));client.post.assert_awaited_once()

    async def test_expired_or_changed_source_drops_style_without_regranting_permission(self):
        from core import chatlog
        host=self.host();self.no_narrator()
        result,client,_=await self.turn('先核对五分钟后的喝水提醒，确认再登记。',lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'五分钟后','text':'喝水'}}))
        card=result['capability'];self.assertEqual(card['status'],'pending')
        host.live=lambda *a:False
        cancelled=await host.decision(self.identity,card['proposalId'],'cancel')
        self.assertEqual(cancelled['capability']['status'],'cancelled');self.assertNotIn('receiptLead',cancelled['capability'])
        self.assertEqual(cancelled['capability']['detail'],'已取消，没有保存。');client.post.assert_awaited_once()
        chatlog.flush();self.evidence.append({'sourceChanged':cancelled})

    async def test_prepare_only_adds_public_protocol_metadata_and_preserves_other_inputs(self):
        from core import desktop_reply_protocol as protocol
        self.host();original=protocol.prepare;checks=[]
        def observed(request,snapshot,**kwargs):
            without=original(request,snapshot,**{**kwargs,'receipt_offer':None})
            actual=original(request,snapshot,**kwargs)
            for field in fields(actual):
                if field.name!='system':self.assertEqual(getattr(without,field.name),getattr(actual,field.name),field.name)
            checks.append(True)
            return actual
        with patch.object(protocol,'prepare',side_effect=observed):
            result,client,_=await self.turn('普通分享，没有新任务。',lambda p:model_wire(p,reply='原回复保持。',action=None,receipt=False))
        self.assertEqual(result['text'],'原回复保持。');self.assertEqual(checks,[True]);client.post.assert_awaited_once()

    async def test_missing_optional_metadata_uses_hard_fallback_without_borrowing_narrator(self):
        from core import reminders
        self.host();self.no_narrator()
        result,client,_=await self.turn('两分钟提醒我去喝水',envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result['capability']['status'],'completed');self.assertNotIn('receiptLead',result['capability'])
        self.assertNotIn('receipt_voice',reminders.all_items()[0]);client.post.assert_awaited_once()

    async def test_reconstructed_host_cannot_restore_old_ticket_or_template(self):
        from core import reminders
        host=self.host();self.no_narrator()
        result,client,_=await self.turn('先核对五分钟后的喝水提醒，确认再登记。',lambda p:model_wire(p,action={'tool':'reminder.create','args':{'when':'五分钟后','text':'喝水'}}))
        ticket=result['capability']['proposalId'];fresh=type(host)(host.root)
        lost=await fresh.decision(self.identity,ticket,'approve')
        self.assertFalse(lost['ok']);self.assertNotIn('receiptLead',lost);self.assertEqual(reminders.all_items(),[])
        client.post.assert_awaited_once();self.evidence.append({'freshHost':lost})

    async def test_dsh_proposal_only_changes_ack_not_execution_or_approval(self):
        self.host();self.no_narrator()
        result,client,_=await self.turn('看看QQ程序是否在运行。',lambda p:model_wire(p,action={'tool':'dsh.inspect','args':{'kind':'qq_process'}}))
        self.assertEqual(result['text'],'嗯，这项检查需要你在电脑上批准。')
        self.assertEqual(result['dsh_proposal'],{'kind':'qq_process'});self.assertNotIn('work_receipt',result)
        client.post.assert_awaited_once()


class BaselineChecks(ActualReceiptChecks):
    test_same_call_receipt_missing_before_r39=ActualReceiptChecks.test_empty_list_gets_same_call_style_and_exact_hard_receipt
    test_existing_ordinary_reply_unchanged=ActualReceiptChecks.test_ordinary_work_reply_and_multiline_code_are_not_rewritten


class ReceiptBindingChecks(unittest.TestCase):
    def setUp(self):
        from core import inline_receipt
        self.m=inline_receipt;self.now=1800000000.
        self.identity=SimpleNamespace(scope='desktop:local-user:persona:'+A,persona_id=A,card={'name':'合成鲸','voice':'合成声线'})
        self.args=(self.identity,'owned-request','a'*32,'合成当前原话')
        self.offer=self.m.capture(*self.args,now=self.now,deadline=self.now+30)
    def selected(self,style='brief'):
        return self.m.select(self.offer,{'key':self.offer.key,'style':style})
    def test_valid_styles_are_finite_fact_free_host_literals(self):
        for style,expected in self.m.LEADS.items():
            self.assertEqual(self.m.lead(self.selected(style),*self.args,now=self.now),expected)
    def test_raw_model_dict_or_copied_offer_is_not_a_host_selection(self):
        self.assertFalse(self.m.is_context({'offer':self.offer,'style':'brief'}))
        forged=self.m.Selection(self.offer,'brief');self.assertIsNone(self.m.lead(forged,*self.args,now=self.now))
        fake=self.m.Offer(self.offer.key,self.offer.binding,self.now,self.now+30)
        self.assertIsNone(self.m.select(fake,{'key':fake.key,'style':'brief'}))
    def test_wrong_nonce_free_template_and_extra_authority_fields_only_fall_back(self):
        for value in ({'key':'0'*32,'style':'brief'}, {'key':self.offer.key,'style':'已经成功'},
                {'key':self.offer.key,'style':'brief','confirmed':True}, {'template':'成功{{fact}}'},None):
            choice=self.m.select(self.offer,value);self.assertTrue(self.m.is_context(choice));self.assertIsNone(choice.style)
            self.assertIsNone(self.m.lead(choice,*self.args,now=self.now))
    def test_cross_request_message_source_and_card_changes_invalidate(self):
        choice=self.selected()
        for args in ((self.identity,'other','a'*32,self.args[3]),(self.identity,self.args[1],'b'*32,self.args[3]),
                     (self.identity,self.args[1],self.args[2],'另一段原话')):
            self.assertIsNone(self.m.lead(choice,*args,now=self.now))
        other=SimpleNamespace(**{**vars(self.identity),'card':{'name':'已改声线'}})
        self.assertIsNone(self.m.lead(choice,other,*self.args[1:],now=self.now))
        other=SimpleNamespace(scope='desktop:local-user:persona:'+B,persona_id=B,card=self.identity.card)
        self.assertIsNone(self.m.lead(choice,other,*self.args[1:],now=self.now))
    def test_expiry_clock_rollback_nan_and_restart_without_context_fall_back(self):
        for now in (self.now-1,self.now+30,float('nan')):
            self.assertIsNone(self.m.lead(self.selected(),*self.args,now=now))
        self.assertIsNone(self.m.lead(None,*self.args,now=self.now))
    def test_invalid_identity_or_source_cannot_create_offer(self):
        self.assertIsNone(self.m.capture(self.identity,'bad id','a'*32,'原话',now=self.now,deadline=self.now+1))
        self.assertIsNone(self.m.capture(self.identity,'ok','legacy-unknown','原话',now=self.now,deadline=self.now+1))
        qq=SimpleNamespace(scope='private:12345',persona_id=A,card=self.identity.card)
        self.assertIsNone(self.m.capture(qq,'ok','a'*32,'原话',now=self.now,deadline=self.now+1))


class ProtocolChecks(ReceiptBindingChecks):
    def setUp(self):
        super().setUp();from core import desktop_reply_protocol
        self.protocol=desktop_reply_protocol
    def test_old_five_field_wire_still_accepts_without_template(self):
        raw=envelope('完整\n    缩进\n\n正文。')
        out=self.protocol.decode(raw,allow_action=True,receipt_offer=self.offer)
        self.assertEqual(out.reply,'完整\n    缩进\n\n正文。');self.assertIsNone(out.receipt.style)
    def test_new_wire_needs_current_offer_and_never_copies_metadata_into_reply(self):
        value=json.loads(envelope('原正文。',action={'tool':'reminder.list','args':{}}))
        value['receipt']={'key':self.offer.key,'style':'brief'};raw=json.dumps(value)
        out=self.protocol.decode(raw,allow_action=True,receipt_offer=self.offer)
        self.assertEqual(out.reply,'原正文。');self.assertEqual(out.receipt.style,'brief');self.assertNotIn(self.offer.key,out.memory_wire)
        with self.assertRaises(self.protocol.ProtocolError):self.protocol.decode(raw,allow_action=True)
    def test_optional_style_cannot_enable_unavailable_action_or_mixed_memory(self):
        value=json.loads(envelope(action={'tool':'reminder.list','args':{}}));value['receipt']={'key':self.offer.key,'style':'brief'}
        with self.assertRaises(self.protocol.ProtocolError) as error:self.protocol.decode(json.dumps(value),receipt_offer=self.offer)
        self.assertEqual(error.exception.diagnostic['code'],'action_unavailable')
        value['memory']={'intent':'remember'}
        with self.assertRaises(self.protocol.ProtocolError):self.protocol.decode(json.dumps(value),allow_action=True,receipt_offer=self.offer)
    def test_invalid_receipt_does_not_erase_valid_reply_or_bypass_old_shape_guards(self):
        value=json.loads(envelope('保留原回复。',action={'tool':'reminder.list','args':{}}));value['receipt']={'key':self.offer.key,'style':'已执行'}
        out=self.protocol.decode(json.dumps(value),allow_action=True,receipt_offer=self.offer)
        self.assertEqual(out.reply,'保留原回复。');self.assertIsNone(out.receipt.style)
        value['confirmed']=True
        with self.assertRaises(self.protocol.ProtocolError):self.protocol.decode(json.dumps(value),allow_action=True,receipt_offer=self.offer)
