"""R2-B fixed profile and failure latch tests, fake native ports only."""
import copy
import hashlib
import unittest
from unittest.mock import patch

from core import project_read_copy_audit as api
from core import local_agent_audit_windows as abi


def record(seq=1, stage='accepted', op='begin', used=0, digest=None):
    return {'version': 'local-copy-parent-audit-v1', 'runId': 'a'*48, 'sequence': seq, 'stage': stage,
            'operation': op, 'actionsUsed': used, 'expiresAtMs': 1900000000000, 'scopeDigest': digest,
            'io': {'readBytes': 0, 'physicalReadUpperBound': 0, 'readCalls': 0, 'openAttempts': 0, 'readBytesUnknown': False}}


class Native:
    def __init__(self):
        self.data = b''
        self.closes = []
        self.writes = self.flushes = self.reads = 0
        self.fault = None

    def open(self, name, *, root=None, directory=False):
        return 'root' if directory else 'file'

    def identity(self, handle, *, directory):
        return (1, 1, 1 if directory else 2, 2 if self.fault == 'link' and not directory else 1)

    def local_ntfs(self, handle):
        if self.fault == 'filesystem':
            raise ValueError()

    def reserved(self, handle):
        if self.fault == 'allocation':
            raise ValueError()

    def write(self, handle, data):
        self.writes += 1
        self.data += data if self.fault != 'short' else data[:-1]
        return len(data) if self.fault != 'short' else len(data)-1

    def flush(self, handle):
        self.flushes += 1
        if self.fault == 'flush':
            raise ValueError()

    def readback(self, handle, size):
        self.reads += 1
        return b'X'+self.data[1:] if self.fault == 'readback' else self.data

    def close(self, handle):
        self.closes.append(handle)
        if self.fault == 'close':
            raise ValueError()


