"""Owned text/HTTPX fixtures only; no real API, account, ledger or app startup."""
import asyncio
import copy
import hashlib
from pathlib import Path
import ast
import unittest
from unittest.mock import patch

import httpx
from core import llm_deepseek_attempt as attempt
from core import llm_deepseek_text as codec
from core import local_agent_request_meter as meter
from test_llm_deepseek_text import body, response, dump


class BoundTests(unittest.TestCase):
    def test_disabled_does_not_touch_any_supplied_object(self):
        poison = object()
        self.assertIsNone(attempt.assess_text_input(body=poison))
        self.assertIsNone(attempt.create_offline_text_attempt(body=poison, transport=poison, deadline=poison))
        for enabled in (None, 0, 1, 'true'):
            for fn in (attempt.assess_text_input, attempt.create_offline_text_attempt):
                with self.subTest(enabled=enabled, fn=fn.__name__), self.assertRaisesRegex(
                        attempt.DeepSeekAttemptError, '^enablement_invalid$'):
                    fn(enabled=enabled)

    def test_complete_real_schema_is_frozen_but_no_bound_is_guessed(self):
        for content in ('ASCII', '测试鲸鱼娘', '🐳e\u0301\r\n', '', 'x'*1000):
            value = body(); value['messages'][1]['content'] = content
            raw = codec.encode_text_request(enabled=True, body=value)
            result = attempt.assess_text_input(enabled=True, body=value)
            self.assertEqual(result['bodyHash'], hashlib.sha256(raw).hexdigest())
            self.assertEqual(result['serializedBytes'], len(raw))
            self.assertIsNone(result['inputTokenUpperBound'])
            self.assertEqual((result['decision'], result['reason']), ('blocked', 'ds_input_bound_unavailable'))
            self.assertEqual(len(result['missing']), 3)
            for flag in ('runtimeAuthorizationIssued', 'billingReceiptIssued', 'productionReady'):
                self.assertIs(result[flag], False)
            with self.assertRaises(meter.RequestMeterError):
                meter._measure(value)  # original OWN1 remains closed to DeepSeek

    def test_caller_bounds_or_observed_usage_cannot_mint_authority(self):
        for forged in (1, 1_048_576, {'usage': response()['usage']}, {'tokenizer': 'verified', 'approved': True}):
            with self.subTest(forged=forged), self.assertRaises(TypeError):
                attempt.assess_text_input(enabled=True, body=body(), input_bound=forged)
        first = attempt.assess_text_input(enabled=True, body=body())
        first['missing'].clear(); first['inputTokenUpperBound'] = 1; first['productionReady'] = True
        second = attempt.assess_text_input(enabled=True, body=body())
        self.assertIsNone(second['inputTokenUpperBound']); self.assertEqual(len(second['missing']), 3)
        self.assertFalse(second['productionReady'])

    def test_bad_schema_fails_without_transport_or_budget(self):
        for change in ({'model': meter.MODEL}, {'thinking': {'type': 'enabled'}}, {'stream': True},
                       {'tools': []}, {'messages': []}, {'max_tokens': True}):
            with self.subTest(change=change), self.assertRaisesRegex(attempt.DeepSeekAttemptError,
                    '^ds_attempt_request_denied$'):
                attempt.assess_text_input(enabled=True, body=body()|change)

    def test_top_p_boundary_is_validated_before_readonly_bound_assessment(self):
        for value in (0,0.0,-0.0,True,1.0000000000000002):
            with self.subTest(value=value),self.assertRaisesRegex(attempt.DeepSeekAttemptError,'^ds_attempt_request_denied$'):
                attempt.assess_text_input(enabled=True,body=body()|{'top_p':value})
        for value in (5e-324,.9,1):
            sample=body()|{'top_p':value}
            result=attempt.assess_text_input(enabled=True,body=sample)
            self.assertEqual(result['bodyHash'],hashlib.sha256(codec.encode_text_request(enabled=True,body=sample)).hexdigest())
            self.assertIsNone(result['inputTokenUpperBound'])
            self.assertFalse(result['productionReady'])

    def test_status_and_dependencies_do_not_claim_production_or_import_real_app(self):
        result = attempt.contract_status()
        self.assertTrue(result['mockSingleAttemptImplemented'])
        for flag in ('trustedInputBoundAvailable', 'productionHttpDispatchImplemented', 'parentBudgetBound',
                     'productionReady', 'formalAgentConnected', 'globalHardLimitGuaranteed',
                     'runtimeAuthorizationIssued', 'billingReceiptIssued'):
            self.assertIs(result[flag], False)
        tree = ast.parse((Path(__file__).parent/'core/llm_deepseek_attempt.py').read_text('utf-8'))
        imports = {alias.name for n in ast.walk(tree) if isinstance(n, ast.Import) for alias in n.names}
        imports |= {n.module or '' for n in ast.walk(tree) if isinstance(n, ast.ImportFrom)}
        self.assertEqual(imports, {'asyncio', 'hashlib', 'json', 'math', 'weakref', 'httpx', ''})

    def test_enabled_without_loop_has_fixed_failure_and_no_io(self):
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, '^ds_attempt_loop_unavailable$'):
            attempt.create_offline_text_attempt(enabled=True, body=body(),
                transport=httpx.MockTransport(lambda r: None), deadline=1)


