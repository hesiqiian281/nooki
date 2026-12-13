"""Two persona packages, actual QQ handler; no live model or user data."""
import copy
import json
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_on1_review as review
from core import chatlog, config, memory, personas, prompt, relation, runtime
from test_companion_media_feedback import MediaWireTests
from test_companion_sync import ChannelWireTests
from test_desktop_relation import A

ROOT=Path(__file__).resolve().parents[1]
SOURCE=ROOT/'.runtime-cache/companion-dsh-prompt-review/current-card-20261110-fd51847e27b0'
N1=ROOT/'.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt'
PREP=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-prep-20261110-0191712888'


class ON1WireTests(MediaWireTests):
    async def test_two_packages_capture_and_exact_differences(self):
        self.records=[];self.probes=[];self.audits=[];self.raw_requests=[]
        original=json.loads((SOURCE/'global.card.redacted.json').read_text(encoding='utf-8'));original['id']=A
        texts={'O':(SOURCE/'candidate-drafts/O-current-disk-v1.txt').read_text(encoding='utf-8'),
               'N1':N1.read_text(encoding='utf-8')}
        self.assertEqual([ab.hashlib.sha256(texts[k].encode()).hexdigest() for k in ('O','N1')],[review.O_SHA,review.N1_SHA])
        replacement=copy.deepcopy(original);replacement.pop('prompt_text',None)
        replacement.update(text=texts['N1'],card={})
        cards={'O':original,'N1':replacement}
        for arm in cards:self.assertEqual(personas.render(cards[arm]),texts[arm])
        cases=json.loads((PREP/'cases.json').read_text(encoding='utf-8'))['cases']
        probe=dict(id='auxiliary_probe_not_for_calls',user='FF14 好玩吗',prefix=[
            dict(role='user',content='合成前史甲'),dict(role='assistant',content='fixture A\n  line'),
            dict(role='user',content='合成前史乙'),dict(role='assistant',content='fixture B'),
            dict(role='user',content='合成前史丙'),dict(role='assistant',content='fixture C')])
        route={}
        async def capture(url,**kwargs):
            frames=[];frame=sys._getframe()
            while frame:
                file=Path(frame.f_code.co_filename).name
                if file in {'deepseek_chat.py','chat_service.py','llm.py'}:frames.append(dict(file=file,function=frame.f_code.co_name))
                frame=frame.f_back
            route.update(endpoint=url,frames=frames)
            self.raw_requests.append(copy.deepcopy(kwargs['json']))
            self.captured.append(review.experimental_envelope(kwargs['json']))
            raise self.Captured()
        old_context=ChannelWireTests.context
        def context(case,group=False,to_me=True):
            ctx=old_context(case,group,to_me);ctx.event.time=1794049200;return ctx
        with ExitStack() as stack:
            for manager in (patch.multiple(config,MODEL=review.MODEL,MAX_TOKENS=1200,TEMPERATURE=1.05,
                SAMPLING_EXTRAS=True,TOP_P=.92,FREQUENCY_PENALTY=.35,PRESENCE_PENALTY=.2,LLM_RETRIES=0,BOT_ADMINS={'12345'}),
                patch('time.time',return_value=1794049200),patch.object(self.http.post,'side_effect',capture),
                patch.object(ChannelWireTests,'context',context),patch.object(relation,'_sync_life'),
                patch.object(relation,'group_mood',return_value=None),
                patch.object(self.qq.prompt_context.life,'compact_context',return_value=''),
                patch.object(self.qq.prompt_context.life,'context',return_value=''),
                patch.object(self.qq.FEATURE,'setting',side_effect=lambda key:2 if key=='PERSONA_ANCHOR_EVERY' else 0)):
                stack.enter_context(manager)
            for scene in [*cases,probe]:
                pair={}
                for arm in ('O','N1'):
                    scope='private:12345'
                    personas._cache=dict(current=A,bindings={scope:A},items=[copy.deepcopy(cards[arm])])
                    runtime._cache={'relation_inject':True};relation._cache={'records':[],'modes':{},'group_moods':{}}
                    relation._record_index_source=None;relation._record_index={};relation._record_index_size=-1
                    memory._cache={'facts':[]};memory._RECALL_STATE={}
                    rows=[dict(x,ts=1794049140+i,kind='text',meta={'persona_id':A}) for i,x in enumerate(scene['prefix'])]
                    chatlog._cache={scope:{'messages':copy.deepcopy(rows)}}
                    wire=await self.wire('qq_private',scene['user'],image=False,mode='hybrid',persona_name=original['name'])
                    self.assertEqual(wire['messages'][-1],dict(role='user',content=scene['user']))
                    self.assertEqual(wire['messages'][1:-1],[dict(role=x['role'],content=x['content']) for x in rows])
                    self.assertEqual(wire['messages'][0]['content'].count(texts[arm]),1)
                    self.assertEqual(wire['thinking'],{'type':'disabled'})
                    for name in ('_SOCIAL_CONTRACT','_SOCIAL_EXAMPLES','_RESPONSE_PURPOSE','_TASK_CONTENT_GUIDE','_PRACTICAL_SAFETY','_KNOWLEDGE_BOUNDARY'):
                        self.assertEqual(wire['messages'][0]['content'].count(getattr(prompt,name)),1)
                    self.assertTrue({'_handle_chat_turn','generate','chat_with_history','_post'}<={f['function'] for f in route['frames']})
                    sample=personas.example_reminder(scope,scene['user'])
                    anchor=personas.anchor_block(scope,chatlog.turn_count(scope),2,text=scene['user'])
                    if scene is probe:
                        self.assertTrue(anchor);self.assertIn(anchor,wire['messages'][0]['content'])
                        self.assertEqual(bool(sample),arm=='O')
                    if arm=='N1':self.assertFalse(sample);self.assertNotIn('DSH',wire['messages'][0]['content'])
                    record=dict(id=scene['id']+'/'+arm,condition=scene['id'],arm=arm,request=wire,
                        requestSHA256=ab.digest(wire),rawHandlerRequest=self.raw_requests[-1],
                        auxiliarySample=sample,periodicAnchor=anchor,historyRows=len(rows),route=copy.deepcopy(route),
                        fakeResponseReturned=False)
                    pair[arm]=record;(self.probes if scene is probe else self.records).append(record)
                    self.bot.call_api.assert_not_awaited()
                audit=review.audit_pair(pair['O']['request'],pair['N1']['request'],texts['O'],texts['N1'],
                    pair['O']['auxiliarySample'],pair['N1']['auxiliarySample'],pair['O']['periodicAnchor'],pair['N1']['periodicAnchor'])
                self.audits.append(dict(condition=scene['id'],**audit))
            self.assertEqual(len(self.records),12);self.assertEqual(len(self.captured),14)
        self.cards=cards


