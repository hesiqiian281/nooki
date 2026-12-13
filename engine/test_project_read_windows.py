"""PR2 policy/lifecycle tests with fake native ports. No user directory or API."""
from dataclasses import replace
import copy
import hashlib
from pathlib import Path
import threading
import unittest
from unittest.mock import patch

from core import project_read_windows as reader
from core import project_read_owned_fixture as fixtures

NativeABI = reader._Native


class FakeNative:
    def __init__(self):
        self.handles = {}
        self.opens = []
        self.closed = []
        self.reads = []
        self.next_id = 1
        self.offsets = {}
        self.enum_position = {}
        self.data = 'owned 鲸鱼娘\r\n'.encode()
        self.on_open = self.on_info = self.on_read = self.on_close = self.on_enum = None

    def open(self, name, *, root=None, directory=False, body=False, enumerate_dir=False):
        self.opens.append((name, root, directory, body, enumerate_dir))
        full = 'D:' if root is None else self.handles[root]['path'] + '\\' + name
        handle = self.next_id
        self.next_id += 1
        self.handles[handle] = {'path': full, 'directory': directory, 'body': body}
        if self.on_open:
            self.on_open(handle)
        return handle

    def metadata(self, handle):
        row = self.handles[handle]
        digest = hashlib.md5(row['path'].encode(), usedforsecurity=False).digest()
        info = reader.Metadata(7, digest, 0x10 if row['directory'] else 0x20, 0, row['directory'], 1,
                               0 if row['directory'] else len(self.data), 1, 1)
        return self.on_info(handle, info) if self.on_info else info

    def local_ntfs(self, _handle):
        pass

    def enumerate(self, handle, *, restart):
        if self.on_enum:
            return self.on_enum(handle, restart)
        if restart:
            self.enum_position[handle] = 0
        if self.enum_position.get(handle, 0):
            return None
        self.enum_position[handle] = 1
        return [('src', 0x10)] if self.handles[handle]['path'].endswith('project') else [('a.txt', 0x20)]

    def read(self, handle, count):
        self.reads.append((handle, count))
        if self.on_read:
            return self.on_read(handle, count)
        offset = self.offsets.get(handle, 0)
        result = self.data[offset:offset + count]
        self.offsets[handle] = offset + len(result)
        return result

    def close(self, handle):
        self.closed.append(handle)
        if self.on_close:
            return self.on_close(handle)
        return None


