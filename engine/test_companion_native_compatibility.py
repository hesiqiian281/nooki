"""Native compatibility/diagnostic replay: owned sockets, data and keys only."""
import copy
import base64
import http.client
import json
from pathlib import Path
import socket
import ssl
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_c4 as c4
import companion_gemini_native as native
import test_companion_gemini_c4 as c4_tests
from test_companion_gemini_c4 import NOW
from test_companion_http_diagnostics import Connection, Response, owned_http

KEY = 'OWNED_COMPATIBILITY_KEY_NOT_REAL_1234'
URL = 'https://fixture.invalid/v1beta/models/owned:generateContent'


class DiagnosticTests(unittest.TestCase):
    def diagnostic(self, response, *, fail=None, close=None):
        connection = Connection(response)
        connection.connect = lambda: None
        if fail:
            method, error = fail
            setattr(connection, method, lambda *a, **kw: (_ for _ in ()).throw(error))
        if close:
            connection.close = lambda: (_ for _ in ()).throw(close)
        with patch.object(ab.socket, 'getaddrinfo', return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]), \
             patch.object(ab.http.client, 'HTTPSConnection', return_value=connection), \
             patch.object(ab.socket, 'socket', side_effect=AssertionError('real socket denied')):
            with self.assertRaises(ab.Denied) as caught:
                ab.post_bytes_once(URL, {'owned': True}, KEY)
        self.assertNotIn(KEY, repr(caught.exception))
        self.assertLessEqual(connection.posts, 1)
        d = caught.exception.diagnostic
        self.assertNotIn(KEY, json.dumps(d))
        return caught.exception, d

    def test_safe_type_never_uses_exception_message_or_custom_class_name(self):
        secret_class = type(KEY, (Exception,), {})
        d = ab.exception_diagnostic(secret_class(KEY), 'native_decode')
        self.assertEqual(d['exceptionType'], 'OtherError')
        self.assertNotIn(KEY, json.dumps(d))

    def test_known_types_and_numeric_errno_are_allowlisted(self):
        for error, name in [(TimeoutError(KEY), 'TimeoutError'), (ValueError(KEY), 'ValueError'),
                (ssl.SSLCertVerificationError(KEY), 'SSLCertVerificationError'),
                (http.client.RemoteDisconnected(KEY), 'RemoteDisconnected')]:
            with self.subTest(name=name):
                d = ab.exception_diagnostic(error, 'transport')
                self.assertEqual(d['exceptionType'], name)
                self.assertNotIn(KEY, json.dumps(d))
        error = OSError(10054, KEY); error.winerror = KEY
        d = ab.exception_diagnostic(error, 'transport')
        self.assertEqual(d['errno'], 10054)
        self.assertNotIn('winerror', d)

    def test_dns_failure_is_typed_before_any_connection_or_post(self):
        with patch.object(ab.socket, 'getaddrinfo', side_effect=socket.gaierror(-2, KEY)), \
             patch.object(ab.http.client, 'HTTPSConnection') as connect:
            with self.assertRaises(ab.Denied) as caught: ab.post_bytes_once(URL, {}, KEY)
        connect.assert_not_called()
        self.assertEqual(caught.exception.diagnostic['phase'], 'dns_lookup')
        self.assertEqual(caught.exception.diagnostic['exceptionType'], 'gaierror')

    def test_invalid_local_payload_is_rejected_before_dns(self):
        with patch.object(ab.socket, 'getaddrinfo', side_effect=AssertionError('DNS denied')) as dns:
            with self.assertRaises(ab.Denied) as caught: ab.post_bytes_once(URL, {'n': float('nan')}, KEY)
        dns.assert_not_called()
        self.assertEqual(caught.exception.diagnostic['phase'], 'request_serialize')

    def test_connect_failure_and_send_failure_are_distinct_no_retry(self):
        for method, phase, error in [('connect', 'connection_connect', ssl.SSLEOFError(KEY)),
                ('request', 'request_send', BrokenPipeError(32, KEY)),
                ('getresponse', 'response_headers', http.client.RemoteDisconnected(KEY))]:
            with self.subTest(method=method):
                _, d = self.diagnostic(Response(200, b'{}'), fail=(method, error))
                self.assertEqual(d['phase'], phase)
                self.assertIsNone(d['httpStatus'])

    def test_success_header_survives_incomplete_response_without_partial_body(self):
        r = Response(200, headers={'x-request-id': 'req-owned_incomplete'})
        r.read = lambda *_: (_ for _ in ()).throw(http.client.IncompleteRead(KEY.encode(), 500))
        _, d = self.diagnostic(r)
        self.assertEqual(d['phase'], 'response_body')
        self.assertEqual(d['exceptionType'], 'IncompleteRead')
        self.assertEqual(d['httpStatus'], 200)
        self.assertEqual(d['requestId'], 'req-owned_incomplete')
        self.assertNotIn('partial', d)

    def test_http_status_error_survives_secondary_close_failure(self):
        e, d = self.diagnostic(Response(429, b'{"error":{"status":"RESOURCE_EXHAUSTED"}}'),
                               close=OSError(10054, KEY))
        self.assertEqual(str(e), 'http_status_failed_no_retry')
        self.assertEqual(d['httpStatus'], 429)
        self.assertEqual(d['cleanupFailure']['phase'], 'connection_close')

    def test_close_failure_after_success_is_recorded_without_another_request(self):
        _, d = self.diagnostic(Response(200, b'{}', {'x-request-id': 'req-owned_close'}), close=OSError(10054, KEY))
        self.assertEqual(d['phase'], 'connection_close')
        self.assertEqual(d['httpStatus'], 200)

    def test_http_error_body_read_failure_is_typed_and_status_remains(self):
        _, d = self.diagnostic(Response(503, read_error=True))
        self.assertEqual(d['httpStatus'], 503)
        self.assertEqual(d['bodyReadFailure']['exceptionType'], 'TimeoutError')

    def test_unknown_error_does_not_leak_credential_as_public_code(self):
        key = 'owned_private_key_value'
        record = ab.failure_record(ab.Denied(key), 'transport', secret=key)
        self.assertNotIn(key, json.dumps(record))
        self.assertEqual(record['code'], 'experiment_failed_no_retry')
        key = 'z'*12
        encoded = base64.b64encode(key.encode()).decode()
        record = ab.failure_record(ab.Denied(encoded), 'transport', secret=key)
        self.assertNotIn(encoded, json.dumps(record))


