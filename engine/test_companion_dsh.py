"""Current-disk persona fragment experiment: actual QQ handler, fake HTTP only."""
import copy
import json
import sys
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

import companion_ab_experiment as ab
import companion_dsh_review as review
from core import chatlog, config, memory, personas, prompt, relation, runtime
from test_companion_media_feedback import MediaWireTests
from test_companion_sync import ChannelWireTests
from test_desktop_relation import A

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT/'.runtime-cache/companion-dsh-prompt-review/current-card-20261110-fd51847e27b0'
CASES = ROOT/'.runtime-cache/companion-dsh-prompt-review/intake-20261110-5a64a50fd9c8/cases.proposed.json'


class DshWireTests(MediaWireTests):
    async def test_current_card_three_fragments_actual_qq_capture(self):
        self.records = []; self.pairs = []; self.probe_records = []
        card = json.loads((SOURCE/'global.card.redacted.json').read_text(encoding='utf-8'))
        card['id'] = A
        variants = {arm:(SOURCE/'candidate-drafts'/name).read_text(encoding='utf-8') for arm,name in (
            ('O','O-current-disk-v1.txt'),('VA','VA-current-disk-v1.txt'),('VB','VB-current-disk-v1.txt'))}
        manifest=json.loads((SOURCE/'candidate-drafts.manifest.json').read_text(encoding='utf-8'))
        self.assertEqual([ab.hashlib.sha256(variants[a].encode()).hexdigest() for a in review.ARMS],
                         [row['sha256'] for row in manifest['files']])
        self.assertEqual(personas.render(card),variants['O'])
        cases = json.loads(CASES.read_text(encoding='utf-8'))['cases']
        self.fixed_configuration = dict(MODEL=review.MODEL, TEMPERATURE=1.05, SAMPLING_EXTRAS=True,
            TOP_P=0.92, FREQUENCY_PENALTY=0.35, PRESENCE_PENALTY=0.2, MAX_TOKENS=1200,
            LLM_RETRIES=0, BOT_ADMINS={'12345'})
        self.current_route = None
        async def capture(url, **kwargs):
            frames = []; frame = sys._getframe(); transport = None
            while frame:
                name = Path(frame.f_code.co_filename).name
                if name in {'deepseek_chat.py','chat_service.py','llm.py'}:
                    frames.append({'file':name,'function':frame.f_code.co_name})
                if name == 'llm.py' and frame.f_code.co_name == '_post':
                    transport = {'retry_limit':frame.f_locals['kw'].get('retry_limit'),
                                 'fixtureRetrySetting':config.LLM_RETRIES}
                frame = frame.f_back
            self.current_route = dict(endpoint=url, frames=frames, transport=transport,
                actualHandler='_handle_chat_turn', channel='qq_private')
            self.captured.append(copy.deepcopy(kwargs['json']))
            raise self.Captured()
        old_context = ChannelWireTests.context
        def context(case, group=False, to_me=True):
            ctx = old_context(case, group, to_me); ctx.event.time=1794049200; return ctx
        with ExitStack() as stack:
            for manager in (patch.multiple(config, **self.fixed_configuration),
                patch('time.time',return_value=1794049200),
                patch.object(self.http.post,'side_effect',capture),
                patch.object(ChannelWireTests,'context',context),
                patch.object(relation,'_sync_life'),patch.object(relation,'group_mood',return_value=None),
                patch.object(self.qq.prompt_context.life,'compact_context',return_value=''),
                patch.object(self.qq.prompt_context.life,'context',return_value=''),
                patch.object(self.qq.FEATURE,'setting',side_effect=lambda key:2 if key=='PERSONA_ANCHOR_EVERY' else 0)):
                stack.enter_context(manager)
            # Probe exercises unmodified auxiliary sample and periodic-anchor selection.
            probe=dict(id='auxiliary_probe_not_for_model_calls',user='FF14 好玩吗',prefix=[
                dict(role='user',content='合成前史甲'),dict(role='assistant',content='fixture history A\n  line'),
                dict(role='user',content='合成前史乙'),dict(role='assistant',content='fixture history B'),
                dict(role='user',content='合成前史丙'),dict(role='assistant',content='fixture history C')])
            for scene in [*cases,probe]:
                local = {}
                for arm in review.ARMS:
                    scope='private:12345'
                    personas._cache=dict(current=A,bindings={scope:A},items=[copy.deepcopy(card)])
                    runtime._cache={'relation_inject':True}
                    relation._cache={'records':[],'modes':{},'group_moods':{}}
                    relation._record_index_source=None; relation._record_index={}; relation._record_index_size=-1
                    memory._cache={'facts':[]}; memory._RECALL_STATE={}
                    rows=[dict(r,ts=1794049140+i,kind='text',meta={'persona_id':A}) for i,r in enumerate(scene['prefix'])]
                    chatlog._cache={scope:{'messages':copy.deepcopy(rows)}}
                    with patch.object(prompt,'persona',return_value=variants[arm]) as main_fragment:
                        wire=await self.wire('qq_private',scene['user'],image=False,mode='hybrid',persona_name=card['name'])
                        # Handler builds system once and separately fingerprints source_of once.
                        # Two render calls do not mean two prompt injections.
                        self.assertEqual(main_fragment.call_count,2)
                        self.assertEqual(wire['messages'][0]['content'].count(variants[arm]),1)
                    self.assertEqual(wire['messages'][-1],dict(role='user',content=scene['user']))
                    self.assertEqual(wire['messages'][1:-1],[dict(role=r['role'],content=r['content']) for r in rows])
                    self.assertEqual(wire['model'],review.MODEL)
                    self.assertNotIn('thinking',wire); self.assertNotIn('response_format',wire); self.assertNotIn('tools',wire)
                    self.assertTrue({'_handle_chat_turn','generate','chat_with_history','_post'} <=
                                    {f['function'] for f in self.current_route['frames']})
                    system=wire['messages'][0]['content']
                    for name in ('_SOCIAL_CONTRACT','_SOCIAL_EXAMPLES','_RESPONSE_PURPOSE',
                                 '_TASK_CONTENT_GUIDE','_PRACTICAL_SAFETY','_KNOWLEDGE_BOUNDARY'):
                        self.assertEqual(system.count(getattr(prompt,name)),1,name)
                    sample=personas.example_reminder(scope,scene['user'])
                    if sample:self.assertIn(sample,system)
                    if scene is probe:
                        self.assertTrue(sample); self.assertIn('（角色提醒：继续你的角色',system)
                    record=dict(id=scene['id']+'/'+arm,condition=scene['id'],arm=arm,
                        request=wire,requestSHA256=ab.digest(wire),route=copy.deepcopy(self.current_route),
                        personaRendererCalls=main_fragment.call_count,personaRequestOccurrences=1,
                        auxiliarySample=sample,periodicAnchorPresent='（角色提醒：继续你的角色' in system,
                        anchorInputUserTurns=chatlog.turn_count(scope),anchorEveryFixture=2,
                        ordinaryHistoryRows=len(rows),fakeResponseReturned=False)
                    local[arm]=record
                    (self.probe_records if scene is probe else self.records).append(record)
                    self.bot.call_api.assert_not_awaited()
                for arm in ('VA','VB'):
                    audit=review.audit_pair(local['O']['request'],local[arm]['request'],variants['O'],variants[arm])
                    self.pairs.append(dict(condition=scene['id'],candidate=arm,**audit))
                    self.assertEqual(local['O']['auxiliarySample'],local[arm]['auxiliarySample'])
            self.assertEqual(len(self.records),18); self.assertEqual(len(self.captured),21)
        self.variants=variants


