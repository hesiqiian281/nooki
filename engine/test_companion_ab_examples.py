"""E0/E1 adapter guards with frozen synthetic requests and fake transport only."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_examples as examples
from test_companion_ab_tail import NOW, KEY, save, authorization


class ExampleTests(unittest.TestCase):
    def setUp(self):
        base = ROOT / '.runtime-cache/companion-ab-experiment'
        self.temp = tempfile.TemporaryDirectory(prefix='test-examples-owned-', dir=base)
        self.addCleanup(self.temp.cleanup)
        self.folder, self.plan = examples.prepare(ROOT, storage=Path(self.temp.name), now=NOW)
        self.approval, self.review = authorization(self.plan)
        self.approval['credential']['environmentVariable'] = 'COMPANION_EXAMPLES_BATCH_KEY'
        self.calls, self.reads = [], []

    def authorize(self):
        save(self.folder / 'approval.json', self.approval)
        save(self.folder / 'cost-review.json', self.review)

    def reader(self, name):
        self.reads.append(name)
        return KEY

    def sender(self, endpoint, payload, key):
        self.assertEqual((endpoint,key), (examples.ENDPOINT,KEY))
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(events[-1]['kind'], 'reserved')
        self.assertEqual(events[-1]['payloadSHA256'], ab.digest(payload))
        self.calls.append(copy.deepcopy(payload))
        return dict(content='Synthetic guard response.',prompt_tokens=2000,completion_tokens=100,finish_reason='stop')

    def execute(self, **kwargs):
        return examples.run(ROOT,self.folder,transport=kwargs.get('transport',self.sender),
            credential_reader=self.reader,clock=kwargs.get('clock',lambda:NOW))

    def test_fixed_eight_balanced_materials_no_approval_or_key(self):
        self.assertFalse(ab.read_json(self.folder/'approval.json')['approved'])
        self.assertEqual(self.plan['limits'],examples.LIMITS)
        self.assertEqual([j.rsplit('/',1)[-1] for j in self.plan['jobIds']],
                         ['E0','E1','E1','E0','E0','E1','E1','E0'])
        self.assertFalse((self.folder/'started.json').exists())

    def test_unapproved_run_and_live_stop_before_credential_loader(self):
        with self.assertRaisesRegex(ab.Denied,'approval_required'):
            self.execute()
        with self.assertRaisesRegex(ab.Denied,'approval_required'):
            examples.live(ROOT,self.folder)
        self.assertEqual((self.calls,self.reads),([],[]))
        self.assertFalse((self.folder/'live-attempt.json').exists())

    def test_eight_payloads_exact_and_completed_cold_read_calls_zero(self):
        self.authorize()
        result=self.execute()
        rows=examples.materials(ROOT)
        self.assertEqual(self.calls,[rows[j]['request'] for j in examples.jobs()])
        self.assertEqual(result['reservedCostMicrounits'],16875520)
        self.assertEqual(self.execute()['callsThisRun'],0)
        self.assertEqual(len(self.reads),1)
        self.assertEqual(len(self.calls),8)

    def test_amount_model_endpoint_and_credential_scope_drift_denied(self):
        original=copy.deepcopy(self.approval)
        changes=[lambda a:a.update(maxCostMicrounits=16875519),lambda a:a.update(maxCostMicrounits=17000001),
                 lambda a:a.update(model='other'),lambda a:a.update(endpoint='https://api.other.invalid/chat/completions'),
                 lambda a:a['credential'].update(scope='all_apps'),
                 lambda a:a['credential'].update(environmentVariable='OTHER_KEY')]
        for change in changes:
            self.approval=copy.deepcopy(original);change(self.approval);self.authorize()
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_rehashed_plan_cannot_be_old_tail_or_expand_or_reorder(self):
        for field,value in [('schema','companion-ab-tail-v1'),('jobIds',list(reversed(examples.jobs()))),
                            ('limits',dict(examples.LIMITS,maxRequests=24)),('channel','qq_private'),
                            ('frozenSHA256','changed'),('runnerSHA256',{})]:
            changed=copy.deepcopy(self.plan);changed[field]=value
            changed['planSHA256']=ab.digest({k:v for k,v in changed.items() if k!='planSHA256'})
            save(self.folder/'plan.json',changed)
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_frozen_request_copy_change_cannot_read_key(self):
        self.authorize();rows=ab.read_json(self.folder/'requests.actual.synthetic.json')
        rows[0]['request']['messages'][0]['content']+='\nchanged rule'
        save(self.folder/'requests.actual.synthetic.json',rows)
        with self.assertRaisesRegex(ab.Denied,'examples_actual_requests_changed'):self.execute()
        self.assertEqual(self.reads,[])

    def test_timeout_one_reservation_no_retry_or_resume(self):
        self.authorize()
        def timeout(*args):
            self.calls.append(None)
            raise TimeoutError('not persisted')
        with self.assertRaises(ab.Denied):self.execute(transport=timeout)
        with self.assertRaisesRegex(ab.Denied,'previous_unknown_no_resume'):self.execute()
        self.assertEqual((len(self.calls),len(self.reads)),(1,1))

    def test_empty_length_stops_and_retains_bounded_observation(self):
        self.authorize()
        def empty(endpoint,payload,key):
            self.calls.append(payload)
            return dict(content='',prompt_tokens=2000,completion_tokens=1536,finish_reason='length')
        with self.assertRaises(ab.Denied):self.execute(transport=empty)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(ab.decode((self.folder/'transport-observations.jsonl').read_bytes())['result']['content'],'')

    def test_visible_length_is_retained_without_claiming_normal_stop(self):
        self.authorize()
        def length(endpoint,payload,key):
            r=self.sender(endpoint,payload,key);r.update(completion_tokens=1536,finish_reason='length');return r
        self.execute(transport=length)
        done=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(sum(e.get('result',{}).get('finish_reason')=='length' for e in done),8)

    def test_reflected_key_is_never_persisted(self):
        self.authorize()
        def echo(*args):return dict(content=KEY,prompt_tokens=1,completion_tokens=1,finish_reason='stop')
        with self.assertRaises(ab.Denied):self.execute(transport=echo)
        for name in ('journal.jsonl','transport-observations.jsonl'):
            self.assertNotIn(KEY,(self.folder/name).read_text())

    def test_expiry_and_revocation_stop_without_next_send(self):
        self.authorize()
        with self.assertRaises(ab.Denied):self.execute(clock=lambda:NOW+86400)
        def revoke(endpoint,payload,key):
            r=self.sender(endpoint,payload,key);self.approval['approved']=False;self.authorize();return r
        with self.assertRaises(ab.Denied):self.execute(transport=revoke)
        self.assertEqual(len(self.calls),1)

    def test_incomplete_ledger_and_copied_directory_denied_before_credentials(self):
        self.authorize();save(self.folder/'started.json',dict(binding='incomplete'))
        with self.assertRaises(ab.Denied):self.execute()
        changed=copy.deepcopy(self.plan);changed['directory']='.runtime-cache/other'
        changed['planSHA256']=ab.digest({k:v for k,v in changed.items() if k!='planSHA256'})
        save(self.folder/'plan.json',changed)
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])
