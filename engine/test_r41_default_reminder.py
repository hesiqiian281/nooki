"""R40 gate replay and default-reminder regression, owned fixtures only."""
import json
import os
import asyncio
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch, AsyncMock, MagicMock
from test_r28_runtime import RuntimeChecks
from test_r40_reminder_voice import ActualVoiceChecks, VoiceChecks, AdjacentChecks, QQMarkerChecks
from test_r35_shared_settings import SettingsChecks

CREATED='{{task}}这件事记在这里了。{{when}}，在{{target}}喊你一声。{{status}}；{{limit}}'
DUE='在{{target}}叫你：{{task}}。{{when}}；{{status}}。{{limit}}'
RAW=json.dumps({'registered':CREATED,'due':DUE},ensure_ascii=False)

class GateAudit(RuntimeChecks):
    def setUp(self):
        super().setUp();self.voice_calls=0
        async def provider(identity,request):self.voice_calls+=1;return RAW
        self.host.narrator.provider=provider
        self.facts={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面','task':'合成事项','limit':'合成限制'}
    def tearDown(self):
        from core.r27_daily_host import principal
        value={'test':self._testMethodName,'voiceProviderCalls':self.voice_calls,
            'generationLedger':self.host.generator.status(principal(self.a)),
            'meaning':'synthetic replay only; does not identify the live user failure'}
        (Path(os.environ['BOT_DATA_DIR']).parent/(self._testMethodName+'.json')).write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')
        super().tearDown()
    async def test_confirmed_then_role_switch_and_back_can_silently_skip_before_ledger(self):
        result=self.host.narrator.configure(self.a,True);self.assertTrue(result['receiptNarration'])
        self.host.update_view(self.b,2,True,False);self.host.update_view(self.a,3,True,False)
        self.assertIsNone(await self.host.narrator.narrate(self.a,'owned-switch',self.facts))
        self.assertEqual(self.voice_calls,0)
    async def test_confirmed_one_hour_expiry_can_silently_skip_before_ledger(self):
        self.host.narrator.configure(self.a,True);self.now+=3601
        self.assertIsNone(await self.host.narrator.narrate(self.a,'owned-expiry',self.facts))
        self.assertEqual(self.voice_calls,0)
    async def test_confirmed_model_configuration_change_can_skip_before_ledger(self):
        self.host.narrator.configure(self.a,True);self.configured=False
        self.assertIsNone(await self.host.narrator.narrate(self.a,'owned-model',self.facts))
        self.assertEqual(self.voice_calls,0)
    async def test_current_source_success_control_reaches_injected_provider(self):
        self.host.narrator.configure(self.a,True)
        self.assertIsNotNone(await self.host.narrator.narrate(self.a,'owned-control',self.facts))
        self.assertEqual(self.voice_calls,1)
    async def test_product_default_requires_no_separate_receipt_permit(self):
        value=await self.host.narrator.narrate(self.a,'owned-product-default',self.facts)
        self.assertIsNotNone(value,'normal reminder result must reach the existing model without a separate spending permit')
        self.assertEqual(self.voice_calls,1)


class DefaultVoiceChecks(RuntimeChecks):
    def setUp(self):
        super().setUp();self.calls=[]
        self.data={'status':'已登记','when':'2026-11-14 17:30','target':'本机桌面','task':'合成事项','limit':'合成限制'}
        async def provider(_identity,request):
            request.guard();self.calls.append(request);return RAW
        self.host.narrator.provider=provider

    async def test_default_more_than_two_events_without_consent_or_proactive_ledger(self):
        n=self.host.narrator;ledger=self.host.generator.path
        ledger.write_bytes(b'{"old-failure-evidence":"preserve-verbatim"}')
        before=ledger.read_bytes();self.host.generator._running['unrelated-proactive']=object()
        for index in range(4):self.assertIsNotNone(await n.narrate(self.a,str(index),self.data))
        self.assertEqual(len(self.calls),4);self.assertEqual(ledger.read_bytes(),before)
        self.assertFalse(n.consents);self.assertFalse(n.configure(self.a,True)['ok'])

    async def test_duplicate_event_no_retry_but_later_new_event_allowed(self):
        n=self.host.narrator
        async def bad(*_):self.calls.append('failed');raise OSError('PRIVATE RAW MUST NOT APPEAR')
        n.provider=bad
        self.assertIsNone(await n.narrate(self.a,'failed',self.data))
        self.assertIsNone(await n.narrate(self.a,'failed',self.data))
        self.assertIsNone(await n.narrate(self.a,'next',self.data))
        self.assertEqual(self.calls,['failed','failed']);self.assertNotIn('PRIVATE',json.dumps(list(n.diagnostics)))
        self.assertEqual(n.status(self.a)['providerStarted'],2)

    async def test_timeout_ignores_late_output_without_cancel_business_parent(self):
        from core import receipt_narration as v
        release=asyncio.Event()
        async def slow(*_):
            try:await release.wait()
            except asyncio.CancelledError:await release.wait()
            return RAW
        n=self.host.narrator;n.provider=slow;started=time.monotonic()
        with patch.object(v,'WAIT_SECONDS',.025):self.assertIsNone(await n.narrate(self.a,'slow',self.data))
        self.assertLess(time.monotonic()-started,.5);self.assertFalse(asyncio.current_task().cancelling())
        self.assertEqual(n.status(self.a)['lastReason'],'timeout');release.set();await asyncio.sleep(.01)
        self.assertFalse(n.running);self.assertEqual(n.status(self.a)['completed'],0)

    async def test_switch_invalidates_inflight_but_returning_role_accepts_fresh_event(self):
        n=self.host.narrator
        async def switch(*_):
            self.host.update_view(self.b,2,True,False);return RAW
        original=n.provider;n.provider=switch
        self.assertIsNone(await n.narrate(self.a,'old-view',self.data))
        self.host.update_view(self.a,3,True,False);n.provider=original
        self.assertIsNotNone(await n.narrate(self.a,'new-view',self.data))

    async def test_changes_shutdown_and_missing_provider_have_finite_diagnostic(self):
        n=self.host.narrator
        async def changed(*_):self.host.model_snapshot=lambda:'changed';return RAW
        n.provider=changed;self.assertIsNone(await n.narrate(self.a,'changed',self.data))
        self.assertEqual(n.status(self.a)['lastReason'],'configuration_changed')
        n.provider=None;self.assertIsNone(await n.narrate(self.a,'missing',self.data))
        self.assertEqual(n.status(self.a)['lastReason'],'provider_unavailable')
        await n.close();self.assertIsNone(await n.narrate(self.a,'closed',self.data))
        self.assertEqual(n.status(self.a)['lastReason'],'shutdown')

    test_original_proactive_auth_kept=RuntimeChecks.test_normal_auth_cannot_enable_private_generation_or_legacy_switch


class DefaultActualChecks(ActualVoiceChecks):
    def daily(self,host,**kwargs):
        from core import config
        # http_turn pins these exact synthetic settings; keep them fixed after
        # its context exits so this is a restart test, not a model-change test.
        self.stack.enter_context(patch.multiple(config,PROVIDER='deepseek',MODEL='owned-model',BASE_URL='https://owned.invalid'))
        return super().daily(host,**kwargs)
    test_unknown_never_reexecuted=ActualVoiceChecks.test_unknown_journal_result_is_not_narrated_as_success_or_reexecuted
    test_manual_confirm_exact_history=ActualVoiceChecks.test_manual_confirm_uses_same_final_body_in_original_history_once
    test_due_history_ack_restart=ActualVoiceChecks.test_due_freezes_body_for_poll_history_ack_restart_without_provider
    test_cancel_during_generation=ActualVoiceChecks.test_cancel_during_narration_does_not_publish_old_promise_or_due
    test_cleared_source_not_resurrected=ActualVoiceChecks.test_manual_confirmation_source_cleared_during_voice_does_not_resurrect_history
    test_edit_keeps_original_due=ActualVoiceChecks.test_edit_discards_cached_voice_but_keeps_due

    async def test_actual_default_create_persists_cache_flush_reload_without_new_model(self):
        from core import reminders,receipt_narration as v,chatlog
        host=self.host();daily=self.daily(host,enabled=False)
        result,client,_=await self.create();client.post.assert_awaited_once()
        self.assertEqual(len(self.calls),1);row=reminders.get(result['capability']['reminderSource'])
        self.assertEqual(row['receipt_voice']['schema'],3);self.assertIn('receipt_voice_attempt',row)
        chatlog.flush();chatlog.reload();reminders.reload()
        self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['content'],result['text'])
        old_provider=daily.narrator.provider;daily.narrator=v.Narrator(daily,provider=old_provider)
        again=await v.registered(self.identity,reminders.get(row['id']),row['at'].replace('T',' '),'fallback')
        self.assertEqual(again,result['text']);self.assertEqual(len(self.calls),1)
        duplicate,second,_=await self.create();second.post.assert_not_awaited();self.assertEqual(duplicate['text'],result['text'])
        self.assertEqual(len(reminders.all_items()),1)

    async def test_failed_narration_attempt_survives_reload_without_retry(self):
        from core import reminders,receipt_narration as v
        host=self.host()
        async def bad(*_):raise OSError('owned transport failure')
        daily=self.daily(host,provider=bad);result,_,_=await self.create()
        row=reminders.get(result['capability']['reminderSource']);self.assertNotIn('receipt_voice',row)
        reminders.reload();daily.narrator=v.Narrator(daily,provider=daily.narrator.provider)
        from core import config
        self.stack.enter_context(patch.object(config,'MODEL','changed-after-failure'))
        self.assertEqual(await v.registered(self.identity,reminders.get(row['id']),reminders.describe_when(row),'original'),'original')
        self.assertEqual(len(self.calls),1)

    async def test_global_disabled_does_not_generate_or_create(self):
        from core import reminders
        host=self.host();self.daily(host)
        with patch.object(reminders,'enabled',return_value=False):result,client,_=await self.create()
        self.assertEqual(result['capability']['status'],'failed');self.assertEqual(self.calls,[])
        self.assertEqual(reminders.all_items(),[]);client.post.assert_awaited_once()

    async def test_qq_unbound_own_role_command_due_and_history_no_group_generation(self):
        from core import reminders,receipt_narration as v,personas,chatlog,send,persona_memory_link
        from plugins import reminder_cmd as plugin
        from nonebot.exception import FinishedException
        from datetime import datetime,timedelta
        host=self.host();daily=self.daily(host);scope='private:12345678'
        personas.bind(scope,self.identity.persona_id,drop_history=False)
        self.assertIsNone(persona_memory_link.for_qq(scope))
        async def sent(text):return send.SendResult(1,1,text)
        ctx=SimpleNamespace(text='提醒 明天17:20 合成纸船',key=scope,is_group=False,user_id='12345678',group_id='',message_id=4100,send=AsyncMock(side_effect=sent),state={})
        with self.assertRaises(FinishedException):await plugin.handle(ctx)
        self.assertEqual(ctx.send.await_count,1);self.assertEqual(len(self.calls),1)
        self.assertEqual(reminders.all_items()[0]['receipt_voice']['schema'],3)
        chatlog.flush();chatlog.reload();self.assertEqual(chatlog.recent(scope,for_model=False)[-1]['content'],ctx.send.call_args.args[0])
        now=datetime.now().replace(second=0,microsecond=0)
        item=reminders.add(scope,'合成到点事项',{'kind':'once','at':(now-timedelta(minutes=1)).strftime('%Y-%m-%dT%H:%M')})
        await v.qq_registered(scope,item,'原事实回退');self.assertEqual(len(self.calls),2)
        bot=SimpleNamespace(send_private_msg=AsyncMock(return_value={'message_id':4200}),send_group_msg=AsyncMock())
        with patch.object(plugin,'get_bots',return_value={'owned':bot}):
            await plugin._check_due_unlocked();reminders.reload();await plugin._check_due_unlocked()
        bot.send_private_msg.assert_awaited_once();bot.send_group_msg.assert_not_awaited()
        self.assertIn('叫你',str(bot.send_private_msg.call_args.kwargs['message']))
        self.assertEqual(await v.qq_registered('group:12345678',item,'group original'),'group original')
        self.assertEqual(len(self.calls),2);await daily.narrator.close()

