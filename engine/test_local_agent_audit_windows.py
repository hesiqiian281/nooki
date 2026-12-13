"""ABI and default-off checks for an unassembled native audit draft."""
import ctypes
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

from core import local_agent_audit_windows as audit


class FakeNative:
    def __init__(self):
        self.closes = []
        self.writes = []
        self.flushes = 0
        self.fail_root_info = self.fail_reserve = self.fail_close = self.fail_flush = False
        self.write_result = None
        self.short_write = False
        self.close_result = None

    def open(self, name, *, root=None, directory=False):
        return 'root' if directory else 'file'

    def identity(self, handle, *, directory):
        if directory and self.fail_root_info:
            raise RuntimeError('private path and error')
        return (7, 0, 1 if directory else 2, 1)

    def local_ntfs(self, _handle):
        pass

    def reserved(self, _handle):
        if self.fail_reserve:
            raise RuntimeError('private reserve detail')

    def write(self, _handle, data):
        self.writes.append(data)
        if self.write_result is not None:
            return self.write_result
        return min(2, len(data)) if self.short_write else len(data)

    def flush(self, _handle):
        self.flushes += 1
        if self.fail_flush:
            raise RuntimeError('private disk detail')

    def close(self, handle):
        self.closes.append(handle)
        if self.fail_close:
            raise RuntimeError('private close detail')
        return self.close_result


class AuditNativeDraftTests(unittest.TestCase):
    def test_default_off_cannot_load_native_or_read_host_path(self):
        class Bomb:
            def __str__(self):
                raise AssertionError("disabled path read")
        with patch.object(audit, "_Native", side_effect=AssertionError("disabled native load")):
            self.assertIsNone(audit.capture_root(host_path=Bomb()))
            with self.assertRaisesRegex(audit.AuditError, "audit_enablement_invalid"):
                audit.capture_root(enabled=1)

    @unittest.skipUnless(os.name == "nt", "Windows ABI")
    def test_file_standard_info_matches_windows_boolean_layout(self):
        # Windows BOOLEAN is one byte, unlike the four-byte BOOL. The directory
        # bit must not be folded into DeletePending or read from padding.
        self.assertEqual(ctypes.sizeof(audit._Standard), 24)
        raw = struct.pack("<qqIBBxx", 8192, 0, 1, 0, 1)
        info = audit._Standard.from_buffer_copy(raw)
        self.assertEqual(info.allocation, 8192)
        self.assertEqual(info.delete_pending, 0)
        self.assertEqual(info.directory, 1)

    def test_nonlocal_and_ambiguous_paths_fail_before_native_load(self):
        invalid = [r"\\server\share\audit", r"\\?\C:\audit", r"C:audit", "C:\\audit\\..\\other",
                   "C:\\audit\\file:stream", "C:\\audit\\", "C:\\audit\\dir.", "C:\\audit\\NUL"]
        with patch.object(audit, "_Native", side_effect=AssertionError("invalid path reached native")):
            for path in invalid:
                with self.subTest(path=path), self.assertRaisesRegex(audit.AuditError, "audit_path_invalid"):
                    audit.capture_root(enabled=True, host_path=path)


class AuditRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.native = FakeNative()
        self.loader = patch.object(audit, '_Native', return_value=self.native)
        self.loader.start()
        self.addCleanup(self.loader.stop)
        # Isolate fake ownership failures between cases; production has no reset.
        if hasattr(audit, '_OWNED'):
            self.registry = patch.object(audit, '_OWNED', {})
            self.registry.start()
            self.addCleanup(self.registry.stop)

    def root(self):
        return audit.capture_root(enabled=True, host_path=r'D:\owned-fixture')

    def test_failed_capture_retains_uncertain_root_until_process_exit(self):
        self.native.fail_root_info = self.native.fail_close = True
        with self.assertRaisesRegex(audit.AuditError, '^audit_root_unavailable$'):
            self.root()
        self.assertEqual(self.native.closes, ['root'])
        state = audit.cleanup_state()
        self.assertTrue(state['cleanupPending'])
        self.assertEqual(state['ownedHandles'], 1)
        self.native.fail_root_info = self.native.fail_close = False
        with self.assertRaises(audit.AuditError):
            self.root()
        self.assertEqual(self.native.closes, ['root'])

    def test_failed_child_validation_and_close_cannot_lose_file_handle(self):
        root = self.root()
        self.native.fail_reserve = self.native.fail_close = True
        with self.assertRaisesRegex(audit.AuditError, '^audit_file_unavailable$'):
            root.create_file('a' * 48)
        self.assertTrue(root.status()['fileOpen'])
        self.assertTrue(audit.cleanup_state()['cleanupPending'])
        self.assertFalse(root.close())
        self.assertEqual(self.native.closes, ['file'])

    def test_close_failure_is_not_retried_against_a_reused_numeric_handle(self):
        root = self.root()
        record = root.create_file('a' * 48)
        self.native.fail_close = True
        self.assertFalse(record.close())
        self.native.fail_close = False  # handle may have been closed/reused despite error
        self.assertFalse(record.close())
        self.assertEqual(self.native.closes, ['file'])
        self.assertFalse(record.status()['closed'])
        self.assertFalse(root.close())

    def test_flush_failure_withholds_acknowledgement_and_poison_is_sticky(self):
        root = self.root()
        record = root.create_file('a' * 48)
        self.native.fail_flush = True
        with self.assertRaisesRegex(audit.AuditError, '^audit_unavailable$'):
            record.commit(b'{"owned":true}\n')
        self.assertEqual(record.status()['committedBytes'], 0)
        self.native.fail_flush = False
        with self.assertRaises(audit.AuditError):
            record.commit(b'{"owned":true}\n')
        self.assertEqual(len(self.native.writes), 1)
        self.assertFalse(record.close())  # physically closed, failed result remains
        self.assertTrue(record.status()['closed'])
        self.assertFalse(root.close())

    def test_zero_or_invalid_short_write_never_acknowledges(self):
        for value in [0, -1, True, 1000]:
            with self.subTest(value=value):
                root = self.root()
                record = root.create_file('a' * 48)
                self.native.write_result = value
                with self.assertRaises(audit.AuditError):
                    record.commit(b'{}\n')
                self.assertEqual(record.status()['committedBytes'], 0)
                self.assertTrue(record.status()['failed'])
                record.close()
                root.close()

    def test_short_writes_complete_once_then_sync_before_acknowledgement(self):
        root = self.root()
        record = root.create_file('a' * 48)
        self.native.short_write = True
        self.assertTrue(record.commit(b'{"x":1}\n'))
        self.assertEqual(self.native.writes, [b'{"x":1}\n', b'x":1}\n', b':1}\n', b'}\n'])
        self.assertEqual(self.native.flushes, 1)
        self.assertEqual(record.status()['committedBytes'], 8)
        self.assertTrue(record.close())
        self.assertTrue(root.close())

    def test_live_file_prevents_root_close_and_extra_creation(self):
        root = self.root()
        record = root.create_file('a' * 48)
        self.assertFalse(root.close())
        with self.assertRaises(audit.AuditError):
            root.create_file('b' * 48)
        record.close()
        self.assertFalse(root.close())  # second creation attempt latched failure

    def test_non_boolean_close_acknowledgement_never_releases_ownership(self):
        for value in [False, 1, 'closed']:
            with self.subTest(value=value), patch.object(audit, '_OWNED', {}):
                root = self.root()
                record = root.create_file('a' * 48)
                self.native.close_result = value
                self.assertFalse(record.close())
                self.assertTrue(audit.cleanup_state()['closeFailed'])
                self.assertFalse(record.close())
                self.assertFalse(root.close())

    def test_root_close_failure_never_retries_or_reports_closed(self):
        root = self.root()
        self.native.fail_close = True
        self.assertFalse(root.close())
        self.native.fail_close = False
        self.assertFalse(root.close())
        self.assertEqual(self.native.closes, ['root'])
        self.assertFalse(root.status()['closed'])

    def test_tracking_is_bounded_and_normal_close_frees_slots(self):
        with patch.object(audit, '_MAX_HANDLES', 2):
            root = self.root()
            record = root.create_file('a' * 48)
            with self.assertRaisesRegex(audit.AuditError, '^audit_root_unavailable$'):
                self.root()
            self.assertEqual(audit.cleanup_state()['ownedHandles'], 2)
            self.assertTrue(record.close())
            self.assertTrue(root.close())
            self.assertEqual(audit.cleanup_state()['ownedHandles'], 0)
            later = self.root()
            self.assertTrue(later.close())

    def test_native_open_with_unexpected_success_still_retains_failed_cleanup(self):
        def unexpected(*_args, **_kwargs):
            raise audit._OpenUncertain('unexpected-file')
        self.native.open = unexpected
        self.native.fail_close = True
        with self.assertRaisesRegex(audit.AuditError, '^audit_root_unavailable$'):
            self.root()
        self.assertEqual(self.native.closes, ['unexpected-file'])
        self.assertTrue(audit.cleanup_state()['closeFailed'])

    def test_actual_write_keeps_close_pending_until_thread_finishes(self):
        root = self.root()
        record = root.create_file('a' * 48)
        entered, release = threading.Event(), threading.Event()
        results = []
        original = self.native.write
        def write(handle, data):
            entered.set()
            if not release.wait(5):
                raise AssertionError('owned write timed out')
            return original(handle, data)
        self.native.write = write
        worker = threading.Thread(target=lambda: results.append(record.commit(b'{}\n')))
        worker.start()
        try:
            self.assertTrue(entered.wait(5))
            self.assertTrue(record.status()['busy'])
            self.assertFalse(record.close())
            self.assertFalse(root.close())
            self.assertEqual(audit.cleanup_state()['ownedHandles'], 2)
            self.assertEqual(self.native.closes, [])
        finally:
            release.set()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(results, [True])
        self.assertTrue(record.close())
        self.assertTrue(root.close())

    def test_changed_file_identity_or_link_count_blocks_write(self):
        for identity in [(8, 0, 2, 1), (7, 0, 99, 1), (7, 0, 2, 2)]:
            with self.subTest(identity=identity):
                root = self.root()
                record = root.create_file('a' * 48)
                original = self.native.identity
                self.native.identity = lambda handle, *, directory: original(handle, directory=True) if directory else identity
                try:
                    before = len(self.native.writes)
                    with self.assertRaisesRegex(audit.AuditError, '^audit_unavailable$'):
                        record.commit(b'{}\n')
                    self.assertEqual(len(self.native.writes), before)
                finally:
                    self.native.identity = original
                    record.close()
                    root.close()

    def test_failed_preallocation_closes_child_and_root_without_acknowledgement(self):
        root = self.root()
        self.native.fail_reserve = True
        with self.assertRaisesRegex(audit.AuditError, '^audit_file_unavailable$'):
            root.create_file('a' * 48)
        self.assertFalse(root.status()['fileOpen'])
        self.assertEqual(self.native.closes, ['file'])
        self.assertEqual(self.native.writes, [])
        self.assertFalse(root.close())
        self.assertTrue(root.status()['closed'])
        self.assertEqual(audit.cleanup_state()['ownedHandles'], 0)

    def test_volume_failure_never_creates_a_child_or_leaks_root(self):
        def unsupported(_handle):
            raise RuntimeError('unsupported volume private path')
        self.native.local_ntfs = unsupported
        with self.assertRaisesRegex(audit.AuditError, '^audit_root_unavailable$'):
            self.root()
        self.assertEqual(self.native.closes, ['root'])
        self.assertEqual(self.native.writes, [])
        self.assertEqual(audit.cleanup_state()['ownedHandles'], 0)


