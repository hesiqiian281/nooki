"""Synthetic permissions, credentials and transport only; no app imports or live calls."""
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
import companion_small_trouble_experiment as experiment
from test_companion_ab_tail import NOW, KEY, authorization, save


def response(payload):
    content = 'Offline transport placeholder; not an evaluated reply.'
    if 'response_format' in payload:
        content = json.dumps(dict(version=1, reply=content, memory=dict(intent='none',
            source_id='', quote='', text='', target_id='', question='')))
    return dict(content=content, prompt_tokens=4000, completion_tokens=100, finish_reason='stop')


class SmallTroubleExperimentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='test-small-trouble-owned-',
            dir=ROOT/'.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = experiment.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.approval, self.review = authorization(self.plan)
        self.approval.update(channel=experiment.CHANNEL, maxCostMicrounits=51000000, granted_at=NOW)
        self.approval['credential']['environmentVariable'] = experiment.ENV_NAME
        self.calls, self.reads = [], []

    def authorize(self):
        self.approval['costReviewSHA256'] = ab.digest(self.review)
        save(self.folder/'approval.json', self.approval)
        save(self.folder/'cost-review.json', self.review)

    def reader(self, name):
        self.reads.append(name)
        self.assertEqual(name, experiment.ENV_NAME)
        return KEY

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint,key), (experiment.ENDPOINT,KEY))
        self.assertEqual(payload['max_tokens'], 1200)
        event = ab.decode((self.folder/'journal.jsonl').read_bytes().splitlines()[-1])
        self.assertEqual(event['kind'], 'reserved')
        self.assertEqual(event['payloadSHA256'], ab.digest(payload))
        self.assertEqual(event['outputTokens'], 1200)
        self.calls.append(copy.deepcopy(payload))
        return response(payload)

    def execute(self, **kwargs):
        return experiment.run(ROOT, self.folder, transport=kwargs.get('transport',self.sender),
            credential_reader=self.reader, clock=kwargs.get('clock', lambda:NOW))

    def test_unapproved_run_and_live_do_not_read_credentials_or_start(self):
        with self.assertRaisesRegex(ab.Denied,'approval_required'):
            self.execute()
        with patch('companion_ab_tail.time.time',return_value=NOW):
            with self.assertRaisesRegex(ab.Denied,'approval_required'):
                experiment.live(ROOT,self.folder)
        self.assertEqual((self.reads,self.calls),([],[]))
        for name in ('live-attempt.json','started.json','journal.jsonl'):
            self.assertFalse((self.folder/name).exists())

    def test24_exact_requests_and_completed_cold_read_preserves_both_protocols(self):
        self.authorize()
        out = self.execute()
        rows = ab.read_json(self.folder/'requests.actual.synthetic.json')
        self.assertEqual(self.calls,[r['request'] for r in rows])
        self.assertEqual((out['attempts'],out['reservedCostMicrounits']),(24,50562048))
        for row in rows:
            payload = row['request']
            if row['channel']=='desktop':
                self.assertEqual(payload['thinking'],dict(type='disabled'))
                self.assertEqual(payload['response_format'],dict(type='json_object'))
                self.assertNotIn('top_p',payload)
            else:
                self.assertNotIn('thinking',payload)
                self.assertNotIn('response_format',payload)
                self.assertEqual(payload['top_p'],.92)
        self.assertEqual(sum(r['channel']=='desktop' for r in rows),12)
        self.assertEqual(sum(r['channel']=='qq_private' for r in rows),12)
        with patch.object(self,'reader',side_effect=AssertionError('no cold-read credential')):
            self.assertEqual(self.execute()['callsThisRun'],0)
        self.assertEqual(len(self.reads),1)

    def test_review_labels_hidden_mapping_and_exact_replication_counts(self):
        rows = ab.read_json(self.folder/'requests.actual.synthetic.json')
        items = ab.read_json(self.folder/'review/items.template.json')
        keys = ab.read_json(self.folder/'mapping/review-key.json')
        self.assertEqual({i['id'] for i in items},{k['id'] for k in keys})
        self.assertTrue(all(not ({'arm','replicate','baseRequestId','requestSHA256'} & set(i)) for i in items))
        self.assertTrue(all(i['response'] is None and i['status']=='not_run' for i in items))
        groups={(r['channel'],r['scene'],r['arm']) for r in rows}
        self.assertEqual(len(groups),12)
        self.assertTrue(all(sum((r['channel'],r['scene'],r['arm'])==group for r in rows)==2 for group in groups))

    def test_cost_model_endpoint_credential_and_grant_lifetime_rejected_before_key(self):
        original = copy.deepcopy(self.approval)
        edits=[lambda a:a.update(maxCostMicrounits=50562047),lambda a:a.update(maxCostMicrounits=51000001),
            lambda a:a.update(model='other'),lambda a:a.update(endpoint='https://other.invalid/chat/completions'),
            lambda a:a['credential'].update(scope='another_plan'),lambda a:a['credential'].update(environmentVariable='OTHER_KEY'),
            lambda a:a.update(granted_at=NOW-1),lambda a:a.update(granted_at=NOW+1),
            lambda a:a.update(expires_at=NOW+3601)]
        for edit in edits:
            self.approval=copy.deepcopy(original)
            edit(self.approval)
            self.authorize()
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_rehashed_plan_does_not_expand_or_reorder_scope(self):
        self.authorize()
        for key,value in [('limits',dict(experiment.LIMITS,retries=1)),('jobIds',self.plan['jobIds'][::-1]),
                          ('channel','desktop'),('runnerSHA256',{}),('stopOnAnyNonStop',False)]:
            plan=copy.deepcopy(self.plan)
            plan[key]=value
            plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
            save(self.folder/'plan.json',plan)
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_request_parameters_and_user_cannot_drift(self):
        self.authorize()
        original=ab.read_json(self.folder/'requests.actual.synthetic.json')
        for index in (0,12):
            for field,value in [('max_tokens',1536),('thinking',dict(type='disabled')),('temperature',.1)]:
                rows=copy.deepcopy(original)
                rows[index]['request'][field]=value
                if rows==original:rows[index]['request'][field]={'type':'enabled'}
                save(self.folder/'requests.actual.synthetic.json',rows)
                with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_failure_at_qq_stops_entire_batch_without_replacement_or_resume(self):
        self.authorize()
        def send(endpoint,payload,key):
            if 'response_format' not in payload:
                self.calls.append(copy.deepcopy(payload))
                raise TimeoutError('synthetic timeout')
            return self.sender(endpoint,payload,key)
        with self.assertRaisesRegex(ab.Denied,'request_unknown_batch_stopped_no_retry'):
            self.execute(transport=send)
        self.assertEqual(len(self.calls),13)
        with self.assertRaisesRegex(ab.Denied,'previous_unknown_no_resume'):self.execute()
        self.assertEqual(len(self.calls),13)
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(sum(e['kind']=='reserved' for e in events),13)
        self.assertEqual(sum(e['kind']=='completed' for e in events),12)

    def test_nonstop_overcap_invalid_json_and_secret_echo_each_stop(self):
        for mode in ('length','overcap','invalid_json','secret_echo'):
            with self.subTest(mode=mode):
                self.folder,self.plan=experiment.prepare(ROOT,storage=Path(self.temp.name),now=NOW)
                self.approval,self.review=authorization(self.plan)
                self.approval.update(channel=experiment.CHANNEL,maxCostMicrounits=51000000,granted_at=NOW)
                self.approval['credential']['environmentVariable']=experiment.ENV_NAME
                self.authorize()
                calls=[]
                def send(endpoint,payload,key):
                    calls.append(payload)
                    value=response(payload)
                    if mode=='length':value['finish_reason']='length'
                    if mode=='overcap':value['completion_tokens']=1201
                    if mode=='invalid_json':value['content']='not JSON'
                    if mode=='secret_echo':value['content']=KEY
                    return value
                with self.assertRaises(ab.Denied):self.execute(transport=send)
                with self.assertRaises(ab.Denied):self.execute(transport=send)
                self.assertEqual(len(calls),1)
                for name in ('journal.jsonl','transport-observations.jsonl'):
                    self.assertNotIn(KEY,(self.folder/name).read_text(encoding='utf-8'))

    def test_revoke_or_expire_stops_without_new_request(self):
        self.authorize()
        with self.assertRaisesRegex(ab.Denied,'approval_expired'):
            self.execute(clock=lambda:NOW+1800)
        def revoke(endpoint,payload,key):
            value=self.sender(endpoint,payload,key)
            self.approval['approved']=False
            self.authorize()
            return value
        with self.assertRaises(ab.Denied):self.execute(transport=revoke)
        self.assertEqual(len(self.calls),1)

    def test_rerunning_live_started_marker_denies_before_loader(self):
        self.authorize()
        ab.write_new(self.folder/'live-attempt.json',dict(synthetic=True))
        with patch('companion_ab_tail.time.time',return_value=NOW):
            with self.assertRaisesRegex(ab.Denied,'tail_already_started_no_retry'):
                experiment.live(ROOT,self.folder)
        self.assertEqual(self.reads,[])