class DefaultProviderChecks(SettingsChecks):
    async def wire(self,*,status=200,usage=True,budget=False):
        import httpx
        from core import llm,config,media_usage,prompt,personas,receipt_narration as v,r28_runtime as rt
        client=MagicMock();client.__aenter__=AsyncMock(return_value=client);client.__aexit__=AsyncMock(return_value=False)
        body={'model':'provider-alias','choices':[{'finish_reason':'stop','message':{'content':RAW}}]}
        if usage:body['usage']={'prompt_tokens':20,'completion_tokens':20,'total_tokens':40}
        client.post=AsyncMock(return_value=httpx.Response(status,json=body,request=httpx.Request('POST','https://owned.invalid/chat/completions')))
        events=[];req=v.ReceiptRequest('owned',2048,time.time()+6,{'status':'已登记'},lambda:None,events.append)
        settings=dict(PROVIDER='custom',MODEL='current-synthetic-model',BASE_URL='https://owned.invalid',API_KEY='OWNED-FAKE-NOT-READ',MAX_TOKENS=2048,TEMPERATURE=.73,SAMPLING_EXTRAS=True,TOP_P=.81,FREQUENCY_PENALTY=.1,PRESENCE_PENALTY=.2)
        with patch.multiple(config,**settings),patch.object(llm.httpx,'AsyncClient',return_value=client),patch.object(llm,'_SEMAPHORE',None),patch.object(llm.usage,'over_budget',return_value=budget),patch.object(llm.usage,'record'),patch.object(media_usage,'note_llm_usage'),patch.object(prompt,'system_prompt',return_value='synthetic original persona') as system,patch.object(personas,'render',return_value='synthetic card'):
            try:answer=await rt.receipt_provider(self.identity,req)
            except (llm.LLMError,v.VoiceUnavailable) as error:answer=type(error).__name__
        return answer,client,events,system

    async def test_current_model_parameters_and_persona_reach_actual_http_without_forced_thinking(self):
        answer,client,events,system=await self.wire();self.assertEqual(answer,RAW);client.post.assert_awaited_once()
        payload=client.post.call_args.kwargs['json'];self.assertEqual(payload['model'],'current-synthetic-model')
        self.assertEqual(payload['max_tokens'],2048);self.assertEqual(payload['temperature'],.73)
        self.assertEqual(payload['top_p'],.81);self.assertEqual(payload['frequency_penalty'],.1)
        self.assertEqual(payload['response_format'],{'type':'json_object'})
        self.assertNotIn('thinking',payload);self.assertNotIn('reasoning_effort',payload);self.assertNotIn('tools',payload)
        self.assertEqual(len(payload['messages']),2);self.assertEqual(events,['http_started'])
        self.assertEqual(system.call_args.kwargs['persona_snapshot'],self.identity.card)

    async def test_http_failure_exactly_once_and_global_budget_zero_http(self):
        answer,client,events,_=await self.wire(status=500);self.assertEqual(answer,'LLMError');client.post.assert_awaited_once()
        self.assertEqual(events,['http_started'])
        answer,client,events,_=await self.wire(budget=True);self.assertEqual(answer,'VoiceUnavailable');client.post.assert_not_awaited();self.assertEqual(events,[])

    async def test_unknown_usage_not_a_new_independent_money_gate(self):
        answer,client,events,_=await self.wire(usage=False)
        self.assertEqual(answer,RAW);client.post.assert_awaited_once();self.assertEqual(events,['http_started','usage_unknown'])