class C4CompatibilityTests(unittest.TestCase):
    def setUp(self):
        parent = ROOT/'.runtime-cache/companion-native-compatibility'
        parent.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(prefix='owned-test-', dir=parent)
        self.addCleanup(temp.cleanup)
        self.fixture = c4_tests.C4Tests()
        self.fixture.folder = c4.prepare(ROOT, storage=Path(temp.name), now=NOW)
        self.fixture.calls, self.fixture.reads = [], []
        self.fixture.grant()

    def test_non_http_exception_type_and_phase_persist_in_new_failure_only(self):
        f = self.fixture
        def failed(*args): f.calls.append('one'); raise TimeoutError(KEY)
        self.assertEqual(f.execute(failed)['state'], 'stopped_no_retry')
        saved = ab.read_json(f.folder/'failure-C4.json')
        self.assertEqual(saved['localDiagnostic']['exceptionType'], 'TimeoutError')
        self.assertEqual(saved['localDiagnostic']['phase'], 'transport')
        self.assertNotIn(KEY, json.dumps(saved))
        with self.assertRaises(ab.Denied): f.execute(failed)
        self.assertEqual(len(f.calls), 1)

    def test_local_decoder_exception_is_not_mislabeled_as_network(self):
        f = self.fixture
        # Corrupt only the owned new response, never the saved source history.
        def malformed(*args):
            f.calls.append('one')
            return b'{"candidates":[],"usageMetadata":{}}'
        self.assertEqual(f.execute(malformed)['state'], 'stopped_no_retry')
        saved = ab.read_json(f.folder/'failure-C4.json')
        self.assertEqual(saved['localDiagnostic']['phase'], 'native_decode')
        self.assertTrue((f.folder/'response-C4.http.bin').exists())

    def test_saved_real_native_responses_replay_exactly_through_fake_http(self):
        origin = ROOT/c4.ORIGIN
        for i in range(1, 4):
            raw = (origin/f'response-C{i}.http.bin').read_bytes()
            request = ab.read_json(origin/f'request-C{i}.json')
            with owned_http(Response(200, raw)) as connection:
                returned = ab.post_bytes_once(URL, request, KEY)
            self.assertEqual(returned, raw)
            metadata = {}
            result = native.from_native(returned, native_metadata=metadata)
            self.assertEqual(result, ab.read_json(origin/f'result-C{i}.json'))
            self.assertEqual(metadata, ab.read_json(origin/f'native-metadata-C{i}.json'))
            self.assertEqual(connection.posts, 1)

    def test_independent_signature_and_attached_signature_formats_both_replay(self):
        raw = (ROOT/'.runtime-cache/companion-ab-experiment/native-c1-e6ef4bd74d8a4976ae7fa00c8ae3ba16/response.http.bin').read_bytes()
        metadata = {}
        native.from_native(raw, native_metadata=metadata)
        self.assertEqual(metadata['partCount'], 6)
        self.assertTrue(any(r['partKind'] == 'standalone' for r in metadata['signatures']))
        old = ab.read_json(ROOT/c4.ORIGIN/'native-metadata-C3.json')
        self.assertTrue(any(r['partKind'] == 'text' for r in old['signatures']))

    def test_no_protocol_repair_or_unknown_usage_guess(self):
        raw = ab.read_json(ROOT/c4.ORIGIN/'response-C3.http.bin')
        for mutation in ('part', 'usage', 'json'):
            value = copy.deepcopy(raw)
            if mutation == 'part': value['candidates'][0]['content']['parts'][0]['unknownTool'] = 'OWNED'
            if mutation == 'usage': value['usageMetadata'].pop('thoughtsTokenCount')
            if mutation == 'json': value['candidates'][0]['content']['parts'][0]['text'] = '{"reply":"bad\njson"}'
            with self.subTest(mutation=mutation), self.assertRaises(ab.Denied):
                native.from_native(value, native_metadata={})


if __name__ == '__main__': unittest.main()
