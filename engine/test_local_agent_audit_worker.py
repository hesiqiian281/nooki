"""Worker protocol failure paths use only synthetic metadata and native fakes."""
import io
import json
import unittest
from unittest.mock import patch

from core import local_agent_audit_worker as worker
from core import local_agent_audit_windows as native
from test_local_agent_audit_windows import FakeNative

RUN, NONCE = 'a' * 48, 'b' * 48


def row(sequence=1, **extra):
    return json.dumps({'version': 'local-agent-audit-v2', 'runId': RUN, 'seq': sequence,
                       'event': 'accepted', 'model': 0, **extra}, separators=(',', ':'))


def frame(sequence, operation, record=None, **extra):
    return json.dumps({'protocol': worker.PROTOCOL, 'nonce': NONCE, 'sequence': sequence,
                       'operation': operation, 'row': record, **extra}, separators=(',', ':')) + '\n'


class AuditWorkerTests(unittest.TestCase):
    def setUp(self):
        self.port = FakeNative()
        for context in [patch.object(native, '_Native', return_value=self.port), patch.object(native, '_OWNED', {})]:
            context.start()
            self.addCleanup(context.stop)

    def run_owned(self, text):
        output = io.StringIO()
        code = worker.run_worker(io.StringIO(text), output, enabled=True,
                                 host_path=r'D:\owned-fixture', run_id=RUN, nonce=NONCE)
        return code, [json.loads(line) for line in output.getvalue().splitlines()]

    def test_default_off_cannot_read_input_output_or_native(self):
        class Bomb:
            def __getattribute__(self, _name):
                raise AssertionError('disabled IO accessed')
        self.assertEqual(worker.run_worker(Bomb(), Bomb(), host_path=Bomb()), 0)

    def test_fixed_metadata_is_flushed_before_ack_and_close_releases_both(self):
        code, replies = self.run_owned(frame(1, 'append', row()) + frame(2, 'close'))
        self.assertEqual(code, 0)
        self.assertEqual([r['code'] for r in replies], ['ready', 'committed', 'closed'])
        self.assertEqual(self.port.flushes, 1)
        self.assertEqual(self.port.closes, ['file', 'root'])
        self.assertEqual(replies[1]['committedBytes'], len((row() + '\n').encode()))
        self.assertEqual(native.cleanup_state()['ownedHandles'], 0)

    def test_body_path_and_unknown_fields_never_reach_write(self):
        for extra in [{'body': 'synthetic secret text'}, {'path': 'not-a-host-path'}, {'reason': 'private-text'}]:
            with self.subTest(extra=extra):
                before = len(self.port.writes)
                code, replies = self.run_owned(frame(1, 'append', row(**extra)))
                self.assertEqual(code, 2)
                self.assertEqual(replies[-1]['code'], 'audit_unavailable')
                self.assertEqual(len(self.port.writes), before)
                self.assertNotIn('private-text', json.dumps(replies))

    def test_duplicate_or_wrong_identity_or_sequence_is_rejected(self):
        inputs = [frame(2, 'append', row()), frame(1, 'append', row(), nonce='c' * 48),
                  frame(1, 'append', row()).replace('"sequence":1', '"sequence":1,"sequence":1'),
                  frame(1, 'append', row()).replace('"nonce":', '"extra":true,"nonce":')]
        for text in inputs:
            with self.subTest(text=text):
                before = len(self.port.writes)
                code, _ = self.run_owned(text)
                self.assertEqual(code, 2)
                self.assertEqual(len(self.port.writes), before)

    def test_disk_failure_returns_no_committed_ack_and_never_continues(self):
        self.port.fail_flush = True
        code, replies = self.run_owned(frame(1, 'append', row()) + frame(2, 'append', row(2)))
        self.assertEqual(code, 2)
        self.assertEqual([r['code'] for r in replies], ['ready', 'audit_unavailable'])
        self.assertEqual(replies[-1]['committedBytes'], 0)
        self.assertEqual(len(self.port.writes), 1)
        self.assertEqual(self.port.closes, ['file', 'root'])

    def test_close_failure_is_pending_until_worker_process_exits(self):
        self.port.fail_close = True
        code, replies = self.run_owned(frame(1, 'close'))
        self.assertEqual(code, 2)
        self.assertEqual(replies[-1]['code'], 'cleanup_pending')
        self.assertFalse(replies[-1]['ok'])
        self.assertEqual(self.port.closes, ['file'])
        self.assertTrue(native.cleanup_state()['closeFailed'])

    def test_eof_does_not_fabricate_a_terminal_record(self):
        code, replies = self.run_owned(frame(1, 'append', row()))
        self.assertEqual(code, 0)
        self.assertEqual([r['code'] for r in replies], ['ready', 'committed'])
        self.assertNotIn('terminal', b''.join(self.port.writes).decode())

    def test_oversized_or_incomplete_frame_fails_closed(self):
        for text in ['x' * 4097 + '\n', frame(1, 'close').rstrip('\n')]:
            code, replies = self.run_owned(text)
            self.assertEqual(code, 2)
            self.assertEqual(replies[-1]['code'], 'audit_unavailable')
            self.assertEqual(self.port.writes, [])
