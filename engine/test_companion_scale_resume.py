"""100K continuation fakes; actual prior synthetic evidence stays read-only."""
import copy
import importlib.util
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import uuid

import companion_ab_experiment as ab
import companion_scale_budget as budget
import companion_scale_entry as entry
import companion_scale_materials as material
import companion_scale_resume as resume
from test_companion_scale_entry import response,KEY

ROOT=None
OWNED_ROOT=None


class ScaleResumeTests(unittest.TestCase):
    def setUp(self):
        self.parent=Path(OWNED_ROOT)/uuid.uuid4().hex;self.parent.mkdir();self.folder=self.parent/'run'
        self.plan=entry.prepare(ROOT,self.folder,continuation=True);self.carry=self.plan['carry']
        (self.folder/'grant.json').write_text(json.dumps(entry.grant_for(self.plan,approved=True)),encoding='utf-8')
        self.reads=0;self.calls=0

    def reader(self):
        self.reads+=1;return KEY,dict(provider='fixture')

    def run_fake(self,post):
        return entry.run(ROOT,self.folder,fixture=True,reader=self.reader,post=post,
            currency_get=lambda _:json.dumps(dict(balance_infos=[dict(currency='CNY')])),
            clock=lambda:material.START+100)

    def test_shared_old_risk_and_three_new_full_reservations(self):
        ledger=budget.Ledger(self.folder,self.plan['jobs'],self.plan['pilotIds'],self.plan['planSHA256'],
            clock=lambda:material.START+100,fixture=True,carry=self.carry)
        jobs=[j for j in self.plan['jobs'] if ledger.eligible(j)][:4]
        self.assertEqual(jobs[0]['id'],resume.FAILED)
        for job in jobs[:3]:ledger.reserve(job,'r','h')
        self.assertEqual(ledger.spent+ledger.held(),11284648)
        self.assertEqual(ledger.unknown['parent::'+resume.FAILED]['heldMicrounits'],2359296)
        with self.assertRaises(ab.Denied):ledger.reserve(jobs[3],'r','h')
        with self.assertRaises(ab.Denied):ledger.reserve(next(j for j in self.plan['jobs'] if j['id'] in self.carry['done']),'r','h')
        self.assertFalse(ledger.eligible(next(j for j in self.plan['jobs'] if j['id']==resume.DEFERRED)))

    def test_all_1121_fakes_old30_unchanged_37_attempt_pilot_and_1152_total(self):
        templates=ab.read_json(Path(ROOT)/material.MATERIAL/'templates.frozen.json',8_000_000)
        seen=[]
        def sender(payload,key,gate):
            self.assertEqual(payload['max_tokens'],100000)
            self.assertNotIn('SCALE_REVIEW_NOT_INPUT',json.dumps(payload))
            with gate():seen.append(copy.deepcopy(payload))
            return response(payload)
        receipt=self.run_fake(sender)
        self.assertEqual((receipt['attempts'],receipt['completed'],receipt['newAttempts'],receipt['newCompleted']),
            (1152,1151,1121,1121))
        self.assertEqual((self.reads,len(seen),receipt['notAttempted']),(1,1121,1))
        self.assertEqual(receipt['heldUnknownMicrounits'],2359296)
        self.assertEqual(receipt['spentUpperMicrounits'],233896+1121*360)
        self.assertTrue(receipt['pilotPassed']);self.assertFalse(receipt['stopped'])
        proof=ab.read_json(self.folder/'pilot-check.json')
        self.assertEqual((proof['attempts'],proof['completed']),(37,36))
        state=budget.replay(self.folder)
        self.assertEqual((state['attempts'],state['completed'],len(state['attemptedSlots'])),(1152,1151,1151))
        self.assertEqual(set(self.carry['done'])&set(state['admissions']),set())
        self.assertIn(resume.FAILED,state['done']);self.assertIn('parent::'+resume.FAILED,state['unknown'])
        self.assertNotIn(resume.DEFERRED,state['attemptedSlots'])
        for job in self.plan['jobs']:
            path=self.folder/'requests'/(ab.digest(job['id'])[:32]+'.json')
            if job['id'] in self.carry['done'] or job['id']==resume.DEFERRED:
                self.assertFalse(path.exists());continue
            wire=ab.read_json(path,4_000_000)
            self.assertEqual(wire['messages'][-1],templates[job['template']]['current'])
            if job['kind']=='continuous':
                self.assertEqual(len(wire['messages'][1:-1]),2*(job['turn']-1))
                if job['turn']>1:
                    prev=dict(job,turn=job['turn']-1)
                    source=self.folder
                    if job['chain']+'/t'+str(job['turn']-1) in self.carry['done']:source=Path(ROOT)/resume.PARENT
                    saved=ab.read_json(entry.history_path(source,prev),4_000_000)
                    self.assertEqual(wire['messages'][1:-1],saved['messages'])
        self.assertEqual(resume.carry(ROOT),self.carry)
        import companion_scale_export as export
        metrics=export.export(ROOT,self.folder)
        self.assertEqual((metrics['attempts'],metrics['completed'],metrics['notAttempted']),(1152,1151,1))
        self.assertEqual(metrics['retainedPriorUnknownCNY'],'2.359296')
        caps={}
        for group in metrics['groups'].values():
            for cap,n in group['outputCapsCounts'].items():caps[cap]=caps.get(cap,0)+n
        self.assertEqual(caps,{'32768':30,'100000':1121})
        with self.assertRaises(FileExistsError):self.run_fake(lambda *_:self.fail('no restart'))
        self.assertEqual(self.reads,1)

    def test_bad_cap_risk_count_or_grant_never_reads_key(self):
        good=copy.deepcopy(self.plan)
        for change in ('cap','risk','count','approve'):
            plan=copy.deepcopy(good)
            if change=='cap':plan['limits']['output']=100001
            if change=='risk':plan['carry']['oldUnknownRetainedMicrounits']=0
            if change=='count':plan['carry']['maxNewAttempts']=1122
            plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
            (self.folder/'plan.json').write_text(json.dumps(plan),encoding='utf-8')
            grant=entry.grant_for(plan,approved=change!='approve')
            (self.folder/'grant.json').write_text(json.dumps(grant),encoding='utf-8')
            with self.assertRaises(ab.Denied):self.run_fake(lambda *_:self.fail('no POST'))
        self.assertEqual(self.reads,0)
        self.assertFalse((self.folder/'binding.json').exists())

    def test_new_failure_preserves_old_and_new_unknowns_and_stops(self):
        def sender(payload,key,gate):
            with gate():self.calls+=1
            raise TimeoutError('fixture no retry')
        result=self.run_fake(sender)
        self.assertLessEqual(self.calls,3);self.assertGreaterEqual(self.calls,1)
        self.assertEqual(result['completed'],30);self.assertTrue(result['stopped'])
        self.assertEqual(result['heldUnknownMicrounits'],2359296+result['newAttempts']*2897152)
        self.assertEqual(result['attempts'],31+result['newAttempts'])
        self.assertFalse(result['pilotPassed']);self.assertEqual(result['automaticRetries'],0)
        self.assertEqual(resume.carry(ROOT),self.carry)

    def test_100k_usage_boundary_and_parent_write_audit_denial(self):
        raw=json.loads(response(dict(thinking={'type':'enabled'},reasoning_effort='max')))
        raw['usage'].update(completion_tokens=100000,total_tokens=100100)
        result=entry.audit(json.dumps(raw),'max',KEY,output=100000)
        self.assertTrue(result['accepted']);self.assertEqual(budget.cost(result,output=100000),800200)
        with self.assertRaises(ab.Denied):budget.cost(result)
        raw['usage'].update(completion_tokens=100001,total_tokens=100101)
        self.assertFalse(entry.audit(json.dumps(raw),'max',KEY,output=100000)['accepted'])
        spec=importlib.util.spec_from_file_location('resume_audit_test',Path(ROOT)/'scripts/on1-scale-experiment.py')
        cli=importlib.util.module_from_spec(spec);spec.loader.exec_module(cli);callbacks=[]
        with patch.object(cli.sys,'addaudithook',side_effect=callbacks.append):cli.install_audit(self.folder,carry=self.carry)
        hook=callbacks[0];old=Path(ROOT)/resume.PARENT/'journal.jsonl'
        hook('open',(str(old),'r',0))
        with self.assertRaises(ab.Denied):hook('open',(str(old),'w',0))

    def test_100k_worst_usage_exhaustion_keeps_old_risk_and_never_resets(self):
        ledger=budget.Ledger(self.folder,self.plan['jobs'],self.plan['pilotIds'],self.plan['planSHA256'],
            clock=lambda:material.START+100,fixture=True,carry=self.carry)
        result=entry.audit(response(dict(thinking={'type':'enabled'},reasoning_effort='high')),'high',KEY,output=100000)
        result['usage']=dict(prompt_tokens=32768,completion_tokens=100000,total_tokens=132768)
        while True:
            job=next(j for j in self.plan['jobs'] if ledger.eligible(j))
            try:ledger.reserve(job,'r','h')
            except ab.Denied:break
            with ledger.post_admission(job):pass
            ledger.success(job,result,'h')
            if len(ledger.done)==36:
                proof=ledger.pilot_close();ledger.pilot_release(proof)
        self.assertTrue(ledger.stopped);self.assertEqual(ledger.reason,'budget_exhausted')
        self.assertEqual(ledger.held(),2359296)
        self.assertLessEqual(ledger.spent+ledger.held(),50000000)
        self.assertGreater(ledger.spent+ledger.held()+2897152,50000000)
        with self.assertRaises(ab.Denied):ledger.reserve(job,'r','h')
        finished=ledger.finish();self.assertLess(finished['newAttempts'],1121)
