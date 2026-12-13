"""R2-A fake ABI boundary tests; no real user path or body read."""
import copy
from dataclasses import replace
import hashlib
import os
import threading
import time
import unittest
from unittest import mock

from core import project_read_selected_metadata as api
from core import project_read_copy_source as owned
from core import project_read_windows as abi


def binding():
    raw = {'version': api.VERSION, 'contractVersion': owned.VERSION, 'bootRef': 'a'*48, 'runId': 'b'*48,
           'documentRef': 'c'*48, 'generation': 1, 'policyRevision': 'r2', 'recipientRevision': 'local',
           'expiresAtMs': time.time_ns()//1000000+50000, 'rootPath': r'D:\UnitCopy', 'relativeFiles': ['src/a.js'],
           'limits': dict(owned.LIMITS), 'modelSlots': 0, 'readBodyAllowed': False}
    sign(raw)
    return raw


def sign(raw):
    raw['scopeDigest'] = hashlib.sha256(api.canonical({k: raw[k] for k in (
        'contractVersion', 'rootPath', 'relativeFiles', 'runId', 'policyRevision', 'recipientRevision', 'expiresAtMs')})).hexdigest()


def channel():
    event = threading.Event()
    return api._new_main_channel(enabled=True, parent_pid=os.getppid(), nonce='d'*48, cancelled=event), event


class Native:
    mode = None

    def __init__(self):
        self.handles = {}
        self.opened = []
        self.closed = []
        self.queries = {}

    def open(self, name, *, root=None, directory=False, body=False):
        if body:
            raise AssertionError('body open')
        n = len(self.opened)+1
        self.opened.append((name, body))
        self.handles[n] = abi.Metadata(1, n.to_bytes(16, 'little'), 0x10 if directory else 0x20,
                                       0, directory, 2 if self.mode == 'hardlink' and not directory else 1,
                                       70000 if self.mode == 'large' and not directory else 25 if not directory else 0, 1, 1)
        return n

    def metadata(self, handle):
        self.queries[handle] = self.queries.get(handle, 0)+1
        if self.mode == 'changed' and self.queries[handle] > 1 and not self.handles[handle].directory:
            return replace(self.handles[handle], write=2)
        return self.handles[handle]

    def local_ntfs(self, handle):
        if self.mode == 'filesystem':
            raise abi.ReadError('object_unsupported')

    def close(self, handle):
        self.closed.append(handle)
        if self.mode == 'close':
            raise abi.ReadError('close_unknown')

    def read(self, *_):
        raise AssertionError('ReadFile forbidden')


