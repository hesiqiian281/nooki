"""T2-B fake native ports: no disk roots, model, desktop or production issuer."""
import copy
import gc
from dataclasses import replace
import hashlib
from pathlib import Path
import threading
import unittest
import weakref
from unittest.mock import patch

from core import project_read_copy_source as sources
from core import project_read_copy_windows as api
from core import project_read_windows as abi
from test_project_read_windows import FakeNative


class CopyTests(unittest.TestCase):
    def setUp(self):
        self.native = FakeNative()
        self.source = sources.OwnedCopySource()
        sources._SOURCES[self.source] = {'root': Path('D:\\owned\\project'), 'selected': ('src/a.txt',), 'claimed': False}
        self.wall, self.mono, self.allowed = 1000, 1, True
        self.cancel = threading.Event()
        self.patcher = patch.object(abi, '_Native', return_value=self.native)
        self.factory = self.patcher.start()
        self.addCleanup(self.patcher.stop)
        self.objects = []
        self.addCleanup(lambda: [r.close() for r in self.objects])

    def make(self, **changes):
        args = dict(enabled=True, source=self.source, cancelled=self.cancel, expires_at_ms=9000,
                    deadline=9, parent_guard=lambda: self.allowed, now=lambda: self.wall, clock=lambda: self.mono)
        args.update(changes)
        r = api.create_owned_copy_reader_for_test(**args)
        self.objects.append(r)
        return r

    def ready(self, **changes):
        r = self.make(**changes)
        self.assertTrue(r.prepare()['ok'])
        self.assertEqual(self.native.reads, [])
        grant = api.approve_owned_copy_capture_for_test(enabled=True, reader=r, metadata_digest=r.status()['metadataDigest'])
        self.assertIsNotNone(grant)
        return r, grant

    def denied(self, r, grant, code):
        result = r.capture(grant)
        self.assertEqual(result, {'ok': False, 'code': code, 'files': None})
        self.assertEqual(r.status()['cleanup'], 'complete')
        self.assertEqual(len(self.native.closed), len(set(self.native.closed)))
        return result

    def test_default_off_creates_no_native_or_source(self):
        self.assertIsNone(api.create_owned_copy_reader_for_test())
        self.assertIsNone(api.approve_owned_copy_capture_for_test())
        self.assertIsNone(sources.create_owned_copy_source_for_test())
        self.factory.assert_not_called()

    def test_no_caller_paths_bodies_or_serialized_source(self):
        for source in ({'root': 'D:\\real'}, copy.copy(self.source), None, True):
            with self.subTest(source=type(source).__name__), self.assertRaisesRegex(ValueError, 'arguments_invalid'):
                self.make(source=source)
        for key in ('root', 'host_path', 'body', 'native'):
            with self.subTest(key=key), self.assertRaises(TypeError):
                self.make(**{key: 'forbidden'})
        self.factory.assert_not_called()

    def test_limits_only_shrink_and_are_immutable(self):
        for raw in ([], True, {'wat': 1}, {'files': 17}, {'chunkBytes': 0}, {'depth': True}, {'physicalBytes': float('nan')}):
            with self.subTest(raw=raw), self.assertRaisesRegex(ValueError, 'limits_invalid'):
                sources.limits_for_copy(raw)
        with self.assertRaises(TypeError):
            sources.LIMITS['files'] = 17

    def test_paths_case_alias_hierarchy_and_sensitive_names_rejected(self):
        bad = [['../a.txt'], ['.env'], ['src/.key.txt'], ['A.txt', 'a.txt'], ['a.js', 'a.js/x.txt'],
               ['node_modules/a.js'], ['src/id_rsa.txt'], ['src/secrets.json'], ['NUL.txt'], ['a.txt '],
               ['C:/a.txt'], ['src\\a.txt'], ['src/鲸.txt'], ['a.exe'], ['a.txt']*17, ['a/'*8+'b.txt']]
        for names in bad:
            with self.subTest(names=names), self.assertRaisesRegex(ValueError, 'selection_invalid'):
                sources.selected_copy_files(names)
        self.assertEqual(sources.selected_copy_files(['z.txt', 'a.js']), ('a.js', 'z.txt'))

    def test_prepare_metadata_only_exact_selection_no_enum_or_seed_hash(self):
        r = self.make()
        result = r.prepare()
        self.assertTrue(result['ok'])
        self.assertEqual(set(result['metadata']), {'rootIdentity', 'files', 'selectionComplete'})
        self.assertEqual(result['metadata']['files'][0]['relative'], 'src/a.txt')
        self.assertNotIn('sha256', str(result['metadata']))
        self.assertEqual(self.native.reads, [])
        self.assertTrue(all(not entry[4] for entry in self.native.opens))
        self.assertTrue(all('\\' not in name and '/' not in name for name, parent, *_ in self.native.opens if parent is not None))
        self.assertIsNotNone(r.verify())
        self.assertFalse(r.status()['inventoryComplete'])
        self.assertFalse(r.status()['applicationParentLedgerBound'])

    def test_preknown_seed_hash_not_required_and_actual_unicode_bytes_preserved(self):
        self.native.data = b'\xef\xbb\xbf' + '鲸鱼🙂\r\ne\u0301'.encode()
        r, grant = self.ready(limits={'chunkBytes': 2})
        result = r.capture(grant)
        self.assertTrue(result['ok'])
        self.assertEqual(result['files'][0]['bytes'], self.native.data)
        self.assertEqual(result['files'][0]['sha256'], hashlib.sha256(self.native.data).hexdigest())
        self.assertEqual(r.status()['cleanup'], 'complete')
        self.assertEqual(r.status()['ownedHandles'], 0)
        self.assertEqual(sum(body for _, _, _, body, _ in self.native.opens), 1)

    def test_empty_file_opens_read_handle_but_never_calls_readfile(self):
        self.native.data = b''
        r, grant = self.ready()
        self.assertTrue(r.capture(grant)['ok'])
        self.assertEqual(self.native.reads, [])

    def test_missing_or_json_grant_is_not_native_authority(self):
        r = self.make()
        self.assertTrue(r.prepare()['ok'])
        self.denied(r, {'accepted': True, 'metadataDigest': r.status()['metadataDigest']}, 'approval_required')
        self.assertEqual(self.native.reads, [])

    def test_wrong_digest_closes_without_body(self):
        r = self.make()
        self.assertTrue(r.prepare()['ok'])
        self.assertIsNone(api.approve_owned_copy_capture_for_test(enabled=True, reader=r, metadata_digest='0'*64))
        self.assertEqual(r.status()['reason'], 'approval_invalid')
        self.assertEqual(r.status()['cleanup'], 'complete')
        self.assertEqual(self.native.reads, [])

    def test_cross_reader_and_copied_grants_do_not_spend_original(self):
        r, grant = self.ready()
        other_source = sources.OwnedCopySource()
        sources._SOURCES[other_source] = {'root': Path('D:\\owned\\project'), 'selected': ('src/a.txt',), 'claimed': False}
        other = self.make(source=other_source, cancelled=threading.Event())
        self.assertTrue(other.prepare()['ok'])
        self.denied(other, copy.copy(grant), 'approval_required')
        self.assertTrue(r.capture(grant)['ok'])

    def test_cross_reader_original_grant_cannot_authorize_other(self):
        r, grant = self.ready()
        other_source = sources.OwnedCopySource()
        sources._SOURCES[other_source] = {'root': Path('D:\\owned\\project'), 'selected': ('src/a.txt',), 'claimed': False}
        other = self.make(source=other_source, cancelled=threading.Event())
        self.assertTrue(other.prepare()['ok'])
        self.denied(other, grant, 'approval_required')
        self.assertTrue(r.capture(grant)['ok'])

    def test_reader_copy_cannot_close_original(self):
        r, grant = self.ready()
        with self.assertRaisesRegex(ValueError, 'reader_invalid'):
            copy.copy(r).close()
        self.assertTrue(r.capture(grant)['ok'])

    def test_retained_unused_grant_cannot_retain_closed_reader(self):
        r, grant = self.ready()
        self.assertTrue(r.close())
        self.denied(r, grant, 'closed')
        ref = weakref.ref(r)
        self.objects.remove(r)
        del r
        gc.collect()
        self.assertIsNone(ref())

    def test_guard_is_rechecked_after_callback_and_not_only_before_it(self):
        def guard():
            self.wall = 9000
            return True
        r = self.make(parent_guard=guard)
        self.assertEqual(r.prepare()['code'], 'expired')
        self.assertEqual(self.native.opens, [])

    def test_replay_never_reopens_or_retries(self):
        r, grant = self.ready()
        self.assertTrue(r.capture(grant)['ok'])
        before = len(self.native.reads), len(self.native.opens)
        self.denied(r, grant, 'request_replayed')
        self.assertEqual((len(self.native.reads), len(self.native.opens)), before)

    def test_reused_source_cannot_prepare_second_reader(self):
        r, _ = self.ready()
        other = self.make(cancelled=threading.Event())
        self.assertEqual(other.prepare()['code'], 'source_invalid')
        self.assertEqual(self.native.reads, [])
        self.assertTrue(r.close())

    def test_file_limit_before_read(self):
        self.native.data = b'x'*65537
        r = self.make()
        self.assertEqual(r.prepare()['code'], 'file_limit')
        self.assertEqual(self.native.reads, [])

    def test_metadata_call_limit_does_not_extend_original_task(self):
        r = self.make(limits={'metadataCalls': 1})
        self.assertTrue(r.prepare()['ok'])
        self.assertIsNone(r.verify())
        self.assertEqual(r.status()['reason'], 'metadata_limit')
        self.assertEqual(self.native.reads, [])

    def test_disallowed_attributes_links_and_volume_fail_before_body(self):
        for mutation, expected in (({'links': 2}, 'object_unsupported'), ({'attributes': 0x1020}, 'object_unsupported'),
                                   ({'tag': 1}, 'object_unsupported'), ({'volume': 9}, 'volume_changed')):
            with self.subTest(mutation=mutation):
                sources._SOURCES[self.source]['claimed'] = False
                self.native.on_info = lambda h, info: replace(info, **mutation) if not info.directory else info
                r = self.make(cancelled=threading.Event())
                self.assertEqual(r.prepare()['code'], expected)
                self.assertEqual(self.native.reads, [])

    def test_metadata_change_after_approval_withholds_before_read(self):
        r, grant = self.ready()
        self.native.on_info = lambda h, info: replace(info, change=2) if not info.directory else info
        self.denied(r, grant, 'identity_changed')
        self.assertEqual(self.native.reads, [])

    def test_body_path_replacement_detected_before_read(self):
        r, grant = self.ready()
        self.native.on_info = lambda h, info: replace(info, file_id=b'R'*16) if self.native.handles[h]['body'] else info
        self.denied(r, grant, 'identity_changed')
        self.assertEqual(self.native.reads, [])

    def test_later_selected_read_open_failure_prevents_earlier_body_reads(self):
        sources._SOURCES[self.source]['selected'] = ('docs/a.txt', 'src/z.txt')
        r, grant = self.ready()
        def opened(handle):
            row = self.native.handles[handle]
            if row['body'] and row['path'].endswith('z.txt'):
                # An uncertain successful open must also be registered and closed.
                raise abi.OpenUncertain(handle)
        self.native.on_open = opened
        self.denied(r, grant, 'open_uncertain')
        self.assertEqual(self.native.reads, [])
        self.assertEqual(set(self.native.closed), set(self.native.handles))

    def test_actual_read_then_alias_is_withheld_not_zero_physical_read(self):
        r, grant = self.ready()
        original = self.native.read
        def read(h, n):
            self.native.on_read = None
            data = original(h, n)
            self.native.on_info = lambda h, info: replace(info, links=2) if not info.directory else info
            return data
        self.native.on_read = read
        self.denied(r, grant, 'object_unsupported')
        self.assertGreater(r.status()['readBytes'], 0)

    def test_read_ack_lost_unknown_not_zero_read_claim(self):
        r, grant = self.ready()
        self.native.on_read = lambda h, n: (_ for _ in ()).throw(OSError('synthetic'))
        self.denied(r, grant, 'read_count_unknown')
        self.assertTrue(r.status()['readBytesUnknown'])
        self.assertGreater(r.status()['physicalReadUpperBound'], 0)

    def test_bad_encoding_nul_and_synthetic_secret_withhold(self):
        for data, code in ((b'\xc3(', 'encoding_denied'), (b'A\0B', 'encoding_denied'), (b'FIXTURE_SECRET:fake', 'content_withheld')):
            with self.subTest(code=code):
                sources._SOURCES[self.source]['claimed'] = False
                self.native.data = data
                r, grant = self.ready(cancelled=threading.Event())
                self.denied(r, grant, code)
                self.native.reads.clear()

    def test_short_reads_exhaust_physical_upper_without_extension(self):
        r, grant = self.ready(limits={'physicalBytes': len(self.native.data), 'chunkBytes': len(self.native.data)})
        self.native.on_read = lambda h, n: b'x'
        self.denied(r, grant, 'read_limit')
        self.assertEqual(len(self.native.reads), 1)

    def test_zero_short_read_withholds(self):
        r, grant = self.ready()
        self.native.on_read = lambda h, n: b''
        self.denied(r, grant, 'short_read')

    def test_cancel_expiry_and_parent_change_after_actual_read(self):
        for kind, expected in (('cancel', 'cancelled'), ('expiry', 'expired'), ('parent', 'parent_denied')):
            with self.subTest(kind=kind):
                sources._SOURCES[self.source]['claimed'] = False
                self.cancel, self.wall, self.allowed = threading.Event(), 1000, True
                r, grant = self.ready()
                def read(h, n):
                    if kind == 'cancel':
                        self.cancel.set()
                    elif kind == 'expiry':
                        self.wall = 9000
                    else:
                        self.allowed = False
                    return self.native.data[:n]
                self.native.on_read = read
                self.denied(r, grant, expected)
                self.assertGreater(r.status()['readBytes'], 0)
                self.native.reads.clear()

    def test_expired_at_entry_never_opens(self):
        self.mono = 9
        r = self.make()
        self.assertEqual(r.prepare()['code'], 'expired')
        self.assertEqual(self.native.opens, [])

    def test_backwards_or_nonfinite_clock_denies(self):
        r, grant = self.ready()
        self.mono = float('nan')
        self.denied(r, grant, 'clock_invalid')
        self.assertEqual(self.native.reads, [])

    def test_close_unknown_is_never_retried_or_success(self):
        r, grant = self.ready()
        self.native.on_close = lambda h: (_ for _ in ()).throw(OSError('synthetic close ACK loss'))
        result = r.capture(grant)
        self.assertEqual(result['code'], 'close_unknown')
        self.assertIsNone(result['files'])
        self.assertEqual(r.status()['cleanup'], 'unknown')
        attempts = len(self.native.closed)
        self.assertFalse(r.close())
        self.assertEqual(len(self.native.closed), attempts)

    def test_busy_read_cancel_waits_for_return_before_closing(self):
        r, grant = self.ready()
        entered, release = threading.Event(), threading.Event()
        def read(h, n):
            entered.set()
            if not release.wait(3):
                raise RuntimeError('test timeout')
            return self.native.data[:n]
        self.native.on_read = read
        output = []
        worker = threading.Thread(target=lambda: output.append(r.capture(grant)))
        worker.start()
        try:
            self.assertTrue(entered.wait(2))
            self.assertFalse(r.close())
            self.assertEqual(r.status()['cleanup'], 'pending')
            self.assertEqual(self.native.closed, [])
        finally:
            release.set()
            worker.join(4)
        self.assertFalse(worker.is_alive())
        self.assertEqual(output[0]['code'], 'cancelled')
        self.assertEqual(r.status()['cleanup'], 'complete')


if __name__ == '__main__':
    unittest.main()
