"""Only synthetic credentials/transport. Original 24-slot ledgers are never opened for writing."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_tail as tail

NOW = 1794049200
KEY = 'synthetic-tail-test-key-only'


def save(path, value):
    path.write_text(json.dumps(value), encoding='utf-8')


def authorization(plan):
    review = dict(reviewed=True, planSHA256=plan['planSHA256'], model=tail.MODEL, endpoint=tail.ENDPOINT,
        currency='CNY', expires_at=NOW + 1800, maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000, outputRateMicrounitsPerMillion=8000000,
        fixedFeeMicrounitsPerRequest=0, inputBoundVerified=True, outputCapCoversAllBillableOutput=True,
        evidence='Synthetic cost review for offline guard testing only.')
    approval = dict(approved=True, planSHA256=plan['planSHA256'], channel='desktop', model=tail.MODEL,
        endpoint=tail.ENDPOINT, currency='CNY', expires_at=NOW + 1800, maxCostMicrounits=17000000,
        credential=dict(environmentVariable='COMPANION_TAIL_BATCH_KEY', label='synthetic key', scope='this_plan_only'),
        costReviewSHA256=ab.digest(review))
    return approval, review


class TailTests(unittest.TestCase):
    def setUp(self):
        storage = ROOT / '.runtime-cache/companion-ab-experiment'
        self.temp = tempfile.TemporaryDirectory(prefix='test-tail-owned-', dir=storage)
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = tail.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.approval, self.review = authorization(self.plan)
        self.calls, self.reads = [], []

    def authorize(self):
        save(self.folder / 'approval.json', self.approval)
        save(self.folder / 'cost-review.json', self.review)

    def sender(self, endpoint, payload, key):
        self.calls.append(copy.deepcopy(payload))
        self.assertEqual((endpoint, key), (tail.ENDPOINT, KEY))
        events = [ab.decode(line) for line in (self.folder / 'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(events[-1]['kind'], 'reserved')
        self.assertEqual(events[-1]['payloadSHA256'], ab.digest(payload))
        return dict(content='Synthetic result; no effect claim.', prompt_tokens=2000,
                    completion_tokens=100, finish_reason='stop')

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def execute(self, **kwargs):
        return tail.run(ROOT, self.folder, transport=kwargs.get('transport', self.sender),
            credential_reader=self.reader, clock=kwargs.get('clock', lambda: NOW))

    def test_prepare_has_exact_eight_counterbalanced_requests_and_no_authorization(self):
        self.assertFalse(ab.read_json(self.folder / 'approval.json')['approved'])
        self.assertEqual(self.plan['jobIds'], tail.jobs())
        self.assertEqual(self.plan['limits'], dict(maxRequests=8, maxOutputTokens=1536,
                                                 maxTotalOutputTokens=12288, retries=0))
        self.assertEqual([job.rsplit('/', 1)[-1] for job in tail.jobs()], ['B0','B1','B1','B0','B0','B1','B1','B0'])
        self.assertFalse((self.folder / 'started.json').exists())

    def test_unapproved_stops_before_credential_and_transport(self):
        with self.assertRaisesRegex(ab.Denied, 'approval_required'):
            self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_complete_eight_exact_frozen_requests_and_cold_rerun_sends_zero(self):
        self.authorize()
        result = self.execute()
        self.assertEqual((result['attempts'], result['callsThisRun'], result['reservedCostMicrounits']),
                         (8, 8, 16875520))
        rows = tail.materials(ROOT)
        self.assertEqual(self.calls, [rows[job]['request'] for job in tail.jobs()])
        self.assertEqual(self.execute()['callsThisRun'], 0)
        self.assertEqual(len(self.reads), 1)

    def test_underfunded_plan_denied_before_credential(self):
        self.approval['maxCostMicrounits'] = 16875519
        self.authorize()
        with self.assertRaisesRegex(ab.Denied, 'full_plan_cost_exceeds_ceiling'):
            self.execute()
        self.assertEqual(self.reads, [])

    def test_changed_model_endpoint_cap_and_scope_rejected(self):
        original = copy.deepcopy(self.approval)
        for mutation in [lambda a: a.update(model='other-model'),
                         lambda a: a.update(endpoint='https://api.other.invalid/chat/completions'),
                         lambda a: a.update(maxCostMicrounits=17000001),
                         lambda a: a['credential'].update(scope='all_apps'),
                         lambda a: a['credential'].update(environmentVariable='OTHER_KEY')]:
            self.approval = copy.deepcopy(original)
            mutation(self.approval)
            self.authorize()
            with self.assertRaises(ab.Denied):
                self.execute()
        self.assertEqual((self.calls, self.reads), ([], []))

    def test_rehashed_plan_still_cannot_expand_or_reorder_scope(self):
        for field, value in [('limits',dict(tail.LIMITS,maxRequests=24)), ('jobIds',list(reversed(tail.jobs()))),
                             ('channel','qq_private'), ('frozenSHA256','other')]:
            changed = copy.deepcopy(self.plan)
            changed[field] = value
            changed['planSHA256'] = ab.digest({k:v for k,v in changed.items() if k!='planSHA256'})
            save(self.folder / 'plan.json', changed)
            with self.assertRaises(ab.Denied):
                self.execute()
        self.assertEqual(self.reads, [])

    def test_timeout_retains_one_reservation_and_refuses_resume(self):
        self.authorize()
        def fail(endpoint, payload, key):
            self.calls.append(payload)
            raise TimeoutError('Never persist this private diagnostic')
        with self.assertRaisesRegex(ab.Denied, 'request_unknown_batch_stopped_no_retry'):
            self.execute(transport=fail)
        with self.assertRaisesRegex(ab.Denied, 'previous_unknown_no_resume'):
            self.execute()
        self.assertEqual((len(self.calls),len(self.reads)),(1,1))
        self.assertNotIn('private diagnostic', (self.folder / 'journal.jsonl').read_text())

    def test_empty_length_is_saved_and_stops_without_retry(self):
        self.authorize()
        def empty(endpoint, payload, key):
            self.calls.append(payload)
            return dict(content='', prompt_tokens=2000, completion_tokens=1536, finish_reason='length')
        with self.assertRaises(ab.Denied):
            self.execute(transport=empty)
        obs = ab.decode((self.folder / 'transport-observations.jsonl').read_bytes())
        self.assertEqual(obs['result']['content'], '')
        self.assertEqual(obs['result']['completion_tokens'], 1536)
        self.assertEqual(len(self.calls),1)

    def test_visible_length_kept_as_length_not_normal_stop(self):
        self.authorize()
        def truncated(endpoint, payload, key):
            value=self.sender(endpoint,payload,key)
            value.update(finish_reason='length',completion_tokens=1536)
            return value
        self.execute(transport=truncated)
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(sum(e.get('result',{}).get('finish_reason')=='length' for e in events),8)

    def test_copied_actual_material_drift_denied_before_credentials(self):
        self.authorize()
        rows=ab.read_json(self.folder/'requests.actual.synthetic.json')
        rows[0]['request']['temperature']=1
        save(self.folder/'requests.actual.synthetic.json',rows)
        with self.assertRaisesRegex(ab.Denied,'tail_actual_requests_changed'):
            self.execute()
        self.assertEqual(self.reads,[])

    def test_approval_change_after_first_response_stops_next_send(self):
        self.authorize()
        def revoke(endpoint,payload,key):
            value=self.sender(endpoint,payload,key)
            self.approval['approved']=False
            self.authorize()
            return value
        with self.assertRaises(ab.Denied):
            self.execute(transport=revoke)
        self.assertEqual(len(self.calls),1)

    def test_expired_or_copied_directory_denied(self):
        self.authorize()
        with self.assertRaises(ab.Denied):
            self.execute(clock=lambda:NOW+86400)
        plan=copy.deepcopy(self.plan)
        plan['directory']='.runtime-cache/other'
        plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
        save(self.folder/'plan.json',plan)
        with self.assertRaises(ab.Denied):
            self.execute()
        self.assertEqual(self.reads,[])

    def test_existing_lock_or_missing_journal_stops_before_credentials(self):
        self.authorize()
        (self.folder/'run.lock').write_text('owned-test-lock')
        with self.assertRaises(ab.Denied):
            self.execute()
        (self.folder/'run.lock').unlink()
        save(self.folder/'started.json',{'binding':'test'})
        with self.assertRaises(ab.Denied):
            self.execute()
        self.assertEqual(self.reads,[])

    def test_reflected_key_never_written_to_observation_or_journal(self):
        self.authorize()
        def echo(endpoint,payload,key):
            return dict(content=key,prompt_tokens=1,completion_tokens=1,finish_reason='stop')
        with self.assertRaises(ab.Denied):
            self.execute(transport=echo)
        for name in ('journal.jsonl','transport-observations.jsonl'):
            self.assertNotIn(KEY,(self.folder/name).read_text())

    def test_cancellation_is_not_retried_or_resumed(self):
        self.authorize()
        def cancel(*args):
            self.calls.append(None)
            raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):
            self.execute(transport=cancel)
        with self.assertRaises(ab.Denied):
            self.execute()
        self.assertEqual(len(self.calls),1)

    def test_usage_over_output_bound_stops(self):
        self.authorize()
        def over(endpoint,payload,key):
            value=self.sender(endpoint,payload,key)
            value['completion_tokens']=1537
            return value
        with self.assertRaises(ab.Denied):
            self.execute(transport=over)
        self.assertEqual(len(self.calls),1)