class AttemptTests(unittest.IsolatedAsyncioTestCase):
    def make(self, handler=None, value=None, seconds=2):
        self.entries = []
        async def wrapped(request):
            self.entries.append(request)
            return await handler(request) if handler else httpx.Response(200, json=response())
        return attempt.create_offline_text_attempt(enabled=True, body=body() if value is None else value,
            transport=httpx.MockTransport(wrapped), deadline=asyncio.get_running_loop().time()+seconds)

    async def test_exact_frozen_bytes_one_task_and_data_response_only(self):
        value = body(); raw = codec.encode_text_request(enabled=True, body=value)
        a = self.make(value=value); before = a.snapshot(); value['messages'][0]['content'] = 'MUTATED'
        value['thinking']['type'] = 'enabled'; value['max_tokens'] = 1
        job = a.start()
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'reused'): a.start()
        result = await job
        self.assertEqual(len(self.entries), 1)
        sent = self.entries[0]
        self.assertEqual(sent.content, raw); self.assertEqual(sent.method, 'POST')
        self.assertEqual(str(sent.url), attempt._URL)
        self.assertNotIn('authorization', sent.headers); self.assertNotIn('cookie', sent.headers)
        self.assertEqual(result['requestHash'], before['bodyHash'])
        self.assertEqual(result['usage']['total_tokens'], 12)
        for flag in ('providerAuthenticated', 'billingSettled', 'goalVerified'): self.assertFalse(result[flag])
        with self.assertRaises(attempt.DeepSeekAttemptError): a.start()
        snapshot = a.snapshot()
        self.assertFalse(snapshot['pending']); self.assertTrue(snapshot['ioSettled'])
        self.assertFalse(snapshot['cleanupFailed']); self.assertFalse(snapshot['responseUnknown'])
        self.assertNotIn('own synthetic', repr(a)); self.assertNotIn('content', snapshot)

    async def test_zero_top_p_creates_no_client_task_or_mock_dispatch(self):
        entries=[]
        async def handler(request):
            entries.append(request)
            return httpx.Response(200,json=response())
        transport=httpx.MockTransport(handler)
        tasks=set(asyncio.all_tasks())
        with patch.object(httpx,'AsyncClient',side_effect=AssertionError('client must not be created')) as client:
            for value in (0,0.0,-0.0,True):
                with self.subTest(value=value),self.assertRaisesRegex(attempt.DeepSeekAttemptError,'^ds_attempt_request_denied$'):
                    attempt.create_offline_text_attempt(enabled=True,body=body()|{'top_p':value},
                        transport=transport,deadline=asyncio.get_running_loop().time()+1)
            client.assert_not_called()
        await asyncio.sleep(0)
        self.assertEqual(entries,[])
        self.assertEqual(set(asyncio.all_tasks()),tasks)

    async def test_valid_top_p_and_omission_preserved_in_single_frozen_mock_send(self):
        for value in (.25,1,None):
            sample=body()
            if value is None:sample.pop('top_p')
            else:sample['top_p']=value
            expected=codec.encode_text_request(enabled=True,body=sample)
            a=self.make(value=sample)
            sample['top_p']=0
            with self.subTest(value=value):
                await a.start()
                self.assertEqual(len(self.entries),1)
                self.assertEqual(self.entries[0].content,expected)
                self.assertEqual(a.snapshot()['bodyHash'],hashlib.sha256(expected).hexdigest())
                self.assertFalse(a.snapshot()['pending'])
                self.assertTrue(a.snapshot()['ioSettled'])
                with self.assertRaises(attempt.DeepSeekAttemptError):a.start()
                self.assertEqual(len(self.entries),1)

    async def test_real_custom_and_subclass_transports_refused_before_encode(self):
        class Subclass(httpx.MockTransport): pass
        for transport in (None, object(), httpx.AsyncHTTPTransport(), Subclass(lambda r: None)):
            with self.subTest(type=type(transport).__name__), self.assertRaisesRegex(
                    attempt.DeepSeekAttemptError, 'mock_transport_required'):
                attempt.create_offline_text_attempt(enabled=True, body=object(), transport=transport,
                    deadline=asyncio.get_running_loop().time()+1)
            if isinstance(transport, httpx.AsyncBaseTransport): await transport.aclose()

    async def test_deadline_invalid_expired_and_extension_refused(self):
        now = asyncio.get_running_loop().time()
        for deadline in (None, True, '1', now, now-1, now+31, float('nan'), float('inf'), 10**1000):
            with self.subTest(deadline=deadline), self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'deadline_denied'):
                attempt.create_offline_text_attempt(enabled=True, body=body(),
                    transport=httpx.MockTransport(lambda r: None), deadline=deadline)
        a = self.make(seconds=.001)
        loop = asyncio.get_running_loop(); original_deadline = a._deadline
        # A fixed sleep is not proof that this event loop's clock has crossed a
        # 1ms deadline (Windows timer resolution can wake the callback early).
        # Wait a bounded number of real loop turns, then assert the prerequisite;
        # never move the attempt deadline or replace its loop/clock.
        for _ in range(32):
            if loop.time() >= original_deadline: break
            await asyncio.sleep(.01)
        self.assertGreaterEqual(loop.time(), original_deadline, 'expiry prerequisite not reached in 32 loop turns')
        self.assertEqual(a._deadline, original_deadline)
        tasks = set(asyncio.all_tasks())
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'expired'): a.start()
        self.assertEqual(self.entries, [])
        self.assertEqual(set(asyncio.all_tasks()), tasks)
        a = self.make()
        with self.assertRaises(TypeError): a.start(deadline=now+100)
        a.close()

    async def test_copy_and_snapshot_cannot_create_another_owned_attempt(self):
        a = self.make(); copied = copy.copy(a)
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'unowned'): copied.start()
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'unowned'): copied.close()
        await a.start()
        self.assertEqual(len(self.entries), 1)
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'unowned'): copied.start()

    async def test_fixture_limit_uses_same_event_loop_not_foreign_clock(self):
        a = self.make()
        def foreign():
            async def run():
                with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'loop_changed'): a.start()
                with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'loop_changed'): a.close()
            asyncio.run(run())
        await asyncio.to_thread(foreign)
        self.assertEqual(self.entries, []); await a.start(); self.assertEqual(len(self.entries), 1)

    async def test_cancel_before_coroutine_entry_sends_nothing_and_cannot_replay(self):
        a = self.make(); job = a.start(); job.cancel()
        with self.assertRaises(asyncio.CancelledError): await job
        await asyncio.sleep(0)
        self.assertEqual(self.entries, []); self.assertTrue(a.snapshot()['ioSettled'])
        self.assertFalse(a.snapshot()['responseUnknown'])
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'reused'): a.start()

    async def test_close_before_start_does_not_create_task(self):
        a = self.make(); a.close(); a.close()
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'closed'): a.start()
        self.assertEqual(self.entries, []); self.assertFalse(a.snapshot()['pending'])

    async def test_handler_reentry_cannot_send_second_request(self):
        async def handler(request):
            with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'reused'): a.start()
            return httpx.Response(200, json=response())
        a = self.make(handler); await a.start(); self.assertEqual(len(self.entries), 1)

    async def test_redirect_auth_rate_server_errors_no_retry_or_follow(self):
        for status in (301, 302, 307, 308, 400, 401, 429, 500, 503):
            async def handler(request):
                return httpx.Response(status, json=response(), headers={'Location': 'https://api.deepseek.com', 'Retry-After': '0'})
            a = self.make(handler)
            with self.subTest(status=status), self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'response_unproven'):
                await a.start()
            self.assertEqual(len(self.entries), 1); self.assertTrue(a.snapshot()['responseUnknown'])
            self.assertFalse(a.snapshot()['pending'])
            with self.assertRaises(attempt.DeepSeekAttemptError): a.start()

    async def test_loss_timeout_and_exception_detail_sanitized(self):
        for error in (httpx.ReadTimeout('OWNED_SECRET'), httpx.ConnectError('OWNED_SECRET'), RuntimeError('OWNED_SECRET')):
            async def handler(request): raise error
            a = self.make(handler)
            with self.subTest(error=type(error).__name__), self.assertRaisesRegex(
                    attempt.DeepSeekAttemptError, '^ds_attempt_response_unknown$'): await a.start()
            self.assertEqual(len(self.entries), 1); self.assertTrue(a.snapshot()['responseUnknown'])
            self.assertNotIn('OWNED_SECRET', str(a.snapshot()))

    async def test_invalid_json_usage_mode_or_request_association_stops_once(self):
        bad = response(); bad['usage']['total_tokens'] = 11
        reasoning = response(); reasoning['choices'][0]['message']['reasoning_content'] = 'not disabled'
        tools = response(); tools['choices'][0]['message']['tool_calls'] = [{'id': 'x'}]
        other = response(); other['model'] = 'deepseek-v4-pro'
        over = response(); over['usage'] = dict(prompt_tokens=10, completion_tokens=65, total_tokens=75)
        missing = response(); missing.pop('usage')
        for data in (b'{}', b'{"usage":{},"usage":{}}', b'NaN', dump(bad), dump(reasoning), dump(tools),
                     dump(other), dump(over), dump(missing)):
            async def handler(request): return httpx.Response(200, content=data)
            a = self.make(handler)
            with self.subTest(data=data[:40]), self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'response_unproven'):
                await a.start()
            self.assertEqual(len(self.entries), 1); self.assertTrue(a.snapshot()['responseUnknown'])

    async def test_stream_response_is_bounded_and_released(self):
        class Chunks(httpx.AsyncByteStream):
            closed = False
            async def __aiter__(self):
                yield b'x'*16000; yield b'x'*16000; yield b'x'*769
            async def aclose(self): self.closed = True
        stream = Chunks()
        async def handler(request): return httpx.Response(200, stream=stream)
        a = self.make(handler)
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'response_limit'): await a.start()
        self.assertTrue(stream.closed); self.assertEqual(len(self.entries), 1)
        self.assertTrue(a.snapshot()['responseUnknown'])

    async def test_original_absolute_deadline_expires_in_flight_no_extension(self):
        async def handler(request): await asyncio.Future()
        a = self.make(handler, seconds=.03)
        with self.assertRaisesRegex(attempt.DeepSeekAttemptError, 'expired'): await a.start()
        self.assertEqual(len(self.entries), 1); self.assertTrue(a.snapshot()['responseUnknown'])
        self.assertFalse(a.snapshot()['pending']); self.assertFalse(a.snapshot()['cleanupFailed'])

    async def test_cancel_after_dispatch_retains_actual_io_until_cleanup(self):
        entered, closing, release = asyncio.Event(), asyncio.Event(), asyncio.Event()
        async def handler(request): entered.set(); await asyncio.Future()
        original = httpx.AsyncClient.aclose
        async def close(client): closing.set(); await release.wait(); await original(client)
        with patch.object(httpx.AsyncClient, 'aclose', close):
            a = self.make(handler); job = a.start(); await asyncio.wait_for(entered.wait(), 1)
            first = a.close(); await asyncio.wait_for(closing.wait(), 1)
            pending = a.close(); self.assertTrue(first['pending']); self.assertTrue(pending['pending'])
            self.assertTrue(pending['cleanupPending']); self.assertFalse(pending['ioSettled'])
            self.assertEqual(job.cancelling(), 1)
            release.set()
            with self.assertRaises(asyncio.CancelledError): await job
        self.assertFalse(a.snapshot()['pending']); self.assertTrue(a.snapshot()['ioSettled'])
        self.assertTrue(a.snapshot()['responseUnknown']); self.assertEqual(len(self.entries), 1)

    async def test_cleanup_failure_cannot_return_apparently_successful_usage(self):
        original = httpx.AsyncClient.aclose
        async def close(client): await original(client); raise RuntimeError('OWNED_SECRET')
        with patch.object(httpx.AsyncClient, 'aclose', close):
            a = self.make()
            with self.assertRaisesRegex(attempt.DeepSeekAttemptError, '^ds_attempt_cleanup_failed$'): await a.start()
        self.assertTrue(a.snapshot()['cleanupFailed']); self.assertTrue(a.snapshot()['responseUnknown'])
        self.assertFalse(a.snapshot()['pending']); self.assertNotIn('OWNED_SECRET', str(a.snapshot()))

    async def test_length_returns_truncated_data_without_continuation(self):
        async def handler(request):
            value = response(); value['choices'][0]['finish_reason'] = 'length'
            return httpx.Response(200, json=value)
        a = self.make(handler); result = await a.start()
        self.assertTrue(result['truncated']); self.assertFalse(result['billingSettled'])
        self.assertEqual(len(self.entries), 1)

    async def test_original_real_profile_admission_remains_zero_budget_and_zero_send(self):
        from core import local_agent_acceptance as admission
        from test_local_agent_root_tasks import RootHarness
        with patch.object(admission, '_BOOTS', set()):
            h = RootHarness(); self.addAsyncCleanup(h.shutdown); await h.accept(); await h.admit()
            payload = h.payload(); payload['body'] = body()
            try: result = await h.rpc('execute', payload)
            except ValueError: result = None
            self.assertEqual(h.calls, 0); self.assertEqual(h.parents[0][0].requests, 0)
            self.assertEqual(h.ledger.snapshot()['attempts'], 0)
            self.assertFalse(result is not None and result.get('code') == 'accepted')


if __name__ == '__main__': unittest.main()
