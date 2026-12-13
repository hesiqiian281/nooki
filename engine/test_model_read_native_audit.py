"""Serial MR5 owned Windows IO and process proofs; never real user data/API."""
import asyncio
import io
import json
from pathlib import Path
import sys
import threading
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from core import model_read_audit as audit
from core import model_read_contract as data
from core import model_read_flow as flow
from core import model_read_native_audit as native
from core import model_read_result as result
from core.computer_run_budget import ComputerRunBudget


class NativeDataTests(unittest.TestCase):
    def test_runtime_is_project_attested_base_not_a_caller_executable(self):
        self.assertEqual(native.installed_base_python(), Path(sys._base_executable).resolve())
        with patch.object(sys, '_base_executable', str(native.ROOT/'.runtime-cache/not-configured.exe')), self.assertRaises(audit.ReadAuditError):
            native.installed_base_python()

    def test_defaults_off_do_not_touch_paths_processes_or_sources(self):
        with patch.object(native.subprocess, 'Popen', side_effect=AssertionError('unexpected')), patch.object(native, 'verify_storage_sources', side_effect=AssertionError('unexpected')):
            self.assertIsNone(native.create_native_audited_read_flow_for_test(budget=object()))
            self.assertIsNone(native.capture_owned_store(host_path=object()))
        with self.assertRaises(audit.ReadAuditError):
            native.create_native_audited_read_flow_for_test(enabled=1)

    def test_storage_spi_hashes_and_fixed_scope(self):
        self.assertTrue(native.verify_storage_sources())
        with patch.dict(native.PINS, project_read_copy_audit='0'*64), self.assertRaises(audit.ReadAuditError):
            native.verify_storage_sources()
        for p in ('C:/Users/not-a-source', str(native.ROOT), str(native.ROOT/'.runtime-cache/wrong-prefix')):
            with self.subTest(p=p), patch.object(native, 'verify_storage_sources', side_effect=AssertionError('no path admission')), self.assertRaises(audit.ReadAuditError):
                native.capture_owned_store(enabled=True, host_path=p)
        with self.assertRaises(audit.ReadAuditError):
            native.capture_owned_store(enabled=True, host_path=str(native.ROOT), fault=[])

    def test_wire_is_bounded_canonical_not_duplicate_or_old_protocol_data(self):
        self.assertEqual(native.decode_frame(b'{"n":1}\n'), {'n': 1})
        for raw in (b'{"n":1,"n":1}\n', b'{ "n":1}\n', b'{"n":NaN}\n', b'{}', b'\xff\n', b'x'*8193):
            with self.subTest(raw=raw[:20]), self.assertRaises(audit.ReadAuditError):
                native.decode_frame(raw)
        with patch.object(sys, 'argv', ['worker']):
            self.assertEqual(native.run_owned_worker(), 2)

    def test_rpc_does_not_relax_pid_nonce_or_bool_sequence_for_redirectors(self):
        for change in ({}, {'pid': 8}, {'nonce': '0'*48}, {'sequence': False}, {'protocol': 'local-copy-audit-pipe-v1'}):
            sink = native.OwnedWindowsAuditSinkForTest(object(), 'a'*48, 'none')
            sink._process = SimpleNamespace(pid=7, stdin=io.BytesIO(), poll=lambda: None)
            reply = dict(protocol=native.PROTOCOL, nonce=sink._nonce, requestId='d'*48, sequence=0, pid=7, ok=True, code='ready', ack=None,
                status=dict(records=0, committedBytes=0, sha256=audit.digest(b''), failed=False, closed=False, terminal=False,
                    ownedHandles=1, cleanup='pending', capacity=94208, productionReady=False))
            reply.update(change)
            sink._out.put(reply)
            with patch.object(native.secrets, 'token_hex', return_value='d'*48):
                if change:
                    with self.subTest(change=change), self.assertRaises(audit.ReadAuditError):
                        sink._rpc('init', None, .01)
                else:
                    self.assertEqual(sink._rpc('init', None, .01)['code'], 'ready')


