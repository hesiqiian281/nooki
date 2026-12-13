"""13-slot continuation proof with synthetic transports; never reopen parent."""
import copy
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import uuid

import companion_ab_experiment as ab
import companion_on1_modes_budget as b
import companion_on1_modes_continuation as s
from test_companion_on1_modes_entry import raw,KEY,THOUGHT

ROOT=None
OWNED_ROOT=None


class ContinuationTests(unittest.TestCase):
    def setUp(self):
        self.case=Path(OWNED_ROOT)/uuid.uuid4().hex;self.case.mkdir()
        self.folder=self.case/'run'
        self.jobs=s.prepare(ROOT,self.folder,fixture=True,metadata=dict(mtimeNs=0,size=42,pathSHA256='fixture'))
        self.grant=s.grant_data(ROOT,self.folder,approved=True,fixture=True)
        ab.write_new(self.folder/'grant.json',self.grant)
        self.now=s.original.START+1;self.reads=0;self.calls=[]

    def reader(self):
        self.reads+=1;return KEY,dict(provider='fixture')

    def post(self,payload,key):
        self.assertEqual(key,KEY);self.calls.append(copy.deepcopy(payload))
        state=b.replay(self.folder)
        self.assertGreaterEqual(state['reservedExposureMicrounits'],2304444+2228224)
        return raw(mode=b.request_mode(payload,16384),p=26624)

    def run_segment(self,post=None):
        return s.run(ROOT,self.folder,fixture=True,reader=self.reader,post=post or self.post,clock=lambda:self.now)

    def test_13_successes_keep_parent_risk_and_never_query_currency(self):
        with patch.object(ab,'official_currency_bytes_once',side_effect=AssertionError('no new currency GET')):
            receipt=self.run_segment()
        self.assertEqual((receipt['newAttempts'],receipt['newCompleted'],receipt['combinedAttempts'],
            receipt['combinedCompleted'],self.reads,len(self.calls)),(13,13,25,24,1,13))
        self.assertEqual(receipt['budget']['carriedExposureMicrounits'],2304444)
        self.assertEqual(receipt['budget']['reservedExposureMicrounits'],4700604)
        self.assertEqual([j['request'] for j in self.jobs],self.calls)
        self.assertEqual(s.parent(ROOT),self.jobs)
        for path in self.folder.rglob('*'):
            if path.is_file():
                text=path.read_text(encoding='utf-8')
                self.assertNotIn(KEY,text);self.assertNotIn(THOUGHT,text)
        with self.assertRaises(ab.Denied):self.run_segment()
        self.assertEqual(self.reads,1)

    def test_every_new_failure_position_keeps_two_unknown_exposures(self):
        for position in range(13):
            folder=self.case/('budget'+str(position))
            ledger=b.OfflineBudgetLedger(self.case,folder,'p'+str(position),self.jobs,
                clock=lambda:self.now,expires_at=s.original.EXPIRES,ceiling=6760000,
                output_cap=16384,profile='resume13-26k')
            for index,job in enumerate(self.jobs[:position+1]):
                ledger.execute(job,lambda payload:raw(mode=b.request_mode(payload,16384),
                    p=1048576 if index==position else 26624))
            state=b.replay(folder)
            self.assertEqual(state['reservedExposureMicrounits'],2304444+position*184320+2228224)
            self.assertLessEqual(state['reservedExposureMicrounits'],6744508)
            self.assertTrue(state['terminal'])
            with self.assertRaises(ab.Denied):ledger.execute(self.jobs[-1],lambda _:self.fail('no second exception'))

    def test_26625_input_stops_first_slot_no_high(self):
        def above(payload,key):
            self.calls.append(payload);return raw(p=26625)
        receipt=self.run_segment(above)
        self.assertEqual((receipt['newAttempts'],receipt['newCompleted'],receipt['combinedAttempts']),(1,0,13))
        self.assertEqual(receipt['budget']['reservedExposureMicrounits'],4532668)
        result=ab.read_json(self.folder/'response-01.json')
        self.assertFalse(result['accepted']);self.assertIn('input_above_26k_stop_segment',result['errors'])
        self.assertEqual(len(self.calls),1)

    def test_no_grant_or_old_count_or_old_threshold_stops_before_key(self):
        for field,value in [('approved',False),('maxNewAttempts',24),('maxCombinedAttempts',24),
            ('inputAcceptanceLimit',32768),('carriedExposureMicrounits',0),
            ('totalCeilingMicrounits',6760001),('currencyChecks',1)]:
            changed=copy.deepcopy(self.grant);changed[field]=value
            with self.assertRaises(ab.Denied):s.validate(ROOT,self.folder,changed,self.now,fixture=True)
        (self.folder/'grant.json').unlink()
        with self.assertRaises(FileNotFoundError):self.run_segment()
        self.assertEqual((self.reads,len(self.calls)),(0,0))
        self.assertFalse((self.folder/'journal.jsonl').exists())

    def test_changed_parent_or_expired_before_key(self):
        with patch.object(s,'parent',side_effect=ab.Denied('changed_parent')):
            with self.assertRaises(ab.Denied):self.run_segment()
        self.now=s.original.EXPIRES
        with self.assertRaises(ab.Denied):self.run_segment()
        self.assertEqual(self.reads,0)

    def test_changed_grant_after_one_result_never_sends_high(self):
        def first(payload,key):
            value=self.post(payload,key);self.now=s.original.EXPIRES;return value
        receipt=self.run_segment(first)
        self.assertEqual((receipt['newAttempts'],receipt['newCompleted'],len(self.calls)),(1,1,1))
        self.assertEqual(receipt['state'],'stopped_no_retry')

    def test_second_tls_failure_stops_segment_no_auto_retry(self):
        def fail(payload,key):
            self.calls.append(payload)
            raise ab.TransportDenied(dict(phase='tls_handshake',exceptionType='SSLEOFError',category='tls_eof'))
        receipt=self.run_segment(fail)
        self.assertEqual((receipt['newAttempts'],receipt['combinedAttempts'],len(self.calls),self.reads),(1,13,1,1))
        self.assertEqual(receipt['budget']['reservedExposureMicrounits'],4532668)
        with self.assertRaises(ab.Denied):self.run_segment(fail)
        self.assertEqual(len(self.calls),1)

    def test_reduced_carry_rejected_even_with_rehashed_materials(self):
        material=ab.read_json(self.folder/'materials.json');material['carriedExposureMicrounits']=0
        (self.folder/'materials.json').write_text(json.dumps(material),encoding='utf-8')
        (self.folder/'grant.json').write_text(json.dumps(s.grant_data(ROOT,self.folder,approved=True,fixture=True)),encoding='utf-8')
        with self.assertRaises(ab.Denied):self.run_segment()
        self.assertEqual(self.reads,0)

    def test_more_than_13_or_wrong_stage_not_allowed(self):
        for rows in (self.jobs+[self.jobs[-1]],self.jobs[1:]):
            with self.assertRaises(ab.Denied):
                b.OfflineBudgetLedger(self.case,self.case/uuid.uuid4().hex,uuid.uuid4().hex,rows,
                    output_cap=16384,ceiling=6760000,profile='resume13-26k')
        changed=copy.deepcopy(self.jobs);changed[0]['stage']='enabled'
        with self.assertRaises(ab.Denied):
            b.OfflineBudgetLedger(self.case,self.case/'badstage','badstage',changed,
                output_cap=16384,ceiling=6760000,profile='resume13-26k')

    def test_response_save_failure_does_not_release_parent_or_new_reserve(self):
        original_write=ab.write_new
        def fail(path,value):
            if Path(path).name=='response-01.json':raise OSError('fixture write failure')
            return original_write(path,value)
        with patch.object(ab,'write_new',side_effect=fail):receipt=self.run_segment()
        self.assertEqual(receipt['budget']['reservedExposureMicrounits'],4532668)
        self.assertEqual((receipt['newAttempts'],receipt['newCompleted'],len(self.calls)),(1,0,1))

    def test_malformed_model_and_truncation_still_stop_with_26k_policy(self):
        for field,value in [('model','other-model'),('finish','length'),('usage',None)]:
            self.setUp()
            def invalid(payload,key):
                self.calls.append(payload);data=json.loads(raw(p=26624))
                if field=='model':data['model']=value
                if field=='finish':data['choices'][0]['finish_reason']=value
                if field=='usage':data.pop('usage')
                return json.dumps(data)
            receipt=self.run_segment(invalid)
            self.assertEqual((receipt['newAttempts'],receipt['newCompleted'],len(self.calls)),(1,0,1))
            self.assertEqual(receipt['budget']['reservedExposureMicrounits'],4532668)