class DefaultRouteChecks(RuntimeChecks):
    async def test_retired_permission_route_still_authenticated_but_cannot_mint_permission(self):
        client=await self.client();body={'personaId':self.a.persona_id,'enabled':True,'limits':{'maxCalls':1,'budgetMicros':2110000,'hours':1}}
        self.assertEqual((await client.post('/app/api/r28/receipt/config',json=body)).status_code,403)
        result=await client.post('/app/api/r28/receipt/config',json=body,headers={'x-dsh-host-token':'synthetic-host-secret'})
        self.assertEqual(result.status_code,410);self.assertFalse(self.host.narrator.consents);self.assertEqual(self.posts,0)

    def test_status_only_finite_counts_no_private_or_permission_claim(self):
        n=self.host.narrator;n.note('secret task identifier','entered',persona=self.a.persona_id)
        n.note('secret task identifier','provider_started',persona=self.a.persona_id)
        state=self.host.status(self.a)['reminderNarration']
        self.assertEqual(state,{'mode':'automatic','processOnly':True,'entered':1,'providerStarted':1,'httpStarted':0,'completed':0,'lastReason':'provider_started'})
        self.assertNotIn('secret',json.dumps(state));self.assertEqual(n.status(self.b)['entered'],0)


class DefaultAdjacentChecks(AdjacentChecks):
    test_original_unknown_qq_not_retried=AdjacentChecks.test_original_unknown_qq_not_retried
    test_original_manager_preserves_old_tasks=AdjacentChecks.test_original_manager_preserves_old_tasks
    test_original_shared_due_history_ack=AdjacentChecks.test_original_shared_due_history_ack
    test_original_history_failure_stays_unpresented=AdjacentChecks.test_original_history_failure_stays_unpresented
    test_original_edit_and_cancel_revision=AdjacentChecks.test_original_edit_and_cancel_revision
    test_original_binding_group_and_role_boundaries=AdjacentChecks.test_original_binding_group_and_role_boundaries
    test_original_qq_missing_receipt_not_retried=AdjacentChecks.test_original_qq_missing_receipt_not_retried


class DefaultQQMarkerChecks(QQMarkerChecks):
    test_actual_marker=QQMarkerChecks.test_actual_chat_marker_preserves_primary_body_then_adds_real_result_and_history


class DefaultTemplateChecks(VoiceChecks):
    test_slots_cannot_invent_status_or_time=VoiceChecks.test_fluent_phrasing_and_exact_slots_do_not_allow_other_facts
    test_legacy_schema2_source_date_and_edit=VoiceChecks.test_due_cache_checks_card_full_edit_revision_and_keeps_source_date_note
