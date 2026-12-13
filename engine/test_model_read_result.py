"""MR4 joined MR2 flow, original budget and fixed memory audit. No real APIs."""
import asyncio
import json
import unittest
from unittest.mock import patch

from core import model_read_audit as audit
from core import model_read_contract as data
from core import model_read_flow as flow
from core import model_read_result as result
from test_model_read_flow import Harness


class AuditedFlowTests(unittest.IsolatedAsyncioTestCase):
    async def own(self, *, sink_options=None, no_op=False, **options):
        sink = audit.create_memory_audit_sink_for_test(enabled=True, **(sink_options or {}))
        holder = {}
        def factory(**opts):
            meta = data.synthetic_request_metadata(opts['request'])
            gate = audit.create_memory_read_audit_for_test(enabled=True, sink=sink, run_id='a'*48,
                request_hash=meta['requestHash'], input_digest=meta['inputDigest'])
            holder['gate'] = gate
            if no_op:
                value = json.loads(opts['model']._response)
                content = json.loads(value['choices'][0]['message']['content'])
                original = json.loads(json.loads(data.synthetic_request_bytes(opts['request']))['messages'][1]['content'])['files']
                for r, src in zip(content['changes'], original, strict=True):
                    r['replacement'] = src['content']
                value['choices'][0]['message']['content'] = json.dumps(content)
                opts['model']._response = json.dumps(value).encode()
            return result.create_audited_read_flow_for_test(audit_owner=gate, **opts)
        with patch('core.model_read_flow.create_synthetic_read_flow', side_effect=factory):
            h = Harness(**options)
        h.sink, h.audit = sink, holder['gate']
        self.addAsyncCleanup(h.close)
        return h

    def projection(self, h):
        return json.loads(result.project_audited_result(h.flow))

    async def wait_stage(self, h, stage):
        for _ in range(200):
            if h.sink.entered.get(stage) and h.sink.entered[stage].is_set():
                return
            await asyncio.sleep(.005)
        self.fail('own stage not reached: '+stage)

    async def test_defaults_off_and_projection_rejects_status_json(self):
        self.assertIsNone(result.create_audited_read_flow_for_test(audit_owner=object()))
        with self.assertRaises(audit.ReadAuditError):
            result.project_audited_result({})

    async def test_normal_actual_preview_and_closed_metadata_share_original_budget(self):
        h = await self.own()
        s = await h.flow.run()
        self.assertEqual(s['code'], 'preview_verified')
        p = self.projection(h)
        self.assertEqual(p['delivery'], 'live_preview')
        self.assertEqual(p['usage']['totalTokensLowerBound'], 15)
        self.assertEqual((h.budget.requests, h.model.calls), (2, 1))
        self.assertEqual(p['audit']['acknowledgedRecords'], 7)
        self.assertFalse(p['closedMetadataVerified'])
        self.assertEqual(p['resources']['state'], 'pending')  # audit owner still open
        self.assertEqual(json.loads(h.flow.preview_bytes())['changedFiles'], 2)
        await h.close()
        p = self.projection(h)
        self.assertTrue(p['closedMetadataVerified'])
        self.assertEqual(p['delivery'], 'revoked')
        self.assertEqual(p['resources']['state'], 'complete')
        self.assertEqual(p['audit']['acknowledgedRecords'], 9)
        for k in ('parentBudgetBound', 'modelForwardingAllowed', 'durableAuditVerified', 'appliedVerified', 'testsExecuted', 'goalVerified', 'productionReady', 'resumable'):
            self.assertIs(p[k], False, k)
        rows = [json.loads(line)['record'] for line in h.sink.data.splitlines()]
        self.assertEqual(rows[-1]['stage'], 'closing')
        self.assertNotIn('Own fixture analysis.', h.sink.data.decode())
        self.assertNotIn('old', h.sink.data.decode())
        self.assertNotIn('const after', h.sink.data.decode())
        with self.assertRaises(flow.ModelReadFlowError):
            h.flow.preview_bytes()

    async def test_analysis_and_unchanged_replacements_have_empty_diff(self):
        for opts in ({'kind': 'analysis'}, {'no_op': True}):
            h = await self.own(**opts)
            s = await h.flow.run()
            self.assertEqual(s['code'], 'analysis_verified')
            self.assertEqual(json.loads(h.flow.preview_bytes())['diff'], '')
            await h.close()
            self.assertTrue(self.projection(h)['closedMetadataVerified'])

    async def test_early_ack_failure_never_calls_model_or_resets_budget(self):
        for stage, requests in [('accepted', 1), ('request_frozen', 1), ('attempt_reserved', 2), ('dispatch_intent', 2)]:
            h = await self.own(sink_options={'faults': {stage: 'after_write'}})
            s = await h.flow.run()
            self.assertEqual(s['code'], 'audit_failed', stage)
            self.assertEqual(h.model.calls, 0)
            self.assertEqual(h.budget.requests, requests)
            await h.close()
            p = self.projection(h)
            self.assertEqual(p['primaryCode'], 'audit_failed')
            self.assertEqual(p['resources']['state'], 'complete')
            self.assertFalse(p['closedMetadataVerified'])
            self.assertFalse(h.flow.status()['previewStarted'])

    async def test_tampered_dispatch_ack_cannot_dispatch(self):
        for fault in ('wrong_digest', 'wrong_run', 'wrong_sequence', 'wrong_issuer', 'sync_true'):
            h = await self.own(sink_options={'faults': {'dispatch_intent': fault}})
            self.assertEqual((await h.flow.run())['code'], 'audit_failed')
            self.assertEqual((h.model.calls, h.budget.requests), (0, 2))
            await h.close()

    async def test_model_settled_or_proposal_ack_failure_withholds_before_formatter(self):
        for stage in ('model_settled', 'proposal_validated'):
            h = await self.own(sink_options={'faults': {stage: 'after_write'}})
            s = await h.flow.run()
            self.assertEqual(s['code'], 'audit_failed')
            self.assertEqual(h.model.calls, 1)
            self.assertEqual(s['budget']['reportedTotalTokensLowerBound'], 15)
            self.assertFalse(s['previewStarted'])
            await h.close()
            self.assertFalse(self.projection(h)['closedMetadataVerified'])

    async def test_preview_ack_failure_never_publishes_actual_formatter_result(self):
        h = await self.own(sink_options={'faults': {'preview_ready': 'after_write'}})
        s = await h.flow.run()
        self.assertEqual(s['code'], 'audit_failed')
        self.assertTrue(s['previewExited'])
        self.assertFalse(s['previewAvailable'])
        await h.close()

    async def test_pending_dispatch_ack_cancel_prevents_real_start_and_no_unknown_charge(self):
        event = asyncio.Event()
        h = await self.own(sink_options={'gates': {'dispatch_intent': event}})
        task = asyncio.create_task(h.flow.run())
        await self.wait_stage(h, 'dispatch_intent')
        h.flow.cancel()
        self.assertEqual((await task)['code'], 'cancelled')
        self.assertEqual((h.model.calls, h.budget.requests), (0, 2))
        self.assertEqual((await h.flow.aclose(0))['cleanup'], 'pending')
        event.set()
        await h.close()
        p = self.projection(h)
        self.assertTrue(p['closedMetadataVerified'])
        self.assertNotEqual(p['attempt']['state'], 'unknown')
        self.assertEqual(p['delivery'], 'revoked')

    async def test_cancel_after_start_keeps_original_late_usage_and_never_restores_preview(self):
        event = asyncio.Event()
        h = await self.own(response_gate=event)
        task = asyncio.create_task(h.flow.run())
        await h.model.started.wait()
        h.flow.cancel()
        await task
        self.assertEqual((await h.flow.aclose(0))['cleanup'], 'pending')
        event.set()
        await h.close()
        p = self.projection(h)
        self.assertEqual((p['stopReason'], p['usage']['totalTokensLowerBound']), ('cancelled', 15))
        self.assertEqual(p['delivery'], 'revoked')
        self.assertFalse(h.flow.status()['previewStarted'])
        stages = [json.loads(r)['record']['stage'] for r in h.sink.data.splitlines()]
        self.assertIn('late_settled', stages)
        self.assertTrue(p['closedMetadataVerified'])

    async def test_missing_usage_bad_proposal_tool_calls_and_length_have_no_preview(self):
        for kind, code in [('missing-usage', 'response_unproven'), ('tool-calls', 'response_unproven'),
                           ('bad-json', 'proposal_invalid'), ('bad-base', 'proposal_invalid'), ('truncated', 'response_truncated')]:
            h = await self.own(kind=kind)
            self.assertEqual((await h.flow.run())['code'], code)
            self.assertEqual(h.model.calls, 1)
            self.assertFalse(h.flow.status()['previewStarted'])
            await h.close()
            self.assertEqual(self.projection(h)['delivery'], 'revoked')

    async def test_preview_ack_late_context_change_does_not_publish(self):
        event = asyncio.Event()
        h = await self.own(sink_options={'gates': {'preview_ready': event}})
        task = asyncio.create_task(h.flow.run())
        await self.wait_stage(h, 'preview_ready')
        self.assertFalse(h.flow.status()['previewAvailable'])
        h.context['revision'] = 'new'
        self.assertEqual((await task)['code'], 'context_changed')
        event.set()
        await h.close()
        self.assertEqual(self.projection(h)['delivery'], 'revoked')

    async def test_live_context_change_revokes_preview_before_projection(self):
        h = await self.own()
        await h.flow.run()
        h.context['revision'] = 'changed'
        p = self.projection(h)
        self.assertEqual(p['delivery'], 'revoked')
        self.assertEqual(p['stopReason'], 'context_changed')
        await h.close()

    async def test_close_observer_cancel_does_not_cancel_audit_owner_close(self):
        event = asyncio.Event()
        h = await self.own(sink_options={'close_gate': event}, kind='analysis')
        await h.flow.run()
        closer = asyncio.create_task(h.close())
        await h.sink.close_entered.wait()
        closer.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await closer
        p = self.projection(h)
        self.assertEqual(p['resources']['state'], 'pending')
        self.assertFalse(p['closedMetadataVerified'])
        event.set()
        await h.close()
        self.assertTrue(self.projection(h)['closedMetadataVerified'])

    async def test_closing_ack_and_close_failure_keep_integrity_and_resource_facts_separate(self):
        for options in ({'faults': {'closing': 'after_write'}}, {'close_fault': True}):
            h = await self.own(kind='analysis', sink_options=options)
            await h.flow.run()
            await h.close()
            p = self.projection(h)
            self.assertFalse(p['closedMetadataVerified'])
            self.assertEqual(p['resources']['state'], 'failed' if options.get('close_fault') else 'complete')
            self.assertEqual(p['primaryCode'], 'cleanup_failed' if options.get('close_fault') else 'audit_failed')

    async def test_expired_intent_while_ack_pending_never_dispatches_or_renews(self):
        event = asyncio.Event()
        h = await self.own(sink_options={'gates': {'dispatch_intent': event}})
        task = asyncio.create_task(h.flow.run())
        await self.wait_stage(h, 'dispatch_intent')
        h.mono = 20.
        self.assertEqual((await task)['code'], 'expired')
        self.assertEqual(h.model.calls, 0)
        event.set()
        await h.close()
        self.assertEqual(self.projection(h)['stopReason'], 'expired')

    async def test_close_during_active_model_withdraws_intent_immediately(self):
        event = asyncio.Event()
        h = await self.own(response_gate=event)
        task = asyncio.create_task(h.flow.run())
        await h.model.started.wait()
        try:
            await h.flow.aclose(0)
            self.assertEqual(self.projection(h)['stopReason'], 'closed')
        finally:
            event.set()
            await task
            await h.close()

    async def test_duplicate_flow_cannot_rebind_original_budget_or_keep_failed_owner(self):
        h = await self.own()
        meta = data.synthetic_request_metadata(h.request)
        sink = audit.create_memory_audit_sink_for_test(enabled=True)
        gate = audit.create_memory_read_audit_for_test(enabled=True, sink=sink, run_id='b'*48,
            request_hash=meta['requestHash'], input_digest=meta['inputDigest'])
        with self.assertRaisesRegex(flow.ModelReadFlowError, 'already_used'):
            result.create_audited_read_flow_for_test(enabled=True, audit_owner=gate, **h.options)
        self.assertIsNone(gate._owner)
        self.assertEqual((h.model.calls, h.budget.requests, sink.records), (0, 1, 0))
        await sink.aclose()

    async def test_budget_failure_keeps_actual_original_usage_and_no_formatter(self):
        h = await self.own(limit=10)
        s = await h.flow.run()
        self.assertEqual((h.budget.requests, h.model.calls), (2, 1))
        self.assertEqual(s['budget']['reportedTotalTokensLowerBound'], 15)
        self.assertFalse(s['previewStarted'])
        self.assertFalse(s['previewAvailable'])
        await h.close()
        self.assertEqual(self.projection(h)['delivery'], 'revoked')

    async def test_formatter_failure_is_audited_without_any_preview_or_retry(self):
        h = await self.own()
        with patch.object(h.flow, '_preview_work', side_effect=OSError('own fault text must not leak')):
            self.assertEqual((await h.flow.run())['code'], 'preview_failed')
        self.assertEqual(h.model.calls, 1)
        await h.close()
        p = self.projection(h)
        self.assertEqual(p['delivery'], 'revoked')
        self.assertNotIn('own fault', h.sink.data.decode())
        self.assertNotIn('own fault', result.project_audited_result(h.flow).decode())

    async def test_cancelled_run_observer_retains_original_ack_job_until_close(self):
        event = asyncio.Event()
        h = await self.own(sink_options={'gates': {'accepted': event}})
        task = asyncio.create_task(h.flow.run())
        await self.wait_stage(h, 'accepted')
        task.cancel()
        self.assertEqual((await task)['code'], 'cancelled')
        self.assertEqual((await h.flow.aclose(0))['cleanup'], 'pending')
        self.assertEqual(h.model.calls, 0)
        event.set()
        await h.close()
        p = self.projection(h)
        self.assertTrue(p['closedMetadataVerified'])
        self.assertEqual(p['stopReason'], 'cancelled')
        self.assertEqual(p['usage']['requestsReserved'], 1)
