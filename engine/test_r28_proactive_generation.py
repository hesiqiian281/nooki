"""Synthetic-only generation/authority/restart tests; no app or model import."""
import asyncio
from dataclasses import replace
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from core.desktop_daily_delivery import Principal
from core.desktop_proactive_outbox import ProactiveOutbox
from core.r28_proactive_generation import ControlledGenerator, GenerationResult, HostState


class R28ProactiveTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.now = 1800000000.
        self.p = Principal('local-user', 'p_12345678', 'desktop:local-user:persona:p_12345678')
        self.other = Principal('local-user', 'p_87654321', 'desktop:local-user:persona:p_87654321')
        self.state = HostState(self.p.key(), self.p.persona, 'binding-1', 12, False, False)
        self.calls = []
        self.authority = True
        async def provider(principal, request):
            self.calls.append((principal, request))
            return GenerationResult('这是自有合成主动内容，不代表真人效果', 32, request.model_id)
        self.provider = provider
        self.out = ProactiveOutbox(self.root/'outbox.json', session_id='outbox-1')
        self.service = ControlledGenerator(self.out, self.root/'generation.json', snapshot=lambda p:self.state,
            provider=self.provider, clock=lambda:self.now, session_id='service-1')

    def enable(self):
        self.out.configure(self.p, enabled=True)
        return self.service.issue_permit(self.p, authority=lambda:self.authority,
            expires_at=self.now+86400, max_calls=2, max_output_tokens=1200,
            reserve_micros=2106752, budget_micros=4220000)

    async def test_default_disabled_no_provider_or_no_registered_permit_zero_calls(self):
        self.assertEqual((await self.service.generate(self.p, None))['status'], 'suppressed')
        self.out.configure(self.p, enabled=True)
        self.assertEqual((await self.service.generate(self.p, {'approved':True}))['status'], 'suppressed')
        empty = ControlledGenerator(self.out,self.root/'empty.json',snapshot=lambda p:self.state,clock=lambda:self.now)
        self.assertEqual((await empty.generate(self.p, None))['status'], 'provider_unavailable')
        self.assertFalse(self.calls)

    async def test_registered_host_permit_and_actual_metadata_result_queue_then_present(self):
        permit = self.enable()
        result = await self.service.generate(self.p, permit)
        self.assertEqual(result['status'], 'queued')
        self.assertEqual(len(self.calls), 1)
        rows = self.service.pending(self.p)
        self.assertEqual(rows[0]['event_id'], result['event_id'])
        self.assertEqual(self.service.acknowledge(self.p,result['event_id'])['status'],'presented')
        self.assertEqual(self.service.pending(self.p),[])
        status = self.service.status(self.p)
        self.assertEqual(status['calls_24h'],1)
        self.assertEqual(status['reserved_risk_micros_24h'],2106752)
        wire = (self.root/'generation.json').read_text(encoding='utf-8')
        self.assertNotIn('自有合成主动内容',wire)
        self.assertNotIn('authority',wire)
        self.assertNotIn(permit.nonce,wire)

    async def test_reserve_saved_before_provider_and_two_call_rolling_budget_survives_restart(self):
        permit=self.enable()
        async def observed(principal, request):
            data=json.loads((self.root/'generation.json').read_text(encoding='utf-8'))
            last=data['scopes'][self.p.key()]['attempts'][-1]
            self.assertEqual(last['status'],'reserved');self.assertEqual(last['risk_micros'],2106752)
            return await self.provider(principal,request)
        self.service.provider=observed
        first=await self.service.generate(self.p,permit);self.service.acknowledge(self.p,first['event_id'])
        self.now+=7201
        second=await self.service.generate(self.p,permit);self.service.acknowledge(self.p,second['event_id'])
        self.now+=7201
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'budget_or_calls')
        restarted=ControlledGenerator(ProactiveOutbox(self.root/'outbox.json',session_id='outbox-2'),
            self.root/'generation.json',snapshot=lambda p:self.state,provider=self.provider,clock=lambda:self.now,session_id='service-2')
        self.assertEqual((await restarted.generate(self.p,permit))['status'],'suppressed')
        new=restarted.issue_permit(self.p,authority=lambda:True,expires_at=self.now+3600)
        self.assertEqual((await restarted.generate(self.p,new))['status'],'budget_or_calls')
        self.assertEqual(len(self.calls),2)

    async def test_cooldown_does_not_reset_on_midnight_or_restart(self):
        permit=self.enable();first=await self.service.generate(self.p,permit)
        self.service.acknowledge(self.p,first['event_id']);self.now+=1
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'cooldown_or_changed')
        self.state=replace(self.state,local_hour=23)
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'suppressed')
        self.state=replace(self.state,local_hour=0);self.now+=3600
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'suppressed')
        self.assertEqual(self.service.status(self.p)['calls_24h'],1)

    async def test_budget_binds_before_second_slot_even_with_call_capacity(self):
        self.out.configure(self.p,enabled=True)
        permit=self.service.issue_permit(self.p,authority=lambda:True,expires_at=self.now+86400,
            max_calls=2,reserve_micros=2106752,budget_micros=2106752)
        first=await self.service.generate(self.p,permit);self.service.acknowledge(self.p,first['event_id'])
        self.now+=7201
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'budget_or_calls')
        self.assertEqual(len(self.calls),1)

    async def test_completed_pending_candidate_does_not_survive_new_runtime_without_permission(self):
        permit=self.enable();await self.service.generate(self.p,permit)
        restarted=ControlledGenerator(ProactiveOutbox(self.root/'outbox.json',session_id='fresh-outbox'),
            self.root/'generation.json',snapshot=lambda p:self.state,provider=self.provider,clock=lambda:self.now)
        self.assertEqual(restarted.pending(self.p),[])
        self.assertFalse(restarted.status(self.p)['runtime_permit'])
        self.assertEqual(restarted.status(self.p)['reserved_risk_micros_24h'],2106752)

    async def test_live_authority_revocation_in_preflight_starts_zero_providers(self):
        self.out.configure(self.p,enabled=True)
        calls=0
        def authority():
            nonlocal calls
            calls+=1
            return calls<3  # grant, first capture, then revoke before provider
        permit=self.service.issue_permit(self.p,authority=authority,expires_at=self.now+3600)
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'suppressed')
        self.assertFalse(self.calls)

    async def test_cross_channel_activity_idle_busy_and_duplicate_metadata(self):
        permit=self.enable()
        first=self.service.activity(self.p,channel='qq_private',source_id='qq-msg-1',busy_for=1200)
        self.assertEqual(first['status'],'activity_recorded')
        self.assertEqual(self.service.activity(self.p,channel='qq_private',source_id='qq-msg-1')['status'],'duplicate')
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'suppressed')
        self.now+=1801
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'queued')

    async def test_activity_or_binding_change_during_provider_discards_generated_content(self):
        for changed in ('qq_private','binding'):
            with self.subTest(changed=changed):
                # New self-owned scope/store per independent condition.
                self.setUp();permit=self.enable()
                async def provider(principal,request):
                    if changed=='binding':self.state=replace(self.state,binding_revision='binding-2')
                    else:self.service.activity(self.p,channel='qq_private',source_id='new-message')
                    return GenerationResult('不会呈现的过时合成内容',12,request.model_id)
                self.service.provider=provider
                self.assertEqual((await self.service.generate(self.p,permit))['status'],'discarded')
                self.assertEqual(self.service.pending(self.p),[])

    async def test_disable_quiet_permission_and_role_rechecked_before_presentation(self):
        for change in ('disable','quiet','permission','role'):
            with self.subTest(change=change):
                self.setUp();permit=self.enable();queued=await self.service.generate(self.p,permit)
                if change=='disable':self.out.configure(self.p,enabled=False)
                elif change=='quiet':self.state=replace(self.state,local_hour=23)
                elif change=='permission':self.authority=False
                else:self.state=replace(self.state,active_persona=self.other.persona)
                self.assertEqual(self.service.pending(self.p),[])
                self.assertEqual(self.service.acknowledge(self.p,queued['event_id'])['status'],'not_found')

    async def test_role_switch_revoke_does_not_reuse_old_permission_after_return(self):
        permit=self.enable()
        self.service.activity(self.p,channel='desktop',source_id='switch-1',reason='switch')
        self.now+=1801
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'suppressed')
        self.assertFalse(self.calls)

    async def test_observed_role_mismatch_cancels_candidate_even_after_switching_back(self):
        permit=self.enable();await self.service.generate(self.p,permit)
        self.state=replace(self.state,active_persona=self.other.persona)
        self.assertEqual(self.service.pending(self.p),[])
        self.state=replace(self.state,active_persona=self.p.persona)
        self.assertEqual(self.service.pending(self.p),[])
        self.assertFalse(self.service.status(self.p)['runtime_permit'])

    async def test_cancellation_retains_owner_until_inflight_result_settles(self):
        permit=self.enable();entered=asyncio.Event();release=asyncio.Event()
        async def slow(principal,request):entered.set();await release.wait();return GenerationResult('晚到',2,request.model_id)
        self.service.provider=slow
        running=asyncio.create_task(self.service.generate(self.p,permit));await entered.wait()
        self.assertEqual(self.service.cancel(self.p)['status'],'cancelling')
        waiting=asyncio.create_task(self.service.wait_idle());await asyncio.sleep(0)
        self.assertFalse(waiting.done());release.set()
        self.assertEqual((await running)['status'],'discarded')
        self.assertEqual(await waiting,{'inflight':0})
        self.assertEqual(self.service.pending(self.p),[])

    async def test_cancel_between_outbox_offer_and_ledger_commit_does_not_report_queued(self):
        permit=self.enable();original=self.out.offer
        def cancelled(*args,**kwargs):
            result=original(*args,**kwargs)
            self.service.cancel(self.p)
            return result
        with patch.object(self.out,'offer',side_effect=cancelled):
            self.assertEqual((await self.service.generate(self.p,permit))['status'],'discarded')
        self.assertEqual(self.service.pending(self.p),[])

    async def test_timeout_unknown_retains_full_reserve_and_stops_renewed_permit(self):
        self.out.configure(self.p,enabled=True)
        permit=self.service.issue_permit(self.p,authority=lambda:True,expires_at=self.now+.04)
        async def never(principal,request):await asyncio.Event().wait()
        self.service.provider=never
        self.assertEqual((await self.service.generate(self.p,permit))['status'],'unknown')
        status=self.service.status(self.p);self.assertTrue(status['faulted'])
        self.assertEqual(status['reserved_risk_micros_24h'],2106752)
        renewed=self.service.issue_permit(self.p,authority=lambda:True,expires_at=self.now+3600)
        self.assertEqual((await self.service.generate(self.p,renewed))['status'],'suppressed')

    async def test_provider_error_missing_usage_truncation_wrong_model_keep_unknown(self):
        results=[RuntimeError('do not expose private diagnostic'),
            'unmetered prose',GenerationResult('截断',10,'deepseek-flash','length'),
            GenerationResult('错型号',10,'other'),GenerationResult('超上限',1201,'deepseek-flash')]
        for bad in results:
            with self.subTest(kind=type(bad).__name__):
                self.setUp();permit=self.enable()
                async def broken(principal,request):
                    if isinstance(bad,Exception):raise bad
                    return bad
                self.service.provider=broken
                self.assertEqual((await self.service.generate(self.p,permit))['status'],'unknown')
                self.assertEqual(self.service.status(self.p)['reserved_risk_micros_24h'],2106752)
                self.assertNotIn('private diagnostic',(self.root/'generation.json').read_text())

    async def test_persistence_failure_before_provider_is_zero_calls(self):
        permit=self.enable()
        with patch('core.r28_proactive_generation.jsonstore.dump',side_effect=OSError('synthetic')):
            self.assertEqual((await self.service.generate(self.p,permit))['status'],'blocked')
        self.assertFalse(self.calls)

    async def test_restart_or_missing_primary_never_releases_reserved_uncertain_cost(self):
        permit=self.enable();entered=asyncio.Event();release=asyncio.Event()
        async def slow(principal,request):entered.set();await release.wait();return GenerationResult('旧会话晚到',6,request.model_id)
        self.service.provider=slow
        running=asyncio.create_task(self.service.generate(self.p,permit));await entered.wait()
        restarted=ControlledGenerator(self.out,self.root/'generation.json',snapshot=lambda p:self.state,
            provider=self.provider,clock=lambda:self.now,session_id='restart')
        status=restarted.status(self.p);self.assertTrue(status['faulted']);self.assertEqual(status['reserved_risk_micros_24h'],2106752)
        release.set();self.assertEqual((await running)['status'],'discarded')
        # A valid backup must not silently revive a state preceding reservation.
        path=self.root/'generation.json';backup=path.with_name(path.name+'.bak')
        self.assertTrue(backup.exists());path.unlink()
        again=ControlledGenerator(self.out,path,snapshot=lambda p:self.state,provider=self.provider,clock=lambda:self.now)
        self.assertTrue(again.status(self.p)['faulted'])

    async def test_wrong_role_and_invalid_activity_metadata_never_read_or_generate(self):
        permit=self.enable()
        self.assertEqual((await self.service.generate(self.other,permit))['status'],'blocked')
        for channel,source in [('qq_group','g-1'),('desktop','contains private words')]:
            with self.assertRaises(ValueError):self.service.activity(self.p,channel=channel,source_id=source)
        self.assertFalse(self.calls)

    async def test_dedicated_cancel_does_not_touch_independent_reminder_store(self):
        reminder=self.root/'reminders.json';reminder.write_text('{"unchanged":true}')
        before=reminder.read_bytes();self.enable();self.service.cancel(self.p)
        self.assertEqual(reminder.read_bytes(),before)
