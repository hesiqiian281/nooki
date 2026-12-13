"""Synthetic-only counterexamples for one 24-call ledger across both phases."""
import copy
import json
from pathlib import Path
import shutil
import unittest
from unittest.mock import patch
import uuid

import companion_ab_experiment as ab
import companion_on1_modes_budget as b

OWNED_ROOT=None


def jobs():
    return [dict(id='sample'+str(i),stage='off' if i<12 else 'enabled',request=dict(
        model=b.MODEL,messages=[dict(role='user',content='FIXTURE ONLY')],max_tokens=b.OUTPUT,stream=False,
        **({'thinking':{'type':'disabled'}} if i<12 else {'thinking':{'type':'enabled'},'reasoning_effort':'high'}))) for i in range(24)]


def raw(p=b.INPUT_OK,c=b.OUTPUT):
    return dict(model=b.MODEL,system_fingerprint='fp_fixture',choices=[dict(finish_reason='stop',
        message=dict(content='FIXTURE ONLY NOT MODEL OUTPUT'))],usage=dict(prompt_tokens=p,completion_tokens=c,
        total_tokens=p+c,completion_tokens_details=dict(reasoning_tokens=0)))


class BudgetTests(unittest.TestCase):
    def setUp(self):
        self.root=Path(OWNED_ROOT)/('case-'+uuid.uuid4().hex);self.root.mkdir(parents=True)
        self.now=1000;self.rows=jobs()

    def ledger(self,name='run',batch='scope',rows=None,**kwargs):
        return b.OfflineBudgetLedger(self.root,self.root/name,batch,rows or self.rows,clock=lambda:self.now,expires_at=8200,**kwargs)

    def test_math_and_all_24_successes_count_before_transport(self):
        self.assertEqual(b.MATHEMATICAL_MAX,5177344);self.assertLessEqual(b.MATHEMATICAL_MAX,b.CEILING)
        ledger=self.ledger();seen=[]
        def transport(_):
            state=b.replay(ledger.folder);seen.append(state['attempts'])
            self.assertTrue(state['pendingOrStopped']);self.assertEqual(state['heldUnknownMicrounits'],b.UNKNOWN_MAX)
            self.assertLessEqual(state['conditionalExposureUpperMicrounits'],b.CEILING)
            return json.dumps(raw())
        for row in self.rows:self.assertTrue(ledger.execute(row,transport)['accepted'])
        self.assertEqual(seen,list(range(1,25)))
        state=b.replay(ledger.folder);self.assertEqual(state['accepted'],24)
        self.assertEqual(state['verifiedUpperMicrounits'],3145728);self.assertEqual(state['heldUnknownMicrounits'],0)
        with self.assertRaises(ab.Denied):ledger.execute(self.rows[0],transport)
        self.assertEqual(len(seen),24)

    def test_one_exception_at_every_position_stops_entire_24(self):
        for position in range(24):
            with self.subTest(position=position):
                ledger=self.ledger(str(position),'scope'+str(position));calls=[]
                def transport(_):
                    i=len(calls);calls.append(i)
                    return json.dumps(raw(b.INPUT_GLOBAL if i==position else b.INPUT_OK))
                for row in self.rows[:position+1]:ledger.execute(row,transport)
                state=b.replay(ledger.folder)
                self.assertEqual(state['attempts'],position+1);self.assertEqual(state['accepted'],position)
                self.assertEqual(state['reservedExposureMicrounits'],position*b.GOOD_MAX+b.UNKNOWN_MAX)
                self.assertLessEqual(state['conditionalExposureUpperMicrounits'],5177344)
                self.assertTrue(state['terminal']);self.assertTrue(ledger.closed)
                with self.assertRaises(ab.Denied):ledger.execute(self.rows[12],transport)
                self.assertEqual(len(calls),position+1)

    def test_every_invalid_response_keeps_full_unknown_hold(self):
        edits=[lambda x:x.pop('model'),lambda x:x.update(model='different-price-model'),lambda x:x.pop('usage'),
            lambda x:x['usage'].update(prompt_tokens=True),lambda x:x['usage'].update(total_tokens=1),
            lambda x:x['choices'][0]['message'].update(content=''),lambda x:x['choices'][0].update(finish_reason='length'),
            lambda x:x['usage']['completion_tokens_details'].update(reasoning_tokens=1),
            lambda x:x['usage'].update(prompt_tokens=32769,total_tokens=32769+b.OUTPUT)]
        for i,edit in enumerate(edits):
            ledger=self.ledger(str(i),'invalid'+str(i));value=raw();edit(value)
            result=ledger.execute(self.rows[0],lambda _:json.dumps(value))
            self.assertFalse(result['accepted']);state=b.replay(ledger.folder)
            self.assertEqual(state['attempts'],1);self.assertEqual(state['accepted'],0)
            self.assertEqual(state['heldUnknownMicrounits'],b.UNKNOWN_MAX)
            with self.assertRaises(ab.Denied):ledger.execute(self.rows[12],lambda _:self.fail('phase2 must not send'))

    def test_timeout_disconnect_and_interrupt_never_refund_or_retry(self):
        for i,error in enumerate((TimeoutError('fixture'),ConnectionResetError('fixture'),KeyboardInterrupt(),
                                ab.HttpStatusDenied({'httpStatus':500,'requestId':'fixture'}))):
            ledger=self.ledger(str(i),'timeout'+str(i));calls=[]
            def fail(_):calls.append(1);raise error
            with self.assertRaises(type(error)):ledger.execute(self.rows[0],fail)
            self.assertEqual(len(calls),1);self.assertEqual(b.replay(ledger.folder)['heldUnknownMicrounits'],b.UNKNOWN_MAX)
            with self.assertRaises(ab.Denied):ledger.execute(self.rows[12],fail)
            self.assertEqual(len(calls),1)

    def test_phase2_cannot_claim_a_second_exception_or_new_key_reset(self):
        ledger=self.ledger();calls=[]
        def transport(_):
            calls.append(1);return json.dumps(raw(b.INPUT_GLOBAL if len(calls)==12 else b.INPUT_OK))
        for row in self.rows[:12]:ledger.execute(row,transport)
        with self.assertRaises(ab.Denied):ledger.execute(self.rows[12],transport)
        with self.assertRaises(ab.Denied):self.ledger('new-key-folder','scope')
        self.assertEqual(len(calls),12);self.assertEqual(b.replay(ledger.folder)['attempts'],12)

    def test_pending_after_crash_is_not_reopened_or_copied(self):
        ledger=self.ledger()
        ab.append_event(ledger.journal,dict(kind='reserved',index=0,job=self.rows[0]['id'],
            payloadSHA256=ab.digest(self.rows[0]['request']),heldMicrounits=b.UNKNOWN_MAX))
        state=b.replay(ledger.folder);self.assertTrue(state['terminal']);self.assertEqual(state['attempts'],1)
        with self.assertRaises(ab.Denied):self.ledger()
        copied=self.root/'copied';copied.mkdir()
        shutil.copyfile(ledger.folder/'binding.json',copied/'binding.json');shutil.copyfile(ledger.journal,copied/'journal.jsonl')
        with self.assertRaises(ab.Denied):b.replay(copied)
        with self.assertRaises(ab.Denied):self.ledger('copied','scope')

    def test_reservation_write_failure_never_sends(self):
        ledger=self.ledger();calls=[]
        with patch.object(ab,'append_event',side_effect=OSError('fixture write failure')):
            with self.assertRaises(OSError):ledger.execute(self.rows[0],lambda _:calls.append(1))
        self.assertEqual(calls,[]);self.assertTrue(ledger.closed)
        with self.assertRaises(ab.Denied):self.ledger('retry','scope')

    def test_commit_write_failure_holds_unknown_after_one_send(self):
        ledger=self.ledger();original=ab.append_event;written=[];calls=[]
        def write(path,event):
            written.append(event['kind'])
            if event['kind']=='verified':raise OSError('fixture commit failure')
            original(path,event)
        with patch.object(ab,'append_event',side_effect=write):
            with self.assertRaises(OSError):ledger.execute(self.rows[0],lambda _:(calls.append(1) or json.dumps(raw())))
        state=b.replay(ledger.folder);self.assertEqual(len(calls),1)
        self.assertEqual(state['accepted'],0);self.assertEqual(state['heldUnknownMicrounits'],b.UNKNOWN_MAX)

    def test_tampering_expiry_and_request_change_fail_before_send(self):
        for case in ('journal','expired','payload'):
            ledger=self.ledger(case,case);row=copy.deepcopy(self.rows[0])
            if case=='journal':ledger.journal.write_bytes(b'\n')
            if case=='expired':self.now=8200
            if case=='payload':row['request']['max_tokens']=131072
            with self.assertRaises(ab.Denied):ledger.execute(row,lambda _:self.fail('must not send'))
            self.assertTrue(ledger.closed);self.now=1000

    def test_limits_currency_stage_strength_not_silently_changed(self):
        for i,rows in enumerate((self.rows[:-1],self.rows+[copy.deepcopy(self.rows[-1])])):
            with self.assertRaises(ab.Denied):self.ledger(str(i),'badcount'+str(i),rows=rows)
        mixed=copy.deepcopy(self.rows);mixed[12]['request']['reasoning_effort']='max'
        with self.assertRaises(ab.Denied):self.ledger('mix','mixed',rows=mixed)
        for kwargs in ({'ceiling':b.CEILING+1},{'currency':'USD'}):
            with self.assertRaises(ab.Denied):self.ledger(uuid.uuid4().hex,uuid.uuid4().hex,**kwargs)

    def test_global_billing_assumption_violation_is_not_claimed_bounded(self):
        ledger=self.ledger()
        for row in self.rows[:23]:ledger.execute(row,lambda _:json.dumps(raw()))
        result=ledger.execute(self.rows[-1],lambda _:json.dumps(raw(2*b.INPUT_GLOBAL)))
        self.assertTrue(result['exposureAssumptionsViolated'])
        state=b.replay(ledger.folder);self.assertIsNone(state['conditionalExposureUpperMicrounits'])
        self.assertFalse(state['supplierHardCap'])
        observed=23*b.GOOD_MAX+2*b.INPUT_GLOBAL*b.INPUT_RATE+b.OUTPUT*b.OUTPUT_RATE
        self.assertGreater(observed,b.CEILING)

    def test_high_and_max_requests_both_fit_math_without_selecting_a_user_mode(self):
        for strength in ('high','max'):
            rows=copy.deepcopy(self.rows)
            for row in rows[12:]:row['request']['reasoning_effort']=strength
            ledger=self.ledger(strength,strength,rows=rows)
            self.assertEqual(ledger.ceiling,5180000)
            self.assertEqual(b.request_mode(rows[12]['request']),strength)

    def test_reentrant_or_concurrent_attempt_is_blocked_and_halts_batch(self):
        ledger=self.ledger();calls=[]
        def first(_):
            calls.append('first')
            with self.assertRaises(ab.Denied):ledger.execute(self.rows[1],lambda _:calls.append('second'))
            return json.dumps(raw())
        ledger.execute(self.rows[0],first)
        self.assertEqual(calls,['first']);self.assertTrue(ledger.closed)
        self.assertTrue(b.replay(ledger.folder)['terminal'])
        with self.assertRaises(ab.Denied):ledger.execute(self.rows[1],first)

    def test_unparseable_and_output_contract_violation_are_not_released(self):
        for i,value in enumerate(('not json',json.dumps(raw(c=b.OUTPUT+1)))):
            ledger=self.ledger(str(i),'badraw'+str(i))
            result=ledger.execute(self.rows[0],lambda _:value)
            self.assertFalse(result['accepted']);state=b.replay(ledger.folder)
            self.assertEqual(state['accepted'],0);self.assertEqual(state['heldUnknownMicrounits'],b.UNKNOWN_MAX)
            self.assertTrue(state['terminal'])
