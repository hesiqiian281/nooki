"""Narrow offline materials adapter; no live sender or credential reader exists here."""
import copy
import json
from pathlib import Path

import companion_ab_experiment as ab
from companion_ab_desktop_rules import validate_response
from companion_desktop_models import PROFILES
from core import memory
from test_companion_continuous import ContinuousDesktopTests
from test_desktop_relation import SCOPE

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/companion-service-continuous/20261109'
TEXTS=[
 '午后的阳光刚好照进走廊，地砖上那一小块亮斑像铺了张迷你地毯，我路过时还特意从它旁边绕了一下。',
 '刚才把那张纸质路线图折回原样，折痕各有各的主意，像在开一个谁也不听谁的会。',
 '刚才说错了，那是景区导览图，不是路线图。已经沿折痕收好了，也放进包里了。',
 '认真帮我写一个Python函数，把ASCII字符串按连续相同字符分组，返回(字符,连续次数)组成的列表，区分大小写。同一个字符隔开后要重新计数。只给一个实现、一个示例，并说明空字符串返回什么。',
]
TURNS=[dict(id=f'C{i+1}',userText=text,assistantReply=None) for i,text in enumerate(TEXTS)]


class Chain(ContinuousDesktopTests):
    def runTest(self):
        pass

    def setUp(self):
        super().setUp()
        self.turns=copy.deepcopy(TURNS)
        self.chain_id='synthetic-service-continuous-20261109'
        self.variant='M0'
        self.app.clock.context.side_effect=lambda *_:f'2026-11-09T15:{self.completed:02d}:00+08:00（冻结合成时间）'
        self.transmitted=[]

    def make_raw(self,turn_id):
        # Opaque, non-natural transport data; never an ideal response to the scenes.
        text=f'OFFLINE_TRANSPORT_ONLY {self.variant} {turn_id}\n\n```text\n  literal\n\ttab\n\nlast\n```'
        return json.dumps(dict(version=1,reply=text,memory=dict(intent='none',source_id='',quote='',text='',target_id='',question='')))

    async def fake_post(self,url,**kwargs):
        captured=copy.deepcopy(kwargs['json'])
        actual=copy.deepcopy(captured)
        actual['model']=PROFILES[self.variant]['model']
        self.transmitted.append(dict(profile=self.variant,endpoint=PROFILES[self.variant]['endpoint'],
            assembled=captured,request=actual,requestSHA256=ab.digest(actual)))
        response=await super().fake_post(url,**kwargs)
        return response

    def assert_success(self,record,turn,index):
        before,after=record['historyBefore'],record['historyAfter']
        wire=record['wire'];q=wire['request']
        self.assertTrue(record['hostResult']['ok'])
        self.assertEqual(len(before),index*2)
        self.assertEqual(len(after),(index+1)*2)
        self.assertEqual(after[:-2],before)
        self.assertEqual(after[-2]['content'],turn['userText'])
        raw=validate_response(dict(content=wire['rawFakeContent']))['reply']
        self.assertEqual(after[-1]['content'],raw)
        self.assertEqual([m['role'] for m in q['messages']],['system']+['user','assistant']*index+['user'])
        for stored,incoming in zip(before,q['messages'][1:-1]):
            value=ab.decode(incoming['content'])['reply'] if incoming['role']=='assistant' else incoming['content']
            self.assertEqual(stored['content'],value)
            self.assertEqual(stored['role'],incoming['role'])
            if stored['role']=='assistant':
                self.assertIn('OFFLINE_TRANSPORT_ONLY '+self.variant,value)
                self.assertNotIn('OFFLINE_TRANSPORT_ONLY '+('M1' if self.variant=='M0' else 'M0'),value)
        self.assertEqual(ab.decode(q['messages'][-1]['content'])['current_request'],turn['userText'])
        self.assertEqual(wire['transport'],dict(retry_limit=0,naturalMemoryPolicyPresent=True))
        self.assertTrue({'generate','chat_with_history','_post'}<={v['function'] for v in wire['frames']})
        self.assertEqual({k:v for k,v in q.items() if k!='messages'},dict(model='deepseek-flash',temperature=1.05,
            max_tokens=1200,stream=False,thinking={'type':'disabled'},response_format={'type':'json_object'}))
        for block in (*self.original_rules.values(),self.original_examples):
            self.assertEqual(q['messages'][0]['content'].count(block),1)