@unittest.skipUnless(os.name == 'nt', 'Windows native filesystem')
class AuditWindowsOwnedTests(unittest.TestCase):
    def setUp(self):
        cache = Path(__file__).resolve().parent.parent / '.runtime-cache'
        self.cache = cache.resolve()
        self.owned = Path(tempfile.mkdtemp(prefix='audit-native-owned-', dir=self.cache)).resolve()
        self.assertEqual(self.owned.parent, self.cache)
        self.roots = []
        self.records = []
        self.addCleanup(self.cleanup)

    def cleanup(self):
        for record in reversed(self.records):
            record.close()
            self.assertTrue(record.status()['closed'])
        for root in reversed(self.roots):
            root.close()
            self.assertTrue(root.status()['closed'])
        self.assertEqual(audit.cleanup_state()['ownedHandles'], 0)
        self.assertEqual(self.owned.parent, self.cache)
        self.assertFalse(self.owned.is_symlink())
        shutil.rmtree(self.owned)  # only this test's verified, newly-created root

    def capture(self, path):
        root = audit.capture_root(enabled=True, host_path=str(path))
        self.roots.append(root)
        return root

    def create(self, root, run_id='a' * 48):
        record = root.create_file(run_id)
        self.records.append(record)
        return record

    def junction(self, target, link):
        self.assertTrue(target.is_relative_to(self.owned))
        self.assertTrue(link.is_relative_to(self.owned))
        node = shutil.which('node.exe') or r'D:\chengku2\node\node.exe'
        # No shell, user profile, installation or real directory target.
        child = subprocess.run([node, '-e', "require('fs').symlinkSync(process.argv[1], process.argv[2], 'junction')", str(target), str(link)],
                               capture_output=True, text=True, timeout=10)
        self.assertEqual(child.returncode, 0, child.stderr)

    def test_real_preallocation_sync_and_exclusive_file_handle(self):
        root = self.capture(self.owned)
        record = self.create(root)
        path = self.owned / ('a' * 48 + '.jsonl')
        with self.assertRaises(OSError):
            path.open('rb')
        self.assertFalse(root.close())
        self.assertTrue(record.commit(b'{"owned":true}\n'))
        self.assertTrue(record.close())
        self.assertEqual(path.read_bytes(), b'{"owned":true}\n')
        self.assertTrue(root.close())

    def test_root_path_replaced_after_capture_cannot_redirect_new_file(self):
        old = self.owned / 'old'
        root_path = self.owned / 'root'
        replacement = self.owned / 'replacement'
        root_path.mkdir()
        replacement.mkdir()
        root = self.capture(root_path)
        root_path.rename(old)
        self.junction(replacement, root_path)
        record = self.create(root)
        self.assertTrue(record.commit(b'{}\n'))
        record.close()
        self.assertEqual((old / ('a' * 48 + '.jsonl')).read_bytes(), b'{}\n')
        self.assertEqual(list(replacement.iterdir()), [])

    def test_owned_ancestor_rename_is_denied_and_original_root_remains_usable(self):
        parent = self.owned / 'parent'
        root_path = parent / 'root'
        root_path.mkdir(parents=True)
        root = self.capture(root_path)
        moved = self.owned / 'moved-parent'
        with self.assertRaises(PermissionError):
            parent.rename(moved)
        self.assertFalse(moved.exists())
        record = self.create(root)
        record.commit(b'{}\n')
        record.close()
        self.assertEqual((root_path / ('a' * 48 + '.jsonl')).read_bytes(), b'{}\n')

    def test_initial_leaf_and_intermediate_junctions_are_rejected_before_create(self):
        target = self.owned / 'target'
        child = target / 'child'
        child.mkdir(parents=True)
        link = self.owned / 'link'
        self.junction(target, link)
        for path in (link, link / 'child'):
            with self.subTest(path=path), self.assertRaisesRegex(audit.AuditError, '^audit_root_unavailable$'):
                self.capture(path)
        self.assertEqual(list(child.iterdir()), [])
        self.assertEqual(audit.cleanup_state()['ownedHandles'], 0)

    def test_existing_file_hardlink_or_directory_cannot_be_overwritten(self):
        original = self.owned / 'sentinel'
        original.write_bytes(b'keep-owned-sentinel')
        for kind in ['file', 'hardlink', 'directory', 'junction']:
            directory = self.owned / kind
            directory.mkdir()
            path = directory / ('a' * 48 + '.jsonl')
            if kind == 'file':
                path.write_bytes(b'keep-owned-sentinel')
            elif kind == 'hardlink':
                os.link(original, path)
            elif kind == 'directory':
                path.mkdir()
            else:
                target = self.owned / 'junction-target'
                target.mkdir()
                self.junction(target, path)
            root = self.capture(directory)
            with self.subTest(kind=kind), self.assertRaisesRegex(audit.AuditError, '^audit_file_unavailable$'):
                self.create(root)
            with self.assertRaises(audit.AuditError):
                self.create(root, 'b' * 48)
        self.assertEqual(original.read_bytes(), b'keep-owned-sentinel')
        self.assertEqual((self.owned / 'file' / ('a' * 48 + '.jsonl')).read_bytes(), b'keep-owned-sentinel')
        self.assertEqual(list((self.owned / 'directory' / ('a' * 48 + '.jsonl')).iterdir()), [])
        self.assertEqual(list((self.owned / 'junction-target').iterdir()), [])

    def test_record_limit_is_enforced_without_additional_write(self):
        root = self.capture(self.owned)
        record = self.create(root)
        row = b'x' * 511 + b'\n'
        for _ in range(12):
            self.assertTrue(record.commit(row))
        with self.assertRaisesRegex(audit.AuditError, '^audit_unavailable$'):
            record.commit(b'{}\n')
        self.assertEqual(record.status()['committedBytes'], 6144)
        self.assertFalse(record.close())
        self.assertEqual((self.owned / ('a' * 48 + '.jsonl')).read_bytes(), row * 12)
