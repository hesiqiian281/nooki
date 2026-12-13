"""Owned synthetic QQ-prefix plans: no credential or real network is used."""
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
import companion_qq_prefix_experiment as prefix

ROOT=Path(__file__).resolve().parents[1]
KEY='qq-prefix-synthetic-key-only'
OBS=dict(retry_limit=None,naturalMemoryPolicyPresent=False)
URL='https://fixture.invalid/chat/completions'


def save(path,value):
    path.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding='utf-8')


def response(text='EXTERNAL_PREFIX_RETURN\n  literal synthetic line.'):
    return dict(content=text,prompt_tokens=5000,completion_tokens=120,finish_reason='stop')


def authorize(folder,plan):
    expires=min(plan['expires_at'],int(time.time())+3600)
    cost=dict(reviewed=True,planSHA256=plan['planSHA256'],model=prefix.MODEL,endpoint=prefix.ENDPOINT,
        currency='CNY',expires_at=expires,maxInputTokens=1048576,inputRateMicrounitsPerMillion=2000000,
        outputRateMicrounitsPerMillion=8000000,fixedFeeMicrounitsPerRequest=0,inputBoundVerified=True,
        outputCapCoversAllBillableOutput=True,evidence='OFFLINE SYNTHETIC ONLY; never user permission.')
    approval=dict(approved=True,planSHA256=plan['planSHA256'],channel='qq_private',model=prefix.MODEL,
        endpoint=prefix.ENDPOINT,currency='CNY',expires_at=expires,maxCostMicrounits=3000000,
        credential=dict(environmentVariable=prefix.ENV_NAME,label='synthetic fake key only',scope='this_plan_only'),
        costReviewSHA256=ab.digest(cost))
    save(folder/'cost-review.json',cost);save(folder/'approval.json',approval)
    return approval,cost


class QqPrefixEntryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='qq-prefix-owned-',dir=ROOT/'.runtime-cache/companion-ab-experiment')
        self.addCleanup(self.temp.cleanup)
        self.calls=[];self.reads=[];self.make_plan()

    def make_plan(self):
        self.folder,self.plan=prefix.prepare(ROOT,storage=Path(self.temp.name))

    def reader(self,name):
        self.reads.append(name);return KEY

    def sender(self,endpoint,payload,key):
        self.assertEqual((endpoint,key),(prefix.ENDPOINT,KEY))
        self.calls.append(copy.deepcopy(payload));return response()

    async def execute(self,sender=None):
        return await prefix.execute(ROOT,self.folder,transport=sender or self.sender,credential_reader=self.reader)

    def test_unapproved_and_direct_runtime_stop_before_key_or_markers(self):
        with patch.object(continuous,'read_approved_credential',side_effect=AssertionError('no key')) as reader:
            with self.assertRaisesRegex(ab.Denied,'approval_required'):prefix.live(ROOT,self.folder)
        reader.assert_not_called()
        for name in ('live-attempt.json','started.json','journal.jsonl'):
            self.assertFalse((self.folder/name).exists())
        spec=importlib.util.spec_from_file_location('prefix_direct_probe',ROOT/'scripts/companion-controlled-review.py')
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        with self.assertRaises(SystemExit) as caught:module.main(argv=['--scope','qq-prefix-runtime'])
        self.assertEqual(caught.exception.code,2)

    def test_frozen_prefix_has_no_fake_assistant_or_work_call(self):
        request=ab.read_json(self.folder/'request.frozen.json')
        self.assertEqual(ab.digest(request),prefix.PREFIX_SHA)
        self.assertEqual([m['role'] for m in request['messages']],['system','user','user'])
        self.assertEqual(request['messages'][-1]['content'],'在吗')
        self.assertEqual(request['max_tokens'],1200)
        for key in ('thinking','reasoning_effort','response_format','tools'):self.assertNotIn(key,request)
        self.assertNotIn('OFFLINE_',json.dumps(request))
        self.assertEqual(self.plan['jobIds'],['PRESENCE'])
        self.assertFalse(ab.read_json(self.folder/'approval.json')['approved'])
        self.assertFalse(ab.read_json(self.folder/'cost-review.json')['reviewed'])
        self.assertEqual(ab.read_json(self.folder/'cost-proposal.json')['reservationMicrounitsPerRequest'],2106752)

    def test_rehashed_scope_cannot_add_work_or_change_protocol(self):
        for field,value in [('jobIds',['PRESENCE','U0']),('limits',dict(prefix.LIMITS,maxRequests=2)),
            ('thinking',{'type':'disabled'}),('policy','B'),('channel','desktop'),('humanReviewRequired',False),
            ('sourceSHA256',{}),('stopAfterPrefix',False),('endpoint','https://other.invalid')]:
            with self.subTest(field=field):
                plan=copy.deepcopy(self.plan);plan[field]=value
                plan['planSHA256']=ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
                save(self.folder/'plan.json',plan);authorize(self.folder,plan)
                with self.assertRaises(ab.Denied):prefix.context(ROOT,self.folder)

    def test_budget_expiry_recipient_and_cost_scope_are_bound(self):
        original,cost=authorize(self.folder,self.plan)
        for edit in [lambda a:a.update(maxCostMicrounits=2106751),lambda a:a.update(maxCostMicrounits=3000001),
            lambda a:a.update(model='other'),lambda a:a['credential'].update(scope='old_batch'),
            lambda a:a['credential'].update(environmentVariable='OTHER_KEY'),lambda a:a.update(expires_at=0)]:
            a=copy.deepcopy(original);edit(a);save(self.folder/'approval.json',a)
            with self.assertRaises(ab.Denied):prefix.context(ROOT,self.folder)
        save(self.folder/'approval.json',original)
        with self.assertRaises(ab.Denied):prefix.context(ROOT,self.folder,self.plan['expires_at'])
        cost['maxInputTokens']=1000;original['costReviewSHA256']=ab.digest(cost)
        save(self.folder/'cost-review.json',cost);save(self.folder/'approval.json',original)
        with self.assertRaises(ab.Denied):prefix.context(ROOT,self.folder)

    def test_payload_drift_is_denied_before_key_or_reservation(self):
        authorize(self.folder,self.plan);g=prefix.Gateway(ROOT,self.folder,self.sender,self.reader)
        for edit in [lambda p:p.update(max_tokens=1536),lambda p:p.update(thinking={'type':'disabled'}),
            lambda p:p.update(response_format={'type':'json_object'}),lambda p:p['messages'][-1].update(content='WORK'),
            lambda p:p['messages'][0].update(content='ALTERED')]:
            p=copy.deepcopy(g.bound[4]);edit(p)
            with self.assertRaises(ab.Denied):g.send(URL,p,OBS)
        self.assertEqual((self.reads,self.calls),([],[]));self.assertFalse((self.folder/'journal.jsonl').exists())

    async def test_actual_qq_handler_saves_reloads_response_and_cold_counts(self):
        authorize(self.folder,self.plan);result=await self.execute()
        self.assertEqual((result['state'],result['attempts'],result['completed']),('completed',1,1),result)
        self.assertEqual(len(self.calls),1)
        self.assertEqual(ab.digest(self.calls[0]),prefix.PREFIX_SHA)
        record=ab.read_json(self.folder/'turn-PRESENCE.json')
        self.assertEqual(record['historyAfter'][-1]['content'],response()['content'])
        self.assertTrue(record['storedAndReloaded'])
        self.assertEqual([r['role'] for r in record['historyAfter']],['user','user','assistant'])
        pending=ab.read_json(self.folder/'prefix.review.pending.json')
        self.assertEqual(pending['status'],'human_review_required')
        self.assertIsNone(pending['oldTopicAlreadyAddressed'])
        self.assertFalse(pending['workCallsAuthorized'])
        self.assertFalse(pending['generatedWorkRequests'])
        before={p.name:continuous.sha(p) for p in self.folder.iterdir() if p.is_file()}
        cold=await prefix.execute(ROOT,self.folder,transport=lambda *_:self.fail('cold send'),credential_reader=lambda *_:self.fail('cold key'))
        self.assertEqual(cold,dict(state='completed',attempts=1,completed=1,callsThisRun=0))
        self.assertEqual(before,{p.name:continuous.sha(p) for p in self.folder.iterdir() if p.is_file()})
        self.demo=dict(kind='OFFLINE_FAKE_TRANSPORT_ONLY',realModelOutputs=0,actualCredentialRead=False,
            request=self.calls[0],record=record,coldRead=cold)

    async def test_counterfactual_response_is_the_stored_content(self):
        authorize(self.folder,self.plan)
        result=await self.execute(lambda *_:response('COUNTERFACTUAL_PREFIX_BODY\n    distinct indentation.'))
        self.assertEqual(result['state'],'completed',result)
        self.assertEqual(ab.read_json(self.folder/'prefix.messages.json')[-1]['content'],'COUNTERFACTUAL_PREFIX_BODY\n    distinct indentation.')

    async def test_failed_or_invalid_results_stop_one_attempt_no_resume(self):
        for failure in ('timeout','length','empty','output-cap','input-cap','action','reflected-key'):
            with self.subTest(failure=failure):
                self.make_plan();authorize(self.folder,self.plan);calls=[]
                def sender(*_):
                    calls.append(1);r=response()
                    if failure=='timeout':raise TimeoutError('synthetic only')
                    if failure=='length':r['finish_reason']='length'
                    if failure=='empty':r['content']=''
                    if failure=='output-cap':r['completion_tokens']=1201
                    if failure=='input-cap':r['prompt_tokens']=1048577
                    if failure=='action':r['content']='[记住: synthetic action must not dispatch]'
                    if failure=='reflected-key':r['content']=KEY
                    return r
                result=await self.execute(sender)
                self.assertEqual((result['state'],result['attempts'],result['completed']),('stopped_no_retry',1,0),result)
                self.assertEqual(calls,[1]);self.assertFalse((self.folder/'completed.json').exists())
                with self.assertRaises(ab.Denied):await self.execute(sender)
                self.assertEqual(calls,[1])
                if (self.folder/'transport-observations.jsonl').exists():
                    self.assertNotIn(KEY,(self.folder/'transport-observations.jsonl').read_text())

    async def test_corrupt_completion_count_or_file_never_enters_send(self):
        authorize(self.folder,self.plan);result=await self.execute()
        self.assertEqual(result['state'],'completed',result)
        receipt=ab.read_json(self.folder/'completed.json')
        bad=copy.deepcopy(receipt);bad['completed']=2;save(self.folder/'completed.json',bad)
        with self.assertRaisesRegex(ab.Denied,'completed_receipt_changed'):
            await prefix.execute(ROOT,self.folder,transport=lambda *_:self.fail('no corrupt send'),credential_reader=lambda *_:self.fail('no corrupt key'))
        save(self.folder/'completed.json',receipt)
        save(self.folder/'prefix.messages.json',[])
        with self.assertRaisesRegex(ab.Denied,'completed_file_changed'):
            await prefix.execute(ROOT,self.folder,transport=lambda *_:self.fail('no corrupt send'),credential_reader=lambda *_:self.fail('no corrupt key'))

    async def test_actual_style_resampling_attempt_cannot_send_second_post(self):
        authorize(self.folder,self.plan);calls=[]
        def sender(*_):
            calls.append(1);return response('很高兴为你服务。')
        result=await self.execute(sender)
        self.assertEqual((result['state'],result['attempts'],result['completed']),('stopped_no_retry',1,0),result)
        self.assertEqual(calls,[1])
        self.assertEqual(result['code'],'qq_prefix_second_model_request_denied')
        self.assertFalse((self.folder/'prefix.messages.json').exists())
        self.assertFalse((self.folder/'completed.json').exists())

    def test_duplicate_post_denied_and_reservation_kept(self):
        authorize(self.folder,self.plan);g=prefix.Gateway(ROOT,self.folder,self.sender,self.reader)
        # Parse is imported only in the guarded, synthetic test runtime.
        g.send(URL,g.bound[4],OBS)
        with self.assertRaisesRegex(ab.Denied,'second_model_request_denied'):g.send(URL,g.bound[4],OBS)
        self.assertEqual(len(self.calls),1)
        events=[json.loads(l) for l in (self.folder/'journal.jsonl').read_text().splitlines()]
        self.assertEqual(sum(v.get('costMicrounits',0) for v in events),2106752)

    def test_revocation_and_frozen_material_drift_stop_before_key(self):
        approval,_=authorize(self.folder,self.plan);g=prefix.Gateway(ROOT,self.folder,self.sender,self.reader)
        approval['approved']=False;save(self.folder/'approval.json',approval)
        with self.assertRaises(ab.Denied):g.send(URL,g.bound[4],OBS)
        self.assertEqual(self.reads,[])
        authorize(self.folder,self.plan);save(self.folder/'request.frozen.json',{})
        with self.assertRaises(ab.Denied):prefix.context(ROOT,self.folder)

    def test_old_records_and_reviewer_material_are_denied(self):
        for name in ('approval.json','journal.jsonl','response-W4.json'):
            with self.assertRaises(RuntimeError):
                sys.audit('open',str(ROOT/'.runtime-cache/companion-ab-experiment/followup-ed07b3ba7b7b4e0e955b65066cef88f2'/name),'r',0)
        path=ROOT/continuous.shared.LOADER
        self.assertEqual(continuous.sha(path),prefix.PARSER_SHA)
        with self.assertRaises(RuntimeError):sys.audit('open',str(path),'w',0)
        with self.assertRaises(RuntimeError):
            sys.audit('open',str(ROOT/'.runtime-cache/companion-continuous-review/r18-new-topics-20261108/review-only/work-checks.json'),'r',0)

    def test_full_bootstrap_fake_one_call_then_zero_call_cold_read(self):
        authorize(self.folder,self.plan)
        with patch.object(continuous,'read_approved_credential',return_value=KEY) as reader,patch.object(ab,'post_once',side_effect=self.sender):
            result=prefix.live(ROOT,self.folder)
        self.assertEqual(result['state'],'completed',result);self.assertEqual(len(self.calls),1);reader.assert_called_once()
        with patch.object(continuous,'read_approved_credential',side_effect=AssertionError('cold key denied')):
            cold=prefix.live(ROOT,self.folder)
        self.assertEqual(cold,dict(state='completed',attempts=1,completed=1,callsThisRun=0))
        with self.assertRaises(RuntimeError):sys.audit('open',str(Path(self.temp.name)/'sibling-plan/plan.json'),'x',0)