async def run_case(arm,failure=None):
    print('offline-case '+arm+' '+str(failure),flush=True)
    case=Chain()
    try:
        case.setUp()
        case.variant=arm
        case.failure=failure
        await case.run_prefix()
        case.assertEqual(memory.facts(SCOPE,case.state['persona']['id']),[])
        return dict(arm=arm,records=copy.deepcopy(case.records),transmitted=copy.deepcopy(case.transmitted),
            stop=copy.deepcopy(case.stop),completed=case.completed,state=copy.deepcopy(case.state))
    finally:
        case.doCleanups()


async def prepare_and_verify(stage):
    # Stage is the existing private-data/network guarded root. This callback never
    # enables its network ticket and never invokes an old real-run command.
    Chain.setUpClass()
    try:
        capture=OUT/'verification-v2'
        capture.mkdir(exist_ok=False)
        async def batch(fail_arm=None):
            results=[]
            for arm in ('M0','M1'):
                result=await run_case(arm,'timeout' if arm==fail_arm else None)
                results.append(result)
                assert sum(len(r['transmitted']) for r in results)<=8
                if result['stop']:break
            return results
        good=await batch()
        for result in good:
            assert result['completed']==4 and len(result['transmitted'])==4
        a,b=[r['transmitted'][0]['request'] for r in good]
        assert dict(b,model=a['model'])==a
        original=ab.read_json(ROOT/'.runtime-cache/companion-model-feasibility/20261108/source-materials.catalog.json')
        prior=next(r['sourcePayload'] for r in original['rows'] if r['materialId']=='daily-calendar/desktop')
        state=good[0]['state']
        assert state==ab.read_json(OUT/'initial-state.synthetic.json')
        assert state['persona']['text'] in prior['messages'][0]['content']
        assert state['continuousExamples'] in prior['messages'][0]['content']
        assert all(block in prior['messages'][0]['content'] for block in state['productionExpressionRules'].values())
        failed=[]
        for arm in ('M0','M1'):
            for reason in ('timeout','length','invalid-json','memory-proposal'):
                result=await run_case(arm,reason)
                assert result['completed']==1 and len(result['transmitted'])==2 and result['stop']
                failed.append(result)
        global_stops=[]
        for arm,count in (('M0',2),('M1',6)):
            partial=await batch(arm)
            assert sum(len(r['transmitted']) for r in partial)==count
            assert partial[-1]['stop']
            global_stops.append(partial)
        # No approval, no credential callback, no network branch: opening this preparation
        # as a sender is always rejected, even if a copied old permit is presented.
        from companion_service_continuous_gate import deny_live
        for permit in (None,{'approved':True,'source':'old exhausted grant'}):
            try:deny_live(permit)
            except ab.Denied:pass
            else:raise AssertionError('preparation accepted a live grant')
        ab.write_new(capture/'first-requests.synthetic.json',[r['transmitted'][0] for r in good])
        ab.write_new(capture/'user-turns.pending.json',TURNS)
        ab.write_new(stage/'opaque-fake-lifecycle.json',dict(success=good,failures=failed,wholeBatchStops=global_stops))
        ab.write_new(capture/'offline-evidence.json',dict(exitCode=0,successfulChains=2,successfulFakeCalls=8,
            failureCases=len(failed),failureFakeCalls=16,historyCounts=[0,2,4,6],
            wholeBatchStopCases=2,wholeBatchStopFakeCalls=8,
            firstOnlyBodyDifference='model',samePersonaAExamples=True,flushReloadVerified=True,
            separateArmHistory=True,fullReplyPreserved=True,unapprovedDenied=True,
            realCalls=0,actualCredentialsRead=False,lifecycleEvidence=str((stage/'opaque-fake-lifecycle.json').relative_to(ROOT))))
        return dict(state='completed',offlineOnly=True,realCalls=0,capture=str(capture))
    finally:
        Chain.tearDownClass()