class NativeJoinedTests(unittest.IsolatedAsyncioTestCase):
    async def own(self, *, fault='none', response_gate=None, lifetime=10.):
        budget = ComputerRunBudget(3, max_output_tokens=256, clock=time.monotonic)
        prior = budget.reserve([{'role': 'user', 'content': 'owned prior'}], semantic=True)
        budget.report_usage(prior, {'prompt_tokens': 2, 'completion_tokens': 1, 'total_tokens': 3})
        budget.complete_request(prior)
        request = data.create_synthetic_read_request(enabled=True,
            binding=dict(taskRef='a'*48, captureRef='b'*48, budgetOwnerRef='c'*48, generation=1, policyRevision='p1', recipientRevision='r1'),
            goal='Own complete text proposal.', files=[{'path': 'README.md', 'content': 'OWN_SOURCE_ONLY\n'}], max_output_tokens=256)
        meta = data.synthetic_request_metadata(request)
        content = dict(version=data.PROPOSAL, inputDigest=meta['inputDigest'], analysis='OWN_ANALYSIS_ONLY',
            changes=[dict(path='README.md', baseHash=meta['selectedFiles'][0]['baseHash'], replacement='OWN_NEW_ONLY\n')])
        response = dict(id='own-mr5', object='chat.completion', model='deepseek-flash',
            choices=[dict(index=0, finish_reason='stop', message=dict(role='assistant', content=json.dumps(content)))],
            usage=dict(prompt_tokens=10, completion_tokens=2, total_tokens=12))
        model = flow.create_fixed_read_model_for_test(enabled=True, request_hash=meta['requestHash'],
            response=json.dumps(response).encode(), response_gate=response_gate)
        context = dict(request=request, budget=budget, revision='mr5-r1', enabled=True)
        owner = native.create_native_audited_read_flow_for_test(enabled=True, fault=fault, request=request, budget=budget,
            model=model, context=context, deadline=time.monotonic()+lifetime, expires_at_ms=int((time.time()+lifetime)*1000))
        self.addAsyncCleanup(self.close, owner)
        return owner, model, budget, context

    async def close(self, owner):
        s = await owner.aclose(1)
        # Continue only the original retained close observer, never new IO/work.
        if s.get('auditClosePending'):
            await asyncio.wait({owner._audit_close_task}, timeout=4)
            s = await owner.aclose(0)
        return s

    def metadata(self, owner):
        return json.loads(result.project_audited_result(owner))

    def evidence(self, owner, label):
        sink = owner._audit._sink
        report = sink.evidence_for_test()
        report.update(label=label, metadata=self.metadata(owner))
        if report['stage'] and sink.closed:
            p = native.ROOT/report['stage']/(report['runId']+'.jsonl')
            if p.exists():
                self.assertEqual(p.parent, sink._stage)
                raw = p.read_bytes()  # exact file created by this case, after process close
                report.update(savedBytes=len(raw), savedSha256=audit.digest(raw), matchedAcknowledgedPrefix=raw == sink.data)
        print('MR5_OWNED_CASE '+json.dumps(report, sort_keys=True), flush=True)
        return report

    async def test_normal_real_flush_readback_ack_and_actual_child_close(self):
        owner, model, budget, _ = await self.own()
        self.assertFalse(owner.status()['audit']['nativeWorkerStarted'])
        s = await owner.run()
        if s['code'] != 'preview_verified':
            print('MR5_FIRST_FAILURE '+json.dumps(owner._audit._sink.evidence_for_test(), sort_keys=True), flush=True)
        self.assertEqual(s['code'], 'preview_verified')
        self.assertEqual(json.loads(owner.preview_bytes())['changedFiles'], 1)
        self.assertEqual((model.calls, budget.requests), (1, 2))
        self.assertEqual(budget.snapshot()['reportedTotalTokensLowerBound'], 15)
        self.assertEqual(self.metadata(owner)['delivery'], 'live_preview')
        closed = await self.close(owner)
        self.assertEqual(closed['cleanup'], 'complete')
        p = self.metadata(owner)
        self.assertTrue(p['closedMetadataVerified'])
        self.assertFalse(p['durableAuditVerified'])
        self.assertFalse(p['productionReady'])
        e = self.evidence(owner, 'normal')
        self.assertEqual(e['exitCode'], 0)
        self.assertTrue(e['processCloseVerified'])
        self.assertTrue(e['closeAcknowledged'])
        self.assertEqual(e['readerThreads'], 0)
        self.assertEqual(e['native']['ownedHandles'], 0)
        self.assertEqual(e['native']['records'], 9)
        self.assertTrue(e['matchedAcknowledgedPrefix'])
        raw = owner._audit.inspect_for_test()
        for marker in ('OWN_SOURCE_ONLY', 'OWN_NEW_ONLY', 'OWN_ANALYSIS_ONLY'):
            self.assertNotIn(marker, raw.decode())

    async def test_actual_short_write_and_injected_flush_readback_ack_faults_do_not_dispatch(self):
        for fault in ('short_write', 'flush', 'readback', 'after_write', 'wrong_ack'):
            owner, model, budget, _ = await self.own(fault=fault)
            self.assertEqual((await owner.run())['code'], 'audit_failed', fault)
            self.assertEqual((model.calls, budget.requests), (0, 1))
            s = await self.close(owner)
            self.assertEqual(s['cleanup'], 'complete', fault)
            self.assertTrue(s['audit']['failed'])
            self.assertFalse(self.metadata(owner)['closedMetadataVerified'])
            e = self.evidence(owner, fault)
            self.assertTrue(e['processCloseVerified'])
            self.assertEqual(e['readerThreads'], 0)
            self.assertFalse(e['closeAcknowledged'])

    async def test_close_ack_missing_lease_failure_and_abrupt_exit_never_verify_final_metadata(self):
        for fault in ('close_ack_missing', 'close_fail', 'exit_before_close'):
            owner, model, _, _ = await self.own(fault=fault)
            self.assertEqual((await owner.run())['code'], 'preview_verified')
            self.assertEqual(model.calls, 1)
            s = await self.close(owner)
            self.assertEqual(s['cleanup'], 'complete')  # exact OS exit/stdout/stderr/thread proof, not a good audit
            p = self.metadata(owner)
            self.assertFalse(p['closedMetadataVerified'])
            self.assertEqual(p['primaryCode'], 'audit_failed')
            e = self.evidence(owner, fault)
            self.assertTrue(e['processCloseVerified'])
            self.assertFalse(e['closeAcknowledged'])
            self.assertEqual(e['readerThreads'], 0)

    async def test_cancel_inflight_model_preserves_original_usage_then_closes_native_owner(self):
        gate = asyncio.Event()
        owner, model, budget, _ = await self.own(response_gate=gate)
        task = asyncio.create_task(owner.run())
        await asyncio.wait_for(model.started.wait(), timeout=4)
        owner.cancel()
        await task
        self.assertEqual((await owner.aclose(0))['cleanup'], 'pending')
        gate.set()
        s = await self.close(owner)
        self.assertEqual(s['cleanup'], 'complete')
        self.assertEqual((model.calls, budget.requests, budget.snapshot()['reportedTotalTokensLowerBound']), (1, 2, 15))
        self.assertEqual(self.metadata(owner)['delivery'], 'revoked')
        self.assertTrue(self.metadata(owner)['closedMetadataVerified'])
        self.evidence(owner, 'cancel-late')

    async def test_close_observer_cancel_retains_actual_native_close_thread(self):
        owner, _, _, _ = await self.own()
        await owner.run()
        entered, release = threading.Event(), threading.Event()
        original = owner._audit._sink._close
        def held_close():
            entered.set()
            if not release.wait(2):
                raise AssertionError('own close gate not released')
            return original()
        with patch.object(owner._audit._sink, '_close', side_effect=held_close):
            task = asyncio.create_task(owner.aclose(1))
            try:
                self.assertTrue(await asyncio.to_thread(entered.wait, 1))
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertTrue(owner.status()['auditClosePending'])
                self.assertFalse(owner._audit._sink.closed)
            finally:
                release.set()
            s = await self.close(owner)
        self.assertEqual(s['cleanup'], 'complete')
        self.assertTrue(self.metadata(owner)['closedMetadataVerified'])
        self.evidence(owner, 'cancel-close-observer')

    async def test_expired_before_run_does_not_launch_audit_or_model(self):
        owner, model, budget, _ = await self.own(lifetime=.02)
        await asyncio.sleep(.03)
        self.assertEqual((await owner.run())['code'], 'expired')
        self.assertEqual((model.calls, budget.requests), (0, 1))
        s = await self.close(owner)
        self.assertFalse(s['audit']['nativeWorkerStarted'])
        self.assertEqual(s['cleanup'], 'complete')
        self.evidence(owner, 'expired-before-start')

    async def test_unexpected_owned_worker_exit_revokes_live_preview_without_replay(self):
        owner, model, budget, _ = await self.own()
        await owner.run()
        sink = owner._audit._sink
        sink._forced = True
        sink._process.kill()  # only the exact process created in this case
        await asyncio.to_thread(sink._process.wait, 2)
        p = self.metadata(owner)
        self.assertEqual(p['delivery'], 'revoked')
        self.assertEqual(p['primaryCode'], 'audit_failed')
        self.assertEqual((model.calls, budget.requests), (1, 2))
        await self.close(owner)
        self.assertFalse(self.metadata(owner)['closedMetadataVerified'])
        self.evidence(owner, 'unexpected-exit')
