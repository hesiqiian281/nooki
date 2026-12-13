"""Synthetic HTTP500 retry integration; no real key, app, socket or model."""
import copy
import json
from pathlib import Path
import threading
import time
import unittest
from unittest.mock import patch
import uuid

import companion_ab_experiment as ab
import companion_scale_budget as budget
import companion_scale_entry as entry
import companion_scale_continuous as scope
import companion_scale_retry_budget as retry
from test_companion_scale_entry import KEY,response

ROOT=None
OWNED_ROOT=None


class Clock:
    def __init__(self):self.value=entry.material.START+10000;self.lock=threading.Lock()
    def now(self):return self.value
    def advance(self,amount):
        with self.lock:self.value+=amount


class ContinuousTests(unittest.TestCase):
    def setUp(self):
        self.parent=Path(OWNED_ROOT)/uuid.uuid4().hex;self.parent.mkdir();self.folder=self.parent/'run'
        self.plan=entry.prepare(ROOT,self.folder,continuation='continuous500');self.carry=self.plan['carry']
        (self.folder/'grant.json').write_text(json.dumps(entry.grant_for(self.plan,approved=True)),encoding='utf-8')
        self.clock=Clock();self.reads=0;self.ledgers=[];self.sent=[];self.lock=threading.Lock()

    def reader(self):self.reads+=1;return KEY,dict(provider='fixture')

    def run_fake(self,sender,waiter=None):
        original=retry.RetryLedger
        def capture(*a,**kw):
            ledger=original(*a,**kw);self.ledgers.append(ledger);return ledger
        with patch.object(retry,'RetryLedger',side_effect=capture):
            return entry.run(ROOT,self.folder,fixture=True,reader=self.reader,post=sender,
                currency_get=lambda _:json.dumps(dict(balance_infos=[dict(currency='CNY')])),
                clock=self.clock.now,timer=self.clock.now,waiter=waiter or self.clock.advance)

    def identify(self,payload):
        ledger=self.ledgers[0];sha=ab.digest(payload)
        with ledger.lock:
            job=next(k for k,v in ledger.pending.items() if v['requestSHA256']==sha)
            return job,ledger.slot_attempts[job]

    def test_319_missing_complete_with_one_500_retry_only_468_targets(self):
        chosen='continuous/S02/r0/O/off/t3';payloads={}
        def sender(payload,key,gate):
            job,n=self.identify(payload)
            with gate():
                with self.lock:self.sent.append((job,n));payloads.setdefault(job,[]).append(copy.deepcopy(payload))
            self.assertEqual(payload['max_tokens'],100000)
            if job==chosen and n==1:raise ab.HttpStatusDenied(dict(schema=1,httpStatus=500))
            return response(payload)
        result=self.run_fake(sender)
        self.assertEqual((result['newAttempts'],result['newCompleted'],result['attempts'],result['completed']),(320,319,471,468))
        self.assertEqual((result['continuousCompleted'],result['requestedSlotsRemaining'],self.reads),(432,0,1))
        self.assertEqual(result['sdkAutomaticRetries'],0);self.assertEqual(result['boundedHttp500RetryAttempts'],2)
        self.assertFalse(result['stopped']);self.assertEqual(result['heldUnknownMicrounits'],5256448+2897152)
        self.assertEqual(payloads[chosen][0],payloads[chosen][1])
        self.assertTrue(set(j for j,n in self.sent)<=set(self.carry['requestedIds']))
        self.assertFalse(set(j for j,n in self.sent)&set(self.carry['done']))
        self.assertEqual(sum(j==scope.FAILED for j,n in self.sent),1)
        self.assertTrue(all(n<=2 for j,n in self.sent))
        state=budget.replay(self.folder);self.assertEqual((state['attempts'],state['completed']),(471,468))
        for j,n in self.sent:
            path=self.folder/'requests'/(ab.digest(j)[:32]+'-a'+str(n)+'.json')
            self.assertTrue(path.is_file())
        self.assertEqual(scope.carry(ROOT),self.carry)
        import companion_scale_export as export
        metrics=export.export(ROOT,self.folder)
        self.assertEqual(metrics['continuousCompleted'],432)
        self.assertEqual(sum(g['unknownHeldMicrounits'] for g in metrics['groups'].values()),result['heldUnknownMicrounits'])
        with self.assertRaises(FileExistsError):self.run_fake(sender)
        self.assertEqual(self.reads,1)

    def test_inherited_last_retry_500_stops_without_another_attempt(self):
        def sender(payload,key,gate):
            job,n=self.identify(payload)
            with gate():self.sent.append((job,n))
            if job==scope.FAILED:raise ab.HttpStatusDenied(dict(schema=1,httpStatus=500))
            return response(payload)
        result=self.run_fake(sender)
        self.assertTrue(result['stopped']);self.assertEqual(sum(j==scope.FAILED for j,n in self.sent),1)
        self.assertIn((scope.FAILED,2),self.sent)
        self.assertGreaterEqual(result['heldUnknownMicrounits'],5256448+2897152)
        self.assertEqual(budget.replay(self.folder)['completed'],result['completed'])

    def test_terminal500_stops_before_diagnostic_write_can_block(self):
        entered=threading.Event();release_diag=threading.Event();release_reply=threading.Event();out={}
        original_write=ab.write_new;failure_name=ab.digest(scope.FAILED)[:32]+'-a2.json'
        def blocked_write(path,value):
            if Path(path).parent.name=='failures' and Path(path).name==failure_name:
                entered.set();release_diag.wait(20)
            return original_write(path,value)
        def sender(payload,key,gate):
            job,n=self.identify(payload)
            with gate():self.sent.append((job,n))
            if job==scope.FAILED:raise ab.HttpStatusDenied(dict(schema=1,httpStatus=500))
            entered.wait(20);release_reply.wait(20);return response(payload)
        def target():
            try:out['receipt']=self.run_fake(sender)
            except BaseException as error:out['error']=error
        with patch.object(ab,'write_new',side_effect=blocked_write):
            thread=threading.Thread(target=target);thread.start()
            try:
                self.assertTrue(entered.wait(20))
                self.assertTrue(self.ledgers[0].failure_signal.is_set(),
                    'terminal500 must stop BEFORE slow diagnostic persistence')
                admissions=len(self.ledgers[0].admissions);attempts=self.ledgers[0].attempts
                release_reply.set();time.sleep(.25)
                self.assertEqual(len(self.ledgers[0].admissions),admissions)
                self.assertEqual(self.ledgers[0].attempts,attempts)
            finally:
                release_diag.set();release_reply.set();thread.join(30)
        self.assertFalse(thread.is_alive());self.assertNotIn('error',out)

    def test_other_http_and_transport_errors_do_not_get_retries(self):
        for error in (ab.HttpStatusDenied(dict(schema=1,httpStatus=503)),
                      ab.HttpStatusDenied(dict(schema=1,httpStatus=429)),TimeoutError('fixture')):
            self.setUp()
            def sender(payload,key,gate):
                job,n=self.identify(payload)
                with gate():self.sent.append((job,n))
                if job==scope.FAILED:raise error
                return response(payload)
            result=self.run_fake(sender)
            self.assertTrue(result['stopped']);self.assertEqual(sum(j==scope.FAILED for j,n in self.sent),1)

    def test_http500_cannot_disguise_known_auth_quota_or_payload_error(self):
        for code in ('invalid_api_key','permission_error','PERMISSION_DENIED','UNAUTHENTICATED',
            'insufficient_quota','RESOURCE_EXHAUSTED','rate_limit_error','context_length_exceeded','INVALID_ARGUMENT'):
            self.assertFalse(retry.retryable_http500(dict(httpStatus=500,errorCodes={'code':code})))
        self.assertTrue(retry.retryable_http500(dict(httpStatus=500)))
        self.assertTrue(retry.retryable_http500(dict(httpStatus=500,errorCodes={'type':'server_error','code':500})))
        self.assertFalse(retry.retryable_http500(dict(httpStatus=503)))

    def test_cancel_and_expiry_preempt_initial_retry_wait(self):
        for cancel in (True,False):
            self.setUp()
            if not cancel:self.clock.value=entry.material.EXPIRES-3
            def waiting(amount):
                self.clock.advance(amount)
                if cancel:(self.folder/'CANCEL').write_text('fixture cancel',encoding='utf-8')
            result=self.run_fake(lambda *_:self.fail('no request after cancelled/expired wait'),waiting)
            self.assertEqual((result['newAttempts'],result['newCompleted']),(0,0))
            self.assertTrue(result['stopped']);self.assertEqual(result['heldUnknownMicrounits'],5256448)

    def ledger(self):
        return retry.RetryLedger(self.folder,self.plan['jobs'],self.plan['pilotIds'],self.plan['planSHA256'],
            clock=self.clock.now,timer=self.clock.now,fixture=True,carry=self.carry)

    def reserve_hashes(self,job):
        return (self.carry['inheritedRetryRequestSHA256'],self.carry['inheritedRetryPreviousHistorySHA256']) if job['id']==scope.FAILED else ('r','h')

    def test_delay_payload_guard_and_second_500_is_terminal(self):
        ledger=self.ledger();self.clock.advance(20)
        job=next(j for j in self.plan['jobs'] if ledger.eligible(j) and j['id']!=scope.FAILED)
        ledger.reserve(job,'body','history')
        with ledger.post_admission(job):pass
        path=self.folder/'failures/first.json';ab.write_new(path,dict(diagnostic=dict(httpStatus=500)))
        ledger.http500_failure(job,path)
        self.assertFalse(ledger.failure_signal.is_set());self.assertFalse(ledger.eligible(job))
        self.clock.advance(19.99);self.assertFalse(ledger.eligible(job));self.clock.advance(.02)
        self.assertTrue(ledger.eligible(job))
        with self.assertRaisesRegex(ab.Denied,'retry_payload_or_history_changed'):ledger.reserve(job,'changed','history')
        ledger.reserve(job,'body','history')
        with ledger.post_admission(job):pass
        path2=self.folder/'failures/second.json';ab.write_new(path2,dict(diagnostic=dict(httpStatus=500)))
        ledger.http500_failure(job,path2)
        self.assertTrue(ledger.stopped)
        self.assertEqual(ledger.held(),5256448+2*2897152)
        result=ledger.finish();self.assertEqual(result['newAttempts'],2)
        self.assertTrue(budget.replay(self.folder)['stopped'])

    def test_assumption_violation_is_explicit_not_ordinary_unknown(self):
        ledger=self.ledger();self.clock.advance(20)
        job=next(j for j in self.plan['jobs'] if ledger.eligible(j))
        ledger.reserve(job,*self.reserve_hashes(job))
        with ledger.post_admission(job):pass
        ledger.fail(job,'model_or_usage_broke_fee_bound',assumptions_unverified=True)
        result=ledger.finish()
        self.assertTrue(result['exposureAssumptionsUnverified']);self.assertTrue(result['costUpperBoundConditionsBroken'])
        self.assertTrue(budget.replay(self.folder)['exposureAssumptionsUnverified'])

    def test_three_inflight_full_reservations_include_two_old_unknowns(self):
        ledger=self.ledger();self.clock.advance(20)
        jobs=[j for j in self.plan['jobs'] if ledger.eligible(j)][:4]
        for job in jobs[:3]:ledger.reserve(job,*self.reserve_hashes(job))
        self.assertEqual(ledger.spent+ledger.held(),15103422)
        with self.assertRaises(ab.Denied):ledger.reserve(jobs[3],'r','h')

    def test_500_with_cleanup_or_body_transport_failure_does_not_retry(self):
        for field in ('cleanupFailure','bodyReadFailure'):
            self.setUp()
            def sender(payload,key,gate):
                job,n=self.identify(payload)
                with gate():self.sent.append((job,n))
                if job==scope.FAILED:raise ab.HttpStatusDenied(dict(schema=1,httpStatus=500,**{field:dict(category='tls')}))
                return response(payload)
            result=self.run_fake(sender)
            self.assertTrue(result['stopped']);self.assertEqual(sum(j==scope.FAILED for j,n in self.sent),1)

    def test_model_and_usage_violation_reach_worker_receipt_flags(self):
        for field in ('model','tokens'):
            self.setUp()
            def sender(payload,key,gate):
                job,n=self.identify(payload)
                with gate():pass
                raw=json.loads(response(payload))
                if job==scope.FAILED:
                    if field=='model':raw['model']='not-the-approved-price-model'
                    else:raw['usage'].update(prompt_tokens=1048577,total_tokens=1048597)
                return json.dumps(raw)
            result=self.run_fake(sender)
            self.assertTrue(result['stopped']);self.assertTrue(result['exposureAssumptionsUnverified'])
            self.assertTrue(result['costUpperBoundConditionsBroken'])

    def test_unapproved_and_tampered_retry_policy_before_key(self):
        original=copy.deepcopy(self.plan)
        for change in ('approval','delay','scope','risk'):
            plan=copy.deepcopy(original)
            if change=='delay':plan['carry']['http500DelaySeconds']=0
            if change=='scope':plan['carry']['requestedIds'].append('fixed/F01/r1/O/off/t2')
            if change=='risk':plan['carry']['oldUnknownRetainedMicrounits']=0
            plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
            (self.folder/'plan.json').write_text(json.dumps(plan),encoding='utf-8')
            (self.folder/'grant.json').write_text(json.dumps(entry.grant_for(plan,approved=change!='approval')),encoding='utf-8')
            with self.assertRaises(ab.Denied):self.run_fake(lambda *_:self.fail('no request'))
        self.assertEqual(self.reads,0)
