"""Fixed H0/H1 24-draw guards; synthetic credentials and transport only."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_ab_history as history
from test_companion_ab_tail import NOW, KEY, save, authorization


class HistoryTests(unittest.TestCase):
    def setUp(self):
        base=ROOT/'.runtime-cache/companion-ab-experiment'
        self.temp=tempfile.TemporaryDirectory(prefix='test-history-owned-',dir=base)
        self.addCleanup(self.temp.cleanup)
        self.folder,self.plan=history.prepare(ROOT,storage=Path(self.temp.name),now=NOW)
        self.approval,self.review=authorization(self.plan)
        self.approval.update(maxCostMicrounits=51000000)
        self.approval['credential']['environmentVariable']='COMPANION_HISTORY_BATCH_KEY'
        self.calls,self.reads=[],[]

    def authorize(self):
        save(self.folder/'approval.json',self.approval)
        save(self.folder/'cost-review.json',self.review)

    def reader(self,name):
        self.reads.append(name);return KEY

    def sender(self,endpoint,payload,key):
        self.assertEqual((endpoint,key),(history.ENDPOINT,KEY))
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertEqual(events[-1]['kind'],'reserved')
        self.assertEqual(events[-1]['payloadSHA256'],ab.digest(payload))
        self.calls.append(copy.deepcopy(payload))
        return dict(content='Synthetic guard response.',prompt_tokens=2000,completion_tokens=100,finish_reason='stop')

    def execute(self,**kwargs):
        return history.run(ROOT,self.folder,transport=kwargs.get('transport',self.sender),
                           credential_reader=self.reader,clock=kwargs.get('clock',lambda:NOW))

    def test_plan_matches_exact_frozen_24_order_and_review_ids(self):
        draft=ab.read_json(ROOT/history.FROZEN/'mapping/repeat-design.draft.json')
        self.assertEqual(self.plan['jobIds'],[r['reviewId'] for r in draft['schedule']])
        self.assertEqual(self.plan['limits'],dict(maxRequests=24,maxOutputTokens=1536,maxTotalOutputTokens=36864,retries=0))
        self.assertFalse(ab.read_json(self.folder/'approval.json')['approved'])
        self.assertEqual(ab.read_json(self.folder/'mapping/review-key.json'),
                         ab.read_json(ROOT/history.FROZEN/'mapping/review-key.json'))

    def test_unapproved_run_and_live_never_read_credentials(self):
        with self.assertRaisesRegex(ab.Denied,'approval_required'):self.execute()
        with self.assertRaisesRegex(ab.Denied,'approval_required'):history.live(ROOT,self.folder)
        self.assertEqual((self.calls,self.reads),([],[]))
        self.assertFalse((self.folder/'live-attempt.json').exists())

    def test_all24_exact_payloads_three_repeats_and_cold_read_zero(self):
        self.authorize();result=self.execute();rows=history.materials(ROOT)
        self.assertEqual(result['attempts'],24)
        self.assertEqual(result['reservedCostMicrounits'],50626560)
        self.assertEqual(self.calls,[r['request'] for r in rows.values()])
        self.assertEqual(self.execute()['callsThisRun'],0)
        self.assertEqual(len(self.reads),1)
        for base in {r['baseRequestId'] for r in rows.values()}:
            self.assertEqual(sum(r['baseRequestId']==base for r in rows.values()),3)

    def test_rehashed_plan_cannot_change_count_order_identity_or_stop_policy(self):
        for field,value in [('limits',dict(history.LIMITS,maxRequests=25)),('jobIds',list(reversed(self.plan['jobIds']))),
                            ('schema','companion-ab-tail-v1'),('stopOnAnyNonStop',False),('frozenSHA256','other'),
                            ('runnerSHA256',{}),('channel','qq_private')]:
            changed=copy.deepcopy(self.plan);changed[field]=value
            changed['planSHA256']=ab.digest({k:v for k,v in changed.items() if k!='planSHA256'})
            save(self.folder/'plan.json',changed)
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_budget_model_endpoint_and_credential_scope_cannot_change(self):
        original=copy.deepcopy(self.approval)
        for change in [lambda a:a.update(maxCostMicrounits=50626559),lambda a:a.update(maxCostMicrounits=51000001),
                       lambda a:a.update(model='other'),lambda a:a.update(endpoint='https://api.other.invalid/chat/completions'),
                       lambda a:a['credential'].update(scope='all_apps'),
                       lambda a:a['credential'].update(environmentVariable='OTHER_KEY')]:
            self.approval=copy.deepcopy(original);change(self.approval);self.authorize()
            with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(self.reads,[])

    def test_cost_assumptions_cannot_be_lowered_even_with_new_review_hash(self):
        self.review['maxInputTokens']=10000
        self.approval['costReviewSHA256']=ab.digest(self.review);self.authorize()
        with self.assertRaisesRegex(ab.Denied,'history_cost_assumptions_changed'):self.execute()
        self.assertEqual(self.reads,[])

    def test_request_copy_cannot_alter_history_or_any_parameter(self):
        self.authorize();rows=ab.read_json(self.folder/'requests.actual.synthetic.json')
        rows[0]['request']['messages'][2]['content']='changed history'
        save(self.folder/'requests.actual.synthetic.json',rows)
        with self.assertRaisesRegex(ab.Denied,'history_actual_requests_changed'):self.execute()
        self.assertEqual(self.reads,[])

    def test_hidden_review_mapping_and_display_order_cannot_be_changed(self):
        self.authorize();rows=ab.read_json(self.folder/'review/items.template.json')
        rows.reverse();save(self.folder/'review/items.template.json',rows)
        with self.assertRaisesRegex(ab.Denied,'history_review_mapping_changed'):self.execute()
        self.assertEqual(self.reads,[])

    def test_timeout_preserves_one_reservation_and_refuses_resume(self):
        self.authorize()
        def timeout(*args):self.calls.append(None);raise TimeoutError('private diagnostic not persisted')
        with self.assertRaises(ab.Denied):self.execute(transport=timeout)
        with self.assertRaisesRegex(ab.Denied,'previous_unknown_no_resume'):self.execute()
        self.assertEqual((len(self.calls),len(self.reads)),(1,1))

    def test_empty_length_stops_with_observation_and_no_replacement(self):
        self.authorize()
        def empty(endpoint,payload,key):
            self.calls.append(payload)
            return dict(content='',prompt_tokens=2000,completion_tokens=1536,finish_reason='length')
        with self.assertRaises(ab.Denied):self.execute(transport=empty)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(ab.decode((self.folder/'transport-observations.jsonl').read_bytes())['result']['content'],'')

    def test_visible_length_also_stops_as_frozen_design_requires(self):
        self.authorize()
        def length(endpoint,payload,key):
            r=self.sender(endpoint,payload,key);r.update(completion_tokens=1536,finish_reason='length');return r
        with self.assertRaises(ab.Denied):self.execute(transport=length)
        self.assertEqual(len(self.calls),1)
        events=[ab.decode(line) for line in (self.folder/'journal.jsonl').read_bytes().splitlines()]
        self.assertFalse(any(e['kind']=='completed' for e in events))
        self.assertEqual(ab.decode((self.folder/'transport-observations.jsonl').read_bytes())['result']['finish_reason'],'length')

    def test_usage_above1536_stops(self):
        self.authorize()
        def over(endpoint,payload,key):
            r=self.sender(endpoint,payload,key);r['completion_tokens']=1537;return r
        with self.assertRaises(ab.Denied):self.execute(transport=over)
        self.assertEqual(len(self.calls),1)

    def test_reflected_secret_is_never_saved(self):
        self.authorize()
        def echo(*args):return dict(content=KEY,prompt_tokens=1,completion_tokens=1,finish_reason='stop')
        with self.assertRaises(ab.Denied):self.execute(transport=echo)
        for n in ['journal.jsonl','transport-observations.jsonl']:self.assertNotIn(KEY,(self.folder/n).read_text())

    def test_expiry_and_revocation_prevent_next_request(self):
        self.authorize()
        with self.assertRaises(ab.Denied):self.execute(clock=lambda:NOW+86400)
        def revoke(endpoint,payload,key):
            r=self.sender(endpoint,payload,key);self.approval['approved']=False;self.authorize();return r
        with self.assertRaises(ab.Denied):self.execute(transport=revoke)
        self.assertEqual(len(self.calls),1)

    def test_cancellation_cannot_be_retried(self):
        self.authorize()
        def cancel(*args):self.calls.append(None);raise KeyboardInterrupt()
        with self.assertRaises(KeyboardInterrupt):self.execute(transport=cancel)
        with self.assertRaises(ab.Denied):self.execute()
        self.assertEqual(len(self.calls),1)

    def test_live_one_shot_marker_stops_before_narrow_loader(self):
        self.authorize();save(self.folder/'live-attempt.json',dict(started=True))
        with patch('time.time',return_value=NOW):
            with self.assertRaisesRegex(ab.Denied,'tail_already_started_no_retry'):history.live(ROOT,self.folder)
        self.assertEqual(self.reads,[])

    def test_nonstop_completion_inserted_into_ledger_is_rejected_before_key(self):
        self.authorize();self.execute()
        p=self.folder/'journal.jsonl';raw=p.read_text(encoding='utf-8')
        p.write_text(raw.replace('"finish_reason": "stop"','"finish_reason": "length"',1),encoding='utf-8')
        with self.assertRaisesRegex(ab.Denied,'previous_nonstop_review_required'):self.execute()
        self.assertEqual(len(self.reads),1)
