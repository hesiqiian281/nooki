"""Separate body grants and native semantics; fake ABI, no user source."""
import copy
from dataclasses import replace
import hashlib
import time
import unittest
from unittest.mock import patch

from core import project_read_selected_body as body
from core import project_read_selected_metadata as meta
from core import project_read_copy_audit as audit
from core import project_read_windows as abi
from test_project_read_selected_metadata import Native, binding, channel, sign
from test_project_read_copy_audit import record


class BodyNative(Native):
    data = b'x'*25
    fault = None

    def __init__(self):
        super().__init__()
        self.files = {}
        self.offsets = {}
        self.reads = 0

    def open(self, name, *, root=None, directory=False, body=False):
        if body and self.fault == 'later-writer' and name == 'b.js':
            raise abi.ReadError('open_denied')
        handle = super().open(name, root=root, directory=directory, body=False)
        if not directory:
            if body:
                self.handles[handle] = self.files[name]
                self.offsets[handle] = 0
            else:
                self.handles[handle] = replace(self.handles[handle], size=len(self.data))
                self.files[name] = self.handles[handle]
        return handle

    def read(self, handle, count):
        self.reads += 1
        if self.fault == 'lost':
            raise ValueError('no count receipt')
        if self.fault == 'short':
            return b''
        offset = self.offsets[handle]
        data = self.data[offset:offset+count]
        self.offsets[handle] += len(data)
        return data


