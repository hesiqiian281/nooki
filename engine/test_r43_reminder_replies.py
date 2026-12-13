"""Owned reminder reply protocol, never a private response or real API."""
import json
import os
import unittest
from pathlib import Path
from unittest.mock import AsyncMock
from test_r41_default_reminder import DefaultVoiceChecks,DefaultActualChecks,DefaultAdjacentChecks,DefaultProviderChecks
from test_r35_shared_settings import SettingsChecks
from test_r41_receipt_diagnostics import AdapterChecks,CREATED,DUE,VALID,raw

class BaselineParts(DefaultVoiceChecks):
    async def test_one_invalid_due_must_not_discard_valid_created(self):
        async def provider(*_):return raw({'registered':CREATED,'due':'长'*281})
        self.host.narrator.provider=provider
        value=await self.host.narrator.narrate(self.a,'owned-partial',self.data)
        self.assertIsNotNone(value);self.assertEqual(value['registered'],CREATED);self.assertIsNone(value['due'])

class BaselineShort(unittest.TestCase):
    def test_short_expression_keeps_all_host_facts(self):
        from core import receipt_narration as v
        values=v.voice_templates(raw({'registered':'好呀。','due':'到点啦。'}))
        facts={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面','task':'合成事项','limit':'合成限制'}
        body=v.render(values['registered'],facts)
        self.assertTrue(body.startswith('好呀。'))
        for fact in facts.values():self.assertIn(fact,body)

class BaselinePrompt(AdapterChecks):
    async def test_receipt_system_has_explicit_json_contract_without_prose_conflict(self):
        _,post=await self.capture()
        messages=post.call_args.args[1]
        self.assertNotIn('只输出对方能读的正文',messages[0]['content'])
        self.assertIn('registered',messages[0]['content']);self.assertIn('JSON',messages[0]['content'])
        self.assertIn('稳定身份A',messages[0]['content'])

class PartChecks(BaselineShort):
    test_short_expression_keeps_all_host_facts=BaselineShort.test_short_expression_keeps_all_host_facts
    def test_partial_slots_long_literal_facts_and_bad_json_fail_closed(self):
        from core import receipt_narration as v
        for bad in ('{{when}}你好。','长'*281,'明天提醒你。','本机桌面。','已经完成了。','[表情: happy]','\u202e嗨'):
            with self.subTest(bad=bad),self.assertRaises(ValueError):v.voice_templates(raw({'registered':bad,'due':DUE}))
        for bad in ('```json\n'+raw(VALID)+'\n```','{"registered":"x","registered":"y","due":null}',raw({**VALID,'tool':'extra'})):
            with self.assertRaises(ValueError):v.voice_templates(bad)
    def test_both_partial_directions_and_missing_one_key(self):
        from core import receipt_narration as v
        for value,good,bad in [({'registered':CREATED,'due':'长'*281},'registered','due'),({'registered':'长'*281,'due':DUE},'due','registered'),({'registered':CREATED},'registered','due')]:
            errors=[];result=v.voice_parts(raw(value),observe=errors.append)
            self.assertEqual(result[good],value[good]);self.assertIsNone(result[bad]);self.assertTrue(errors)
    def test_unknown_never_prepares_due_or_promises_success(self):
        from core import receipt_narration as v
        errors=[];result=v.voice_parts(raw({'registered':'结果还没核实。','due':DUE}),outcome='未知',observe=errors.append)
        self.assertIsNotNone(result['registered']);self.assertIsNone(result['due']);self.assertIn('reply_unconfirmed_due',errors)
        for bad in ('我会记好。','放心搞定。'):
            with self.assertRaises(ValueError):v.voice_templates(raw({'registered':bad,'due':None}),outcome='未知')

class RuntimeParts(BaselineParts):
    test_one_invalid_due_must_not_discard_valid_created=BaselineParts.test_one_invalid_due_must_not_discard_valid_created
    test_timeout=DefaultVoiceChecks.test_timeout_ignores_late_output_without_cancel_business_parent
    test_switch_back_new_event=DefaultVoiceChecks.test_switch_invalidates_inflight_but_returning_role_accepts_fresh_event
    test_old_event_not_retried=DefaultVoiceChecks.test_duplicate_event_no_retry_but_later_new_event_allowed

class PromptChecks(BaselinePrompt):
    test_special_contract=BaselinePrompt.test_receipt_system_has_explicit_json_contract_without_prose_conflict
    async def test_qq_preserves_persona_without_action_markers_or_new_parameters(self):
        _,post=await self.capture(desktop=False);messages=post.call_args.args[1];kw=post.call_args.kwargs
        self.assertNotIn('写一段 [表情:',messages[0]['content']);self.assertIn('稳定身份A',messages[0]['content'])
        self.assertEqual(kw['max_tokens'],1200);self.assertEqual(kw['retry_limit'],0)
        self.assertNotIn('thinking',kw);self.assertNotIn('tools',kw)
        self.assertLess(messages[0]['content'].index('主路径：'),messages[0]['content'].index('兼容备选：'))
        (Path(os.environ['BOT_DATA_DIR']).parent/'synthetic-receipt-messages.json').write_text(json.dumps(messages,ensure_ascii=False,indent=2),encoding='utf-8')
        from core import receipt_narration as v
        data={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面','task':'合成纸船','limit':v.LIMIT}
        full=v.voice_templates(raw(VALID));short=v.voice_templates(raw({'registered':'好呀。','due':'到点啦。'}))
        examples={'syntheticTemplatesNotModelOutput':True,'facts':data,'fullSlotVisible':v.render(full['registered'],data),'shortCompatibilityVisible':v.render(short['registered'],data),'limitation':'short compatibility may still sound mechanical; not naturalness acceptance'}
        (Path(os.environ['BOT_DATA_DIR']).parent/'visible-examples.json').write_text(json.dumps(examples,ensure_ascii=False,indent=2),encoding='utf-8')

class ActualParts(DefaultActualChecks):
    test_cancel=DefaultActualChecks.test_cancel_during_generation
    test_edit=DefaultActualChecks.test_edit_keeps_original_due
    test_source_clear=DefaultActualChecks.test_cleared_source_not_resurrected
    test_unknown_no_recreate=DefaultActualChecks.test_unknown_never_reexecuted
    test_manual_history=DefaultActualChecks.test_manual_confirm_exact_history
    test_due_ack_restart=DefaultActualChecks.test_due_history_ack_restart
    async def test_creation_survives_bad_due_and_falls_back_only_at_due(self):
        from core import reminders
        host=self.host()
        async def provider(*_):return raw({'registered':'好呀。','due':'长'*281})
        self.daily(host,provider=provider);result,client,_=await self.create()
        self.assertTrue(result['text'].startswith('好呀。'));client.post.assert_awaited_once()
        row=reminders.get(result['capability']['reminderSource']);self.assertEqual(row['receipt_voice']['schema'],4)
        self.assertIsNone(row['receipt_voice']['templates']['due']);now=host.clock();host.clock=lambda:now+180
        self.assertEqual(host.poll_reminders(self.identity)[0]['payload']['text'],'提醒：去喝水');self.assertEqual(len(self.calls),1)
    async def test_due_survives_bad_creation_flush_reload_no_extra_provider(self):
        from core import reminders,receipt_narration as v
        host=self.host()
        async def provider(*_):return raw({'registered':'长'*281,'due':'到点啦。'})
        daily=self.daily(host,provider=provider);result,_,_=await self.create();source=result['capability']['reminderSource']
        self.assertEqual(result['capability']['status'],'completed');self.assertFalse(result['text'].startswith('到点啦'))
        reminders.reload();row=reminders.get(source);self.assertIsNone(row['receipt_voice']['templates']['registered'])
        self.assertEqual(await v.registered(self.identity,row,row['at'].replace('T',' '),'original fallback'),'original fallback')
        now=host.clock();host.clock=lambda:now+180;item=host.poll_reminders(self.identity)[0]
        self.assertTrue(item['payload']['text'].startswith('到点啦。'));self.assertEqual(len(self.calls),1)
        self.assertEqual(host.ack_reminder(self.identity,item['event_id'])['status'],'presented');await daily.narrator.close()
    async def test_qq_short_creation_uses_original_send_and_history_once(self):
        from types import SimpleNamespace
        from core import reminders,personas,send,chatlog
        from plugins import reminder_cmd
        from nonebot.exception import FinishedException
        host=self.host()
        async def provider(*_):return raw({'registered':'好呀。','due':'到点啦。'})
        self.daily(host,provider=provider);scope='private:12345678';personas.bind(scope,self.identity.persona_id,drop_history=False)
        async def sent(text):return send.SendResult(1,1,text)
        ctx=SimpleNamespace(text='提醒 明天17:20 合成纸船',key=scope,is_group=False,user_id='12345678',group_id='',message_id=4300,send=AsyncMock(side_effect=sent),state={})
        with self.assertRaises(FinishedException):await reminder_cmd.handle(ctx)
        ctx.send.assert_awaited_once();self.assertEqual(len(self.calls),1);body=ctx.send.call_args.args[0]
        for fact in ('好呀。','已登记','当前QQ私聊','合成纸船'):self.assertIn(fact,body)
        self.assertEqual(reminders.all_items()[0]['receipt_voice']['schema'],4)
        chatlog.flush();chatlog.reload();self.assertEqual(chatlog.recent(scope,for_model=False)[-1]['content'],body)

class Adjacent(DefaultAdjacentChecks):
    test_original_unknown_qq_not_retried=DefaultAdjacentChecks.test_original_unknown_qq_not_retried
    test_original_manager_preserves_old_tasks=DefaultAdjacentChecks.test_original_manager_preserves_old_tasks
    test_original_shared_due_history_ack=DefaultAdjacentChecks.test_original_shared_due_history_ack
    test_original_history_failure_stays_unpresented=DefaultAdjacentChecks.test_original_history_failure_stays_unpresented
    test_original_edit_and_cancel_revision=DefaultAdjacentChecks.test_original_edit_and_cancel_revision
    test_original_binding_group_and_role_boundaries=DefaultAdjacentChecks.test_original_binding_group_and_role_boundaries
    test_original_qq_missing_receipt_not_retried=DefaultAdjacentChecks.test_original_qq_missing_receipt_not_retried

class AdditionalActual(ActualParts):
    test_failure_reload_no_retry=DefaultActualChecks.test_failed_narration_attempt_survives_reload_without_retry
    async def test_edit_during_generation_cannot_publish_old_facts_or_due(self):
        from core import reminders,r26_capability_host
        host=self.host()
        async def provider(*_):
            row=reminders.all_items()[0]
            reminders.edit_local(r26_capability_host.principal(self.identity),row['id'],text='新合成事项')
            return raw({'registered':'好呀。','due':'到点啦。'})
        self.daily(host,provider=provider);result,_,_=await self.create()
        self.assertIn('随后已修改',result['text']);row=reminders.all_items()[0]
        self.assertNotIn('receipt_voice',row);self.assertEqual(row['text'],'新合成事项')
        now=host.clock();host.clock=lambda:now+180
        self.assertEqual(host.poll_reminders(self.identity)[0]['payload']['text'],'提醒：新合成事项');self.assertEqual(len(self.calls),1)

class TransportChecks(SettingsChecks):
    wire=DefaultProviderChecks.wire
    test_http_failure_and_global_budget=DefaultProviderChecks.test_http_failure_exactly_once_and_global_budget_zero_http
    async def test_actual_transport_keeps_current_settings_and_special_system(self):
        from test_r41_default_reminder import RAW
        answer,client,events,_=await self.wire();self.assertEqual(answer,RAW);client.post.assert_awaited_once()
        p=client.post.call_args.kwargs['json'];self.assertEqual(p['model'],'current-synthetic-model')
        self.assertEqual(p['max_tokens'],2048);self.assertEqual(p['temperature'],.73);self.assertEqual(p['top_p'],.81)
        self.assertNotIn('thinking',p);self.assertNotIn('tools',p)
        self.assertNotIn('只输出对方能读的正文',p['messages'][0]['content']);self.assertIn('JSON',p['messages'][0]['content'])
        self.assertEqual(events,['http_started'])
