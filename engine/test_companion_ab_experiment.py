"""Standalone experiment budget guards: real frozen inputs, fake transport only."""
import copy
import io
import json
from pathlib import Path
import socket
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab

NOW = 1794049200
FAKE_KEY = 'owned-fixture-credential-never-live'


def save(path, value):
    path.write_text(json.dumps(value), encoding='utf-8')


def approved(plan):
    review = dict(reviewed=True, planSHA256=plan['planSHA256'], model='fixture-reviewed-v1',
        endpoint='https://api.fixture.invalid/v1/chat/completions', currency='USD', expires_at=NOW + 1800,
        maxInputTokens=20000, inputRateMicrounitsPerMillion=1000000,
        outputRateMicrounitsPerMillion=2000000, fixedFeeMicrounitsPerRequest=0,
        inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        evidence='FAKE pricing/bound for guard testing; no live provider claim')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel=plan['channel'],
        model=review['model'], endpoint=review['endpoint'], currency='USD', expires_at=NOW + 3600,
        credential=dict(environmentVariable='COMPANION_AB_TEST_KEY', label='fake-test', scope='this_plan_only'),
        maxCostMicrounits=1000000, costReviewSHA256=ab.digest(review))
    return approval, review


def response():
    return dict(content='Synthetic response for guard tests; no naturalness score.', prompt_tokens=100,
                completion_tokens=20, finish_reason='stop')


class ExperimentTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows = ab.load_materials(ROOT)

    def setUp(self):
        base = ROOT / '.runtime-cache/companion-ab-experiment'
        base.mkdir(parents=True, exist_ok=True)
        self.temp = tempfile.TemporaryDirectory(prefix='test-owned-', dir=base)
        self.addCleanup(self.temp.cleanup)
        self.storage = Path(self.temp.name)
        self.assertTrue(self.storage.resolve().is_relative_to(base.resolve()))
        self.folder, self.plan = ab.prepare(ROOT, storage=self.storage, now=NOW)
        self.approval, self.review = approved(self.plan)
        self.calls, self.reads = [], []

    def authorize(self):
        save(self.folder / 'approval.json', self.approval)
        save(self.folder / 'cost-review.json', self.review)

    def sender(self, endpoint, payload, key):
        self.calls.append((endpoint, payload, key))
        return response()

    def reader(self, name):
        self.reads.append(name)
        return FAKE_KEY

    def run_plan(self, **kwargs):
        return ab.run(ROOT, self.folder, transport=kwargs.get('transport', self.sender),
                      credential_reader=kwargs.get('credential_reader', self.reader),
                      clock=kwargs.get('clock', lambda: NOW))

    def test_prepare_is_unapproved_single_channel_with_predetermined_balanced_order(self):
        self.assertFalse(ab.read_json(self.folder / 'approval.json')['approved'])
        self.assertEqual(len(self.plan['jobIds']), 24)
        self.assertEqual(len(set(self.plan['jobIds'])), 24)
        self.assertTrue(all(name.startswith('desktop/') for name in self.plan['jobIds']))
        self.assertEqual([name.rsplit('/', 1)[-1] for name in self.plan['jobIds'][:4]], ['A', 'B', 'B', 'A'])
        self.assertEqual(self.plan['limits'], dict(maxRequests=24, maxOutputTokens=1536, maxTotalOutputTokens=36864, retries=0))
        self.assertFalse((self.folder / 'started.json').exists())
        hashes = dict(ab.FROZEN_HASHES)
        try:
            self.plan['frozenHashes']['summary.json'] = 'caller mutation'
            self.assertEqual(ab.FROZEN_HASHES, hashes)
        finally:
            ab.FROZEN_HASHES.clear()
            ab.FROZEN_HASHES.update(hashes)

    def test_each_channel_selects_only_its_frozen_pairs_without_qq_operations(self):
        for channel in ab.CHANNELS:
            jobs = ab.job_ids(channel)
            self.assertEqual(len(jobs), 24)
            self.assertTrue(all(self.rows[job]['channel'] == channel for job in jobs))
            self.assertEqual({job.split('/')[1] for job in jobs}, {'clean', 'old_advice'})
        self.assertEqual(self.calls, [])

    def test_unapproved_plan_stops_before_credentials_transport_and_ledger(self):
        with self.assertRaisesRegex(ab.Denied, 'approval_required'):
            self.run_plan()
        self.assertEqual(self.reads, [])
        self.assertEqual(self.calls, [])
        self.assertFalse((self.folder / 'started.json').exists())

    def test_incomplete_or_unreviewed_model_cost_and_credential_scope_are_rejected(self):
        mutations = [lambda a, r: a.update(model=None), lambda a, r: a.update(endpoint='http://127.0.0.1:18281'),
            lambda a, r: a.update(endpoint='https://user:pass@api.fixture.invalid/chat/completions'),
            lambda a, r: a.update(endpoint='https://127.0.0.1/chat/completions'),
            lambda a, r: a.update(expires_at=NOW), lambda a, r: a['credential'].update(scope='all_apps'),
            lambda a, r: a['credential'].update(environmentVariable='.env'),
            lambda a, r: a['credential'].update(environmentVariable='PATH'), lambda a, r: r.update(reviewed=False),
            lambda a, r: r.update(inputBoundVerified=False), lambda a, r: r.update(outputCapCoversAllBillableOutput=False),
            lambda a, r: r.update(evidence=''), lambda a, r: r.update(model='different-model'),
            lambda a, r: r.update(expires_at=NOW), lambda a, r: r.update(maxInputTokens=True)]
        original_a, original_r = copy.deepcopy(self.approval), copy.deepcopy(self.review)
        for mutation in mutations:
            self.approval, self.review = copy.deepcopy(original_a), copy.deepcopy(original_r)
            mutation(self.approval, self.review)
            self.approval['costReviewSHA256'] = ab.digest(self.review)
            self.authorize()
            with self.assertRaises(ab.Denied):
                self.run_plan()
            self.assertFalse((self.folder / 'started.json').exists())
        self.assertEqual(self.reads, [])
        self.assertEqual(self.calls, [])

    def test_rehashed_tampered_plan_cannot_raise_caps_mix_channels_or_enable_retry(self):
        for mutate in (lambda p: p['limits'].update(maxRequests=25), lambda p: p['limits'].update(maxOutputTokens=1537),
                       lambda p: p['limits'].update(retries=1), lambda p: p['jobIds'].__setitem__(0, ab.job_ids('qq_group')[0])):
            changed = copy.deepcopy(self.plan)
            mutate(changed)
            changed['planSHA256'] = ab.digest({k: v for k, v in changed.items() if k != 'planSHA256'})
            with self.assertRaises(ab.Denied):
                ab.validate_plan(changed, NOW)

    def test_money_ceiling_is_reserved_before_any_credential_or_send(self):
        policy = ab.validate_approval(self.plan, self.approval, self.review, NOW)
        self.approval['maxCostMicrounits'] = policy['ticket'] * 24 - 1
        self.authorize()
        with self.assertRaisesRegex(ab.Denied, 'full_plan_cost_exceeds_ceiling'):
            self.run_plan()
        self.assertEqual(self.reads, [])
        self.assertEqual(self.calls, [])

    def test_cost_rounding_is_upward_and_bool_or_negative_numbers_are_not_money(self):
        self.review.update(maxInputTokens=1, inputRateMicrounitsPerMillion=1,
                           outputRateMicrounitsPerMillion=1)
        self.approval['costReviewSHA256'] = ab.digest(self.review)
        self.assertEqual(ab.validate_approval(self.plan, self.approval, self.review, NOW)['ticket'], 1)
        for value in (True, -1, 0, 1.5):
            self.approval['maxCostMicrounits'] = value
            with self.assertRaises(ab.Denied):
                ab.validate_approval(self.plan, self.approval, self.review, NOW)

    def test_full_run_has_24_once_only_payloads_1536_cap_and_durable_pre_send_reservations(self):
        self.authorize()

        def observed(endpoint, payload, key):
            journal = (self.folder / 'journal.jsonl').read_text(encoding='utf-8')
            self.assertEqual(ab.decode(journal.splitlines()[-1])['kind'], 'reserved')
            return self.sender(endpoint, payload, key)

        result = self.run_plan(transport=observed)
        self.assertEqual(result['attempts'], 24)
        self.assertEqual(self.reads, ['COMPANION_AB_TEST_KEY'])
        self.assertEqual(len(self.calls), 24)
        for job, (_endpoint, payload, _key) in zip(self.plan['jobIds'], self.calls):
            expected = copy.deepcopy(self.rows[job]['request'])
            expected['model'] = 'fixture-reviewed-v1'
            self.assertEqual(payload, expected)
            self.assertEqual(payload['max_tokens'], 1536)
        journal = (self.folder / 'journal.jsonl').read_text(encoding='utf-8')
        self.assertNotIn(FAKE_KEY, journal)
        self.assertEqual(len(journal.splitlines()), 49)
        self.assertEqual(self.run_plan()['callsThisRun'], 0)
        self.assertEqual(len(self.calls), 24)
        self.assertEqual(self.reads, ['COMPANION_AB_TEST_KEY'])

    def test_timeout_is_charged_once_stops_entire_batch_and_cannot_resume(self):
        self.authorize()

        def timeout(*args):
            self.calls.append(args)
            raise TimeoutError(FAKE_KEY)

        with self.assertRaisesRegex(ab.Denied, '^request_unknown_batch_stopped_no_retry$'):
            self.run_plan(transport=timeout)
        self.assertEqual(len(self.calls), 1)
        events = [ab.decode(line) for line in (self.folder / 'journal.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertEqual([row['kind'] for row in events], ['binding', 'reserved', 'stopped_unknown'])
        self.assertEqual(events[1]['outputTokens'], 1536)
        self.assertGreater(events[1]['costMicrounits'], 0)
        with self.assertRaisesRegex(ab.Denied, 'previous_unknown_no_resume'):
            self.run_plan()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(len(self.reads), 1)

    def test_invalid_usage_or_response_never_triggers_repair_or_a_second_request(self):
        for mutate in (lambda r: r.update(completion_tokens=1537), lambda r: r.update(prompt_tokens=20001),
                       lambda r: r.update(prompt_tokens=None), lambda r: r.update(finish_reason='tool_calls'),
                       lambda r: r.update(content=''), lambda r: r.update(secret=FAKE_KEY),
                       lambda r: r.update(content=FAKE_KEY)):
            folder, plan = ab.prepare(ROOT, storage=self.storage, now=NOW)
            approval, review = approved(plan)
            save(folder / 'approval.json', approval)
            save(folder / 'cost-review.json', review)
            calls = []

            def invalid(*args):
                calls.append(args)
                value = response()
                mutate(value)
                return value

            with self.assertRaisesRegex(ab.Denied, 'request_unknown_batch_stopped_no_retry'):
                ab.run(ROOT, folder, transport=invalid, credential_reader=lambda _name: FAKE_KEY, clock=lambda: NOW)
            self.assertEqual(len(calls), 1)
            self.assertNotIn(FAKE_KEY, (folder / 'journal.jsonl').read_text(encoding='utf-8'))

    def test_cancellation_after_reservation_counts_and_stops_without_retry(self):
        self.authorize()
        with self.assertRaises(KeyboardInterrupt):
            self.run_plan(transport=lambda *_args: (_ for _ in ()).throw(KeyboardInterrupt()))
        with self.assertRaisesRegex(ab.Denied, 'previous_unknown_no_resume'):
            self.run_plan()

    def test_pending_or_partial_journal_never_resets_budget(self):
        self.authorize()
        policy = ab.validate_approval(self.plan, self.approval, self.review, NOW)
        ab.journal_state(self.folder, self.plan, policy, self.rows, self.approval)
        first = self.plan['jobIds'][0]
        ab.append_event(self.folder / 'journal.jsonl', dict(kind='reserved', sample=first,
            payloadSHA256=ab.digest(ab.payload_for(self.rows[first], self.approval['model'])),
            costMicrounits=policy['ticket'], outputTokens=1536))
        with self.assertRaisesRegex(ab.Denied, 'previous_pending_no_resume'):
            self.run_plan()
        with (self.folder / 'journal.jsonl').open('ab') as stream:
            stream.write(b'{partial')
        with self.assertRaisesRegex(ab.Denied, 'partial_journal_review_required'):
            self.run_plan()
        self.assertEqual(self.reads, [])

    def test_missing_journal_with_started_marker_does_not_start_over(self):
        self.authorize()
        policy = ab.validate_approval(self.plan, self.approval, self.review, NOW)
        ab.journal_state(self.folder, self.plan, policy, self.rows, self.approval)
        (self.folder / 'journal.jsonl').unlink()  # Only this test-owned file.
        with self.assertRaisesRegex(ab.Denied, 'experiment_state_missing_review_required'):
            self.run_plan()
        self.assertEqual(self.reads, [])

    def test_foreign_or_stale_lock_is_preserved_and_blocks_before_credentials(self):
        self.authorize()
        (self.folder / 'run.lock').write_text('other-owner', encoding='ascii')
        with self.assertRaisesRegex(ab.Denied, 'experiment_locked_review_required'):
            self.run_plan()
        self.assertEqual((self.folder / 'run.lock').read_text(), 'other-owner')
        self.assertEqual(self.reads, [])

    def test_approval_cannot_be_reused_for_a_different_plan(self):
        folder, _plan = ab.prepare(ROOT, storage=self.storage, now=NOW)
        save(folder / 'approval.json', self.approval)
        save(folder / 'cost-review.json', self.review)
        with self.assertRaisesRegex(ab.Denied, 'approval_scope_mismatch'):
            ab.run(ROOT, folder, transport=self.sender, credential_reader=self.reader, clock=lambda: NOW)
        self.assertEqual(self.reads, [])

    def test_copying_an_approved_plan_to_a_fresh_directory_cannot_reset_its_budget(self):
        self.authorize()
        clone = self.storage / 'clone' / self.plan['id']
        clone.mkdir(parents=True)
        for name in ('plan.json', 'approval.json', 'cost-review.json'):
            (clone / name).write_bytes((self.folder / name).read_bytes())
        with self.assertRaisesRegex(ab.Denied, 'plan_directory_mismatch'):
            ab.run(ROOT, clone, transport=self.sender, credential_reader=self.reader, clock=lambda: NOW)
        self.assertEqual(self.reads, [])
        self.assertEqual(self.calls, [])

    def test_approval_edit_or_expiry_between_requests_stops_before_next_send(self):
        self.authorize()

        def revoke(*args):
            result = self.sender(*args)
            changed = copy.deepcopy(self.approval)
            changed['approved'] = False
            save(self.folder / 'approval.json', changed)
            return result

        with self.assertRaisesRegex(ab.Denied, 'approval_changed_during_run'):
            self.run_plan(transport=revoke)
        self.assertEqual(len(self.calls), 1)

    def test_expiring_budget_review_is_rechecked_before_each_attempt(self):
        self.authorize()
        clock = [NOW]

        def expire(*args):
            result = self.sender(*args)
            clock[0] += 1801
            return result

        with self.assertRaisesRegex(ab.Denied, 'cost_review_expired'):
            self.run_plan(transport=expire, clock=lambda: clock[0])
        self.assertEqual(len(self.calls), 1)

    def test_frozen_file_drift_is_rejected_without_credentials_or_requests(self):
        self.authorize()
        original = Path.read_bytes

        def changed(target):
            raw = original(target)
            return raw + b' ' if target.name == 'requests.synthetic.json' else raw

        with patch.object(Path, 'read_bytes', changed), self.assertRaisesRegex(ab.Denied, 'frozen_material_changed'):
            self.run_plan()
        self.assertEqual(self.reads, [])

    def test_duplicate_json_nonfinite_values_and_paths_outside_storage_are_rejected(self):
        for raw in ('{"approved":false,"approved":true}', '{"x":NaN}'):
            with self.assertRaises(ab.Denied):
                ab.decode(raw)
        with self.assertRaises(ab.Denied):
            ab.contained(self.storage, self.storage / '../outside')


class TransportTests(unittest.TestCase):
    def fake_connection(self, status=200, body=None, failure=None):
        calls = []
        value = body or {'choices': [{'message': {'content': 'Synthetic reply'}, 'finish_reason': 'stop'}],
                         'usage': {'prompt_tokens': 100, 'completion_tokens': 20}}

        class Response:
            def read(self, limit):
                calls.append(('read', limit))
                return json.dumps(value).encode('utf-8')

        Response.status = status

        class Connection:
            def connect(self):
                calls.append(('connect',))

            def request(self, method, path, body, headers):
                calls.append((method, path, ab.decode(body), headers['Authorization']))
                if failure:
                    raise failure

            def getresponse(self):
                return Response()

            def close(self):
                calls.append(('closed',))

        return Connection(), calls

    def test_transport_has_one_post_no_redirect_retry_or_sampling_fallback(self):
        for status in (200, 301, 400, 429, 500):
            connection, calls = self.fake_connection(status)
            with patch.object(ab.socket, 'getaddrinfo', return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]), \
                 patch.object(ab.http.client, 'HTTPSConnection', return_value=connection):
                if status == 200:
                    result = ab.post_once('https://api.fixture.invalid/v1/chat/completions', {'max_tokens': 1536}, FAKE_KEY)
                    self.assertEqual(result['completion_tokens'], 20)
                else:
                    with self.assertRaisesRegex(ab.Denied, 'http_status_failed_no_retry') as caught:
                        ab.post_once('https://api.fixture.invalid/v1/chat/completions', {'max_tokens': 1536}, FAKE_KEY)
                    self.assertEqual(caught.exception.diagnostic['httpStatus'], status)
            self.assertEqual(len([row for row in calls if row[0] == 'POST']), 1)
            self.assertEqual(calls[-1], ('closed',))
            if status != 200:
                # Failure diagnostics read once with a separate 16 KiB cap;
                # neither a redirect nor an error can trigger another POST.
                self.assertEqual([row for row in calls if row[0] == 'read'], [('read', 16385)])

    def test_nonpublic_dns_never_connects_or_falls_back(self):
        for address in ('127.0.0.1', '198.18.0.1', '10.0.0.1', '::1'):
            with patch.object(ab.socket, 'getaddrinfo', return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, '', (address, 443))]), \
                 patch.object(ab.http.client, 'HTTPSConnection') as create:
                with self.assertRaisesRegex(ab.Denied, 'endpoint_dns_not_public'):
                    ab.post_once('https://api.fixture.invalid/v1/chat/completions', {}, FAKE_KEY)
                create.assert_not_called()

    def test_connection_failure_is_not_retried_and_is_closed(self):
        connection, calls = self.fake_connection(failure=TimeoutError('owned fake timeout'))
        with patch.object(ab.socket, 'getaddrinfo', return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443))]), \
             patch.object(ab.http.client, 'HTTPSConnection', return_value=connection):
            with self.assertRaises(ab.Denied) as caught:
                ab.post_once('https://api.fixture.invalid/v1/chat/completions', {}, FAKE_KEY)
            self.assertEqual(caught.exception.diagnostic['exceptionType'], 'TimeoutError')
            self.assertEqual(caught.exception.diagnostic['phase'], 'request_send')
        self.assertEqual(len([row for row in calls if row[0] == 'POST']), 1)
        self.assertEqual(calls[-1], ('closed',))

    def test_stdlib_connection_uses_one_pinned_ip_and_original_tls_hostname(self):
        data = json.dumps({'choices': [{'message': {'content': 'Synthetic TLS reply'}, 'finish_reason': 'stop'}],
                           'usage': {'prompt_tokens': 100, 'completion_tokens': 10}}).encode('utf-8')
        wire = b'HTTP/1.1 200 OK\r\nContent-Length: ' + str(len(data)).encode('ascii') + b'\r\n\r\n' + data
        events = []

        class Socket:
            def settimeout(self, value):
                events.append(('timeout', value))

            def setsockopt(self, *_args):
                pass

            def connect(self, address):
                events.append(('connect', address))

            def sendall(self, _data):
                events.append(('send',))

            def makefile(self, _mode):
                return io.BytesIO(wire)

            def close(self):
                events.append(('close',))

        sock, context = Socket(), MagicMock()
        context.wrap_socket.return_value = sock
        with patch.object(ab.socket, 'getaddrinfo', return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.8.8', 443)),
                (socket.AF_INET, socket.SOCK_STREAM, 6, '', ('8.8.4.4', 443))]), \
             patch.object(ab.socket, 'socket', return_value=sock), \
             patch.object(ab.http.client.ssl, '_create_default_https_context', return_value=context):
            result = ab.post_once('https://api.fixture.invalid/v1/chat/completions', {'max_tokens': 1536}, FAKE_KEY)
        self.assertEqual(result['content'], 'Synthetic TLS reply')
        self.assertEqual([event for event in events if event[0] == 'connect'], [('connect', ('8.8.8.8', 443))])
        context.wrap_socket.assert_called_once_with(sock, server_hostname='api.fixture.invalid')