class DshAuditTests(unittest.TestCase):
    def good(self):
        return dict(model=review.MODEL,choices=[dict(finish_reason='stop',message=dict(content='fixture-only\n  content'))],
                    usage=dict(prompt_tokens=10,completion_tokens=5,total_tokens=15))

    def test_response_accepts_exact_model_and_keeps_visible_format(self):
        result=review.response_audit(json.dumps(self.good()))
        self.assertTrue(result['accepted']); self.assertEqual(result['reportedModel'],review.MODEL)
        self.assertEqual(result['content'],'fixture-only\n  content')

    def test_raw_single_post_model_metadata_reaches_new_audit(self):
        from test_companion_ab_experiment import TransportTests
        fixture=TransportTests('test_transport_has_one_post_no_redirect_retry_or_sampling_fallback')
        for declared in (review.MODEL,'different-model',None):
            body=self.good()
            if declared is None:body.pop('model')
            else:body['model']=declared
            connection,calls=fixture.fake_connection(body=body)
            with (patch.object(ab.socket,'getaddrinfo',return_value=[
                    (ab.socket.AF_INET,ab.socket.SOCK_STREAM,6,'',('8.8.8.8',443))]),
                  patch.object(ab.http.client,'HTTPSConnection',return_value=connection)):
                raw=ab.post_bytes_once(review.ENDPOINT,{'model':review.MODEL,'max_tokens':1200},'fixture-not-real')
                result=review.response_audit(raw)
            self.assertEqual(result['reportedModel'],declared)
            self.assertEqual(result['accepted'],declared==review.MODEL)
            self.assertEqual(len([call for call in calls if call[0]=='POST']),1)
            self.assertEqual(result['content'],body['choices'][0]['message']['content'])

    def test_distinct_anomalies_and_combined_evidence(self):
        cases=[('model_missing',lambda x:x.pop('model')),('model_mismatch',lambda x:x.update(model='other-model')),
            ('visible_content_empty_or_invalid',lambda x:x['choices'][0]['message'].update(content='  ')),
            ('usage_missing',lambda x:x.pop('usage')),('usage_fields_missing_or_invalid',lambda x:x['usage'].pop('total_tokens')),
            ('usage_total_inconsistent',lambda x:x['usage'].update(total_tokens=99)),
            ('output_truncated',lambda x:x['choices'][0].update(finish_reason='length')),
            ('output_bound_exceeded',lambda x:x['usage'].update(completion_tokens=1201,total_tokens=1211)),
            ('input_bound_exceeded',lambda x:x['usage'].update(prompt_tokens=1048577,total_tokens=1048582)),
            ('unexpected_tool_call',lambda x:x['choices'][0]['message'].update(tool_calls=[{}])),
            ('finish_reason_invalid',lambda x:x['choices'][0].update(finish_reason=None))]
        for code,edit in cases:
            with self.subTest(code=code):
                raw=self.good(); edit(raw); out=review.response_audit(json.dumps(raw))
                self.assertFalse(out['accepted']); self.assertIn(code,out['errors'])
        raw=self.good(); raw.pop('model'); raw.pop('usage')
        out=review.response_audit(json.dumps(raw)); self.assertEqual(out['errors'],['model_missing','usage_missing'])
        self.assertEqual(out['content'],raw['choices'][0]['message']['content'])

    def test_invalid_json_and_hidden_reasoning_not_exported(self):
        for raw in ('{','{"model":"a","model":"b"}'):
            self.assertEqual(review.response_audit(raw)['errors'],['response_json_invalid'])
        raw=self.good(); raw['choices'][0]['message']['reasoning_content']='DO_NOT_EXPORT_REASONING'
        out=review.response_audit(json.dumps(raw));self.assertTrue(out['reasoningContentPresent'])
        self.assertNotIn('DO_NOT_EXPORT_REASONING',json.dumps(out))

    def test_pair_audit_rejects_nonexperimental_drift(self):
        a=dict(model='m',messages=[dict(role='system',content='head PERSONA-O tail'),dict(role='user',content='original')])
        b=copy.deepcopy(a);b['messages'][0]['content']='head PERSONA-B tail'
        review.audit_pair(a,b,'PERSONA-O','PERSONA-B')
        for edit in (lambda x:x.update(model='different'),lambda x:x['messages'][-1].update(content='changed'),
                     lambda x:x['messages'][0].update(content='changed PERSONA-B tail')):
            changed=copy.deepcopy(b);edit(changed)
            with self.assertRaises(ab.Denied):review.audit_pair(a,changed,'PERSONA-O','PERSONA-B')

    def test_http_transport_and_unknown_failures_separate(self):
        http=review.transport_audit(ab.HttpStatusDenied({'httpStatus':429,'requestId':'fixture-001'}))
        self.assertEqual(http['errors'],['http_status_failed']);self.assertEqual(http['diagnostic']['httpStatus'],429)
        known=review.transport_audit(ab.TransportDenied({'phase':'response_body','exceptionType':'TimeoutError'}))
        self.assertEqual(known['errors'],['transport_failed'])
        unknown=review.transport_audit(RuntimeError('DO_NOT_EXPORT_RAW_ERROR'))
        self.assertEqual(unknown['errors'],['transport_unknown'])
        self.assertNotIn('DO_NOT_EXPORT_RAW_ERROR',json.dumps(unknown))

    def test_fixture_stop_first_anomaly_no_next_or_replacement(self):
        consumed=[]
        def stream():
            for i in range(3):
                consumed.append(i); raw=self.good()
                if i==1:raw.pop('model')
                yield json.dumps(raw)
        result=review.audit_fixture_stream(stream())
        self.assertTrue(result['stopped']);self.assertEqual(result['attempts'],2)
        self.assertEqual(consumed,[0,1]);self.assertEqual(result['records'][-1]['errors'],['model_missing'])
        self.assertEqual(review.audit_fixture_stream([json.dumps(self.good())]*18)['attempts'],18)
        consumed=[]
        def overlong():
            for i in range(19):
                consumed.append(i);yield json.dumps(self.good())
        result=review.audit_fixture_stream(overlong())
        self.assertEqual(result['reason'],'quota_exhausted');self.assertEqual(len(consumed),18)

    def test_common_approval_budget_and_expiry_guards(self):
        now=1900000000; plan=dict(planSHA256='a'*64,channel='qq_private',expires_at=now+3600,
            jobIds=[str(i) for i in range(18)],limits=dict(maxRequests=18,maxOutputTokens=1200,maxTotalOutputTokens=21600,retries=0))
        review_doc=dict(reviewed=True,planSHA256=plan['planSHA256'],model=review.MODEL,endpoint=review.ENDPOINT,
            currency='CNY',expires_at=now+3600,maxInputTokens=1048576,inputRateMicrounitsPerMillion=2000000,
            outputRateMicrounitsPerMillion=8000000,fixedFeeMicrounitsPerRequest=0,inputBoundVerified=True,
            outputCapCoversAllBillableOutput=True,evidence='SYNTHETIC GUARD TEST ONLY; not a real price review')
        approval=dict(approved=True,planSHA256=plan['planSHA256'],channel='qq_private',model=review.MODEL,
            endpoint=review.ENDPOINT,expires_at=now+3600,credential=dict(environmentVariable='SYNTHETIC_DSH_KEY',
            label='fixture only',scope='this_plan_only'),currency='CNY',maxCostMicrounits=38000000,
            costReviewSHA256=ab.digest(review_doc))
        self.assertEqual(review.approval_policy(plan,approval,review_doc,now)['ticket'],2106752)
        for edit in (lambda x:x.update(approved=False),lambda x:x.update(expires_at=now),
                     lambda x:x.update(maxCostMicrounits=37000000),lambda x:x.update(model='other')):
            bad=copy.deepcopy(approval);edit(bad)
            with self.assertRaises(ab.Denied):review.approval_policy(plan,bad,review_doc,now)
        changed=copy.deepcopy(plan);changed['limits']['retries']=1
        with self.assertRaises(ab.Denied):review.approval_policy(changed,approval,review_doc,now)
        changed=copy.deepcopy(plan);changed['jobIds'].append('19')
        with self.assertRaises(ab.Denied):review.approval_policy(changed,approval,review_doc,now)