class ReaderTests(unittest.TestCase):
    def setUp(self):
        self.native = FakeNative()
        self.now = 1000
        self.cancel = threading.Event()
        self.fixture = fixtures.OwnedFixture()
        fixtures._FIXTURES[self.fixture] = {'claimed': False}
        self.claim = patch.object(fixtures, '_claim', return_value=(Path('D:\\owned\\project'),
            {'src/a.txt': (len(self.native.data), hashlib.sha256(self.native.data).hexdigest())}))
        self.claim.start()
        self.addCleanup(self.claim.stop)
        native = patch.object(reader, '_Native', return_value=self.native)
        native.start()
        self.addCleanup(native.stop)

    def make(self, **change):
        args = dict(enabled=True, fixture=self.fixture, cancelled=self.cancel, expires_at_ms=9000,
                    parent_guard=lambda: True, clock=lambda: self.now)
        args.update(change)
        return reader.create_owned_windows_reader_for_test(**args)

    def failed(self, expected, **change):
        obj = self.make(**change)
        result = obj.capture()
        self.assertFalse(result['ok'])
        self.assertEqual(result['code'], expected)
        self.assertIsNone(result['files'])
        self.assertEqual(obj.status()['cleanup'], 'complete')
        self.assertEqual(len(self.native.closed), len(set(self.native.closed)))
        return obj

    def test_default_off_calls_no_native_factory_and_ignores_missing_arguments(self):
        self.assertIsNone(reader.create_owned_windows_reader_for_test())
        reader._Native.assert_not_called()
        self.assertIsNone(fixtures.create_owned_fixture_for_test())
        with self.assertRaisesRegex(reader.ReadError, '^enablement_invalid$'):
            reader.create_owned_windows_reader_for_test(enabled=1)

    def test_copied_fixture_or_caller_root_never_reaches_native(self):
        with self.assertRaisesRegex(reader.ReadError, '^arguments_invalid$'):
            self.make(fixture={'path': 'D:\\real-user'})
        with self.assertRaises(TypeError):
            self.make(host_path='D:\\real-user')
        reader._Native.assert_not_called()

    def test_success_uses_metadata_before_read_relative_single_names_and_closes_all(self):
        obj = self.make()
        result = obj.capture()
        self.assertTrue(result['ok'])
        self.assertEqual(result['files'][0]['bytes'], self.native.data)
        self.assertEqual(obj.status()['readBytes'], len(self.native.data))
        self.assertEqual(obj.status()['cleanup'], 'complete')
        self.assertEqual(obj.status()['ownedHandles'], 0)
        self.assertTrue(all('\\' not in name and '/' not in name for name, root, *_ in self.native.opens if root is not None))
        self.assertEqual(sum(body for _, _, _, body, _ in self.native.opens), 1)
        self.assertEqual(len(self.native.closed), len(self.native.handles))

    def test_limits_are_frozen_not_renderer_editable(self):
        with self.assertRaises(TypeError):
            reader.LIMITS['physicalBytes'] = 9999999

    def test_copy_of_reader_is_not_an_owner_and_cannot_close_original_handles(self):
        obj = self.make()
        copied = copy.copy(obj)
        for method in [copied.capture, copied.close, copied.status]:
            with self.assertRaisesRegex(reader.ReadError, '^reader_invalid$'):
                method()
        self.assertTrue(obj.capture()['ok'])

    def test_unrecognized_native_error_is_sanitized(self):
        def info(_h, _v):
            raise reader.ReadError('D:\\private\\details')
        self.native.on_info = info
        self.failed('source_unavailable')

    def test_truncated_or_malformed_directory_buffer_is_rejected(self):
        for payload in [b'', bytes(103), bytes(8192)]:
            with self.assertRaisesRegex(reader.ReadError, '^enumeration_invalid$'):
                reader._parse_directory(payload)

    def test_native_open_preserves_no_follow_no_recall_and_metadata_never_requests_body_or_execute(self):
        native = NativeABI.__new__(NativeABI)
        calls = []
        def create(handle, access, _attrs, io, _allocation, attributes, share, disposition, options, _ea, _size):
            calls.append((access, attributes, share, disposition, options))
            handle._obj.value = 123
            io._obj.information = 1
            return 0
        native.create = create
        native.open('child', root=100, directory=True)
        native.open('child', root=100, directory=True, enumerate_dir=True)
        native.open('file.txt', root=100, body=False)
        native.open('file.txt', root=100, body=True)
        self.assertEqual(calls, [(0x100080, 0, 3, 1, 0x600020), (0x100081, 0, 3, 1, 0x600020), (0x100080, 0, 1, 1, 0x600020),
                                 (0x100081, 0, 1, 1, 0x600060)])

    def test_replay_does_not_reopen_or_reread(self):
        obj = self.make()
        self.assertTrue(obj.capture()['ok'])
        before = len(self.native.opens), len(self.native.reads), len(self.native.closed)
        self.assertEqual(obj.capture()['code'], 'request_replayed')
        self.assertEqual(before, (len(self.native.opens), len(self.native.reads), len(self.native.closed)))

    def test_parent_denial_and_expiry_before_start_have_zero_opens(self):
        self.failed('parent_denied', parent_guard=lambda: False)
        self.assertEqual(self.native.opens, [])
        self.now = 9000
        self.failed('expired')
        self.assertEqual(self.native.opens, [])

    def test_cancel_before_start_has_no_native_calls(self):
        self.cancel.set()
        self.failed('cancelled')
        self.assertEqual(self.native.opens, [])

    def test_clock_rollback_never_extends_task(self):
        obj = self.make()
        obj._live()
        self.now = 999
        with self.assertRaisesRegex(reader.ReadError, '^clock_invalid$'):
            obj._live()

    def test_current_parent_guard_elapsed_time_checked_before_open(self):
        def parent():
            self.now = 9000
            return True
        self.failed('expired', parent_guard=parent)
        self.assertEqual(self.native.opens, [])

    def test_existing_or_late_hardlink_is_rejected_before_read(self):
        self.native.on_info = lambda h, info: replace(info, links=2) if not self.native.handles[h]['directory'] else info
        self.failed('object_unsupported')
        self.assertEqual(self.native.reads, [])

    def test_unsupported_attribute_bits_and_unknown_tags_are_rejected(self):
        base = reader.Metadata(1, bytes([1]) * 16, 0x20, 0, False, 1, 1, 1, 1)
        for bit in [0x2, 0x4, 0x100, 0x200, 0x400, 0x800, 0x1000, 0x4000, 0x40000, 0x80000, 0x100000, 0x400000, 0x80000000]:
            with self.subTest(bit=bit), self.assertRaisesRegex(reader.ReadError, '^object_unsupported$'):
                reader.supported(replace(base, attributes=0x20 | bit), directory=False)
        with self.assertRaisesRegex(reader.ReadError, '^object_unsupported$'):
            reader.supported(replace(base, tag=0x80000042), directory=False)

    def test_ancestor_hidden_system_metadata_is_not_a_body_permission(self):
        base = reader.Metadata(1, bytes([1]) * 16, 0x16, 0, True, 1, 0, 1, 1)
        self.assertEqual(reader.supported(base, directory=True, ancestor=True), base)
        with self.assertRaises(reader.ReadError):
            reader.supported(base, directory=True)

    def test_directory_enumeration_recall_flag_rejects_before_child_open(self):
        self.native.on_enum = lambda _h, _r: [('src', 0x40000 | 0x10)]
        self.failed('enumeration_changed')
        self.assertFalse(any(name == 'src' for name, *_ in self.native.opens))
        self.assertEqual(self.native.reads, [])

    def test_changed_volume_is_rejected_before_content(self):
        self.native.on_info = lambda h, info: replace(info, volume=8) if self.native.handles[h]['path'].endswith('src') else info
        self.failed('volume_changed')
        self.assertEqual(self.native.reads, [])

    def test_native_metadata_failure_after_open_retains_cleanup_ownership(self):
        def info(_h, _v):
            raise RuntimeError('private path')
        self.native.on_info = info
        self.failed('source_unavailable')
        self.assertEqual(len(self.native.closed), 1)

    def test_uncertain_open_with_numeric_handle_is_closed_once(self):
        def opened(handle):
            raise reader.OpenUncertain(handle)
        self.native.on_open = opened
        self.failed('open_uncertain')
        self.assertEqual(len(self.native.closed), 1)

    def test_root_reparse_is_not_traversed(self):
        self.native.on_info = lambda h, info: replace(info, attributes=0x410, tag=0xa0000003) if self.native.handles[h]['path'].endswith('project') else info
        self.failed('object_unsupported')
        self.assertEqual(self.native.reads, [])
        self.assertFalse(any(name == 'src' for name, *_ in self.native.opens))

    def test_body_handle_replacement_does_not_read_new_object(self):
        self.native.on_info = lambda h, info: replace(info, file_id=b'x' * 16) if self.native.handles[h]['body'] else info
        self.failed('identity_changed')
        self.assertEqual(self.native.reads, [])

    def test_partial_read_counts_actual_bytes_and_unknown_upper_bound(self):
        def read(_h, _n):
            if len(self.native.reads) == 1:
                return self.native.data[:2]
            raise RuntimeError('read after partial acquisition')
        self.native.on_read = read
        obj = self.failed('read_count_unknown')
        self.assertEqual(obj.status()['readBytes'], 2)
        self.assertTrue(obj.status()['readBytesUnknown'])
        self.assertGreater(obj.status()['physicalReadUpperBound'], 2)

    def test_short_read_never_fabricates_remaining_bytes(self):
        self.native.on_read = lambda _h, _n: b''
        obj = self.failed('short_read')
        self.assertEqual(obj.status()['readBytes'], 0)
        self.assertEqual(obj.status()['readCalls'], 1)

    def test_invalid_native_read_count_does_not_become_zero_read(self):
        self.native.on_read = lambda _h, n: b'x' * (n + 1)
        obj = self.failed('read_count_unknown')
        self.assertTrue(obj.status()['readBytesUnknown'])

    def test_cancel_after_native_read_is_charged_but_not_published(self):
        def read(_h, _n):
            self.cancel.set()
            return self.native.data
        self.native.on_read = read
        obj = self.failed('cancelled')
        self.assertEqual(obj.status()['readBytes'], len(self.native.data))

    def test_changed_file_version_after_read_withholds_capture(self):
        self.native.on_info = lambda _h, info: replace(info, change=2) if self.native.reads and not info.directory else info
        self.failed('identity_changed')

    def test_same_length_different_bytes_fail_seed_hash(self):
        self.native.on_read = lambda _h, n: b'x' * n
        self.failed('baseline_conflict')

    def test_bad_encoding_nul_and_secret_content_not_published(self):
        for data, expected in [(b'\xc3(', 'encoding_denied'), (b'A\0B', 'encoding_denied'), (b'FIXTURE_SECRET:synthetic', 'content_withheld')]:
            with self.subTest(expected=expected):
                self.native = FakeNative()
                self.native.data = data
                reader._Native.return_value = self.native
                fixtures._claim.return_value = (Path('D:\\owned\\project'), {'src/a.txt': (len(data), hashlib.sha256(data).hexdigest())})
                self.failed(expected)

    def test_unexpected_entry_before_body_is_not_opened(self):
        self.native.on_enum = lambda _h, _r: [('unapproved.txt', 0x20)]
        self.failed('enumeration_changed')
        self.assertEqual(self.native.reads, [])

    def test_directory_mutation_after_capture_prevents_delivery(self):
        self.native.on_info = lambda h, info: replace(info, change=2) if self.native.reads and self.native.handles[h]['path'].endswith('src') else info
        self.failed('identity_changed')

    def test_repeat_or_infinite_enum_is_bounded_without_recursive_scan(self):
        self.native.on_enum = lambda _h, _r: []
        obj = self.failed('enumeration_limit')
        self.assertEqual(obj.status()['enumCalls'], reader.LIMITS['enumCalls'])
        self.assertEqual(self.native.reads, [])

    def test_close_exception_or_false_receipt_does_not_retry_numeric_handle(self):
        for mode in ['exception', 'false']:
            with self.subTest(mode=mode):
                self.cancel = threading.Event()
                self.native = FakeNative()
                reader._Native.return_value = self.native
                def close(_h):
                    if mode == 'exception':
                        raise RuntimeError('lost close acknowledgment')
                    return False
                self.native.on_close = close
                obj = self.make()
                result = obj.capture()
                self.assertFalse(result['ok'])
                self.assertEqual(obj.status()['cleanup'], 'unknown')
                self.assertIsNone(result['files'])
                before = list(self.native.closed)
                self.assertFalse(obj.close())
                self.assertEqual(self.native.closed, before)

    def test_pending_read_is_not_closed_concurrently_and_late_bytes_are_withheld(self):
        entered, release = threading.Event(), threading.Event()
        def read(_h, _n):
            entered.set()
            self.assertTrue(release.wait(5))
            return self.native.data
        self.native.on_read = read
        obj = self.make()
        result = []
        worker = threading.Thread(target=lambda: result.append(obj.capture()))
        worker.start()
        try:
            self.assertTrue(entered.wait(5))
            already_closed = list(self.native.closed)  # earlier bounded enum handles legitimately closed
            self.assertFalse(obj.close())
            self.assertEqual(obj.status()['cleanup'], 'pending')
            self.assertEqual(self.native.closed, already_closed)
        finally:
            release.set()
            worker.join(5)
        self.assertFalse(worker.is_alive())
        self.assertFalse(result[0]['ok'])
        self.assertEqual(result[0]['code'], 'cancelled')
        self.assertEqual(obj.status()['cleanup'], 'complete')

    def test_relative_names_deny_traversal_ads_devices_sensitive_names_and_depth(self):
        for name in ['', '/a.txt', '../a.txt', 'src/../a.txt', 'C:/a.txt', 'src/a.txt:stream', 'src\\a.txt',
                     '.env.local', 'src/.git/a.txt', 'src/NUL.txt', 'src/a .txt/', 'src/a.bin',
                     'a/b/c/d/e/f/g/h/a.txt', 'src/e\u0301.txt', 'src/\ud800.txt']:
            with self.subTest(name=repr(name)), self.assertRaises(reader.ReadError):
                reader.relative_parts(name)

    def test_no_existing_production_entry_imports_new_components(self):
        root = Path(__file__).resolve().parents[1]
        for relative in ['engine/bot.py', 'desktop/main.js', 'desktop/preload.js', 'desktop/source-launch.js']:
            text = (root / relative).read_text(encoding='utf-8-sig')
            self.assertNotIn('project_read_windows', text)
            self.assertNotIn('project_read_owned_fixture', text)


if __name__ == '__main__':
    unittest.main()
