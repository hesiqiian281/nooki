"""Explicit final17 authorization preserves both previous stopped ledgers."""
import copy
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_continuation as remaining
import test_companion_ab_continuation as prior_tests
from test_companion_ab_experiment import NOW, FAKE_KEY, response, save


class FinalRemainingTests(unittest.TestCase):
    def setUp(self):
        self.fixture = prior_tests.ContinuationTests()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.parent = self.fixture.parent
        sent = []
        def first_phase(*_args):
            sent.append(True)
            return response() if len(sent) < 6 else dict(content='', prompt_tokens=100, completion_tokens=1536, finish_reason='length')
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.fixture.run_remaining(transport=first_phase)
        save(self.fixture.child / 'live-attempt.json', dict(continuationSHA256=self.fixture.spec['continuationSHA256']))
        save(self.fixture.child / 'execution-receipt.json', dict(transportEntries=6, state='stopped_no_retry', retries=0))
        self.old_bytes = {str(p.relative_to(self.parent)): p.read_bytes() for p in self.parent.rglob('*.json*') if p.is_file()}
        self.child, self.spec = remaining.prepare_final(ROOT, self.parent, self.fixture.approval,
            self.fixture.review, 'Explicit fake final17 authorization; mark known empty length as failure, never retry', now=NOW)
        self.calls, self.reads = [], []

    def sender(self, endpoint, payload, key):
        self.calls.append(copy.deepcopy(payload))
        return response()

    def reader(self, name):
        self.reads.append(name)
        return FAKE_KEY

    def execute(self, transport=None):
        return remaining.run_final(ROOT, self.parent, transport=transport or self.sender,
                                   credential_reader=self.reader, clock=lambda: NOW)

    def seal(self):
        self.spec['continuationSHA256'] = ab.digest({k: v for k, v in self.spec.items() if k != 'continuationSHA256'})
        save(self.child / 'continuation.json', self.spec)

    def assert_history_preserved(self):
        for name, raw in self.old_bytes.items():
            self.assertEqual((self.parent / name).read_bytes(), raw, name)

    def test_seventeen_only_inherits_seven_and_repeat_is_zero(self):
        self.assertEqual(self.spec['jobIds'], self.fixture.plan['jobIds'][7:])
        self.assertEqual(self.spec['inheritedAttempts'], 7)
        self.assertEqual(self.spec['inheritedReservedCostMicrounits'], 7 * self.fixture.spec['inheritedReservedCostMicrounits'])
        result = self.execute()
        self.assertEqual(len(self.calls), 17)
        self.assertEqual(result['totalAttempts'], 24)
        self.assertEqual(result['reservedCostMicrounits'], 24 * self.fixture.spec['inheritedReservedCostMicrounits'])
        self.assertEqual(self.execute()['callsThisRun'], 0)
        self.assertEqual((len(self.calls), len(self.reads)), (17, 1))
        self.assert_history_preserved()

    def test_known_empty_length_is_failed_sample_not_success_or_retry(self):
        def sender(endpoint, payload, key):
            self.calls.append(payload)
            if len(self.calls) == 2:
                return dict(content='', prompt_tokens=100, completion_tokens=1536, finish_reason='length')
            return response()
        self.execute(sender)
        events = [json.loads(line) for line in (self.child / 'journal.jsonl').read_text(encoding='utf-8').splitlines()]
        self.assertEqual(sum(e['kind'] == 'reserved' for e in events), 17)
        self.assertEqual(sum(e['kind'] == 'completed' for e in events), 16)
        self.assertEqual(sum(e['kind'] == 'sample_failed_length' for e in events), 1)
        self.assertEqual(len(self.calls), 17)
        self.assert_history_preserved()

    def test_other_empty_or_overcap_still_stops(self):
        def invalid(*_args):
            return dict(content='', prompt_tokens=100, completion_tokens=1537, finish_reason='length')
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.execute(invalid)
        with self.assertRaisesRegex(ab.Denied, 'remaining_previous_unknown_no_resume'):
            self.execute()
        self.assertEqual(len(self.reads), 1)
        self.assertFalse(remaining.bounded_length_failure(dict(content='', prompt_tokens=100,
            completion_tokens=1536, finish_reason='stop'), 20000))

    def test_timeout_remains_unknown_and_stops(self):
        def timeout(*_args):
            self.calls.append(True)
            raise TimeoutError('offline fixture')
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.execute(timeout)
        with self.assertRaisesRegex(ab.Denied, 'remaining_previous_unknown_no_resume'):
            self.execute()
        self.assertEqual((len(self.calls), len(self.reads)), (1, 1))

    def test_prior_drift_rejected_before_credential(self):
        save(self.fixture.child / 'live-attempt.json', dict(changed=True))
        with self.assertRaisesRegex(ab.Denied, 'final_remaining_prior_binding_changed'):
            self.execute()
        self.assertFalse(self.reads)

    def test_cannot_refund_or_reinsert_consumed_id(self):
        self.spec['jobIds'][0] = self.fixture.plan['jobIds'][6]
        self.spec['inheritedAttempts'] = 6
        self.seal()
        with self.assertRaisesRegex(ab.Denied, 'final_remaining_scope_invalid'):
            self.execute()
        self.assertFalse(self.reads)

    def test_cannot_reprepare_or_raise_ceiling(self):
        with self.assertRaisesRegex(ab.Denied, 'final_remaining_already_prepared_no_reset'):
            remaining.prepare_final(ROOT, self.parent, self.fixture.approval, self.fixture.review, 'fake', now=NOW)
        self.spec['approval']['maxCostMicrounits'] += 1
        self.seal()
        with self.assertRaisesRegex(ab.Denied, 'final_remaining_original_scope_changed'):
            self.execute()

    def test_pending_final_request_cannot_be_resent(self):
        context = remaining.validate_final(ROOT, self.parent, self.spec, NOW)
        remaining.ledger(context, self.spec)
        ab.append_event(self.child / 'journal.jsonl', remaining.reservation(context, self.spec, 0))
        with self.assertRaisesRegex(ab.Denied, 'remaining_previous_pending_no_resume'):
            self.execute()
        self.assertFalse(self.reads)
