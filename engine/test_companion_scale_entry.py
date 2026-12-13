"""Fake-only end-to-end scheduler and deterministic stop/admission barriers."""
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
import companion_scale_materials as material

ROOT=None
OWNED_ROOT=None
KEY='fixture-scale-only-key-not-real'


def response(payload):
    mode='off' if payload['thinking']['type']=='disabled' else payload['reasoning_effort']
    return json.dumps(dict(model='deepseek-flash',system_fingerprint='fp_fixture',
        choices=[dict(finish_reason='stop',message=dict(role='assistant',content='FIXTURE ONLY\n    raw code\n\nend',
            **({} if mode=='off' else {'reasoning_content':'PRIVATE_FIXTURE_REASONING'})))],
        usage=dict(prompt_tokens=100,completion_tokens=20,total_tokens=120,
            prompt_cache_hit_tokens=20,prompt_cache_miss_tokens=80,
            completion_tokens_details=dict(reasoning_tokens=0 if mode=='off' else 2))))


class ScaleEntryTests(unittest.TestCase):
    def setUp(self):
        self.case=Path(OWNED_ROOT)/uuid.uuid4().hex;self.case.mkdir()
        self.folder=self.case/'run';self.plan=entry.prepare(ROOT,self.folder)
        (self.folder/'grant.json').write_text(json.dumps(entry.grant_for(self.plan,approved=True)),encoding='utf-8')
        self.now=material.START+1;self.reads=0;self.ledgers=[];self.failures=[]

    def reader(self):
        self.reads+=1;return KEY,dict(provider='fixture')

    def run_fixture(self,sender):
        original=budget.Ledger
        def capture(*args,**kw):
            ledger=original(*args,**kw);self.ledgers.append(ledger);return ledger
        with patch.object(budget,'Ledger',side_effect=capture):
            return entry.run(ROOT,self.folder,fixture=True,reader=self.reader,post=sender,
                currency_get=lambda _:json.dumps(dict(balance_infos=[dict(currency='CNY',total_balance='PRIVATE_ASSET')])),
                clock=lambda:self.now)

    def background(self,sender):
        result={}
        def target():
            try:result['receipt']=self.run_fixture(sender)
            except BaseException as error:result['error']=error
        thread=threading.Thread(target=target);thread.start()
        return thread,result

    def until(self,predicate):
        end=time.monotonic()+5
        while time.monotonic()<end:
            if predicate():return
            time.sleep(.01)
        self.fail('bounded barrier timed out')

    def test_stop_blocks_sender_paused_after_old_flag_check(self):
        at_b=threading.Event();release_b=threading.Event();release_c=threading.Event()
        sent=[];index=0;lock=threading.Lock()
        def sender(payload,key,gate=None):
            nonlocal index
            with lock:i=index;index+=1
            if i==1:
                at_b.set();release_b.wait(5)
            if i==2:release_c.wait(5)
            if gate is not None:
                with gate():sent.append(i)
            else:sent.append(i)  # The old unsafe worker never supplied a send gate.
            if i==0:
                if not at_b.wait(5):raise AssertionError('second worker missing')
                raise TimeoutError('fixture')
            return response(payload)
        thread,out=self.background(sender)
        try:
            self.assertTrue(at_b.wait(5))
            self.until(lambda:self.ledgers and self.ledgers[0].failure_signal.is_set())
            release_b.set();release_c.set()
            thread.join(10);self.assertFalse(thread.is_alive())
            self.assertNotIn('error',out)
            self.assertNotIn(1,sent,'B was not admitted before stop and must not POST')
            self.assertEqual(out['receipt']['automaticRetries'],0)
        finally:
            release_b.set();release_c.set();thread.join(10)

    def test_status_failure_signals_before_executor_drain(self):
        admitted=threading.Event();release_response=threading.Event();release_fresh=threading.Event()
        entered_drain=threading.Event();drain_stop_flags=[]
        indices=0;guard=threading.Lock();sent=[]
        def sender(payload,key,gate=None):
            nonlocal indices
            with guard:i=indices;indices+=1
            if i>0:release_fresh.wait(20)
            if gate is not None:
                with gate():sent.append(i)
            else:sent.append(i)
            if i==0:
                admitted.set();release_response.wait(20)
            return response(payload)
        original_status=entry.atomic_status;status_calls=0
        def fail_status(folder,value):
            nonlocal status_calls
            status_calls+=1
            if status_calls==1:
                if not admitted.wait(5):raise AssertionError('first sender absent')
                raise OSError('fixture status failure')
            return original_status(folder,value)
        original_pins=entry.pins;seen_workers=set()
        def pins_with_fresh_barrier(root,**kwargs):
            if threading.current_thread().name.startswith('on1-scale'):
                with guard:
                    identity=threading.get_ident();new=identity not in seen_workers
                    if new:seen_workers.add(identity)
                    wait_here=new and len(seen_workers)>1
                if wait_here:release_fresh.wait(20)
            return original_pins(root,**kwargs)
        original_submit=entry.ThreadPoolExecutor.submit
        def observed_submit(pool,*args,**kwargs):
            future=original_submit(pool,*args,**kwargs);original_result=future.result
            def observed_result(*a,**kw):
                if status_calls:
                    drain_stop_flags.append(self.ledgers[0].failure_signal.is_set());entered_drain.set()
                return original_result(*a,**kw)
            future.result=observed_result;return future
        with patch.object(entry,'atomic_status',side_effect=fail_status),patch.object(entry,'pins',side_effect=pins_with_fresh_barrier), \
             patch.object(entry.ThreadPoolExecutor,'submit',new=observed_submit):
            thread,out=self.background(sender)
            try:
                self.assertTrue(entered_drain.wait(10))
                self.assertTrue(drain_stop_flags[0],
                    'scheduler must stop before waiting for already submitted workers')
            finally:
                release_fresh.set();release_response.set();thread.join(10)
        self.assertFalse(thread.is_alive());self.assertNotIn('error',out)
        self.assertNotIn(1,sent,'not-yet-admitted worker must not send after scheduler failure')

    def test_all_1152_own_history_fixed_prefixes_pilot_and_key_once(self):
        o_text=(Path(ROOT)/next(iter(entry.PERSONA_INPUTS))).read_text(encoding='utf-8')
        def sender(payload,key,gate):
            self.assertEqual(key,KEY)
            arm='O' if o_text in payload['messages'][0]['content'] else 'N1'
            mode='off' if payload['thinking']['type']=='disabled' else payload['reasoning_effort']
            with gate():pass
            value=json.loads(response(payload))
            value['choices'][0]['message']['content']=f'FIXTURE[{arm}/{mode}]\n    preserved\n\nnot a natural reply'
            return json.dumps(value)
        receipt=self.run_fixture(sender)
        self.assertEqual((receipt['attempts'],receipt['completed'],self.reads),(1152,1152,1))
        self.assertTrue(receipt['pilotPassed']);self.assertEqual(receipt['httpAdmissions'],1152)
        self.assertLessEqual(receipt['peakInFlight'],3);self.assertEqual(receipt['unknownResults'],0)
        self.assertEqual(receipt['spentUpperMicrounits'],1152*360)
        cold=budget.replay(self.folder);self.assertEqual(cold['completed'],1152);self.assertTrue(cold['terminal'])
        templates=ab.read_json(Path(ROOT)/material.MATERIAL/'templates.frozen.json',8_000_000)
        for job in self.plan['jobs']:
            wire=ab.read_json(self.folder/'requests'/(ab.digest(job['id'])[:32]+'.json'),4_000_000)
            if job['kind']=='continuous':
                self.assertEqual(len(wire['messages'][1:-1]),(job['turn']-1)*2)
                for old in wire['messages'][1:-1]:
                    if old['role']=='assistant':
                        self.assertTrue(old['content'].startswith(f'FIXTURE[{job["condition"]}]'))
                        self.assertIn('\n    preserved\n\n',old['content'])
            else:self.assertEqual(wire['messages'][1:-1],templates[job['template']]['fixedPrefix'])
            self.assertEqual(wire['messages'][-1],templates[job['template']]['current'])
            self.assertNotIn('SCALE_REVIEW_NOT_INPUT',json.dumps(wire))
        for f in self.folder.rglob('*.json'):
            content=f.read_text(encoding='utf-8')
            for secret in (KEY,'PRIVATE_FIXTURE_REASONING','PRIVATE_ASSET'):self.assertNotIn(secret,content)
        with self.assertRaises(FileExistsError):self.run_fixture(sender)
        self.assertEqual(self.reads,1)

    def test_unapproved_expired_and_changed_grant_before_key(self):
        grant=entry.grant_for(self.plan,approved=False)
        (self.folder/'grant.json').write_text(json.dumps(grant),encoding='utf-8')
        with self.assertRaises(ab.Denied):self.run_fixture(lambda *_:self.fail('no POST'))
        self.assertEqual(self.reads,0)
        (self.folder/'grant.json').write_text(json.dumps(entry.grant_for(self.plan,approved=True)),encoding='utf-8')
        self.now=material.EXPIRES
        with self.assertRaises(ab.Denied):self.run_fixture(lambda *_:self.fail('expired'))
        self.assertFalse((self.folder/'binding.json').exists())
        for field,value in [('maxRequests',1153),('maxCostMicrounits',50000001),('concurrency',4),('credentialLoads',2)]:
            changed=entry.grant_for(self.plan,approved=True);changed[field]=value
            (self.folder/'grant.json').write_text(json.dumps(changed),encoding='utf-8');self.now=material.START+1
            with self.assertRaises(ab.Denied):self.run_fixture(lambda *_:self.fail('wrong scope'))
        self.assertEqual(self.reads,0)

    def test_invalid_model_truncation_usage_and_key_echo_stop(self):
        for mutation in ('model','truncated','usage','large_input','cache','key'):
            self.setUp();calls=[]
            def sender(payload,key,gate):
                with gate():calls.append(1)
                value=json.loads(response(payload))
                if mutation=='model':value['model']='more-expensive-unknown-model'
                if mutation=='truncated':value['choices'][0]['finish_reason']='length'
                if mutation=='usage':value.pop('usage')
                if mutation=='large_input':
                    value['usage'].update(prompt_tokens=32769,total_tokens=32789,
                        prompt_cache_hit_tokens=0,prompt_cache_miss_tokens=32769)
                if mutation=='cache':value['usage']['prompt_cache_miss_tokens']=999
                if mutation=='key':value['choices'][0]['message']['content']=KEY
                return json.dumps(value)
            out=self.run_fixture(sender)
            self.assertTrue(out['stopped']);self.assertLessEqual(len(calls),3)
            self.assertEqual(out['completed'],0);self.assertGreaterEqual(out['heldUnknownMicrounits'],budget.UNKNOWN)
            self.assertFalse(out['pilotPassed'])
            for f in self.folder.rglob('*.json'):self.assertNotIn(KEY,f.read_text(encoding='utf-8'))

    def test_parent_history_tamper_stops_before_second_turn_send(self):
        original_commit=entry.commit_history
        def corrupt(folder,job,*args):
            digest=original_commit(folder,job,*args)
            if job['kind']=='continuous' and job['turn']==1:
                path=entry.history_path(folder,job);value=ab.read_json(path)
                value['chain']='other/persona/mode/repeat'
                path.write_text(json.dumps(value),encoding='utf-8')
            return digest
        with patch.object(entry,'commit_history',side_effect=corrupt):
            out=self.run_fixture(lambda payload,key,gate:self.good_post(payload,gate))
        self.assertTrue(out['stopped']);self.assertLessEqual(out['attempts'],18)
        for path in (self.folder/'requests').glob('*.json'):
            request=ab.read_json(path,4_000_000)
            # Every sent/constructed history is either the clean first turn or was rejected.
            self.assertLessEqual(len(request['messages']),2)

    def good_post(self,payload,gate):
        with gate():pass
        return response(payload)

    def test_successful_inflight_responses_settle_after_peer_failure(self):
        barrier=threading.Barrier(3);release=threading.Event();calls=[];guard=threading.Lock()
        def sender(payload,key,gate):
            with gate():
                with guard:index=len(calls);calls.append(index)
            barrier.wait(5)
            if index==0:raise TimeoutError('fixture')
            release.wait(5)
            return response(payload)
        thread,out=self.background(sender)
        try:
            self.until(lambda:self.ledgers and self.ledgers[0].failure_signal.is_set())
            self.assertEqual(len(calls),3)
            release.set();thread.join(10)
            self.assertNotIn('error',out)
            self.assertEqual((out['receipt']['attempts'],out['receipt']['completed'],out['receipt']['unknownResults']),(3,2,1))
            self.assertEqual(out['receipt']['heldUnknownMicrounits'],budget.UNKNOWN)
        finally:release.set();thread.join(10)

    def test_currency_failure_never_starts_generator(self):
        original=budget.Ledger
        for value in ({'balance_infos':[{'currency':'USD'}]},{}):
            self.setUp()
            with patch.object(budget,'Ledger',side_effect=lambda *a,**k:original(*a,**k)):
                out=entry.run(ROOT,self.folder,fixture=True,reader=self.reader,
                    post=lambda *_:self.fail('no model before CNY'),
                    currency_get=lambda _:json.dumps(value),clock=lambda:self.now)
            self.assertEqual((out['attempts'],out['completed'],self.reads),(0,0,1))


