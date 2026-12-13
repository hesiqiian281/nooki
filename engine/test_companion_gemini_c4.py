"""Fresh C4 scope, saved real synthetic prefix, owned fake transports only."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_c4 as entry
from companion_gemini_native_history import NativeHistory
from test_companion_gemini_native import response, envelope
from test_companion_http_diagnostics import owned_http, Response

NOW = 1794200400
KEY = 'OWNED_C4_ONLY_NOT_A_REAL_KEY_123456'


class C4Tests(unittest.TestCase):
    def setUp(self):
        parent = ROOT/'.runtime-cache/companion-gemini-c4'
        parent.mkdir(parents=True, exist_ok=True)
        temp = tempfile.TemporaryDirectory(prefix='owned-test-', dir=parent)
        self.addCleanup(temp.cleanup)
        self.folder = entry.prepare(ROOT, storage=Path(temp.name), now=NOW)
        self.calls, self.reads = [], []
        self.saved_hashes = entry.inputs(ROOT)[3]
        self.addCleanup(self.assert_origin_unchanged)

    def assert_origin_unchanged(self):
        for name, digest in self.saved_hashes.items(): self.assertEqual(entry.sha(ROOT/name), digest)

    def save(self, name, value):
        (self.folder/name).write_text(json.dumps(value), encoding='utf-8')

    def grant(self):
        a = ab.read_json(self.folder/'approval.json'); r = ab.read_json(self.folder/'cost-review.json')
        r.update(reviewed=True, expires_at=NOW+1800, inputBoundVerified=False,
            outputCapCoversAllBillableOutput=False, boundStatus='unverified_user_monitored')
        a.update(approved=True, authorized_at=NOW, expires_at=NOW+3600,
            acceptUnverifiedNativeParameters=True, acceptDisplayPolicy=entry.display.POLICY,
            billingUncertaintyAccepted=True, maxCostMicrounits=2000000, costReviewSHA256=ab.digest(r))
        self.save('approval.json', a); self.save('cost-review.json', r)
        return a, r

    def reader(self):
        self.reads.append('owned_fake_read')
        return KEY

    def post(self, endpoint, body, key):
        self.calls.append(copy.deepcopy(body))
        self.assertEqual(endpoint, entry.native.ENDPOINT)
        self.assertEqual(key, KEY)
        value = response(json.dumps(envelope('OWNED_C4_ONLY\n\n```text\n  INDENT\n\nLAST\n```'), ensure_ascii=False))
        value['candidates'][0]['content']['parts'].append(dict(thoughtSignature='OWNED_NEW_C4_SIGNATURE'))
        return json.dumps(value, ensure_ascii=False).encode()

    def execute(self, transport=None, clock=None):
        with patch.object(entry.ab.socket, 'getaddrinfo', side_effect=AssertionError('real DNS denied')), \
             patch.object(entry.ab.socket, 'socket', side_effect=AssertionError('real socket denied')):
            return entry.run(ROOT, self.folder, transport=self.post if transport is None else transport,
                             reader=self.reader, clock=clock or (lambda: NOW))

    def test_unapproved_refused_before_reader_transport_or_started(self):
        with self.assertRaisesRegex(ab.Denied, 'fresh_native_c4_authorization_required'): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))
        self.assertFalse((self.folder/'started.json').exists())

    def test_exact_frozen_request_and_six_original_visible_rows(self):
        q = ab.read_json(self.folder/'request.frozen.json')
        self.assertEqual(q, ab.read_json(ROOT/entry.ORIGIN/'request-C4.json'))
        self.assertEqual(len(q['contents']), 7)
        records = ab.read_json(self.folder/'start.native-records.json')
        self.assertEqual(q['contents'][:-1], NativeHistory._prefix(records))
        self.assertEqual(len(ab.read_json(self.folder/'start.visible.json')), 6)
        self.assertTrue(all('thoughtSignature' in c['parts'][0] for c in q['contents'][1:-1:2]))

    def test_success_once_exact_bytes_and_native_reload_without_ui_claim(self):
        self.grant(); outcome = self.execute()
        self.assertEqual(outcome, dict(state='completed_stop_for_review', attempts=1, completed=1))
        self.assertEqual(len(self.calls), 1); self.assertEqual(len(self.reads), 1)
        self.assertEqual(self.calls[0], ab.read_json(ROOT/entry.ORIGIN/'request-C4.json'))
        h = NativeHistory(self.folder/'native-history', Path(entry.ORIGIN).name, display_policy=entry.display.POLICY)
        self.assertEqual(len(h.load()), 4)
        for i in range(1, 4):
            self.assertEqual((self.folder/'native-history'/f'turn-{i:02}.json').read_bytes(),
                (ROOT/entry.ORIGIN/'native-history'/f'turn-{i:02}.json').read_bytes())
        end = ab.read_json(self.folder/'end.visible.json')
        self.assertEqual(end[:6], ab.read_json(self.folder/'start.visible.json'))
        self.assertEqual(end[-1]['content'], ab.decode(ab.read_json(self.folder/'result-C4.json')['content'])['reply'])
        self.assertIn('\n  INDENT\n\n', end[-1]['content'])
        self.assertEqual(ab.read_json(self.folder/'review-C4.json')['historyProjection'], 'experimental_native_not_desktop_commit')
        with self.assertRaisesRegex(ab.Denied, 'native_c4_already_started_no_resume'): self.execute()
        self.assertEqual(len(self.calls), 1); self.assertEqual(len(self.reads), 1)

    def test_timeout_retains_failure_and_consumes_one_no_retry(self):
        self.grant()
        def timeout(*args): self.calls.append('one'); raise TimeoutError('PRIVATE_DETAIL')
        outcome = self.execute(timeout)
        self.assertEqual(outcome['state'], 'stopped_no_retry')
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(ab.read_json(self.folder/'receipt.json')['attempts'], 1)
        self.assertNotIn('PRIVATE_DETAIL', (self.folder/'failure-C4.json').read_text())
        with self.assertRaises(ab.Denied): self.execute(timeout)
        self.assertEqual(len(self.calls), 1)

    def test_http_diagnostic_persisted_one_post_no_raw_error_body(self):
        self.grant()
        r = Response(429, b'{"error":{"status":"RESOURCE_EXHAUSTED","message":"DO_NOT_SAVE"}}',
                     {'x-request-id': 'req-owned_C4_1'})
        with owned_http(r) as connection:
            outcome = entry.run(ROOT, self.folder, reader=self.reader, clock=lambda: NOW)
        self.assertEqual(outcome['state'], 'stopped_no_retry')
        self.assertEqual(connection.posts, 1)
        saved = ab.read_json(self.folder/'failure-C4.json')
        self.assertEqual(saved['diagnostic']['httpStatus'], 429)
        self.assertEqual(saved['diagnostic']['requestId'], 'req-owned_C4_1')
        self.assertNotIn('DO_NOT_SAVE', json.dumps(saved))
        self.assertFalse((self.folder/'response-C4.http.bin').exists())

    def test_nonstop_unknown_usage_invalid_json_and_memory_stop(self):
        self.grant()
        for mode in ('truncated', 'usage', 'invalid_json', 'memory', 'cap'):
            with self.subTest(mode=mode):
                # Each case has its own owned plan; no failed plan is reset.
                folder = entry.prepare(ROOT, storage=self.folder.parent, now=NOW)
                original = self.folder; self.folder = folder; self.grant()
                def bad(*_args):
                    value = response(json.dumps(envelope('OWNED_ONLY')))
                    if mode == 'truncated': value['candidates'][0]['finishReason'] = 'MAX_TOKENS'
                    if mode == 'usage': value['usageMetadata'].pop('thoughtsTokenCount')
                    if mode == 'invalid_json': value = response('NOT_JSON')
                    if mode == 'memory':
                        obj = envelope('OWNED'); obj['memory']['intent'] = 'remember'
                        value = response(json.dumps(obj))
                    if mode == 'cap':
                        value['usageMetadata'].update(candidatesTokenCount=1200, thoughtsTokenCount=1, totalTokenCount=1301)
                    return json.dumps(value).encode()
                try:
                    self.assertEqual(self.execute(bad)['state'], 'stopped_no_retry')
                    self.assertFalse((folder/'completed.json').exists())
                    self.assertTrue((folder/'response-C4.http.bin').exists())
                finally: self.folder = original

    def test_budget_and_one_request_limits_rejected(self):
        for ceiling in (0, 1977329, 2000001):
            a, _ = self.grant(); a['maxCostMicrounits'] = ceiling; self.save('approval.json', a)
            with self.subTest(ceiling=ceiling), self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))
        self.grant()
        self.assertEqual(entry.context(ROOT, self.folder, NOW)[3]['ticket'], 1977330)

    def test_expiry_cancel_and_stale_grant_rejected_before_key(self):
        self.grant()
        with self.assertRaises(ab.Denied): self.execute(clock=lambda: NOW+3601)
        (self.folder/'CANCEL').write_text('OWNED_CANCEL')
        with self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_unverified_billing_and_parameter_scope_need_explicit_acceptance(self):
        for field in ('billingUncertaintyAccepted', 'acceptUnverifiedNativeParameters', 'acceptDisplayPolicy'):
            a, _ = self.grant(); a[field] = None; self.save('approval.json', a)
            with self.subTest(field=field), self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_request_or_visible_prefix_tampering_refused(self):
        self.grant(); original = ab.read_json(self.folder/'request.frozen.json')
        changed = copy.deepcopy(original); changed['generationConfig']['maxOutputTokens'] = 1201
        self.save('request.frozen.json', changed)
        with self.assertRaises(ab.Denied): self.execute()
        self.save('request.frozen.json', original)
        visible = ab.read_json(self.folder/'start.visible.json'); visible[1]['content'] += 'OWNED_TAMPER'
        self.save('start.visible.json', visible)
        with self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_origin_owner_and_parts_tampering_refused(self):
        self.grant(); records = ab.read_json(self.folder/'start.native-records.json')
        records[0]['response']['candidates'][0]['content']['parts'][0]['thoughtSignature'] = 'OWNED_WRONG'
        self.save('start.native-records.json', records)
        with self.assertRaises(ab.Denied): self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_old_batch_approval_is_not_fresh_one_call_permission(self):
        self.save('approval.json', ab.read_json(ROOT/entry.ORIGIN/'approval.json'))
        with self.assertRaises(ab.Denied): self.execute()
        self.assertFalse((self.folder/'started.json').exists())
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_key_echo_stops_before_response_persistence(self):
        self.grant()
        def echo(*_args): return ('{"owned":"'+KEY+'"}').encode()
        self.assertEqual(self.execute(echo)['state'], 'stopped_no_retry')
        self.assertFalse((self.folder/'response-C4.http.bin').exists())
        self.assertFalse((self.folder/'completed.json').exists())

    def test_revocation_during_send_keeps_response_but_never_commits(self):
        self.grant()
        def revoke(*args):
            raw = self.post(*args)
            a = ab.read_json(self.folder/'approval.json'); a['approved'] = False; self.save('approval.json', a)
            return raw
        self.assertEqual(self.execute(revoke)['state'], 'stopped_no_retry')
        self.assertEqual(len(self.calls), 1)
        self.assertTrue((self.folder/'response-C4.http.bin').exists())
        self.assertFalse((self.folder/'completed.json').exists())
        self.assertFalse((self.folder/'native-history').exists())

    def test_path_escape_and_old_id_are_refused(self):
        for value in ('../native-c4-'+'a'*32, Path(entry.ORIGIN).name, 'native-c1-'+'a'*32):
            with self.subTest(value=value), self.assertRaises(ab.Denied): entry.plan_folder(ROOT, value)


if __name__ == '__main__': unittest.main()