class SelectedMetadataTests(unittest.TestCase):
    def accept(self, raw=None, c=None):
        c = c or channel()[0]
        return c, api._accept_main_scope(c, raw or binding(), 30000, time.time_ns()//1000000)

    def reader(self, mode=None):
        c, s = self.accept()
        with mock.patch.object(abi, '_Native', Native), mock.patch.object(Native, 'mode', mode):
            r = api.create_selected_metadata_reader(enabled=True, source=s, channel=c)
        r._native.mode = mode
        self.addCleanup(r.close)
        return c, s, r

    def test_default_off_and_wrong_enable(self):
        self.assertIsNone(api.create_selected_metadata_reader())
        self.assertIsNone(api._new_main_channel())
        with self.assertRaises(ValueError):
            api.create_selected_metadata_reader(enabled=1)

    def test_channel_parent_identity_and_nonce(self):
        for pid, nonce in [(os.getppid()+999, 'a'*48), (True, 'a'*48), (os.getppid(), 'bad')]:
            with self.subTest(pid=pid, nonce=nonce), self.assertRaises(ValueError):
                api._new_main_channel(enabled=True, parent_pid=pid, nonce=nonce, cancelled=threading.Event())

    def test_metadata_only_no_read_or_body_open(self):
        _, _, r = self.reader()
        value = r.prepare()
        self.assertTrue(value['ok'])
        self.assertEqual(value['metadata']['files'][0]['byteCount'], 25)
        self.assertEqual(r.status()['readCalls'], 0)
        self.assertTrue(all(not body for _, body in r._native.opened))
        self.assertFalse(hasattr(r, 'capture'))
        self.assertFalse(hasattr(r, 'authorize'))
        self.assertTrue(r.close())
        self.assertEqual(r.status()['ownedHandles'], 0)
        self.assertEqual(r.status()['cleanup'], 'complete')

    def test_raw_and_old_owned_source_not_brands(self):
        c, _ = channel()
        for source in [{}, binding(), owned.OwnedCopySource(), api.SelectedCopySource()]:
            with self.subTest(source=type(source)), self.assertRaises(ValueError):
                api.create_selected_metadata_reader(enabled=True, source=source, channel=c)

    def test_once_channel_burns_on_bad_digest(self):
        c, _ = channel()
        raw = binding()
        raw['scopeDigest'] = 'f'*64
        with self.assertRaises(ValueError):
            api._accept_main_scope(c, raw, 30000, time.time_ns()//1000000)
        with self.assertRaises(ValueError):
            self.accept(c=c)

    def test_cross_channel_and_source_once(self):
        c, s = self.accept()
        with self.assertRaises(ValueError):
            api.create_selected_metadata_reader(enabled=True, source=s, channel=channel()[0])
        with mock.patch.object(abi, '_Native', Native):
            r = api.create_selected_metadata_reader(enabled=True, source=s, channel=c)
        self.addCleanup(r.close)
        with self.assertRaises(ValueError):
            api.create_selected_metadata_reader(enabled=True, source=s, channel=c)

    def test_scope_copy_does_not_copy_brand(self):
        c, s = self.accept()
        for copied in [copy.copy(s), copy.deepcopy(s)]:
            with self.assertRaises(ValueError):
                api.create_selected_metadata_reader(enabled=True, source=copied, channel=c)

    def test_reader_copy_cannot_use_or_close_original_leases(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        copied = copy.copy(r)
        for action in [copied.prepare, copied.status, copied.close]:
            with self.assertRaises(ValueError):
                action()
        self.assertEqual(len(r._native.closed), 0)
        self.assertTrue(r.close())

    def test_metadata_change_before_publication_withholds_manifest(self):
        _, _, r = self.reader('changed')
        result = r.prepare()
        self.assertFalse(result['ok'])
        self.assertIsNone(result['metadata'])
        self.assertEqual(result['code'], 'identity_changed')
        self.assertEqual(r.status()['readCalls'], 0)
        self.assertTrue(r.close())

    def test_open_unknown_numeric_handle_is_owned_for_close(self):
        _, _, r = self.reader()
        original = r._native.open

        def uncertain(*args, **kwargs):
            handle = original(*args, **kwargs)
            raise abi.OpenUncertain(handle)

        r._native.open = uncertain
        self.assertFalse(r.prepare()['ok'])
        self.assertEqual(r.status()['ownedHandles'], 1)
        self.assertTrue(r.close())
        self.assertEqual(r.status()['ownedHandles'], 0)

    def test_wrong_clock_never_opens(self):
        _, _, r = self.reader()
        r._last_wall = time.time_ns()//1000000+100000
        self.assertFalse(r.prepare()['ok'])
        self.assertEqual(r.status()['openAttempts'], 0)
        self.assertTrue(r.close())

    def test_cancel_between_native_metadata_calls(self):
        c, _, r = self.reader()
        original = r._native.metadata

        def cancelling(handle):
            value = original(handle)
            api._CHANNELS[c]['cancelled'].set()
            return value

        r._native.metadata = cancelling
        self.assertFalse(r.prepare()['ok'])
        self.assertEqual(r.status()['readCalls'], 0)
        self.assertTrue(r.close())

    def test_held_verify_uses_same_handles_and_no_body_reads(self):
        _, _, r = self.reader()
        first = r.prepare()
        opened = len(r._native.opened)
        for _ in range(3):
            checked = r.verify()
            self.assertTrue(checked['ok'])
            self.assertEqual(checked['metadata'], first['metadata'])
        self.assertEqual(len(r._native.opened), opened)
        self.assertEqual(r.status()['readCalls'], 0)
        self.assertEqual(r.status()['readBytes'], 0)
        self.assertGreater(r.status()['ownedHandles'], 0)
        self.assertTrue(r.close())

    def test_metadata_return_value_cannot_mutate_held_snapshot(self):
        _, _, r = self.reader()
        value = r.prepare()
        value['metadata']['files'][0]['byteCount'] = 999
        self.assertEqual(r.verify()['metadata']['files'][0]['byteCount'], 25)

    def test_held_verify_detects_late_change_and_cannot_recover(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        r._native.mode = 'changed'
        self.assertEqual(r.verify()['code'], 'identity_changed')
        r._native.mode = None
        self.assertFalse(r.verify()['ok'])
        self.assertEqual(r.status()['readCalls'], 0)
        self.assertTrue(r.close())

    def test_held_verify_requires_prepare_and_live_owner(self):
        _, _, r = self.reader()
        self.assertFalse(r.verify()['ok'])
        self.assertEqual(r.status()['openAttempts'], 0)
        self.assertTrue(r.close())
        self.assertFalse(r.verify()['ok'])

    def test_held_verify_cancel_and_expiry_never_read(self):
        for mode in ['cancel', 'expiry']:
            c, _, r = self.reader()
            self.assertTrue(r.prepare()['ok'])
            if mode == 'cancel':
                api._CHANNELS[c]['cancelled'].set()
            else:
                r._row['deadline'] = time.monotonic()-1
            self.assertFalse(r.verify()['ok'])
            self.assertEqual(r.status()['readCalls'], 0)
            self.assertTrue(r.close())

    def test_held_metadata_port_calls_cannot_exceed_original_limit(self):
        _, _, r = self.reader()
        r._row['limits'] = owned.limits_for_copy({'metadataCalls': 2})
        self.assertTrue(r.prepare()['ok'])
        self.assertTrue(r.verify()['ok'])
        self.assertEqual(r.verify()['code'], 'metadata_limit')
        self.assertTrue(r.close())

    def test_held_native_metadata_calls_are_bounded(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        r._metadata = 4096
        self.assertEqual(r.verify()['code'], 'metadata_limit')
        self.assertTrue(r.close())

    def test_copied_reader_cannot_verify_original(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        with self.assertRaises(ValueError):
            copy.copy(r).verify()

    def test_exact_seed_no_extra_authority(self):
        for key in ['approved', 'parent', 'ForTest', 'model', 'deadline', 'content']:
            raw = binding()
            raw[key] = True
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.accept(raw)

    def test_invalid_scope_fields_and_policy(self):
        for key, value in [('version', 'old'), ('contractVersion', 'old'), ('generation', True), ('generation', 2),
                           ('runId', 'x'), ('bootRef', 'x'), ('documentRef', 'x'), ('modelSlots', True), ('modelSlots', 1),
                           ('readBodyAllowed', True), ('recipientRevision', 'bad space'), ('policyRevision', ''),
                           ('expiresAtMs', True), ('rootPath', r'\\server\share'), ('rootPath', r'D:\a\..\b'),
                           ('rootPath', r'D:\a\.private'), ('relativeFiles', ['.env']), ('relativeFiles', ['a.js', 'A.js']),
                           ('relativeFiles', ['../a.js']), ('limits', {'files': 16})]:
            raw = binding()
            raw[key] = value
            with self.subTest(key=key, value=value), self.assertRaises(ValueError):
                self.accept(raw)

    def test_expired_cancelled_and_transit_no_renewal(self):
        raw = binding()
        raw['expiresAtMs'] = time.time_ns()//1000000-1
        sign(raw)
        with self.assertRaises(ValueError):
            self.accept(raw)
        c, event = channel()
        event.set()
        with self.assertRaises(ValueError):
            self.accept(c=c)
        c, _ = channel()
        with self.assertRaises(ValueError):
            api._accept_main_scope(c, binding(), 10, time.time_ns()//1000000-50)

    def test_monotonic_original_remaining_is_not_reset(self):
        c, s = self.accept()
        row = api._SOURCES[s]
        self.assertLessEqual(row['deadline'], time.monotonic()+30)
        row['deadline'] = time.monotonic()-1
        with mock.patch.object(abi, '_Native', Native):
            r = api.create_selected_metadata_reader(enabled=True, source=s, channel=c)
        self.assertFalse(r.prepare()['ok'])
        self.assertEqual(r.status()['openAttempts'], 0)
        self.assertTrue(r.close())

    def test_cancel_before_open(self):
        c, _, r = self.reader()
        api._CHANNELS[c]['cancelled'].set()
        self.assertFalse(r.prepare()['ok'])
        self.assertEqual(r.status()['openAttempts'], 0)

    def test_no_retry_prepare(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        count = r.status()['openAttempts']
        self.assertEqual(r.prepare()['code'], 'request_replayed')
        self.assertEqual(r.status()['openAttempts'], count)

    def test_unsupported_links_size_and_filesystem_zero_body(self):
        for mode in ['hardlink', 'large', 'filesystem']:
            _, _, r = self.reader(mode)
            with self.subTest(mode=mode):
                self.assertFalse(r.prepare()['ok'])
                self.assertEqual(r.status()['readBytes'], 0)
                self.assertTrue(r.close())

    def test_close_unknown_not_complete_or_retry_close(self):
        _, _, r = self.reader('close')
        self.assertTrue(r.prepare()['ok'])
        self.assertFalse(r.close())
        self.assertEqual(r.status()['cleanup'], 'unknown')
        count = len(r._native.closed)
        self.assertFalse(r.close())
        self.assertEqual(len(r._native.closed), count)


if __name__ == '__main__':
    unittest.main()
