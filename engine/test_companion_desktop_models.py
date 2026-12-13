"""Synthetic-only adapter tests; no application, config or credential-file imports."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_desktop_models as models


def reply(text='OFFLINE transport fixture; not a naturalness result'):
    return dict(content=json.dumps(dict(version=1, reply=text, memory=dict(
        intent='none', source_id='', quote='', text='', target_id='', question=''))),
        prompt_tokens=4096, completion_tokens=100, finish_reason='stop')


class DesktopModelsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=ROOT / '.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = models.prepare(ROOT, storage=Path(self.temp.name), now=100)
        self.calls, self.reads = [], []

    def authorize_synthetic(self):
        grant = ab.read_json(self.folder / 'approval.json')
        reviews = ab.read_json(self.folder / 'cost-review.json')
        for arm in models.PROFILES:
            reviews[arm].update(reviewed=True, inputBoundVerified=True,
                outputCapCoversAllBillableOutput=True, expires_at=3700,
                evidence='OFFLINE SYNTHETIC acceptance; no supplier compatibility claim')
            grant['arms'][arm].update(approved=True, expires_at=3700, maxCostMicrounits=17000000,
                                      costReviewSHA256=ab.digest(reviews[arm]))
            grant['arms'][arm]['credential']['label'] = 'OFFLINE fake ' + arm
        grant['relayUnknownsAccepted'] = True
        self.save('approval.json', grant)
        self.save('cost-review.json', reviews)

    def save(self, name, value):
        (self.folder / name).write_text(json.dumps(value), encoding='utf-8')

    def key(self, name):
        self.reads.append(name)
        return 'OFFLINE_FAKE_' + name

    def post(self, endpoint, payload, key):
        self.calls.append((endpoint, payload, key))
        return reply()

    def run_batch(self, **kw):
        return models.run(ROOT, self.folder, transport=kw.get('transport', self.post),
                          credential_reader=kw.get('credential_reader', self.key), clock=kw.get('clock', lambda: 101))

    def test_unapproved_blocks_before_credentials_and_state(self):
        with self.assertRaisesRegex(ab.Denied, 'approval_required'):
            self.run_batch()
        self.assertEqual((self.calls, self.reads), ([], []))
        self.assertFalse((self.folder / 'started.json').exists())

    def test_only_model_body_changes_and_all_four_originals_preserved(self):
        rows = ab.read_json(self.folder / 'requests.json')
        self.assertEqual(len(rows), 8)
        for source in models.source_rows(ROOT):
            pair = [r for r in rows if r['materialId'] == source['materialId']]
            self.assertEqual(len(pair), 2)
            for row in pair:
                restored = dict(row['request'], model='deepseek-flash')
                self.assertEqual(restored, source['sourcePayload'])
        self.assertEqual([r['arm'] for r in rows], ['M0','M1','M1','M0','M0','M1','M1','M0'])

    def test_review_is_empty_hidden_and_separate_from_payload(self):
        review = ab.read_json(self.folder / 'review/blank-review.json')
        self.assertEqual(len(review), 8)
        self.assertTrue(all(r['actualOutput'] is None and r['observations'] is None for r in review))
        self.assertTrue(all(set(r) == {'label','currentUser','actualOutput','observations'} for r in review))
        self.assertEqual(len({r['label'] for r in review}), 8)
        self.assertFalse(any(r['label'] in json.dumps(models.materialize(ROOT)) for r in review))

    def test_exact_routes_keys_eight_calls_and_cold_read_zero_credentials(self):
        self.authorize_synthetic()
        self.assertEqual(self.run_batch(), dict(attempts=8, completed=8, coldRead=False))
        self.assertEqual(len(self.calls), 8)
        self.assertEqual(len(self.reads), 2)
        for arm, profile in models.PROFILES.items():
            calls = [c for c in self.calls if c[0] == profile['endpoint']]
            self.assertEqual(len(calls), 4)
            self.assertTrue(all(c[1]['model'] == profile['model']
                                and c[2] == 'OFFLINE_FAKE_' + profile['environmentVariable'] for c in calls))
        self.calls.clear()
        self.reads.clear()
        self.assertEqual(self.run_batch(), dict(attempts=8, completed=8, coldRead=True))
        self.assertEqual((self.calls,self.reads), ([],[]))
        review = ab.read_json(self.folder / 'review/actual-review.json')
        self.assertEqual(len(review),8)
        self.assertTrue(all(set(r) == {'label','currentUser','fullVisibleContent','reply','observations'}
                            for r in review))

    def test_conditional_uniform_budget_and_insufficient_ceiling(self):
        self.authorize_synthetic()
        _, _, _, policies, _ = models.context(ROOT, self.folder, 101)
        self.assertEqual(policies['M0']['ticket'], 2108402)
        self.assertEqual(policies['M0']['ticket'] * 8, 16867216)
        grant = ab.read_json(self.folder / 'approval.json')
        grant['arms']['M0']['maxCostMicrounits'] = 16867215
        self.save('approval.json', grant)
        with self.assertRaisesRegex(ab.Denied, 'full_plan_cost_exceeds_ceiling'):
            self.run_batch()
        self.assertEqual((self.calls,self.reads), ([],[]))

    def test_unverified_output_or_input_or_price_review_never_reads_key(self):
        self.authorize_synthetic()
        original = ab.read_json(self.folder / 'cost-review.json')
        grant = ab.read_json(self.folder / 'approval.json')
        for field in ('reviewed','inputBoundVerified','outputCapCoversAllBillableOutput'):
            with self.subTest(field=field):
                reviews = copy.deepcopy(original)
                reviews['M1'][field] = False
                grant['arms']['M1']['costReviewSHA256'] = ab.digest(reviews['M1'])
                self.save('cost-review.json', reviews)
                self.save('approval.json', grant)
                with self.assertRaisesRegex(ab.Denied, 'cost_bound_review_required'):
                    self.run_batch()
        self.assertEqual((self.calls,self.reads), ([],[]))

    def test_relay_uncertainty_requires_explicit_review(self):
        self.authorize_synthetic()
        grant = ab.read_json(self.folder / 'approval.json')
        grant['relayUnknownsAccepted'] = False
        self.save('approval.json',grant)
        with self.assertRaisesRegex(ab.Denied, 'relay_uncertainty_review_required'):
            self.run_batch()
        self.assertEqual(self.reads, [])

    def monitored_grant(self):
        self.authorize_synthetic()
        grant=ab.read_json(self.folder/'approval.json')
        reviews=ab.read_json(self.folder/'cost-review.json')
        reviews['M1'].update(inputBoundVerified=False,outputCapCoversAllBillableOutput=False,
                             boundStatus='unverified_user_monitored')
        grant['arms']['M1'].update(billingUncertaintyAccepted=True,
                                  costReviewSHA256=ab.digest(reviews['M1']))
        grant['userMonitoredBilling']=dict(accepted=True,planSHA256=self.plan['planSHA256'],
            maxRequests=8,maxCostMicrounits=17000000,scope='this_plan_only',expires_at=3700,
            userStatement='OFFLINE explicit monitoring acceptance, not supplier verification')
        self.save('approval.json',grant)
        self.save('cost-review.json',reviews)
        return grant,reviews

    def test_monitored_billing_keeps_facts_false_and_default_strict(self):
        grant,reviews=self.monitored_grant()
        with self.assertRaisesRegex(ab.Denied,'cost_bound_review_required'):
            ab.validate_approval(self.plan,grant['arms']['M1'],reviews['M1'],101,
                                 max_requests=8,max_output=1200)
        self.assertEqual(self.run_batch()['completed'],8)
        self.assertFalse(ab.read_json(self.folder/'cost-review.json')['M1']['outputCapCoversAllBillableOutput'])
        self.assertFalse(ab.read_json(self.folder/'cost-review.json')['M1']['inputBoundVerified'])

    def test_monitored_billing_cannot_expand_scope_or_omit_acceptance(self):
        original,_=self.monitored_grant()
        for field,value in [('accepted',False),('planSHA256','wrong'),('maxRequests',9),
                            ('maxCostMicrounits',18000000),('scope','other'),('expires_at',100)]:
            with self.subTest(field=field):
                grant=copy.deepcopy(original)
                grant['userMonitoredBilling'][field]=value
                self.save('approval.json',grant)
                with self.assertRaisesRegex(ab.Denied,'monitored_billing_scope_invalid'):
                    self.run_batch()
        grant=copy.deepcopy(original)
        grant['arms']['M1']['billingUncertaintyAccepted']=False
        self.save('approval.json',grant)
        with self.assertRaisesRegex(ab.Denied,'billing_uncertainty_acceptance_required'):
            self.run_batch()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_payload_drift_is_rejected_without_fallback(self):
        self.authorize_synthetic()
        original = ab.read_json(self.folder / 'requests.json')
        for field, value in [('model','other'),('thinking',None),('response_format',None),
                              ('temperature',1.0),('max_tokens',1201),('messages',[])]:
            with self.subTest(field=field):
                rows = copy.deepcopy(original)
                rows[1]['request'][field] = value
                self.save('requests.json',rows)
                with self.assertRaisesRegex(ab.Denied, 'frozen_requests_changed'):
                    self.run_batch()
        self.assertEqual((self.calls,self.reads), ([],[]))

    def test_changed_route_or_key_slot_denied(self):
        self.authorize_synthetic()
        original = ab.read_json(self.folder / 'approval.json')
        for mutation in ('endpoint','credential'):
            grant = copy.deepcopy(original)
            if mutation == 'endpoint':
                grant['arms']['M1']['endpoint'] = models.PROFILES['M0']['endpoint']
            else:
                grant['arms']['M1']['credential']['environmentVariable'] = models.PROFILES['M0']['environmentVariable']
            self.save('approval.json',grant)
            with self.assertRaisesRegex(ab.Denied, 'route_credential_scope_changed'):
                self.run_batch()
        self.assertEqual(self.reads, [])

    def test_no_send_after_expiry_cancel_or_key_reader_change(self):
        self.authorize_synthetic()
        with self.assertRaisesRegex(ab.Denied, 'approval_expired'):
            self.run_batch(clock=lambda: 3701)
        self.assertEqual(self.reads, [])
        (self.folder / 'CANCEL').write_text('offline cancellation',encoding='utf-8')
        with self.assertRaisesRegex(ab.Denied, 'batch_cancelled_or_changed'):
            self.run_batch()
        self.assertEqual((self.calls,self.reads), ([],[]))

    def test_transport_failure_stops_whole_batch_and_cannot_resume(self):
        self.authorize_synthetic()
        def failed(*args):
            self.calls.append(args)
            raise TimeoutError('OFFLINE timeout; do not log raw exception')
        with self.assertRaisesRegex(ab.Denied, 'draw_failed_whole_batch_stopped_no_retry'):
            self.run_batch(transport=failed)
        self.assertEqual(len(self.calls),1)
        with self.assertRaisesRegex(ab.Denied, 'batch_incomplete_no_resume'):
            self.run_batch()
        self.assertEqual(len(self.calls),1)
        journal = (self.folder / 'M0/journal.jsonl').read_text(encoding='utf-8')
        self.assertIn('stopped_unknown', journal)
        self.assertNotIn('OFFLINE timeout', journal)

    def test_bad_results_truncation_and_key_echo_stop_without_retry(self):
        self.authorize_synthetic()
        bad = [dict(reply(), finish_reason='length'),dict(reply(),completion_tokens=1201),
               dict(reply(),content='not JSON'),dict(reply(),prompt_tokens=1048577),
               dict(reply(),content=''), reply('OFFLINE_FAKE_WHALE_DESKTOP_M0_KEY')]
        for index,result in enumerate(bad):
            with self.subTest(index=index):
                self.folder, self.plan = models.prepare(ROOT,storage=Path(self.temp.name),now=100)
                self.authorize_synthetic()
                self.calls.clear()
                def post(*args):
                    self.calls.append(args)
                    return result
                with self.assertRaises(ab.Denied):
                    self.run_batch(transport=post)
                self.assertEqual(len(self.calls),1)
                self.assertFalse((self.folder / 'completed.json').exists())
                self.assertNotIn('OFFLINE_FAKE_', (self.folder/'M0/journal.jsonl').read_text())

    def test_same_key_never_sent_to_second_route(self):
        self.authorize_synthetic()
        with self.assertRaisesRegex(ab.Denied,'credentials_must_be_route_isolated'):
            self.run_batch(credential_reader=lambda _: 'OFFLINE_SAME_KEY')
        self.assertEqual(len(self.calls),0)

    def test_missing_second_key_and_key_reader_cancellation_send_nothing(self):
        self.authorize_synthetic()
        with self.assertRaisesRegex(ab.Denied,'credential_missing_or_invalid'):
            self.run_batch(credential_reader=lambda name: 'OFFLINE_M0_KEY' if name.endswith('M0_KEY') else None)
        self.assertEqual(self.calls,[])
        self.folder, self.plan = models.prepare(ROOT,storage=Path(self.temp.name),now=100)
        self.authorize_synthetic()
        def cancelled(name):
            (self.folder/'CANCEL').write_text('cancelled',encoding='utf-8')
            return self.key(name)
        with self.assertRaisesRegex(ab.Denied,'batch_cancelled_or_changed'):
            self.run_batch(credential_reader=cancelled)
        self.assertEqual(self.calls,[])

    def test_second_route_failure_prevents_remaining_draws(self):
        self.authorize_synthetic()
        def post(endpoint,payload,key):
            self.calls.append((endpoint,payload,key))
            if endpoint == models.PROFILES['M1']['endpoint']:
                raise ab.Denied('http_status_failed_no_retry')
            return reply()
        with self.assertRaisesRegex(ab.Denied,'draw_failed_whole_batch_stopped_no_retry'):
            self.run_batch(transport=post)
        self.assertEqual(len(self.calls),2)
        self.assertEqual(ab.read_json(self.folder/'failed-0-M1.json')['reason'], 'http_status_failed_no_retry')
        self.assertFalse((self.folder/'completed.json').exists())

    def test_mapping_and_send_order_tampering_denied(self):
        self.authorize_synthetic()
        mapping = ab.read_json(self.folder/'group-mapping.private-to-review.json')
        mapping[0]['arm']='M1'
        self.save('group-mapping.private-to-review.json',mapping)
        with self.assertRaisesRegex(ab.Denied,'review_mapping_changed'):
            self.run_batch()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_actual_post_adapter_mocked_http_exact_url_fields_and_no_retry(self):
        captured = []
        class Connection:
            def __init__(self, host, port, timeout):
                self.host = host
            def request(self, method, path, body, headers):
                captured.append((self.host,method,path,json.loads(body),headers['Authorization']))
            def getresponse(self):
                return self
            status = 200
            def read(self, _limit):
                r = reply()
                return json.dumps(dict(choices=[dict(message=dict(content=r['content']),finish_reason='stop')],
                    usage=dict(prompt_tokens=4096,completion_tokens=100))).encode()
            def close(self):
                pass
        dns = [(2,1,6,'',('8.8.8.8',443))]
        with patch.object(ab.socket,'getaddrinfo',return_value=dns), \
                patch.object(ab.http.client,'HTTPSConnection',Connection):
            for row in models.materialize(ROOT)[:2]:
                profile = models.PROFILES[row['arm']]
                result = ab.post_once(profile['endpoint'],row['request'],'OFFLINE_'+row['arm'])
                self.assertEqual(result,reply())
        self.assertEqual(len(captured),2)
        self.assertEqual([(c[0],c[2]) for c in captured],
                         [('api.deepseek.com','/chat/completions'),('code0.ai','/v1/chat/completions')])
        self.assertEqual(captured[1][3]['thinking'],{'type':'disabled'})
        self.assertEqual(captured[1][4],'Bearer OFFLINE_M1')


if __name__ == '__main__':
    unittest.main()
