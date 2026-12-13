"""MR2 fixed fake model + actual own formatter process; no user roots/APIs."""
import asyncio
import hashlib
import json
import io
import subprocess
import threading
import unittest
from unittest.mock import patch

from core import model_read_contract as data
from core import model_read_flow as flow
from core.computer_run_budget import ComputerRunBudget, CANCELLED


def usage(n=3):
    return dict(prompt_tokens=n-1, completion_tokens=1, total_tokens=n)


class Harness:
    def __init__(self, *, kind='normal', response_gate=None, close_gate=None, limit=None, fault='none'):
        self.mono, self.wall = 10., 1000.
        self.budget = ComputerRunBudget(3, max_output_tokens=256, reported_total_limit=limit, clock=lambda: self.mono)
        n = self.budget.reserve([dict(role='user', content='prior own call')], semantic=True)
        self.budget.report_usage(n, usage())
        self.budget.complete_request(n)
        self.files = [dict(path='README.md', content='\ufeffold\r\nlast'), dict(path='src/a.js', content='const old = 1;\n')]
        self.binding = dict(taskRef='a'*48, captureRef='b'*48, budgetOwnerRef='c'*48, generation=1,
                            policyRevision='p1', recipientRevision='r1')
        self.request = data.create_synthetic_read_request(enabled=True, binding=self.binding,
            goal='Propose complete replacements.', files=self.files, max_output_tokens=256)
        meta = data.synthetic_request_metadata(self.request)
        changes = [dict(path=r['path'], baseHash=r['baseHash'], replacement='new🐳\n' if i == 0 else 'const after = 2;')
                   for i, r in enumerate(meta['selectedFiles'])]
        if kind == 'bad-base':
            changes[1]['baseHash'] = '0'*64
        if kind == 'analysis':
            changes = []
        if kind == 'injection':
            changes[0]['replacement'] = 'console.log("data only");\n'
        content = json.dumps(dict(version=data.PROPOSAL, inputDigest=meta['inputDigest'], analysis='Own fixture analysis.', changes=changes), ensure_ascii=False)
        if kind == 'bad-json':
            content = '```json not valid JSON```'
        message = dict(role='assistant', content=content)
        if kind == 'tool-calls':
            message['tool_calls'] = [dict(id='fake-tool', type='function', function=dict(name='shell', arguments='{}'))]
        response = dict(id='own-mr2-response', object='chat.completion', model='deepseek-flash',
                        choices=[dict(index=0, finish_reason='length' if kind == 'truncated' else 'stop', message=message)], usage=usage(12))
        if kind == 'missing-usage':
            del response['usage']
        self.model = flow.create_fixed_read_model_for_test(enabled=True, request_hash=meta['requestHash'],
            response=json.dumps(response, ensure_ascii=False).encode(), response_gate=response_gate, close_gate=close_gate, fault=fault)
        self.context = dict(request=self.request, budget=self.budget, revision='mr2-r1', enabled=True)
        self.options = dict(request=self.request, budget=self.budget, model=self.model, context=self.context,
                            deadline=20., expires_at_ms=1010000, wall=lambda: self.wall)
        self.flow = flow.create_synthetic_read_flow(enabled=True, **self.options)

    async def close(self):
        return await self.flow.aclose(1)


class FlowDataTests(unittest.TestCase):
    def test_defaults_off_without_inspecting_ports_and_rejects_arbitrary_capabilities(self):
        poison = object()
        self.assertIsNone(flow.create_synthetic_read_flow(request=poison, budget=poison, model=poison))
        self.assertIsNone(flow.create_fixed_read_model_for_test(response=poison))
        for value in (None, 0, 1, 'true'):
            with self.subTest(value=value), self.assertRaisesRegex(flow.ModelReadFlowError, 'flow_invalid'):
                flow.create_synthetic_read_flow(enabled=value)
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'flow_invalid'):
            flow.create_fixed_read_model_for_test(enabled=True, request_hash='0'*64, response=b'x'*32769)


