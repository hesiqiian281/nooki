"""MR4 exact metadata and fixed memory ACK tests. No disk or model transport."""
import asyncio
import copy
import json
import unittest

from core import model_read_audit as api


def record(sequence=1, stage='accepted', facts=None):
    return dict(version=api.VERSION, runId='a'*48, sequence=sequence, stage=stage,
                requestHash='b'*64, inputDigest='c'*64, facts={'syntheticOnly': True} if facts is None else facts)


def prefix():
    return [record(), record(2, 'request_frozen', dict(contextHash='d'*64, expiresAtMs=1010000, maxOutputTokens=256)),
        record(3, 'attempt_reserved', dict(reservation=2, priorRequests=1, requestsReserved=2)),
        record(4, 'dispatch_intent', dict(reservation=2))]


class AuditContractTests(unittest.TestCase):
    def accept(self, rows):
        state = previous = None
        for row in rows:
            state = api.validate_record(row, previous, state)
            previous = row
        return previous, state

    def test_default_off_and_exact_sink_identity(self):
        self.assertIsNone(api.create_memory_audit_sink_for_test(gates=object()))
        self.assertIsNone(api.create_memory_read_audit_for_test(sink=object()))
        with self.assertRaises(api.ReadAuditError):
            api.create_memory_read_audit_for_test(enabled=True, sink=object(), run_id='a'*48, request_hash='b'*64, input_digest='c'*64)
        for v in (None, 1, 'yes'):
            with self.subTest(v=v), self.assertRaises(api.ReadAuditError):
                api.create_memory_audit_sink_for_test(enabled=v)

    def test_extra_content_fields_and_unknown_or_old_versions_rejected(self):
        for field in ('body', 'diff', 'path', 'exception', 'credential', 'futureExit'):
            bad = record()
            bad['facts'][field] = 'owned-sentinel'
            with self.subTest(field=field), self.assertRaises(api.ReadAuditError):
                self.accept([bad])
        for value in ('local-agent-audit-v2', 'local-copy-parent-view-audit-v1', None):
            bad = record()
            bad['version'] = value
            with self.assertRaises(api.ReadAuditError):
                self.accept([bad])

    def test_sequence_identity_and_boolean_counter_are_not_coerced(self):
        rows = prefix()
        for field, value in [('sequence', True), ('sequence', 0), ('sequence', 17), ('runId', 'f'*48), ('requestHash', 'f'*64), ('inputDigest', 'f'*64)]:
            bad = copy.deepcopy(rows)
            bad[1][field] = value
            with self.subTest(field=field, value=value), self.assertRaises(api.ReadAuditError):
                self.accept(bad)
        rows[2]['facts']['reservation'] = True
        with self.assertRaises(api.ReadAuditError):
            self.accept(rows)

    def test_model_and_work_cannot_settle_before_original_intent(self):
        rows = prefix()[:3]
        facts = dict(reservation=2, started=True, usageState='observed', promptTokens=13, completionTokens=2, totalTokensLowerBound=15, modelClosed=True)
        with self.assertRaises(api.ReadAuditError):
            self.accept(rows+[record(4, 'model_settled', facts)])
        with self.assertRaises(api.ReadAuditError):
            self.accept(prefix()+[record(5, 'work_settled', dict(modelClosed=True, formatterClosed=True, dataReleased=True, pendingJobs=0))])

    def test_only_once_stop_and_late_settlement_never_propose(self):
        rows = prefix()+[record(5, 'stop', dict(reason='cancelled', started=True)),
            record(6, 'late_settled', dict(reservation=2, started=True, usageState='observed', promptTokens=13, completionTokens=2, totalTokensLowerBound=15, modelClosed=True))]
        self.accept(rows)
        for stage, facts in [('stop', dict(reason='expired', started=True)), ('proposal_validated', dict(proposalHash='e'*64, changedFiles=1)),
                             ('closing', dict(operationCode='cancelled', stopReason='cancelled', modelOutcomeUnknown=False))]:
            with self.subTest(stage=stage), self.assertRaises(api.ReadAuditError):
                self.accept(rows+[record(7, stage, facts)])

    def test_log_actual_envelope_boundary_and_total_capacity(self):
        r = record()
        base = api.log_line(r, b'')
        # Exercise final byte encoder independently of semantic row admission.
        sized = {'padding': 'a'*(1024-len(api.log_line({'padding': ''}, b'')))}
        self.assertEqual(len(api.log_line(sized, b'')), 1024)
        sized['padding'] += 'a'
        with self.assertRaises(api.ReadAuditError):
            api.log_line(sized, b'')
        self.assertLess(len(base), 1024)
        self.assertLessEqual(len(api.log_line(r, b'a'*(api.MAX_BYTES-len(base)))), 1024)
        with self.assertRaises(api.ReadAuditError):
            api.log_line(r, b'a'*(api.MAX_BYTES-len(base)+1))

    def test_worst_case_valid_model_line_within_frozen_limit(self):
        r = record(16, 'late_settled', dict(reservation=9007199254740991, started=True, usageState='observed',
            promptTokens=9007199254740991, completionTokens=9007199254740991, totalTokensLowerBound=9007199254740991, modelClosed=True))
        self.assertLessEqual(len(api.log_line(r, b'')), 1024)
        with self.assertRaises(api.ReadAuditError):
            api.canonical({'n': float('nan')})

    def test_closing_cannot_invent_preview_or_change_first_stop_reason(self):
        rows = prefix()+[record(5, 'stop', {'reason': 'cancelled', 'started': False}),
            record(6, 'late_settled', {'reservation': 2, 'started': False, 'usageState': 'missing',
                'promptTokens': 2, 'completionTokens': 1, 'totalTokensLowerBound': 3, 'modelClosed': True}),
            record(7, 'work_settled', {'modelClosed': True, 'formatterClosed': True, 'dataReleased': True, 'pendingJobs': 0})]
        for code, reason in [('preview_verified', 'cancelled'), ('cancelled', 'none'), ('cancelled', 'expired')]:
            with self.subTest(code=code, reason=reason), self.assertRaises(api.ReadAuditError):
                self.accept(rows+[record(8, 'closing', {'operationCode': code, 'stopReason': reason, 'modelOutcomeUnknown': False})])

    def test_late_settlement_cannot_turn_zero_start_stop_into_sent(self):
        rows = prefix()+[record(5, 'stop', {'reason': 'cancelled', 'started': False})]
        with self.assertRaises(api.ReadAuditError):
            self.accept(rows+[record(6, 'late_settled', {'reservation': 2, 'started': True, 'usageState': 'observed',
                'promptTokens': 13, 'completionTokens': 2, 'totalTokensLowerBound': 15, 'modelClosed': True})])