class CopyAuditTests(unittest.TestCase):
    def setUp(self):
        self.before = dict(abi._OWNED)

    def tearDown(self):
        # Fake leases only; never provide a reset API in production.
        abi._OWNED.clear()
        abi._OWNED.update(self.before)

    def store(self, fault=None):
        native = Native()
        native.fault = fault
        with patch.object(api, '_CopyNative', return_value=native):
            store = api.capture_copy_audit(enabled=True, host_path=r'D:\SyntheticAudit')
        self.addCleanup(store.close)
        return store, native

    def test_default_off_before_native_path(self):
        with patch.object(api, '_CopyNative', side_effect=AssertionError()):
            self.assertIsNone(api.capture_copy_audit(host_path=object()))
            with self.assertRaises(ValueError):
                api.capture_copy_audit(enabled=1)

    def test_old_profile_capacity_and_access_unchanged(self):
        self.assertEqual(abi._CAPACITY, 8192)
        self.assertEqual(abi._Native._capacity, 8192)
        self.assertEqual(abi._Native._file_access, 0x40000000 | 0x80 | 0x00100000)
        self.assertEqual(api._CopyNative._capacity, 94208)
        self.assertEqual(api._CopyNative._file_access, 0xc0000000 | 0x80 | 0x00100000)

    def test_write_flush_full_readback_precedes_ack(self):
        store, native = self.store()
        raw = record()
        ack = store.append(raw)
        self.assertEqual(ack['digest'], hashlib.sha256(api.canonical(raw)).hexdigest())
        self.assertEqual((native.writes, native.flushes, native.reads), (1, 1, 1))
        self.assertEqual(store.status()['committedBytes'], len(native.data))
        self.assertFalse(store.status()['terminal'])
        store.append(record(2, 'closing', 'lifecycle'))
        self.assertTrue(store.close())
        self.assertTrue(store.status()['terminal'])
        self.assertEqual(store.status()['ownedHandles'], 0)

    def test_max_30_actions_and_closed_record_fit_reserved_capacity(self):
        store, native = self.store()
        store.append(record())
        seq, digest = 1, None
        for used in range(1, 31):
            op = 'select_scope' if used == 1 else 'metadata'
            seq += 1
            store.append(record(seq, 'reserved', op, used, digest))
            digest = 'b'*64
            seq += 1
            store.append(record(seq, 'settled', op, used, digest))
        store.append(record(seq+1, 'closing', 'lifecycle', 30, digest))
        self.assertEqual(store.status()['records'], 62)
        self.assertGreater(len(native.data), 8192)
        self.assertLessEqual(len(native.data), api.CAPACITY)
        count = native.writes
        with self.assertRaises(ValueError):
            store.append(record(seq+2, 'reserved', 'metadata', 31, digest))
        self.assertEqual(native.writes, count)

    def test_short_write_is_not_completed_by_retry(self):
        store, native = self.store('short')
        with self.assertRaises(ValueError):
            store.append(record())
        self.assertEqual(native.writes, 1)
        self.assertEqual(native.flushes, 0)
        self.assertEqual(store.status()['records'], 0)
        self.assertTrue(store.status()['failed'])
        self.assertTrue(store.close())

    def test_flush_and_readback_faults_never_ack_or_reset_failure(self):
        for fault in ['flush', 'readback']:
            store, native = self.store(fault)
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                store.append(record())
            self.assertEqual(store.status()['committedBytes'], 0)
            native.fault = None
            with self.assertRaises(ValueError):
                store.append(record())
            self.assertTrue(store.close())
            self.assertTrue(store.status()['failed'])

    def test_copy_store_cannot_close_or_write_original(self):
        store, native = self.store()
        store.append(record())
        copied = copy.copy(store)
        for f in [copied.close, copied.status, lambda: copied.append(record())]:
            with self.assertRaises(ValueError):
                f()
        self.assertEqual(native.closes, [])

    def test_close_uncertain_remains_owned_and_is_not_retried(self):
        store, native = self.store()
        store.append(record())
        native.fault = 'close'
        self.assertFalse(store.close())
        self.assertEqual(store.status()['cleanup'], 'unknown')
        calls = len(native.closes)
        self.assertFalse(store.close())
        self.assertEqual(len(native.closes), calls)

    def test_file_preallocation_or_link_failure_closes_owned_handles(self):
        for fault in ['allocation', 'link']:
            store, _ = self.store(fault)
            with self.subTest(fault=fault), self.assertRaises(ValueError):
                store.append(record())
            self.assertTrue(store.close())

    def test_existing_root_must_be_supported_before_file_creation(self):
        native = Native()
        native.fault = 'filesystem'
        with patch.object(api, '_CopyNative', return_value=native), self.assertRaises(ValueError):
            api.capture_copy_audit(enabled=True, host_path=r'D:\SyntheticAudit')
        self.assertEqual(native.writes, 0)
        self.assertEqual(native.closes, ['root'])

    def test_exact_no_source_text_or_paths_in_audit(self):
        for key in ['path', 'content', 'rootPath', 'metadata', 'approved', 'model', 'previousHash']:
            store, native = self.store()
            raw = record()
            raw[key] = 'synthetic-only'
            with self.subTest(key=key), self.assertRaises(ValueError):
                store.append(raw)
            self.assertEqual(native.writes, 0)

    def test_wrong_run_sequence_expiry_and_order_refused(self):
        for key, value in [('runId', 'b'*48), ('sequence', 3), ('expiresAtMs', 1900000000001), ('stage', 'settled'), ('actionsUsed', 2)]:
            store, native = self.store()
            store.append(record())
            raw = record(2, 'reserved', 'select_scope', 1)
            raw[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                store.append(raw)
            self.assertEqual(native.writes, 1)

    def test_pending_step_prevents_closing_and_parallel_reserve(self):
        for stage, op, used in [('closing', 'lifecycle', 1), ('reserved', 'metadata', 2)]:
            store, _ = self.store()
            store.append(record())
            store.append(record(2, 'reserved', 'select_scope', 1))
            with self.assertRaises(ValueError):
                store.append(record(3, stage, op, used))

    def test_scope_cannot_change_after_first_settlement(self):
        store, _ = self.store()
        store.append(record())
        store.append(record(2, 'reserved', 'select_scope', 1))
        store.append(record(3, 'settled', 'select_scope', 1, 'b'*64))
        with self.assertRaises(ValueError):
            store.append(record(4, 'reserved', 'metadata', 2, 'c'*64))

    def test_withheld_unknown_is_monotone_and_not_business_success(self):
        store, _ = self.store()
        store.append(record())
        store.append(record(2, 'reserved', 'select_scope', 1))
        raw = record(3, 'withheld', 'select_scope', 1)
        raw['io']['readBytesUnknown'], raw['io']['physicalReadUpperBound'] = True, 524288
        store.append(raw)
        end = record(4, 'closing', 'lifecycle', 1)
        with self.assertRaises(ValueError):
            store.append(end)

    def test_terminal_and_replay_never_write(self):
        store, native = self.store()
        store.append(record())
        store.append(record(2, 'closing', 'lifecycle'))
        with self.assertRaises(ValueError):
            store.append(record(3, 'reserved', 'select_scope', 1))
        self.assertEqual(native.writes, 2)


if __name__ == '__main__':
    unittest.main()