class ReadFlowTests(unittest.IsolatedAsyncioTestCase):
    async def own(self, **options):
        h = Harness(**options)
        self.addAsyncCleanup(h.close)
        return h

    async def test_normal_same_original_budget_once_and_complete_shared_diff(self):
        h = await self.own()
        result = await h.flow.run()
        self.assertEqual(result['code'], 'preview_verified')
        preview = json.loads(h.flow.preview_bytes())
        self.assertIn('-\ufeffold\r\n-last\n\\ No newline at end of file\n+new🐳\n', preview['diff'])
        self.assertIn('-const old = 1;\n+const after = 2;\n\\ No newline at end of file\n', preview['diff'])
        self.assertEqual(preview['diff'].count('diff --git '), 2)
        self.assertEqual(preview['diffSha256'], hashlib.sha256(preview['diff'].encode()).hexdigest())
        self.assertEqual((h.budget.requests, result['reservation'], result['priorRequests']), (2, 2, 1))
        self.assertEqual(h.budget.snapshot()['usageReceiptsReceived'], 2)
        self.assertEqual(h.budget.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertEqual(h.model.calls, 1)
        self.assertEqual(h.model.closes, 1)
        self.assertEqual(h.files[0]['content'], '\ufeffold\r\nlast')
        self.assertTrue(result['previewExited'])
        self.assertEqual(result['previewExitCode'], 0)
        self.assertFalse(result['previewForced'])
        for key in ('parentBudgetBound', 'providerAuthenticated', 'runtimeAuthorizationIssued', 'trustedInputBoundAvailable',
                    'globalHardLimitGuaranteed', 'modelForwardingAllowed', 'patchExportVerified', 'appliedVerified',
                    'testsExecuted', 'goalVerified', 'productionReady'):
            self.assertIs(result[key], False, key)
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'already_used'):
            await h.flow.run()
        closed = await h.close()
        self.assertEqual(closed['cleanup'], 'complete')
        self.assertTrue(closed['previewGeneratedFact'])
        self.assertFalse(closed['previewAvailable'])
        self.assertEqual(h.model._response, b'')
        with self.assertRaises(data.ModelReadContractError):
            data.synthetic_request_bytes(h.request)

    async def test_budget_and_request_ownership_cannot_be_rebound_even_after_close(self):
        h = await self.own()
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'already_used'):
            flow.create_synthetic_read_flow(enabled=True, **h.options)
        await h.close()
        new_request = data.create_synthetic_read_request(enabled=True, binding=h.binding, files=h.files, goal='another', max_output_tokens=256)
        model = flow.create_fixed_read_model_for_test(enabled=True, request_hash=data.synthetic_request_metadata(new_request)['requestHash'], response=b'{}')
        options = h.options | dict(request=new_request, model=model, context=h.context | {'request': new_request})
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'already_used'):
            flow.create_synthetic_read_flow(enabled=True, **options)

    async def test_cancel_before_start_reserves_nothing_and_never_starts_formatter(self):
        h = await self.own()
        h.flow.cancel()
        result = await h.flow.run()
        self.assertEqual(result['code'], 'cancelled')
        self.assertEqual(h.budget.requests, 1)
        self.assertEqual(h.model.calls, 0)
        self.assertFalse(result['previewStarted'])

    async def test_context_change_before_dispatch_and_original_deadline_not_reset(self):
        for change in ('revision', 'budget', 'request', 'enabled', 'deadline', 'backward-clock', 'budget-limit'):
            h = await self.own()
            if change == 'revision':
                h.context['revision'] = 'different'
            elif change == 'budget':
                h.context['budget'] = object()
            elif change == 'request':
                h.context['request'] = object()
            elif change == 'enabled':
                h.context['enabled'] = False
            elif change == 'deadline':
                h.mono = 20
            elif change == 'backward-clock':
                h.mono = 9
            else:
                h.budget.max_output_tokens += 1
            result = await h.flow.run()
            with self.subTest(change=change):
                self.assertIn(result['code'], ('context_changed', 'expired', 'clock_invalid'))
                self.assertEqual(h.model.calls, 0)
                self.assertEqual(h.budget.requests, 1)

    async def test_cancel_waits_original_model_and_accounts_late_usage_without_publication(self):
        gate = asyncio.Event()
        h = await self.own(response_gate=gate)
        running = asyncio.create_task(h.flow.run())
        await asyncio.wait_for(h.model.started.wait(), 1)
        h.flow.cancel()
        stopped = await asyncio.wait_for(running, 1)
        self.assertEqual(stopped['code'], 'cancelled')
        self.assertEqual(stopped['cleanup'], 'pending')
        self.assertEqual(h.budget.snapshot()['modelCallsOutstanding'], 1)
        self.assertEqual((await h.flow.aclose(.001))['cleanup'], 'pending')
        gate.set()
        closed = await h.close()
        self.assertEqual(closed['cleanup'], 'complete')
        self.assertEqual(h.budget.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertEqual(h.budget.snapshot()['modelCallsOutstanding'], 0)
        self.assertFalse(closed['previewGeneratedFact'])
        self.assertEqual(h.model.calls, 1)

    async def test_external_run_task_cancellation_does_not_cancel_original_model_job(self):
        gate = asyncio.Event()
        h = await self.own(response_gate=gate)
        running = asyncio.create_task(h.flow.run())
        await h.model.started.wait()
        running.cancel()
        result = await running
        self.assertEqual(result['code'], 'cancelled')
        self.assertEqual(result['cleanup'], 'pending')
        gate.set()
        self.assertEqual((await h.close())['cleanup'], 'complete')
        self.assertEqual(h.budget.requests, 2)
        self.assertEqual(h.budget.snapshot()['usageReceiptsReceived'], 2)

    async def test_cancelled_close_observer_cannot_claim_data_release_complete(self):
        gate = asyncio.Event()
        h = await self.own(response_gate=gate)
        running = asyncio.create_task(h.flow.run())
        await h.model.started.wait()
        closing = asyncio.create_task(h.flow.aclose(1))
        await asyncio.sleep(0)
        closing.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await closing
        gate.set()
        await running
        for _ in range(100):
            if not h.flow.status()['pendingJobs']:
                break
            await asyncio.sleep(.005)
        self.assertEqual(h.flow.status()['pendingJobs'], 0)
        self.assertEqual(h.flow.status()['cleanup'], 'pending')
        self.assertEqual((await h.close())['cleanup'], 'complete')

    async def test_expiry_or_context_change_while_waiting_retains_late_receipt(self):
        for change in ('expiry', 'context'):
            gate = asyncio.Event()
            h = await self.own(response_gate=gate)
            running = asyncio.create_task(h.flow.run())
            await h.model.started.wait()
            if change == 'expiry':
                h.wall = 1010
            else:
                h.context['revision'] = 'changed'
            result = await asyncio.wait_for(running, 1)
            self.assertIn(result['code'], ('expired', 'context_changed'))
            gate.set()
            self.assertEqual((await h.close())['cleanup'], 'complete')
            self.assertEqual(h.budget.snapshot()['usageReceiptsReceived'], 2)
            self.assertFalse(h.flow.status()['previewGeneratedFact'])

    async def test_cleanup_pending_and_cleanup_failure_never_publish_preview(self):
        gate = asyncio.Event()
        h = await self.own(close_gate=gate)
        running = asyncio.create_task(h.flow.run())
        await h.model.close_started.wait()
        self.assertEqual(h.flow.status()['cleanup'], 'pending')
        self.assertFalse(h.flow.status()['previewStarted'])
        h.flow.cancel()
        await running
        gate.set()
        self.assertEqual((await h.close())['cleanup'], 'complete')
        failed = await self.own(fault='close')
        result = await failed.flow.run()
        self.assertEqual(result['code'], 'cleanup_failed')
        self.assertEqual(result['cleanup'], 'failed')
        self.assertFalse(result['previewGeneratedFact'])

    async def test_unproven_response_tool_calls_and_missing_usage_keep_unknown_no_retry(self):
        for kind in ('tool-calls', 'missing-usage'):
            h = await self.own(kind=kind)
            result = await h.flow.run()
            with self.subTest(kind=kind):
                self.assertEqual(result['code'], 'response_unproven')
                self.assertTrue(result['modelOutcomeUnknown'])
                self.assertEqual(h.budget.requests, 2)
                self.assertEqual(h.budget.snapshot()['usageReceiptsMissing'], 1)
                self.assertFalse(result['previewStarted'])
                self.assertEqual(h.model.calls, 1)

    async def test_length_bad_json_bad_base_stop_after_one_receipt_without_preview(self):
        for kind, code in [('truncated', 'response_truncated'), ('bad-json', 'proposal_invalid'), ('bad-base', 'proposal_invalid')]:
            h = await self.own(kind=kind)
            result = await h.flow.run()
            with self.subTest(kind=kind):
                self.assertEqual(result['code'], code)
                if kind == 'bad-base':
                    self.assertEqual(result['proposalFailure'], 'baseline_conflict')
                self.assertEqual(h.budget.snapshot()['usageReceiptsReceived'], 2)
                self.assertFalse(result['previewStarted'])
                self.assertEqual(h.model.calls, 1)

    async def test_original_reported_limit_exhausted_after_reply_withholds_diff(self):
        h = await self.own(limit=15)
        result = await h.flow.run()
        self.assertEqual(result['code'], 'budget_exhausted')
        self.assertEqual(h.budget.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertFalse(result['previewStarted'])

    async def test_analysis_only_has_empty_complete_preview_and_no_changed_files(self):
        h = await self.own(kind='analysis')
        result = await h.flow.run()
        self.assertEqual(result['code'], 'analysis_verified')
        self.assertEqual(json.loads(h.flow.preview_bytes())['diff'], '')
        self.assertEqual(result['changedFiles'], 0)

    async def test_preview_cancellation_keeps_thread_pending_until_actual_settlement(self):
        entered, release = threading.Event(), threading.Event()
        h = await self.own()
        original = h.flow._preview_work
        def delayed(packet, timeout):
            entered.set()
            release.wait(2)
            return original(packet, timeout)
        with patch.object(h.flow, '_preview_work', delayed):
            running = asyncio.create_task(h.flow.run())
            try:
                for _ in range(100):
                    if entered.is_set():
                        break
                    await asyncio.sleep(.005)
                self.assertTrue(entered.is_set())
                h.flow.cancel()
                result = await asyncio.wait_for(running, 1)
                self.assertEqual(result['cleanup'], 'pending')
                self.assertFalse(result['previewGeneratedFact'])
            finally:
                release.set()
                closed = await h.close()
            self.assertEqual(closed['cleanup'], 'complete')
            self.assertFalse(closed['previewStarted'])

    async def test_formatter_spawn_failure_is_explained_and_does_not_repeat_model(self):
        h = await self.own()
        with patch('core.model_read_flow.subprocess.Popen', side_effect=OSError('own synthetic failure')):
            result = await h.flow.run()
        self.assertEqual(result['code'], 'preview_failed')
        self.assertFalse(result['previewGeneratedFact'])
        self.assertEqual(h.model.calls, 1)
        self.assertEqual((await h.close())['cleanup'], 'complete')

    async def test_completed_preview_is_withheld_after_context_change(self):
        h = await self.own()
        self.assertEqual((await h.flow.run())['code'], 'preview_verified')
        h.context['revision'] = 'new'
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'context_changed'):
            h.flow.preview_bytes()
        self.assertFalse(h.flow.status()['previewAvailable'])
        self.assertTrue(h.flow.status()['previewGeneratedFact'])

    async def test_request_capacity_exhausted_in_original_budget_dispatches_nothing(self):
        h = await self.own()
        budget = ComputerRunBudget(1, single_frame=True, max_output_tokens=256, clock=lambda: h.mono)
        n = budget.reserve([dict(role='user', content='prior')], semantic=True)
        budget.report_usage(n, usage()); budget.complete_request(n)
        request = data.create_synthetic_read_request(enabled=True, binding=h.binding, files=h.files, goal='capacity check', max_output_tokens=256)
        model = flow.create_fixed_read_model_for_test(enabled=True, request_hash=data.synthetic_request_metadata(request)['requestHash'], response=b'{}')
        own = flow.create_synthetic_read_flow(enabled=True, request=request, budget=budget, model=model,
            context=dict(request=request, budget=budget, revision='r1', enabled=True), deadline=20., expires_at_ms=1010000, wall=lambda: h.wall)
        self.addAsyncCleanup(own.aclose)
        result = await own.run()
        self.assertEqual(result['code'], 'budget_exhausted')
        self.assertEqual(budget.requests, 1)
        self.assertEqual(model.calls, 0)
        self.assertFalse(result['previewStarted'])

    async def test_cancel_after_reserve_before_model_callback_does_not_refund_or_dispatch(self):
        h = await self.own()
        original = h.flow._job
        def revoke(coroutine):
            h.flow.cancel()
            return original(coroutine)
        with patch.object(h.flow, '_job', revoke):
            result = await h.flow.run()
        self.assertEqual(result['code'], 'cancelled')
        self.assertEqual(h.budget.requests, 2)
        self.assertEqual(h.model.calls, 0)
        self.assertEqual((await h.close())['cleanup'], 'complete')
        self.assertEqual(h.budget.snapshot()['modelCallsOutstanding'], 0)
        self.assertEqual(h.model._response, b'')

    async def test_failed_preview_cleanup_observation_cannot_publish_success(self):
        h = await self.own()
        original = h.flow._preview_work
        def cleanup_failed(packet, timeout):
            result = original(packet, timeout)  # actual own Node child exits first
            h.flow._cleanup_failed = True  # injected observation failure, not a native CloseHandle claim
            return result
        with patch.object(h.flow, '_preview_work', cleanup_failed):
            result = await h.flow.run()
        self.assertEqual(result['code'], 'cleanup_failed')
        self.assertEqual(result['cleanup'], 'failed')
        self.assertFalse(result['previewGeneratedFact'])
        self.assertTrue(result['previewExited'])

    async def test_formatter_timeout_observes_owned_fake_process_exit_without_replay(self):
        h = await self.own()
        class OwnProcess:
            pid, returncode = 424242, None
            def __init__(self):
                self.stdin, self.stdout, self.stderr = io.BytesIO(), io.BytesIO(), io.BytesIO()
                self.calls = 0
            def communicate(self, *_args, **_options):
                self.calls += 1
                if self.calls == 1:
                    raise subprocess.TimeoutExpired('fixed-own-worker', 1)
                return b'', b''
            def kill(self):
                self.returncode = -1
            def poll(self):
                return self.returncode
            def wait(self):
                return self.returncode
        child = OwnProcess()
        with patch('core.model_read_flow.subprocess.Popen', return_value=child):
            result = await h.flow.run()
        self.assertEqual(result['code'], 'preview_failed')
        self.assertTrue(result['previewForced'])
        self.assertTrue(result['previewExited'])
        self.assertEqual(result['previewExitCode'], -1)
        self.assertFalse(result['previewGeneratedFact'])
        self.assertEqual(h.model.calls, 1)

    async def test_parent_stop_and_data_release_withhold_without_extra_model_call(self):
        for kind in ('parent', 'release'):
            h = await self.own()
            if kind == 'parent':
                h.budget.outcome = CANCELLED
            else:
                data.release_synthetic_request(h.request)
            result = await h.flow.run()
            self.assertIn(result['code'], ('parent_stopped', 'context_changed'))
            self.assertEqual(h.model.calls, 0)


if __name__ == '__main__':
    unittest.main()