class BodyReaderTests(unittest.TestCase):
    def reader(self, data=None, fault=None, files=None):
        raw = binding()
        if files:
            raw['relativeFiles'] = files
            sign(raw)
        c, event = channel()
        source = meta._accept_main_scope(c, raw, 30000, time.time_ns()//1000000)
        with patch.object(abi, '_Native', BodyNative):
            r = body.create_selected_body_reader(enabled=True, source=source, channel=c, source_ref='e'*48)
        if data is not None:
            r._native.data = data
        r._native.fault = fault
        self.addCleanup(r.close)
        return c, event, r

    def grant(self, reader):
        binding = {**reader._row['context'], 'sourceRef': 'e'*48, 'metadataDigest': reader._manifest_digest()}
        return {'version': body.PERMIT, **binding, 'bodyDigest': hashlib.sha256(meta.canonical(binding)).hexdigest(),
                'modelSlots': 0, 'readBodyAllowed': True}

    def test_defaults_off_and_metadata_has_no_body_api(self):
        self.assertIsNone(body.create_selected_body_reader())
        self.assertFalse(hasattr(meta._MetadataReader, 'capture'))
        self.assertFalse(hasattr(meta._MetadataReader, 'authorize'))
        with self.assertRaises(ValueError):
            body.create_selected_body_reader(enabled=True, source={})

    def test_prepare_has_zero_body_then_one_typed_capture(self):
        _, _, r = self.reader('鲸鱼娘🙂\r\n'.encode())
        self.assertTrue(r.prepare()['ok'])
        self.assertEqual(r.status()['readBytes'], 0)
        grant = r.authorize(self.grant(r))
        result = r.capture(grant)
        self.assertTrue(result['ok'])
        self.assertEqual(result['files'][0]['bytes'], '鲸鱼娘🙂\r\n'.encode())
        self.assertEqual(r.status()['readBytes'], len('鲸鱼娘🙂\r\n'.encode()))
        self.assertEqual(r.status()['ownedHandles'], 0)
        self.assertEqual(r.capture(grant)['code'], 'request_replayed')

    def test_no_grant_and_copied_grant_do_not_read(self):
        for copied in [False, True]:
            _, _, r = self.reader()
            self.assertTrue(r.prepare()['ok'])
            grant = r.authorize(self.grant(r))
            self.assertFalse(r.capture(copy.copy(grant) if copied else {})['ok'])
            self.assertEqual(r._native.reads, 0)

    def test_forged_binding_or_extra_authority_is_refused(self):
        for key, value in [('runId', 'f'*48), ('scopeDigest', 'f'*64), ('sourceRef', 'f'*48), ('metadataDigest', 'f'*64),
                           ('bodyDigest', 'f'*64), ('expiresAtMs', 1), ('generation', True), ('modelSlots', False),
                           ('readBodyAllowed', False), ('approved', True), ('recipientRevision', 'changed')]:
            _, _, r = self.reader()
            self.assertTrue(r.prepare()['ok'])
            raw = self.grant(r)
            raw[key] = value
            with self.subTest(key=key), self.assertRaises(ValueError):
                r.authorize(raw)
            self.assertEqual(r._native.reads, 0)

    def test_source_change_during_confirmation_refuses_authorization(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        raw = self.grant(r)
        r._native.mode = 'changed'
        with self.assertRaises(ValueError):
            r.authorize(raw)
        self.assertEqual(r._native.reads, 0)

    def test_cancel_or_expiry_after_grant_before_read(self):
        for expired in [False, True]:
            _, event, r = self.reader()
            self.assertTrue(r.prepare()['ok'])
            grant = r.authorize(self.grant(r))
            if expired:
                r._row['deadline'] = time.monotonic()-1
            else:
                event.set()
            self.assertFalse(r.capture(grant)['ok'])
            self.assertEqual(r._native.reads, 0)

    def test_repeated_authorization_cannot_keep_first_grant_usable(self):
        _, _, r = self.reader()
        self.assertTrue(r.prepare()['ok'])
        grant = r.authorize(self.grant(r))
        with self.assertRaises(ValueError):
            r.authorize(self.grant(r))
        self.assertFalse(r.capture(grant)['ok'])
        self.assertEqual(r._native.reads, 0)

    def test_unknown_read_charges_original_upper_bound(self):
        _, _, r = self.reader(fault='lost')
        self.assertTrue(r.prepare()['ok'])
        self.assertFalse(r.capture(r.authorize(self.grant(r)))['ok'])
        self.assertTrue(r.status()['readBytesUnknown'])
        self.assertEqual(r.status()['physicalReadUpperBound'], 524288)

    def test_bad_encoding_nul_and_secret_marker_withhold_bodies(self):
        for data in [b'\xc3(', b'A\0B', b'FIXTURE_SECRET:synthetic']:
            _, _, r = self.reader(data)
            self.assertTrue(r.prepare()['ok'])
            result = r.capture(r.authorize(self.grant(r)))
            self.assertFalse(result['ok'])
            self.assertIsNone(result['files'])
            self.assertEqual(r.status()['ownedHandles'], 0)

    def test_all_body_opens_before_first_read(self):
        _, _, r = self.reader(fault='later-writer', files=['a.js', 'b.js'])
        self.assertTrue(r.prepare()['ok'])
        self.assertFalse(r.capture(r.authorize(self.grant(r)))['ok'])
        self.assertEqual(r._native.reads, 0)

    def test_empty_file_and_multiple_chunks_preserve_bytes(self):
        for data in [b'', b'x'*16383+'🙂'.encode()+b'end']:
            _, _, r = self.reader(data)
            self.assertTrue(r.prepare()['ok'])
            result = r.capture(r.authorize(self.grant(r)))
            self.assertTrue(result['ok'])
            self.assertEqual(result['files'][0]['bytes'], data)

    def test_body_audit_is_separate_from_metadata_success_rules(self):
        previous = None
        state = None
        rows = [record(), record(2, 'reserved', 'select_scope', 1), record(3, 'settled', 'select_scope', 1, 'b'*64),
                record(4, 'reserved', 'body_consent', 2, 'b'*64), record(5, 'settled', 'body_consent', 2, 'b'*64),
                record(6, 'reserved', 'body_capture', 3, 'b'*64), record(7, 'settled', 'body_capture', 3, 'b'*64)]
        for index, row in enumerate(rows):
            if index >= 6:
                row['io'].update(readBytes=25, physicalReadUpperBound=25, readCalls=1)
            body_row = {**row, 'version': 'local-copy-parent-body-audit-v1', 'bodyDigest': 'c'*64 if index >= 3 else None}
            state = audit.validate_body_record(body_row, previous, state)
            previous = body_row
        with self.assertRaises(ValueError):
            audit.validate_record(rows[-1], rows[-2], 'body_capture')


if __name__ == '__main__':
    unittest.main()