class MemoryAckTests(unittest.IsolatedAsyncioTestCase):
    def own(self, **options):
        sink = api.create_memory_audit_sink_for_test(enabled=True, **options)
        gate = api.create_memory_read_audit_for_test(enabled=True, sink=sink, run_id='a'*48, request_hash='b'*64, input_digest='c'*64)
        owner = object()
        gate.bind(owner, object(), object(), dict(requestHash='b'*64, inputDigest='c'*64))
        return sink, gate

    async def test_ack_row_clone_replay_and_cross_issuer_rejected(self):
        sink, gate = self.own()
        await gate.emit('accepted', dict(syntheticOnly=True))
        for clone in (True, {}, object()):
            with self.assertRaises(api.ReadAuditError):
                await sink.commit(clone)
        with self.assertRaises(api.ReadAuditError):
            await gate.emit('accepted', dict(syntheticOnly=True))
        self.assertTrue(gate.status()['failed'])
        self.assertEqual(sink.records, 1)
        await sink.aclose()

    async def test_ack_tamper_and_after_write_failure_are_sticky_no_retry(self):
        for fault in ('reject', 'after_write', 'wrong_digest', 'wrong_sequence', 'wrong_run', 'wrong_issuer', 'sync_true'):
            sink, gate = self.own(faults={'accepted': fault})
            with self.subTest(fault=fault), self.assertRaises(api.ReadAuditError):
                await gate.emit('accepted', dict(syntheticOnly=True))
            self.assertEqual(gate.status()['acknowledgedRecords'], 0)
            self.assertEqual(sink.records, 0 if fault == 'reject' else 1)
            with self.assertRaises(api.ReadAuditError):
                await gate.emit('accepted', dict(syntheticOnly=True))
            await sink.aclose()

    async def test_pending_actual_commit_serialization_and_no_raw_contents(self):
        event = asyncio.Event()
        sink, gate = self.own(gates={'accepted': event})
        job = asyncio.create_task(gate.emit('accepted', dict(syntheticOnly=True)))
        await asyncio.sleep(0)
        self.assertTrue(gate.status()['pending'])
        self.assertEqual(gate.status()['acknowledgedRecords'], 0)
        event.set()
        await job
        self.assertEqual(gate.status()['acknowledgedRecords'], 1)
        self.assertEqual(json.loads(sink.data)['record']['stage'], 'accepted')
        self.assertFalse(gate.status()['durableAuditVerified'])
        await sink.aclose()