class ON1GuardTests(unittest.TestCase):
    def good(self,model=review.MODEL):
        return dict(model=model,system_fingerprint='fp_fixture',choices=[dict(finish_reason='stop',message=dict(content='fixture\n  body'))],
            usage=dict(prompt_tokens=10,completion_tokens=5,total_tokens=15,completion_tokens_details=dict(reasoning_tokens=0)))

    def test_reported_model_fingerprint_and_disabled_thinking(self):
        for model in review.REPORTED_MODELS:
            out=review.response_audit(json.dumps(self.good(model)));self.assertTrue(out['accepted'])
            self.assertEqual(out['reportedModel'],model);self.assertEqual(out['systemFingerprint'],'fp_fixture')
        for field,code in [('model','model_missing'),('usage','usage_missing')]:
            raw=self.good();raw.pop(field);self.assertIn(code,review.response_audit(json.dumps(raw))['errors'])
        raw=self.good('unknown-version');self.assertIn('model_mismatch',review.response_audit(json.dumps(raw))['errors'])
        raw=self.good();raw['usage']['completion_tokens_details']['reasoning_tokens']=1
        self.assertIn('reasoning_generated_despite_disabled',review.response_audit(json.dumps(raw))['errors'])
        raw=self.good();raw.pop('system_fingerprint');out=review.response_audit(json.dumps(raw))
        self.assertTrue(out['accepted']);self.assertIsNone(out['systemFingerprint'])

    def test_package_audit_rejects_unplanned_changes(self):
        o=dict(model=review.MODEL,messages=[dict(role='system',content='head OLD\n\nSAMPLE\n\ntail'),dict(role='user',content='same')])
        n=copy.deepcopy(o);n['messages'][0]['content']='head NEW\n\ntail'
        review.audit_pair(o,n,'OLD','NEW','SAMPLE','','','')
        for change in (lambda x:x.update(max_tokens=999),lambda x:x['messages'][-1].update(content='drift'),
                       lambda x:x['messages'][0].update(content='different NEW\n\ntail')):
            bad=copy.deepcopy(n);change(bad)
            with self.assertRaises(ab.Denied):review.audit_pair(o,bad,'OLD','NEW','SAMPLE','','','')

    def test_compatibility_envelope_is_symmetric_and_bounded(self):
        raw=dict(model=review.MODEL,messages=[],max_tokens=1200,stream=False,temperature=1.05,top_p=.92,
                 frequency_penalty=.35,presence_penalty=.2)
        out=review.experimental_envelope(raw)
        self.assertEqual(set(out),{'model','messages','max_tokens','stream','thinking','temperature'})
        self.assertEqual(out['temperature'],1.05)
        self.assertEqual(raw['temperature'],1.05)
        raw['max_tokens']=1201
        with self.assertRaises(ab.Denied):review.experimental_envelope(raw)

    def test_twelve_budget_expiry_and_unapproved_scope(self):
        now=1900000000;plan=dict(planSHA256='b'*64,channel='qq_private',expires_at=now+3600,
            jobIds=[str(i) for i in range(12)],limits=dict(maxRequests=12,maxOutputTokens=1200,maxTotalOutputTokens=14400,retries=0))
        cost=dict(reviewed=True,planSHA256=plan['planSHA256'],model=review.MODEL,endpoint=review.ENDPOINT,currency='CNY',
            expires_at=now+3600,maxInputTokens=1048576,inputRateMicrounitsPerMillion=2000000,outputRateMicrounitsPerMillion=8000000,
            fixedFeeMicrounitsPerRequest=0,inputBoundVerified=True,outputCapCoversAllBillableOutput=True,evidence='SYNTHETIC TEST ONLY')
        approval=dict(approved=True,planSHA256=plan['planSHA256'],channel='qq_private',model=review.MODEL,endpoint=review.ENDPOINT,
            expires_at=now+3600,credential=dict(environmentVariable='SYNTHETIC_ON1_KEY',label='fixture',scope='this_plan_only'),
            currency='CNY',maxCostMicrounits=25290000,costReviewSHA256=ab.digest(cost))
        self.assertEqual(review.approval_policy(plan,approval,cost,now)['ticket'],2106752)
        for field,value in [('approved',False),('expires_at',now),('maxCostMicrounits',25000000)]:
            bad=copy.deepcopy(approval);bad[field]=value
            with self.assertRaises(ab.Denied):review.approval_policy(plan,bad,cost,now)
        for field,value in [('maxRequests',13),('retries',1)]:
            bad=copy.deepcopy(plan);bad['limits'][field]=value
            with self.assertRaises(ab.Denied):review.approval_policy(bad,approval,cost,now)

    def test_stop_before_next_after_failure_or_twelve(self):
        consumed=[]
        def stream(failure):
            for i in range(13):
                consumed.append(i);raw=self.good()
                if i==failure:raw.pop('model')
                yield json.dumps(raw)
        out=review.audit_fixture_stream(stream(1));self.assertEqual(out['attempts'],2);self.assertEqual(consumed,[0,1])
        consumed.clear();out=review.audit_fixture_stream(stream(-1))
        self.assertEqual(out['reason'],'quota_exhausted');self.assertEqual(len(consumed),12)
