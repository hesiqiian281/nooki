"""Owned fake HTTP only: bounded diagnostics, no key files or real sockets."""
import base64
from contextlib import contextmanager
import json
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_four as four
from test_companion_gemini_four import fake_grant, NOW

KEY = 'OWNED_DIAGNOSTIC_KEY_NOT_REAL_123456'
URL = 'https://fixture.invalid/v1beta/models/owned:generateContent'


class Response:
    def __init__(self, status, body=b'', headers=None, read_error=False):
        self.status = status
        self.body = body
        self.headers = headers or {}
        self.read_error = read_error
        self.read_limits = []

    def getheader(self, name):
        return self.headers.get(name)

    def read(self, limit):
        self.read_limits.append(limit)
        if self.read_error:
            raise TimeoutError(KEY)
        return self.body[:limit]


class Connection:
    def __init__(self, response):
        self.response = response
        self.posts = 0
        self.closed = False

    def connect(self):
        pass  # Owned fake connection, never a socket or TLS operation.

    def request(self, *args, **kwargs):
        self.posts += 1

    def getresponse(self):
        return self.response

    def close(self):
        self.closed = True


@contextmanager
def owned_http(response):
    connection = Connection(response)
    with patch.object(ab.socket, 'getaddrinfo', return_value=[
            (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]), \
         patch.object(ab.http.client, 'HTTPSConnection', return_value=connection), \
         patch.object(ab.socket, 'socket', side_effect=AssertionError('real socket denied')):
        yield connection


class HttpDiagnosticTests(unittest.TestCase):
    def failed(self, response):
        with owned_http(response) as connection:
            with self.assertRaises(ab.Denied) as caught:
                ab.post_bytes_once(URL, {'owned': True}, KEY)
        self.assertEqual(str(caught.exception), 'http_status_failed_no_retry')
        self.assertEqual(connection.posts, 1)
        self.assertTrue(connection.closed)
        self.assertNotIn(KEY, repr(caught.exception))
        return caught.exception.diagnostic

    def test_status_codes_and_google_error_fields_survive(self):
        for status, code in [(400, 'INVALID_ARGUMENT'), (429, 'RESOURCE_EXHAUSTED'), (503, 'UNAVAILABLE')]:
            with self.subTest(status=status):
                r = Response(status, json.dumps({'error': {'code': status, 'status': code,
                    'message': 'NEVER_SAVE_MESSAGE'}}).encode(), {'x-request-id': 'req-owned_123'})
                d = self.failed(r)
                self.assertEqual(d['httpStatus'], status)
                self.assertEqual(d['errorCodes'], {'code': status, 'status': code})
                self.assertEqual(d['requestId'], 'req-owned_123')
                self.assertEqual(d['requestIdSource'], 'header:x-request-id')
                self.assertNotIn('NEVER_SAVE_MESSAGE', json.dumps(d))

    def test_openai_style_code_and_body_request_id(self):
        r = Response(429, json.dumps({'error': {'code': 'rate_limit_exceeded',
            'type': 'rate_limit_error', 'request_id': 'req-body_456'}}).encode())
        d = self.failed(r)
        self.assertEqual(d['errorCodes']['code'], 'rate_limit_exceeded')
        self.assertEqual(d['requestId'], 'req-body_456')

    def test_html_redirect_and_empty_body_never_saved_or_followed(self):
        for status, body in [(302, b'<html>PRIVATE_ERROR_PAGE</html>'), (502, b'')]:
            with self.subTest(status=status):
                d = self.failed(Response(status, body, {'location': 'https://private.invalid/?key='+KEY}))
                self.assertEqual(d['httpStatus'], status)
                self.assertEqual(d['errorCodes'], {})
                self.assertIsNone(d['requestId'])
                self.assertNotIn('PRIVATE_ERROR_PAGE', json.dumps(d))

    def test_oversized_body_has_bounded_read_and_no_partial_parse(self):
        r = Response(500, b' ' * 20000)
        d = self.failed(r)
        self.assertEqual(r.read_limits, [16385])
        self.assertEqual(d['bodyState'], 'too_large')

    def test_body_timeout_keeps_status_and_header_without_exception_text(self):
        r = Response(504, headers={'x-request-id': 'req-timeout_1'}, read_error=True)
        d = self.failed(r)
        self.assertEqual(d['httpStatus'], 504)
        self.assertEqual(d['requestId'], 'req-timeout_1')
        self.assertEqual(d['bodyState'], 'unreadable')
        self.assertNotIn(KEY, json.dumps(d))

    def test_plain_encoded_credentials_and_free_text_are_redacted(self):
        values = [KEY, KEY.lower(), base64.b64encode(KEY.encode()).decode().rstrip('='),
                  KEY.encode().hex(), 'arbitrary private text', 'sk-owned-secret', 'req-one\nInjected: yes']
        for value in values:
            with self.subTest(value=value):
                r = Response(401, json.dumps({'error': {'code': value, 'status': value,
                    'message': KEY}, 'request_id': 'req-'+value}).encode(), {'x-request-id': 'req-'+value})
                d = self.failed(r)
                self.assertEqual(d['errorCodes'], {})
                self.assertIsNone(d['requestId'])
                self.assertNotIn(value, json.dumps(d))

    def test_unrecognized_error_code_is_explicitly_redacted(self):
        d = self.failed(Response(400, b'{"error":{"code":"provider_private_custom_code"}}'))
        self.assertEqual(d['errorCodes'], {})
        self.assertIn('error.code', d['redactedFields'])

    def test_uuid_request_id_and_known_header_allowlist(self):
        rid = 'f98d6c00-a250-430f-92ef-a36e526f5a7b'
        d = self.failed(Response(500, b'{}', {'x-goog-request-id': rid, 'set-cookie': KEY}))
        self.assertEqual(d['requestId'], rid)
        self.assertNotIn('set-cookie', json.dumps(d))

    def test_duplicate_json_fields_are_not_silently_accepted(self):
        d = self.failed(Response(400, b'{"error":{"code":"INVALID_ARGUMENT","code":"UNAVAILABLE"}}'))
        self.assertEqual(d['errorCodes'], {})
        self.assertEqual(d['bodyState'], 'non_json')

    def test_success_bytes_are_unchanged(self):
        raw = b'{"owned":"success"}'
        r = Response(200, raw)
        with owned_http(r) as connection:
            self.assertEqual(ab.post_bytes_once(URL, {'owned': True}, KEY), raw)
        self.assertEqual(r.read_limits, [1000001])
        self.assertEqual(connection.posts, 1)
        self.assertTrue(connection.closed)

    def test_non_http_transport_error_still_propagates_without_retry(self):
        with owned_http(Response(200)) as connection:
            with patch.object(connection, 'getresponse', side_effect=TimeoutError('OWNED_TIMEOUT')):
                with self.assertRaises(ab.Denied) as caught: ab.post_bytes_once(URL, {}, KEY)
                self.assertEqual(caught.exception.diagnostic['exceptionType'], 'TimeoutError')
                self.assertEqual(caught.exception.diagnostic['phase'], 'response_headers')
        self.assertEqual(connection.posts, 1)
        self.assertTrue(connection.closed)

    def test_four_entry_persists_diagnostic_without_second_send(self):
        parent = ROOT/'.runtime-cache/companion-http-diagnostics'
        parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='owned-test-', dir=parent) as tmp:
            folder = four.prepare(ROOT, storage=Path(tmp), now=NOW)
            fake_grant(folder)
            session = four.Session(ROOT, folder, reader=lambda: (_ for _ in ()).throw(AssertionError('key reader denied')),
                                   clock=lambda: NOW)
            session.key = KEY  # Owned test credential, no key reader or source.
            body = ab.read_json(ROOT/four.single.DRAFT/'first-native.request.draft.json')
            r = Response(429, b'{"error":{"status":"RESOURCE_EXHAUSTED","message":"PRIVATE_MESSAGE"}}',
                         {'x-request-id': 'req-integration_1'})
            with owned_http(r) as connection:
                with self.assertRaises(ab.Denied): session.send(0, body)
                with self.assertRaises(ab.Denied): session.send(0, body)
            saved = ab.read_json(folder/'failure-C1.json')
            self.assertEqual(saved['diagnostic']['httpStatus'], 429)
            self.assertEqual(saved['diagnostic']['requestId'], 'req-integration_1')
            self.assertEqual(connection.posts, 1)
            self.assertEqual(session.calls, 1)
            self.assertEqual(session.reads, 0)
            self.assertFalse((folder/'response-C1.http.bin').exists())
            self.assertFalse((folder/'failure-C2.json').exists())
            self.assertNotIn(KEY, json.dumps(saved))
            self.assertNotIn('PRIVATE_MESSAGE', json.dumps(saved))


if __name__ == '__main__':
    unittest.main()
