"""Parent failure is immutable and consumes one of the original 24 slots."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_continuation as remaining
from test_companion_ab_experiment import NOW, FAKE_KEY, approved, response, save


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='test-remaining-', dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.parent, self.plan = ab.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.approval, self.review = approved(self.plan)
        save(self.parent / 'approval.json', self.approval)
        save(self.parent / 'cost-review.json', self.review)
        save(self.parent / 'authorization-record.json', dict(authorizedAt=NOW))
        save(self.parent / 'live-attempt.json', dict(planSHA256=self.plan['planSHA256']))
        def dns_failure(*_args):
            raise ab.Denied('endpoint_dns_not_public')
        with self.assertRaisesRegex(ab.Denied, 'request_unknown_batch_stopped_no_retry'):
            ab.run(ROOT, self.parent, transport=dns_failure, credential_reader=lambda _name: FAKE_KEY, clock=lambda: NOW)
        save(self.parent / 'execution-receipt.json', dict(plan=self.plan['id'], transportEntries=1,
             transportDenial='endpoint_dns_not_public', state='stopped', retries=0))
        self.parent_bytes = {name: (self.parent / name).read_bytes() for name in remaining.PARENT_FILES}
        self.child, self.spec = remaining.prepare(ROOT, self.parent, self.approval, self.review,
                                                 'Explicit fake approval: remaining IDs only', now=NOW)
        self.calls, self.reads = [], []

    def sender(self, endpoint, payload, key):
        self.calls.append(copy.deepcopy(payload))
        return response()

    def reader(self, name):
        self.reads.append(name)
        return FAKE_KEY

    def run_remaining(self, **kwargs):
        return remaining.run(ROOT, self.parent, transport=kwargs.get('transport', self.sender),
            credential_reader=self.reader, clock=kwargs.get('clock', lambda: NOW))

    def update_spec(self):
        self.spec['continuationSHA256'] = ab.digest({k: v for k, v in self.spec.items() if k != 'continuationSHA256'})
        save(self.child / 'continuation.json', self.spec)

    def assert_parent_unchanged(self):
        self.assertEqual(self.parent_bytes, {name: (self.parent / name).read_bytes() for name in remaining.PARENT_FILES})

    def test_exact_remaining_23_and_total_inherited_budget(self):
        self.assertEqual(self.spec['jobIds'], self.plan['jobIds'][1:])
        result = self.run_remaining()
        self.assertEqual(len(self.calls), 23)
        self.assertEqual(result['totalAttempts'], 24)
        self.assertEqual(result['reservedCostMicrounits'], self.spec['inheritedReservedCostMicrounits'] * 24)
        self.assertEqual(len(self.reads), 1)
        self.assert_parent_unchanged()

    def test_completed_repeat_reads_no_key_sends_no_request(self):
        self.run_remaining()
        count, reads = len(self.calls), len(self.reads)
        result = self.run_remaining()
        self.assertEqual(result['callsThisRun'], 0)
        self.assertEqual((len(self.calls), len(self.reads)), (count, reads))

    def test_unknown_stops_and_cannot_resume(self):
        def failure(*args):
            self.calls.append(args[1])
            raise TimeoutError('offline only')
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.run_remaining(transport=failure)
        with self.assertRaisesRegex(ab.Denied, 'remaining_previous_unknown_no_resume'):
            self.run_remaining()
        self.assertEqual((len(self.calls), len(self.reads)), (1, 1))
        self.assert_parent_unchanged()

    def test_parent_drift_denied_before_key(self):
        save(self.parent / 'live-attempt.json', dict(changed=True))
        with self.assertRaisesRegex(ab.Denied, 'remaining_parent_binding_changed'):
            self.run_remaining()
        self.assertFalse(self.reads or self.calls)

    def test_failed_sample_cannot_be_put_back_even_with_rehashed_spec(self):
        self.spec['jobIds'] = self.plan['jobIds']
        self.update_spec()
        with self.assertRaisesRegex(ab.Denied, 'remaining_scope_invalid'):
            self.run_remaining()
        self.assertFalse(self.reads)

    def test_inherited_cost_cannot_be_refunded(self):
        self.spec['inheritedReservedCostMicrounits'] = 0
        self.update_spec()
        with self.assertRaisesRegex(ab.Denied, 'remaining_scope_invalid'):
            self.run_remaining()

    def test_ceiling_or_model_cannot_change(self):
        self.spec['approval']['maxCostMicrounits'] += 1
        self.update_spec()
        with self.assertRaisesRegex(ab.Denied, 'remaining_original_scope_changed'):
            self.run_remaining()
        self.assertFalse(self.reads)

    def test_second_prepare_cannot_reset_remaining_budget(self):
        with self.assertRaisesRegex(ab.Denied, 'remaining_already_prepared_no_reset'):
            remaining.prepare(ROOT, self.parent, self.approval, self.review, 'second fake approval', now=NOW)
        self.assert_parent_unchanged()

    def test_directory_binding_prevents_copy(self):
        self.spec['directory'] = self.spec['directory'] + '-copy'
        self.update_spec()
        with self.assertRaisesRegex(ab.Denied, 'remaining_parent_binding_changed'):
            self.run_remaining()

    def test_pending_and_partial_journal_refused_before_key(self):
        context = remaining.validate(ROOT, self.parent, self.spec, NOW)
        remaining.ledger(context, self.spec)
        ab.append_event(self.child / 'journal.jsonl', remaining.reservation(context, self.spec, 0))
        with self.assertRaisesRegex(ab.Denied, 'remaining_previous_pending_no_resume'):
            self.run_remaining()
        self.assertFalse(self.reads)
        with (self.child / 'journal.jsonl').open('ab') as stream:
            stream.write(b'{')
        with self.assertRaisesRegex(ab.Denied, 'remaining_partial_journal'):
            self.run_remaining()

    def test_parent_lock_and_old_entry_still_fail_closed(self):
        with ab.exclusive(self.parent):
            with self.assertRaisesRegex(ab.Denied, 'experiment_locked_review_required'):
                self.run_remaining()
        with self.assertRaisesRegex(ab.Denied, 'previous_unknown_no_resume'):
            ab.run(ROOT, self.parent, credential_reader=self.reader, transport=self.sender, clock=lambda: NOW)
        self.assertFalse(self.reads)

    def test_reflected_key_is_never_persisted(self):
        def reflected(*_args):
            value = response()
            value['content'] = FAKE_KEY
            return value
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.run_remaining(transport=reflected)
        for name in ('journal.jsonl', 'transport-observations.jsonl'):
            self.assertNotIn(FAKE_KEY, (self.child / name).read_text(encoding='utf-8'))

    def test_empty_truncated_response_preserved_but_not_retried(self):
        def empty(*_args):
            return dict(content=None, prompt_tokens=100, completion_tokens=1536, finish_reason='length')
        with self.assertRaisesRegex(ab.Denied, 'remaining_request_stopped_no_retry'):
            self.run_remaining(transport=empty)
        raw = (self.child / 'transport-observations.jsonl').read_text(encoding='utf-8')
        self.assertEqual(json.loads(raw)['result']['completion_tokens'], 1536)
        self.assertIsNone(json.loads(raw)['result']['content'])
        self.assert_parent_unchanged()

    def test_original_expired_approval_needs_fresh_remaining_authorization(self):
        future = NOW + 4000
        with self.assertRaisesRegex(ab.Denied, 'approval_expired'):
            self.run_remaining(clock=lambda: future)
        self.spec['approval']['expires_at'] = future + 1800
        self.spec['costReview']['expires_at'] = future + 1800
        self.spec['approval']['costReviewSHA256'] = ab.digest(self.spec['costReview'])
        self.update_spec()
        result = self.run_remaining(clock=lambda: future)
        self.assertEqual(result['totalAttempts'], 24)
        self.assert_parent_unchanged()
