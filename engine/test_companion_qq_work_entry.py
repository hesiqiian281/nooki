"""Work-only one-call scope, fake approvals, fake key, fake HTTP. No real model effects."""
import copy
import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous
import companion_qq_work_experiment as work

ROOT=Path(__file__).resolve().parents[1]
KEY='qq-work-fake-key-only'
URL='https://fixture.invalid/chat/completions'
OBS=dict(retry_limit=None,naturalMemoryPolicyPresent=False)


def save(path,value):path.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def response(text='EXTERNAL_WORK_TRANSPORT_ONLY\n\n```python\n    opaque = 1\n\n    # not a reference answer\n```'):
    return dict(content=text,prompt_tokens=5100,completion_tokens=150,finish_reason='stop')


def authorize(folder,plan):
    expires=min(plan['expires_at'],int(time.time())+3600)
    cost=dict(reviewed=True,planSHA256=plan['planSHA256'],model=work.MODEL,endpoint=work.ENDPOINT,currency='CNY',
        expires_at=expires,maxInputTokens=1048576,inputRateMicrounitsPerMillion=2000000,outputRateMicrounitsPerMillion=8000000,
        fixedFeeMicrounitsPerRequest=0,inputBoundVerified=True,outputCapCoversAllBillableOutput=True,
        evidence='OFFLINE SYNTHETIC TEST ONLY; not actual permission.')
    approval=dict(approved=True,planSHA256=plan['planSHA256'],channel='qq_private',model=work.MODEL,endpoint=work.ENDPOINT,
        currency='CNY',expires_at=expires,maxCostMicrounits=3000000,
        credential=dict(environmentVariable=work.ENV_NAME,label='fake work-only key',scope='this_plan_only'),costReviewSHA256=ab.digest(cost))
    save(folder/'approval.json',approval);save(folder/'cost-review.json',cost)
    return approval,cost


class WorkEntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='qq-work-owned-',dir=ROOT/'.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup);self.calls=[];self.reads=[];self.make_plan()

    def make_plan(self):self.folder,self.plan=work.prepare(ROOT,storage=Path(self.temp.name))

    def reader(self,name):self.reads.append(name);return KEY

    def sender(self,endpoint,payload,key):
        self.assertEqual((endpoint,key),(work.ENDPOINT,KEY));self.calls.append(copy.deepcopy(payload));return response()

    async def execute(self,sender=None):
        return await work.execute(ROOT,self.folder,transport=sender or self.sender,credential_reader=self.reader)

    def test_unapproved_and_direct_runtime_stop_before_key_or_markers(self):
        with patch.object(continuous,'read_approved_credential',side_effect=AssertionError('no key')) as read:
            with self.assertRaisesRegex(ab.Denied,'approval_required'):work.live(ROOT,self.folder)
        read.assert_not_called()
        self.assertFalse(any((self.folder/n).exists() for n in ('started.json','live-attempt.json','journal.jsonl')))
        spec=importlib.util.spec_from_file_location('work_direct_probe',ROOT/'scripts/companion-controlled-review.py')
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with self.assertRaises(SystemExit) as caught:module.main(argv=['--scope','qq-work-runtime'])
        self.assertEqual(caught.exception.code,2)

    def test_frozen_work_and_original_real_prefix_are_exact(self):
        request=ab.read_json(self.folder/'request.frozen.json')
        self.assertEqual(ab.digest(request),work.REQUEST_SHA)
        self.assertEqual([m['role'] for m in request['messages']],['system','user','user','assistant','user'])
        self.assertEqual(request['messages'][-1]['content'],work.baseline.WORK)
        self.assertNotIn('OFFLINE_',json.dumps(request))
        self.assertEqual(ab.read_json(self.folder/'prefix.frozen.json'),work.baseline.load(ROOT)['history'])
        self.assertEqual(self.plan['jobIds'],['WORK']);self.assertTrue(self.plan['U0U1Paused'])
        self.assertEqual(ab.read_json(self.folder/'cost-proposal.json')['reservationMicrounitsPerRequest'],2106752)
        self.assertFalse(ab.read_json(self.folder/'approval.json')['approved'])

    def test_rehashed_scope_extra_turn_rules_and_budget_are_denied(self):
        for name,value in [('jobIds',['WORK','U0']),('limits',dict(work.LIMITS,maxRequests=2)),('policy','B'),
            ('U0U1Paused',False),('stopAfterWork',False),('thinking',{'type':'disabled'}),('prefixSHA256','changed')]:
            with self.subTest(field=name):
                plan=copy.deepcopy(self.plan);plan[name]=value
                plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
                save(self.folder/'plan.json',plan);authorize(self.folder,plan)
                with self.assertRaises(ab.Denied):work.context(ROOT,self.folder)
        save(self.folder/'plan.json',self.plan);original,cost=authorize(self.folder,self.plan)
        for edit in [lambda a:a.update(maxCostMicrounits=2106751),lambda a:a.update(maxCostMicrounits=3000001),
            lambda a:a['credential'].update(scope='old_batch'),lambda a:a['credential'].update(environmentVariable='OLD_KEY'),
            lambda a:a.update(expires_at=int(time.time())+7200)]:
            a=copy.deepcopy(original);edit(a);save(self.folder/'approval.json',a)
            with self.assertRaises(ab.Denied):work.context(ROOT,self.folder)
        for field,value in [('model','other'),('endpoint','https://other.invalid/chat/completions'),('currency','USD')]:
            a=copy.deepcopy(original);c=copy.deepcopy(cost);a[field]=c[field]=value;a['costReviewSHA256']=ab.digest(c)
            save(self.folder/'approval.json',a);save(self.folder/'cost-review.json',c)
            with self.assertRaises(ab.Denied):work.context(ROOT,self.folder)
        save(self.folder/'approval.json',original);save(self.folder/'cost-review.json',cost)
        with self.assertRaises(ab.Denied):work.context(ROOT,self.folder,self.plan['expires_at'])

    def test_payload_drift_and_second_post_are_denied(self):
        authorize(self.folder,self.plan);gate=work.Gateway(ROOT,self.folder,self.sender,self.reader)
        for edit in [lambda p:p.update(max_tokens=1536),lambda p:p.update(thinking={'type':'disabled'}),
            lambda p:p['messages'][-1].update(content='在吗'),lambda p:p['messages'][3].update(content='altered prefix'),
            lambda p:p['messages'][0].update(content=p['messages'][0]['content']+'extra rule'),lambda p:p.update(tools=[])]:
            p=copy.deepcopy(gate.bound[4]);edit(p)
            with self.assertRaises(ab.Denied):gate.send(URL,p,OBS)
        self.assertEqual((self.calls,self.reads),([],[]));self.assertFalse((self.folder/'journal.jsonl').exists())
        gate.send(URL,gate.bound[4],OBS)
        with self.assertRaisesRegex(ab.Denied,'second_model_request_denied'):gate.send(URL,gate.bound[4],OBS)
        self.assertEqual(len(self.calls),1)
        events=[json.loads(l) for l in (self.folder/'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(e.get('costMicrounits',0) for e in events),2106752)

    async def test_actual_work_handler_preserves_prefix_code_and_cold_counts(self):
        authorize(self.folder,self.plan);result=await self.execute()
        self.assertEqual((result['state'],result['attempts'],result['completed']),('completed',1,1),result)
        self.assertEqual(len(self.calls),1);self.assertEqual(ab.digest(self.calls[0]),work.REQUEST_SHA)
        record=ab.read_json(self.folder/'turn-WORK.json');rows=ab.read_json(self.folder/'chain.messages.json')
        self.assertEqual(rows[:3],ab.read_json(self.folder/'prefix.frozen.json'))
        self.assertEqual(rows[-1]['content'],response()['content']);self.assertEqual(len(rows),5)
        self.assertTrue(record['storedAndReloaded']);self.assertTrue(ab.read_json(self.folder/'work.review.pending.json')['U0U1Paused'])
        before={p.name:continuous.sha(p) for p in self.folder.iterdir() if p.is_file()}
        cold=await work.execute(ROOT,self.folder,transport=lambda *_:self.fail('cold send'),credential_reader=lambda *_:self.fail('cold key'))
        self.assertEqual(cold,dict(state='completed',attempts=1,completed=1,callsThisRun=0))
        self.assertEqual(before,{p.name:continuous.sha(p) for p in self.folder.iterdir() if p.is_file()})
        self.demo=dict(kind='FAKE_TRANSPORT_ONLY',realModelOutputs=0,request=self.calls[0],record=record,coldRead=cold)

    async def test_counterfactual_return_is_stored_without_ideal_answer(self):
        authorize(self.folder,self.plan)
        result=await self.execute(lambda *_:response('COUNTERFACTUAL_WORK\n    indented opaque text'))
        self.assertEqual(result['state'],'completed',result)
        self.assertEqual(ab.read_json(self.folder/'chain.messages.json')[-1]['content'],'COUNTERFACTUAL_WORK\n    indented opaque text')

    async def test_failures_keep_one_reservation_and_cannot_resume(self):
        for failure in ('timeout','http400','http401','http429','http500','length','empty','input-cap','output-cap','action','key-echo'):
            with self.subTest(failure=failure):
                self.make_plan();authorize(self.folder,self.plan);calls=[]
                def sender(*_):
                    calls.append(1);r=response()
                    if failure=='timeout':raise TimeoutError('synthetic only')
                    if failure.startswith('http'):raise ab.Denied('http_status_failed_no_retry')
                    if failure=='length':r['finish_reason']='length'
                    if failure=='empty':r['content']=''
                    if failure=='input-cap':r['prompt_tokens']=1048577
                    if failure=='output-cap':r['completion_tokens']=1201
                    if failure=='action':r['content']='[记住: synthetic action blocked]'
                    if failure=='key-echo':r['content']=KEY
                    return r
                result=await self.execute(sender)
                self.assertEqual((result['state'],result['attempts'],result['completed']),('stopped_no_retry',1,0),result)
                self.assertEqual(calls,[1]);self.assertFalse((self.folder/'completed.json').exists())
                with self.assertRaises(ab.Denied):await self.execute(sender)
                self.assertEqual(calls,[1])
                events=[json.loads(l) for l in (self.folder/'journal.jsonl').read_text().splitlines()]
                self.assertEqual(sum(e.get('costMicrounits',0) for e in events),2106752)
                if (self.folder/'transport-observations.jsonl').exists():self.assertNotIn(KEY,(self.folder/'transport-observations.jsonl').read_text())

    async def test_actual_style_resampling_is_blocked_before_second_post(self):
        authorize(self.folder,self.plan);calls=[]
        def sender(*_):calls.append(1);return response('很高兴为你服务。')
        result=await self.execute(sender)
        self.assertEqual((result['state'],result['attempts'],result['completed']),('stopped_no_retry',1,0),result)
        self.assertEqual(calls,[1]);self.assertEqual(result['code'],'qq_prefix_second_model_request_denied')
        self.assertFalse((self.folder/'completed.json').exists())

    async def test_corrupt_completion_or_chain_cannot_trigger_send(self):
        authorize(self.folder,self.plan);self.assertEqual((await self.execute())['state'],'completed')
        original=ab.read_json(self.folder/'completed.json');bad=copy.deepcopy(original);bad['attempts']=2
        save(self.folder/'completed.json',bad)
        with self.assertRaisesRegex(ab.Denied,'completed_receipt_changed'):
            await work.execute(ROOT,self.folder,transport=lambda *_:self.fail('corrupt send'),credential_reader=lambda *_:self.fail('corrupt key'))
        save(self.folder/'completed.json',original);save(self.folder/'chain.messages.json',[])
        with self.assertRaisesRegex(ab.Denied,'completed_file_changed'):
            await work.execute(ROOT,self.folder,transport=lambda *_:self.fail('corrupt send'),credential_reader=lambda *_:self.fail('corrupt key'))

    def test_revocation_and_prefix_file_drift_block_key(self):
        approval,_=authorize(self.folder,self.plan);gate=work.Gateway(ROOT,self.folder,self.sender,self.reader)
        approval['approved']=False;save(self.folder/'approval.json',approval)
        with self.assertRaises(ab.Denied):gate.send(URL,gate.bound[4],OBS)
        self.assertEqual(self.reads,[])
        authorize(self.folder,self.plan);save(self.folder/'prefix.frozen.json',[])
        with self.assertRaises(ab.Denied):work.context(ROOT,self.folder)

    def test_old_permits_reviewer_material_and_parser_writes_are_denied(self):
        for path in [ROOT/work.baseline.PREFIX/'approval.json',ROOT/work.baseline.PREFIX/'cost-review.json',
            ROOT/work.baseline.PREFIX/'review/preliminary-review.json',ROOT/work.MATERIAL/'review-only/RUBRIC.md',
            ROOT/work.MATERIAL/'review-only/pending.json']:
            with self.assertRaises(RuntimeError):sys.audit('open',str(path),'r',0)
        self.assertEqual(continuous.sha(ROOT/continuous.shared.LOADER),work.single.PARSER_SHA)
        with self.assertRaises(RuntimeError):sys.audit('open',str(ROOT/continuous.shared.LOADER),'w',0)
        with self.assertRaises(RuntimeError):sys.audit('open',str(ROOT/work.baseline.PREFIX/'prefix.messages.json'),'w',0)

    def test_full_bootstrap_one_fake_call_then_cold_without_key(self):
        authorize(self.folder,self.plan)
        with patch.object(continuous,'read_approved_credential',return_value=KEY) as reader,patch.object(ab,'post_once',side_effect=self.sender):
            result=work.live(ROOT,self.folder)
        self.assertEqual(result['state'],'completed',result);self.assertEqual(len(self.calls),1);reader.assert_called_once()
        with patch.object(continuous,'read_approved_credential',side_effect=AssertionError('no cold key')):
            cold=work.live(ROOT,self.folder)
        self.assertEqual(cold,dict(state='completed',attempts=1,completed=1,callsThisRun=0))
        with self.assertRaises(RuntimeError):sys.audit('open',str(Path(self.temp.name)/'sibling/plan.json'),'x',0)
