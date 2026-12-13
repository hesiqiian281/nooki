"""Original root/D1/v2/service + exact frozen bytes + HTTPX MockTransport.

No config import, provider, real data, real HTTP or replacement original budget.
"""
import asyncio
import copy
import hashlib
import json
import unittest
from unittest.mock import patch

import httpx
from core import llm_frozen_send as frozen
from core import local_agent_acceptance as admission
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from test_local_agent_root_tasks import RootHarness


class FreezeTests(unittest.TestCase):
    def body(self):return dict(model='owned-text',messages=[{'role':'user','content':'鲸鱼娘🐳e\u0301\n"'}],
        temperature=.7,max_tokens=64,stream=False,top_p=.9,frequency_penalty=.1,presence_penalty=.2)

    def test_default_off_touches_no_body_or_constructor_port(self):
        self.assertIsNone(frozen.freeze_request(body=object()))
        self.assertIsNone(frozen.create_offline_frozen_sender(configuration=lambda:self.fail('source read')))
        for value in (1,0,None,'true'):
            with self.assertRaises(frozen.FrozenSendError):frozen.freeze_request(enabled=value)
            with self.assertRaises(frozen.FrozenSendError):frozen.create_offline_frozen_sender(enabled=value)

    def test_complete_float_sampling_unicode_body_frozen_at_call(self):
        body=self.body(); token=frozen.freeze_request(enabled=True,body=body)
        raw=json.dumps(body,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode()
        metadata=frozen.request_metadata(token)
        self.assertEqual(metadata,dict(serializer=frozen.SERIALIZER,bodyHash=hashlib.sha256(raw).hexdigest(),serializedBytes=len(raw)))
        body['messages'][0]['content']='changed'; body['temperature']=1
        self.assertEqual(frozen.request_metadata(token),metadata)
        self.assertNotIn('鲸鱼娘',repr(token)); self.assertNotIn('messages',str(metadata))

    def test_copied_or_json_metadata_is_not_an_owned_frozen_request(self):
        token=frozen.freeze_request(enabled=True,body=self.body())
        for other in (copy.copy(token),frozen.request_metadata(token),{},None):
            with self.assertRaises(frozen.FrozenSendError):frozen.request_metadata(other)

    def test_nonfinite_bool_sampling_and_unknown_host_fields_rejected(self):
        for change in ({'temperature':float('nan')},{'top_p':float('inf')},{'temperature':True},
                       {'max_tokens':True},{'stream':True},{'retry_limit':0},{'headers':{}},{'model':''}):
            with self.subTest(change=list(change)):
                with self.assertRaises(frozen.FrozenSendError):frozen.freeze_request(enabled=True,body=self.body()|change)

    def test_message_modes_and_oversize_depth_are_bounded(self):
        for messages in ([],[{'role':'tool','content':'x'}],[{'role':'user','content':[]}],
                         [{'role':'user','content':'x'*16384}],[{'role':'user','content':'\ud800'}]):
            with self.assertRaises(frozen.FrozenSendError):frozen.freeze_request(enabled=True,body=self.body()|{'messages':messages})
        deep=[]
        for _ in range(14):deep=[deep]
        with self.assertRaises(frozen.FrozenSendError):frozen.freeze_request(enabled=True,body=self.body()|{'tools':[{'nested':deep}]})


class FrozenSenderTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        namespace=patch.object(admission,'_BOOTS',set()); namespace.start(); self.addCleanup(namespace.stop)

    async def make(self):
        h=RootHarness(); self.h=h
        self.requests=[]; self.executions=[]; self.senders=[]; self.hook=None; self.release=asyncio.Event()
        async def handler(request):
            self.requests.append(request)
            self.assertTrue(h.lock.locked()); self.assertEqual(h.ledger.snapshot()['settledAttempts'],len(self.requests)-1)
            if self.hook:return await self.hook(request)
            tokens=len(request.content)+4  # ORIGINAL OWN1 synthetic protocol only, not a real tokenizer
            h.calls+=1; h.used+=tokens+1
            return httpx.Response(200,json={'usage':{'prompt_tokens':tokens,'completion_tokens':1,'total_tokens':tokens+1},
                'choices':[{'message':{'content':'owned response, not returned to an Agent'}}]})
        self.transport=httpx.MockTransport(handler)
        release,senders,executions=self.release,self.senders,self.executions
        owned_requests=self.requests; owned_service=None
        original=h.parent_ports
        def ports(budget,binding):
            p=original(budget,binding)
            self.senders.append(frozen.create_offline_frozen_sender(enabled=True,meter=p['request_meter'],budget=budget,
                binding=binding,configuration=lambda:h.config,transport=self.transport))
            return p
        def call(body):
            task=self.senders[-1].send(body); self.executions.append(task); return task
        h.producer._parent_ports=ports
        h.producer._registry._receiver._model=call
        async def cleanup():
            before=[s.snapshot() for s in senders]
            release.set()
            for s in senders:s.close()
            await asyncio.gather(*executions,return_exceptions=True)
            await h.shutdown()
            for s in senders:self.assertEqual(s.snapshot()['pending'],0)
            print(json.dumps(dict(ownedFrozenProbe=self.id(),httpEntries=len(owned_requests),
                actualBodyHashes=[hashlib.sha256(r.content).hexdigest() for r in owned_requests],
                originalParentCount=len(h.parents),originalBudgetRequests=h.parents[0][0].requests,
                originalOutstanding=h.parents[0][0].snapshot()['modelCallsOutstanding'],
                beforeClose=before,sender=[s.snapshot() for s in senders],root=h.producer.snapshot(),
                ledger=h.ledger.snapshot(),service=owned_service.snapshot(),lockHeld=h.lock.locked(),
                lockAcquires=h.lock.acquires,lockReleases=h.lock.releases,realNetwork=False),ensure_ascii=False))
        self.addAsyncCleanup(cleanup)
        await h.accept(); await h.admit()
        self.sender=self.senders[0]; self.meter=h.parents[0][2]
        self.service=h.producer._registry._receiver._row['service']
        owned_service=self.service
        return h

    async def send(self,second=False):
        self.assertEqual((await self.h.rpc('execute',self.h.payload(second)))['code'],'accepted')
        return await self.h.settled(second)

    def unknown(self):
        state=self.h.ledger.snapshot()
        self.assertTrue(state['usageUnknown']); self.assertGreater(state['reservedTokens'],0)
        self.assertEqual(state['settledAttempts'],0)

    async def test_original_root_two_calls_exact_bytes_hash_once_and_no_statistics_writer(self):
        h=await self.make()
        for second in (False,True):
            state=await self.send(second); self.assertEqual(state['code'],'model_settled')
            request=self.requests[-1]; record=self.sender.snapshot()['requests'][-1]
            self.assertEqual(request.content,wire.canonical(h.payload(second)['body']).encode())
            self.assertEqual(record['bodyHash'],self.meter.snapshot()['requestsMetadata'][-1]['bodyHash'])
            self.assertEqual(record['bodyHash'],hashlib.sha256(request.content).hexdigest())
            self.assertEqual(record['runId'],h.request); self.assertEqual(record['usageDay'],'2026-10-29')
            self.assertEqual(record['recipientRevision'],wire.configuration(h.config)['revision'])
            self.assertEqual(len(record['envelopeHash']),64)
            self.assertNotIn('authorization',request.headers)
        self.assertEqual((len(self.requests),h.calls,len(h.parents),h.lock.acquires),(2,2,1,1))
        self.assertEqual(h.ledger.snapshot()['committedTokens'],h.used)
        self.assertEqual(h.ledger.snapshot()['settledAttempts'],2)
        self.assertFalse(h.ledger.snapshot()['usageUnknown'])
        self.assertFalse(self.sender.snapshot()['productionReady']); self.assertFalse(self.sender.snapshot()['productionProfileSupported'])

    async def test_sender_cannot_be_reconstructed_or_cloned_meter_used(self):
        h=await self.make()
        for meter,budget,binding in ((self.meter,h.parents[0][0],h.parents[0][1]),
                                    (copy.copy(self.meter),h.parents[0][0],h.parents[0][1]),
                                    (self.meter,object(),h.parents[0][1]),(self.meter,h.parents[0][0],{})):
            with self.assertRaises(frozen.FrozenSendError):frozen.create_offline_frozen_sender(enabled=True,meter=meter,
                budget=budget,binding=binding,configuration=lambda:h.config,transport=self.transport)
        self.assertEqual(len(self.requests),0)

    async def test_real_or_subclass_transport_is_rejected_before_source_read(self):
        h=RootHarness(); self.addAsyncCleanup(h.shutdown)
        p=h.parent_ports(ComputerRunBudget(1,max_output_tokens=64,reported_total_limit=50000),h.claim)
        class Other(httpx.MockTransport):pass
        for transport in (object(),Other(lambda _:None)):
            with self.assertRaises(frozen.FrozenSendError):frozen.create_offline_frozen_sender(enabled=True,
                meter=p['request_meter'],budget=h.parents[0][0],binding=h.claim,
                configuration=lambda:self.fail('source accessed'),transport=transport)

    async def test_fake_dictionary_meter_never_reads_configuration(self):
        with self.assertRaises(frozen.FrozenSendError):frozen.create_offline_frozen_sender(enabled=True,meter={},budget={},binding={},
            configuration=lambda:self.fail('source read'),transport=object())

    async def test_direct_unreserved_send_or_replay_cannot_reach_http(self):
        h=await self.make()
        with self.assertRaises(frozen.FrozenSendError):self.sender.send(h.payload()['body'])
        self.assertEqual(len(self.requests),0)
        self.assertEqual(h.parents[0][0].requests,0)

    async def test_cleanup_failure_report_requires_original_dispatched_claim(self):
        h=await self.make()
        claim=self.meter.prepare(h.payload()['body'],'c'*48,expires_at_ms=31000)
        for other in (None,object(),claim):
            with self.assertRaises(ValueError):self.meter.retain_sender_cleanup_failure(other)
        self.assertFalse(self.meter.snapshot()['cleanupPending'])
        self.meter.finish(claim,completed=False)
        self.assertFalse(h.ledger.snapshot()['usageUnknown']); self.assertEqual(len(self.requests),0)

    async def test_original_service_mutation_after_sync_capture_cannot_change_send(self):
        h=await self.make()
        def call(body):
            task=self.sender.send(body); self.executions.append(task)
            body['messages'][0]['content']='mutated after capture'; body['max_tokens']=1
            return task
        self.service._model=call
        self.assertEqual((await self.send())['code'],'model_settled')
        self.assertEqual(self.requests[0].content,wire.canonical(h.payload()['body']).encode())

    async def test_second_sender_invocation_for_same_original_claim_fails_closed(self):
        h=await self.make(); self.assertEqual((await self.send())['code'],'model_settled')
        with self.assertRaises(frozen.FrozenSendError):self.sender.send(h.payload()['body'])
        self.assertEqual(len(self.requests),1); self.assertEqual(h.ledger.snapshot()['settledAttempts'],1)

    async def test_duplicate_before_task_entry_cannot_create_two_sends(self):
        await self.make()
        def call(body):
            task=self.sender.send(body); self.executions.append(task)
            with self.assertRaises(frozen.FrozenSendError):self.sender.send(body)
            return task
        self.service._model=call
        self.assertNotEqual((await self.send())['code'],'model_settled')
        self.assertEqual(len(self.requests),0); self.assertEqual(self.sender.snapshot()['reason'],'frozen_send_reused')
        self.unknown()

    async def test_duplicate_during_actual_http_entry_cannot_replay(self):
        await self.make()
        async def reenter(request):
            with self.assertRaises(frozen.FrozenSendError):self.sender.send(json.loads(request.content))
            return httpx.Response(200,json={'usage':dict(prompt_tokens=len(request.content)+4,completion_tokens=1,total_tokens=len(request.content)+5)})
        self.hook=reenter
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
        self.assertEqual(self.sender.snapshot()['reason'],'frozen_send_reused'); self.unknown()

    async def test_meter_intent_without_original_take_send_is_not_send_authority(self):
        await self.make(); original=self.meter.take_send
        def take(claim,number,body):
            with self.assertRaises(frozen.FrozenSendError):self.sender.send(body)
            return original(claim,number,body)
        self.meter.take_send=take
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.unknown()

    async def test_cancellation_before_actual_task_starts_keeps_original_hold(self):
        await self.make()
        def call(body):
            task=self.sender.send(body); self.executions.append(task); task.cancel(); return task
        self.service._model=call
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        state=self.sender.snapshot(); self.assertEqual(state['pending'],0)
        self.assertTrue(state['requests'][0]['ioSettled']); self.unknown()

    async def test_original_shortened_window_times_out_without_new_budget(self):
        h=await self.make()
        async def pending(_request):await asyncio.sleep(.2)
        self.hook=pending
        payload=h.payload(); payload['remainingMs']=20
        self.assertEqual((await h.rpc('execute',payload))['code'],'accepted')
        self.assertNotEqual((await h.settled())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
        self.assertEqual(h.parents[0][0].requests,1); self.assertEqual(len(h.parents),1); self.unknown()

    async def test_source_exception_never_leaks_details_or_authorizes_http(self):
        await self.make()
        def failed():raise RuntimeError('OWNED_SENTINEL_DO_NOT_LOG')
        self.sender._configuration=failed
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.assertNotIn('OWNED_SENTINEL',str(self.sender.snapshot())); self.unknown()

    async def test_real_body_can_freeze_but_original_meter_refuses_it_without_http(self):
        h=await self.make(); body=dict(model='real-profile-unselected',messages=[{'role':'user','content':'owned'}],
            temperature=.7,max_tokens=64,stream=False)
        token=frozen.freeze_request(enabled=True,body=body); self.assertGreater(frozen.request_metadata(token)['serializedBytes'],0)
        with self.assertRaises(ValueError):self.meter.prepare(body,'a'*48,expires_at_ms=31000)
        with self.assertRaises(frozen.FrozenSendError):self.sender.send(body)
        self.assertEqual(len(self.requests),0); self.assertEqual(h.parents[0][0].requests,0)

    async def test_configuration_change_before_actual_task_sends_zero(self):
        await self.make()
        def call(body):
            task=self.sender.send(body); self.executions.append(task); self.h.config['epoch']+=1; return task
        self.service._model=call
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.unknown()

    async def test_original_deadline_not_extended_by_freeze_or_task_queue(self):
        await self.make()
        def call(body):
            task=self.sender.send(body); self.executions.append(task); self.h.mono+=31; return task
        self.service._model=call
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.unknown()

    async def test_reentrant_configuration_source_cannot_reuse_claim(self):
        h=await self.make()
        def source():
            try:self.sender.send(h.payload()['body'])
            except frozen.FrozenSendError:pass
            return h.config
        self.sender._configuration=source
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.assertEqual(self.sender.snapshot()['reason'],'frozen_reentrant_send')
        self.unknown()

    async def test_counter_change_during_configuration_source_sends_zero(self):
        h=await self.make()
        def source():h.parents[0][0].max_output_tokens=65; return h.config
        self.sender._configuration=source
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),0)
        self.unknown()

    async def test_http_error_status_has_no_retry_or_sampling_fallback(self):
        for status in (302,400,429,500):
            with self.subTest(status=status):
                await self.make()
                async def reply(_request):return httpx.Response(status,headers={'location':'https://other.invalid/'})
                self.hook=reply
                self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
                self.unknown()

    async def test_timeout_and_transport_loss_remain_single_unknown_attempt(self):
        for error in (httpx.ReadTimeout('owned secret sentinel'),httpx.ConnectError('owned secret sentinel')):
            await self.make()
            async def lost(_request):raise error
            self.hook=lost
            self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
            self.assertNotIn('secret sentinel',str(self.sender.snapshot())); self.unknown()

    async def test_missing_invalid_duplicate_or_oversize_response_keeps_original_hold(self):
        for content in (b'{}',b'{"usage":{"prompt_tokens":true,"completion_tokens":1,"total_tokens":2}}',
                        b'{"usage":{},"usage":{}}',b'{"usage":NaN}',b'{"x":"'+b'x'*32768+b'"}'):
            await self.make()
            async def bad(_request):return httpx.Response(200,content=content)
            self.hook=bad
            self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
            self.unknown()

    async def test_outside_synthetic_usage_bound_is_rejected_by_original_meter(self):
        await self.make()
        async def bad(_request):return httpx.Response(200,json={'usage':dict(prompt_tokens=99999,completion_tokens=1,total_tokens=100000)})
        self.hook=bad
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.unknown()

    async def test_change_after_http_entry_cannot_become_verified_receipt(self):
        await self.make()
        async def changed(request):
            self.h.config['credentialRevision']='b'*64
            return httpx.Response(200,json={'usage':dict(prompt_tokens=len(request.content)+4,completion_tokens=1,total_tokens=len(request.content)+5)})
        self.hook=changed
        self.assertNotEqual((await self.send())['code'],'model_settled'); self.assertEqual(len(self.requests),1)
        self.unknown()

    async def test_original_day_and_once_settlement_not_response_day(self):
        h=await self.make()
        async def reply(request):return httpx.Response(200,json={'arrivalDay':'2026-10-30',
            'usage':dict(prompt_tokens=len(request.content)+4,completion_tokens=1,total_tokens=len(request.content)+5)})
        self.hook=reply
        self.assertEqual((await self.send())['code'],'model_settled')
        self.assertEqual(self.sender.snapshot()['requests'][0]['usageDay'],'2026-10-29')
        self.assertEqual(self.meter.snapshot()['usageDay'],'2026-10-29')
        self.assertEqual(h.ledger.snapshot()['settledAttempts'],1)

    async def test_cancel_resistant_actual_task_keeps_original_lock_until_real_completion(self):
        h=await self.make(); entered=asyncio.Event()
        async def pending(request):
            entered.set()
            while not self.release.is_set():
                try:await self.release.wait()
                except asyncio.CancelledError:pass
            return httpx.Response(200,json={'usage':dict(prompt_tokens=len(request.content)+4,completion_tokens=1,total_tokens=len(request.content)+5)})
        self.hook=pending
        await h.rpc('execute',h.payload()); await asyncio.wait_for(entered.wait(),1)
        self.sender.close(); state=await h.producer.cancel(h.request)
        self.assertFalse(state['closed']); self.assertTrue(h.lock.locked())
        self.assertEqual(self.sender.snapshot()['pending'],1)
        self.assertEqual(h.parents[0][0].snapshot()['modelCallsOutstanding'],1)
        self.release.set(); await asyncio.gather(*self.executions,return_exceptions=True)
        for _ in range(100):
            state=await h.producer.close(h.cap)
            if state['closed']:break
            await asyncio.sleep(.002)
        self.assertTrue(state['closed']); self.assertEqual(h.lock.releases,1)
        self.assertEqual(self.sender.snapshot()['pending'],0); self.assertEqual(len(self.requests),1); self.unknown()

    async def test_transport_close_failure_does_not_claim_clean_cleanup(self):
        await self.make()
        async def failed():raise RuntimeError('owned close failure')
        self.transport.aclose=failed
        self.assertNotEqual((await self.send())['code'],'model_settled')
        self.assertTrue(self.sender.snapshot()['cleanupFailed']); self.assertEqual(self.sender.snapshot()['pending'],0)
        self.assertTrue(self.service.snapshot()['cleanupFailed'])
        self.assertFalse((await self.h.producer.close(self.h.cap))['closed'])
        self.assertTrue(self.h.lock.locked())
        self.unknown()

    async def test_actual_transport_close_pending_keeps_original_provider_and_lock(self):
        h=await self.make(); entered=asyncio.Event()
        async def delayed_close():
            entered.set()
            while not self.release.is_set():
                try:await self.release.wait()
                except asyncio.CancelledError:pass
        self.transport.aclose=delayed_close
        await h.rpc('execute',h.payload()); await asyncio.wait_for(entered.wait(),1)
        self.assertEqual(self.sender.snapshot()['pending'],1)
        self.assertEqual(h.parents[0][0].snapshot()['modelCallsOutstanding'],1)
        self.assertTrue(h.lock.locked())
        state=await h.producer.cancel(h.request); self.assertFalse(state['closed'])
        self.assertTrue(h.lock.locked()); self.release.set()
        await asyncio.gather(*self.executions,return_exceptions=True)
        for _ in range(100):
            state=await h.producer.close(h.cap)
            if state['closed']:break
            await asyncio.sleep(.002)
        self.assertTrue(state['closed']); self.assertEqual(h.lock.releases,1); self.unknown()
