"""Never-attempted-only continuation, actual parent lifecycle with fake transport."""
import copy
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_desktop_models as models
import companion_desktop_models_remaining as remaining
from test_companion_desktop_models import reply


class RemainingDesktopModelsTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=ROOT/'.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.parent,self.plan=models.prepare(ROOT,storage=Path(self.temp.name),now=100)
        grant=ab.read_json(self.parent/'approval.json')
        reviews=ab.read_json(self.parent/'cost-review.json')
        for arm in models.PROFILES:
            reviews[arm].update(reviewed=True,inputBoundVerified=True,
                outputCapCoversAllBillableOutput=True,expires_at=3700,evidence='OFFLINE fake bounded rates')
            grant['arms'][arm].update(approved=True,expires_at=3700,maxCostMicrounits=17000000,
                costReviewSHA256=ab.digest(reviews[arm]))
            grant['arms'][arm]['credential']['label']='offline '+arm
        grant['relayUnknownsAccepted']=True
        self.save(self.parent/'approval.json',grant)
        self.save(self.parent/'cost-review.json',reviews)
        prefix=[]
        def prefix_post(*args):
            prefix.append(args)
            if len(prefix)==2:
                raise ab.Denied('endpoint_dns_not_public')
            return reply()
        with self.assertRaisesRegex(ab.Denied,'draw_failed_whole_batch_stopped_no_retry'):
            models.run(ROOT,self.parent,transport=prefix_post,credential_reader=self.key,clock=lambda:101)
        self.assertEqual(len(prefix),2)
        ab.write_new(self.parent/'execution-receipt.json',dict(plan=self.plan['id'],state='stopped_no_retry',
            transportEntries=len(prefix),responsesReceived=1,transportDenial='endpoint_dns_not_public',retries=0))
        self.parent_files={str(p.relative_to(self.parent)):hashlib.sha256(p.read_bytes()).hexdigest()
                           for p in self.parent.rglob('*') if p.is_file()}
        self.calls,self.reads=[],[]

    @staticmethod
    def save(path,value):
        path.write_text(json.dumps(value),encoding='utf-8')

    def key(self,name):
        return 'OWNED_FAKE_'+name

    def key_read(self,name):
        self.reads.append(name)
        return self.key(name)

    def post(self,*args):
        self.calls.append(args)
        return reply()

    def prepare(self):
        return remaining.prepare(ROOT,self.parent,'OFFLINE explicit six remaining; no failed-slot retry',now=102)

    def run_child(self,**kwargs):
        return remaining.run(ROOT,self.parent,transport=kwargs.get('transport',self.post),
            credential_reader=kwargs.get('credential_reader',self.key_read),clock=kwargs.get('clock',lambda:103))

    def test_six_only_inherits_two_attempts_and_preserves_parent_cold_read(self):
        child,value=self.prepare()
        self.assertEqual(value['jobIds'],self.plan['jobIds'][2:])
        self.assertEqual(value['inheritedReservedCostMicrounits'],4216804)
        self.assertEqual(self.run_child(),dict(furtherAttempts=6,furtherCompleted=6,totalAttempts=8,totalCompleted=7,coldRead=False))
        self.assertEqual(len(self.calls),6)
        expected=ab.read_json(self.parent/'requests.json')[2:]
        for call,row in zip(self.calls,expected):
            self.assertEqual(call,(models.PROFILES[row['arm']]['endpoint'],row['request'],self.key(models.PROFILES[row['arm']]['environmentVariable'])))
        self.calls.clear(); self.reads.clear()
        self.assertTrue(self.run_child()['coldRead'])
        self.assertEqual((self.calls,self.reads),([],[]))
        self.assertEqual(ab.read_json(child/'completed.json')['totalAttempts'],8)
        for path,sha in self.parent_files.items():
            self.assertEqual(hashlib.sha256((self.parent/path).read_bytes()).hexdigest(),sha)

    def test_original_runner_still_refuses_and_no_second_child_preparation(self):
        self.prepare()
        with self.assertRaisesRegex(ab.Denied,'batch_incomplete_no_resume'):
            models.run(ROOT,self.parent,transport=self.post,credential_reader=self.key_read,clock=lambda:103)
        with self.assertRaisesRegex(ab.Denied,'remaining_already_prepared_no_reset'):
            self.prepare()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_explicit_continuation_required(self):
        with self.assertRaisesRegex(ab.Denied,'explicit_remaining_authorization_required'):
            remaining.prepare(ROOT,self.parent,'',now=102)
        self.assertFalse((self.parent/remaining.CHILD).exists())

    def test_rehashed_scope_price_deadline_failed_slot_changes_rejected_before_key(self):
        child,value=self.prepare()
        changes=[('jobIds',self.plan['jobIds'][1:]),('inheritedAttempts',0),
            ('inheritedReservedCostMicrounits',0),('maxTotalAttempts',9),('maxFurtherAttempts',7),
            ('maxCostMicrounits',18000000),('maxOutputTokens',1536),('retries',1),('expires_at',3800)]
        for name,replacement in changes:
            with self.subTest(field=name):
                altered=copy.deepcopy(value)
                altered[name]=replacement
                altered['continuationSHA256']=ab.digest({k:v for k,v in altered.items() if k!='continuationSHA256'})
                self.save(child/'continuation.json',altered)
                with self.assertRaises(ab.Denied): self.run_child()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_parent_output_tampering_rejected_before_key(self):
        self.prepare()
        path=self.parent/'M0/journal.jsonl'
        data=path.read_text(encoding='utf-8').replace('OFFLINE transport fixture','changed fixture')
        path.write_text(data,encoding='utf-8')
        with self.assertRaisesRegex(ab.Denied,'remaining_parent_file_changed'):
            self.run_child()
        self.assertEqual((self.calls,self.reads),([],[]))

    def test_failure_stops_child_without_resend_or_parent_change(self):
        child,_=self.prepare()
        def failed(*args):
            self.calls.append(args)
            raise TimeoutError('offline timeout')
        with self.assertRaisesRegex(ab.Denied,'remaining_failed_whole_batch_stopped_no_retry'):
            self.run_child(transport=failed)
        self.assertEqual(len(self.calls),1)
        with self.assertRaisesRegex(ab.Denied,'remaining_previous_attempt_no_resume'):
            self.run_child()
        self.assertEqual(len(self.calls),1)
        self.assertTrue((child/'failed-1-M1.json').exists())
        for path,sha in self.parent_files.items():
            self.assertEqual(hashlib.sha256((self.parent/path).read_bytes()).hexdigest(),sha)

    def test_length_and_json_failure_stop_no_fallback(self):
        child,_=self.prepare()
        def length(*args):
            self.calls.append(args)
            return dict(reply(),finish_reason='length')
        with self.assertRaisesRegex(ab.Denied,'remaining_failed_whole_batch_stopped_no_retry'):
            self.run_child(transport=length)
        failure=ab.read_json(child/'failed-1-M1.json')
        self.assertEqual(failure['reason'],'remaining_truncation_no_retry')
        self.assertEqual(len(self.calls),1)

    def test_expiry_and_cancellation_never_send(self):
        child,_=self.prepare()
        with self.assertRaisesRegex(ab.Denied,'approval_expired'):
            self.run_child(clock=lambda:3701)
        (child/'CANCEL').write_text('cancel',encoding='utf-8')
        with self.assertRaisesRegex(ab.Denied,'remaining_cancelled_or_changed'):
            self.run_child()
        self.assertEqual((self.calls,self.reads),([],[]))


if __name__=='__main__':
    unittest.main()