class ScaleBudgetTests(unittest.TestCase):
    def setUp(self):
        self.case=Path(OWNED_ROOT)/uuid.uuid4().hex;self.case.mkdir()
        self.folder=self.case/'run';self.folder.mkdir()
        self.jobs,self.pilot=material.jobs_for(material.materials())
        self.now=material.START+1
        self.ledger=budget.Ledger(self.folder,self.jobs,self.pilot,'fixture-plan',clock=lambda:self.now,fixture=True)

    def good(self,p=100,c=20):
        return dict(accepted=True,errors=[],reportedModel='deepseek-flash',finishReason='stop',
            usage=dict(prompt_tokens=p,completion_tokens=c,total_tokens=p+c))

    def done(self,job,p=100,c=20):
        self.ledger.reserve(job,ab.digest(job['id']),'history')
        with self.ledger.post_admission(job):pass
        self.ledger.success(job,self.good(p,c),'history')

    def test_three_atomic_reservations_fourth_denied(self):
        barrier=threading.Barrier(4);accepted=[];denied=[]
        def reserve(job):
            barrier.wait()
            try:self.ledger.reserve(job,ab.digest(job['id']),'history');accepted.append(job['id'])
            except ab.Denied:denied.append(job['id'])
        threads=[threading.Thread(target=reserve,args=(job,)) for job in self.jobs[:4]]
        for t in threads:t.start()
        for t in threads:t.join(3)
        self.assertEqual((len(accepted),len(denied)),(3,1))
        state=budget.replay(self.folder)
        self.assertEqual(state['heldMicrounits'],7077888);self.assertEqual(state['peakActive'],3)

    def test_36_gate_counts_order_and_no_extra_probe(self):
        nonpilot=next(j for j in self.jobs if j['id'] not in self.pilot)
        self.assertFalse(self.ledger.eligible(nonpilot))
        with self.assertRaises(ab.Denied):self.ledger.reserve(nonpilot,'wire','history')
        with self.assertRaises(ab.Denied):self.ledger.pilot_close()
        for job in self.jobs[:36]:self.done(job)
        proof=self.ledger.pilot_close()
        wrong=dict(proof,planSHA256='other')
        with self.assertRaises(ab.Denied):self.ledger.pilot_release(wrong)
        self.ledger.pilot_release(proof)
        self.assertEqual(self.ledger.attempts,36);self.assertTrue(self.ledger.eligible(nonpilot))

    def test_budget_exhaustion_does_not_reset_after_release(self):
        completed=0
        for job in self.jobs:
            if completed==36:self.ledger.pilot_release(self.ledger.pilot_close())
            try:self.done(job,32768,32768)
            except ab.Denied:break
            completed+=1
        self.assertEqual(completed,146);self.assertTrue(self.ledger.stopped)
        state=budget.replay(self.folder);self.assertLessEqual(state['reservedExposureMicrounits'],50000000)
        with self.assertRaises(FileExistsError):
            budget.Ledger(self.folder,self.jobs,self.pilot,'fixture-plan',clock=lambda:self.now,fixture=True)
        self.assertEqual(self.ledger.attempts,146)

    def test_same_chain_second_turn_and_duplicate_claims_block(self):
        first=self.jobs[0];next_turn=next(j for j in self.jobs if j['chain']==first['chain'] and j['turn']==2)
        self.ledger.reserve(first,'wire','history')
        with self.assertRaises(ab.Denied):self.ledger.reserve(first,'wire','history')
        with self.assertRaises(ab.Denied):self.ledger.reserve(next_turn,'wire','history')
        other=self.case/'copy';other.mkdir()
        with self.assertRaises(FileExistsError):
            budget.Ledger(other,self.jobs,self.pilot,'fixture-plan',clock=lambda:self.now,fixture=True)

    def test_pending_crash_cold_read_no_reopen_and_partial_journal(self):
        self.ledger.reserve(self.jobs[0],'wire','history')
        state=budget.replay(self.folder)
        self.assertTrue(state['terminal']);self.assertEqual(state['heldMicrounits'],budget.UNKNOWN)
        with self.assertRaises(FileExistsError):
            budget.Ledger(self.folder,self.jobs,self.pilot,'fixture-plan',clock=lambda:self.now,fixture=True)
        with (self.folder/'journal.jsonl').open('ab') as f:f.write(b'{"partial"')
        with self.assertRaises(ab.Denied):budget.replay(self.folder)

    def test_reservation_disk_failure_never_admits_http(self):
        with patch.object(ab,'append_event',side_effect=OSError('fixture disk')):
            with self.assertRaises(OSError):self.ledger.reserve(self.jobs[0],'wire','history')
        self.assertTrue(self.ledger.failure_signal.is_set())
        with self.assertRaises(ab.Denied):
            with self.ledger.post_admission(self.jobs[0]):self.fail('must not send')

    def test_expiry_and_cancel_before_send_are_terminal(self):
        self.ledger.reserve(self.jobs[0],'wire','history');self.now=material.EXPIRES
        with self.assertRaises(ab.Denied):
            with self.ledger.post_admission(self.jobs[0]):self.fail('expired')
        self.assertTrue(self.ledger.stopped)

    def test_settlement_after_stop_and_unknown_hold_never_refunded(self):
        a,b=self.jobs[:2]
        for job in (a,b):
            self.ledger.reserve(job,'wire','history')
            with self.ledger.post_admission(job):pass
        self.ledger.fail(a,'fixture')
        self.ledger.success(b,self.good(),'history')
        final=self.ledger.finish()
        self.assertEqual((final['completed'],final['unknownResults']),(1,1))
        self.assertEqual(final['reservedExposureMicrounits'],budget.UNKNOWN+360)
        with self.assertRaises(ab.Denied):self.ledger.reserve(self.jobs[2],'wire','history')
