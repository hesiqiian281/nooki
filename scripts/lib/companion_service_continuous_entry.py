"""Eight bounded dynamic draws through the existing isolated desktop fixture."""
import copy
from contextvars import ContextVar
import hashlib
import ipaddress
import json
from pathlib import Path
import time
import sys
import uuid

import companion_ab_experiment as ab
from companion_ab_desktop_rules import validate_response
from companion_desktop_models import PROFILES
from companion_continuous_experiment import source_hashes

MATERIAL='.runtime-cache/companion-service-continuous/20261109'
INPUTS=('initial-state.synthetic.json','verification-v2/user-turns.pending.json',
        'verification-v2/first-requests.synthetic.json','group-mapping.separate.json')
LIMITS=dict(maxRequests=8,maxOutputTokens=1200,maxPayloadBytes=131072,retries=0)
CODE=('scripts/lib/companion_service_continuous_entry.py','scripts/service-continuous-experiment.py',
      'engine/test_companion_service_continuous.py',
      '.runtime-cache/companion-desktop-models/20261108/monitored-execution/execute-once.py',
      '.runtime-cache/companion-ab-experiment/ab-d02e698675bc40f082b550ebea33562a/execute-authorized-once.py')


def pins(root):
    return {p:hashlib.sha256((Path(root)/p).read_bytes()).hexdigest()
            for p in [*(MATERIAL+'/'+n for n in INPUTS),*CODE]}


def prepare(root,storage=None):
    root=Path(root);storage=ab.contained(root,storage or root/'.runtime-cache/companion-ab-experiment')
    plan=dict(id='service-chain-'+uuid.uuid4().hex,channel='desktop',created_at=int(time.time()),
        limits=LIMITS,profiles=PROFILES,inputAndEntryHashes=pins(root),sourceHashes=source_hashes(root))
    plan['expires_at']=plan['created_at']+86400
    folder=storage/plan['id'];plan['directory']=folder.relative_to(root).as_posix()
    plan['planSHA256']=ab.digest(plan)
    folder.mkdir(parents=True,exist_ok=False)
    ab.write_new(folder/'plan.json',plan)
    ab.write_new(folder/'approval.json',dict(approved=False,planSHA256=plan['planSHA256'],
        acceptUnverifiedRelayBilling=False,arms={}))
    ab.write_new(folder/'cost-review.json',dict(M0=dict(reviewed=False),M1=dict(reviewed=False)))
    return folder,plan


def context(root,folder,now=None):
    now=time.time() if now is None else now
    root,folder=Path(root),ab.contained(root,folder)
    plan=ab.read_json(folder/'plan.json')
    ab.require(plan['id']==folder.name and plan['directory']==folder.relative_to(root).as_posix()
        and plan['planSHA256']==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'}),'service_plan_changed')
    ab.require(plan['limits']==LIMITS and plan['profiles']==PROFILES and plan['channel']=='desktop'
        and plan['inputAndEntryHashes']==pins(root) and plan['sourceHashes']==source_hashes(root),
        'service_frozen_material_changed')
    ab.require(plan['created_at']<=now<plan['expires_at']==plan['created_at']+86400,'service_plan_expired')
    grant,reviews=ab.read_json(folder/'approval.json'),ab.read_json(folder/'cost-review.json')
    ab.require(grant.get('approved') is True and grant.get('planSHA256')==plan['planSHA256'],
               'fresh_service_scope_required')
    ab.require(set(grant.get('arms',{}))==set(PROFILES) and set(reviews)==set(PROFILES),'service_arms_invalid')
    policies={}
    for arm,profile in PROFILES.items():
        approval=grant['arms'][arm]
        ab.require(approval.get('model')==profile['model'] and approval.get('endpoint')==profile['endpoint']
            and approval.get('credential',{}).get('environmentVariable')==profile['environmentVariable']
            and approval.get('maxCostMicrounits')==17000000 and approval.get('currency')=='CNY',
            'service_scope_changed')
        monitored=arm=='M1' and grant.get('acceptUnverifiedRelayBilling') is True
        policies[arm]=ab.validate_approval(plan,approval,reviews[arm],now,max_requests=8,max_output=1200,
                                          user_monitored_billing=monitored)
        ab.require(approval['expires_at']<=now+3600,'service_window_exceeds_hour')
    ab.require(policies['M0']['ticket']==policies['M1']['ticket']
        and policies['M0']['ceiling']==policies['M1']['ceiling'],'service_shared_budget_mismatch')
    return plan,grant,reviews,policies


class Session:
    def __init__(self,root,folder,transport,reader):
        self.root,self.folder=Path(root),Path(folder)
        self.bound=context(root,folder)
        self.plan,self.grant,self.reviews,self.policies=self.bound
        self.transport,self.reader=transport,reader
        self.calls=0;self.keys={};self.responses={};self.commits=set();self.current=None
        self.ticket=ContextVar('service_single_post_ticket',default=False)

    def network_allowed(self,event,args):
        if not self.ticket.get():return False
        if event=='socket.getaddrinfo':
            return args[0] in ('api.deepseek.com','code0.ai') and args[1]==443
        if event=='socket.connect':
            return args[1][1]==443 and ipaddress.ip_address(args[1][0]).is_global
        return False

    def fresh(self):
        ab.require(context(self.root,self.folder)==self.bound and not (self.folder/'CANCEL').exists(),
                   'service_cancelled_or_changed')

    def send(self,arm,index,payload,before):
        self.fresh()
        ab.require(self.calls==list(PROFILES).index(arm)*4+index and self.calls<8,'service_order_or_count')
        inputs=ab.read_json(self.root/MATERIAL/'verification-v2/user-turns.pending.json')
        state=ab.read_json(self.root/MATERIAL/'initial-state.synthetic.json')
        for block in (*state['productionExpressionRules'].values(),state['continuousExamples']):
            ab.require(payload['messages'][0]['content'].count(block)==1,'service_A_or_examples_changed')
        ab.require(len(before)==index*2 and len(payload['messages'])==index*2+2,'service_history_count')
        for stored,incoming in zip(before,payload['messages'][1:-1]):
            body=ab.decode(incoming['content'])['reply'] if incoming['role']=='assistant' else incoming['content']
            ab.require(incoming['role']==stored['role'] and body==stored['content'],'service_history_changed')
        ab.require(ab.decode(payload['messages'][-1]['content'])['current_request']==inputs[index]['userText'],
                   'service_current_user_changed')
        expected=dict(model='deepseek-flash',temperature=1.05,max_tokens=1200,stream=False,
            thinking={'type':'disabled'},response_format={'type':'json_object'})
        ab.require({k:v for k,v in payload.items() if k!='messages'}==expected,'service_parameters_changed')
        payload=copy.deepcopy(payload);payload['model']=PROFILES[arm]['model']
        if index==0:
            first=ab.read_json(self.root/MATERIAL/'verification-v2/first-requests.synthetic.json')
            ab.require(payload==next(r['request'] for r in first if r['profile']==arm),'service_first_request_changed')
        ab.require(len(json.dumps(payload,ensure_ascii=False).encode('utf-8'))<=131072,'service_payload_too_large')
        ab.require((self.calls+1)*self.policies[arm]['ticket']<=17000000,'service_budget_exhausted')
        name=f'{arm}-C{index+1}'
        ab.write_new(self.folder/('request-'+name+'.json'),payload)
        ab.append_event(self.folder/'journal.jsonl',dict(kind='reserved',sample=name,
            payloadSHA256=ab.digest(payload),costMicrounits=self.policies[arm]['ticket'],outputTokens=1200))
        self.calls+=1
        result=None
        try:
            self.current=arm
            token=self.ticket.set(True)
            try:result=self.transport(PROFILES[arm]['endpoint'],payload,self.keys[arm])
            finally:self.ticket.reset(token);self.current=None
            ab.validate_result(result,self.policies[arm]['inputBound'],max_output=1200)
            ab.require(not any(k in result['content'] for k in self.keys.values()),'service_key_echo')
            ab.write_new(self.folder/('response-'+name+'.json'),result)
            ab.require(result['finish_reason']=='stop','service_truncated_stop')
            envelope=validate_response(result)
            ab.require(envelope['memory']==dict(intent='none',source_id='',quote='',text='',target_id='',question=''),
                       'service_memory_proposal_stop')
            self.responses[name]=result
            return result
        except BaseException:
            ab.append_event(self.folder/'journal.jsonl',dict(kind='stopped_unknown',sample=name))
            raise ab.Denied('service_draw_failed_stop_no_retry') from None

    async def run(self,stage):
        # The existing guard has cleared inherited credentials and isolated app paths.
        from test_companion_service_continuous import Chain,TURNS
        from core import memory
        from test_desktop_relation import SCOPE
        import httpx
        ab.require(not any((self.folder/n).exists() for n in ('started.json','journal.jsonl','completed.json')),
                   'service_already_started_no_resume')
        ab.write_new(self.folder/'started.json',dict(binding=ab.digest(self.bound)))
        records={}
        try:
            for arm,profile in PROFILES.items():
                self.fresh()
                key=self.reader(profile['environmentVariable'])
                ab.require(isinstance(key,str) and 8<=len(key)<=1000 and key.strip()==key
                    and key not in self.keys.values(),'service_credential_invalid')
                self.keys[arm]=key
            owner=self
            class Host(Chain):
                def make_raw(self,_turn):return None
                async def fake_post(case,url,**kwargs):
                    ab.require(url=='https://fixture.invalid/chat/completions','service_fixture_route_changed')
                    frames=[];frame=sys._getframe();options=None
                    while frame:
                        if frame.f_code.co_name in ('_send_chat','generate','chat_with_history','_post'):
                            frames.append(frame.f_code.co_name)
                        if frame.f_code.co_name=='_post' and Path(frame.f_code.co_filename).name=='llm.py':
                            kw=frame.f_locals['kw'];options=dict(retry_limit=kw.get('retry_limit'),naturalMemoryPolicyPresent=kw.get('natural_memory_policy') is not None)
                        frame=frame.f_back
                    ab.require({'generate','chat_with_history','_post'}<=set(frames)
                        and options==dict(retry_limit=0,naturalMemoryPolicyPresent=True),'service_actual_route_changed')
                    wire=dict(request=copy.deepcopy(kwargs['json']),rawFakeContent=None,frames=frames,transport=options)
                    case.wires.append(wire)
                    index=case.completed
                    before=case.records[-1]['historyAfter'] if case.records else []
                    output=owner.send(case.variant,index,kwargs['json'],before)
                    wire['rawFakeContent']=output['content']
                    return httpx.Response(200,json={'choices':[dict(finish_reason=output['finish_reason'],
                        message=dict(role='assistant',content=output['content']))],
                        'usage':dict(prompt_tokens=output['prompt_tokens'],completion_tokens=output['completion_tokens'])},
                        request=httpx.Request('POST',url))
                def assert_success(case,record,turn,index):
                    after,before=record['historyAfter'],record['historyBefore']
                    name=f'{case.variant}-C{index+1}'
                    ab.require(record['hostResult'].get('ok') is True and len(after)==2*(index+1)
                        and after[:-2]==before and after[-2]['content']==turn['userText']
                        and after[-1]['content']==validate_response(owner.responses[name])['reply'],
                        'service_commit_body_changed_stop')
                    ab.append_event(owner.folder/'journal.jsonl',dict(kind='committed',sample=name,
                        historySHA256=ab.digest(after)))
                    owner.commits.add(name)
            Host.setUpClass()
            try:
                for arm in PROFILES:
                    case=Host()
                    try:
                        case.setUp();case.variant=arm
                        ab.require(case.turns==TURNS,'service_turns_changed')
                        await case.run_prefix()
                        records[arm]=copy.deepcopy(case.records)
                        ab.require(case.completed==4 and case.stop is None,'service_chain_stopped')
                        ab.require(memory.facts(SCOPE,case.state['persona']['id'])==[],'service_memory_changed')
                    finally:
                        if hasattr(case,'records'):
                            ab.write_new(self.folder/('host-'+arm+'.json'),case.records)
                        case.doCleanups()
            finally:Host.tearDownClass()
            ab.require(self.calls==len(self.responses)==len(self.commits)==8,'service_incomplete')
            ab.write_new(self.folder/'completed.json',dict(attempts=8,completed=8))
            return dict(state='completed',attempts=8,completed=8)
        except BaseException:
            ab.append_event(self.folder/'journal.jsonl',dict(kind='stopped_batch',attempts=self.calls,
                completed=len(self.commits)))
            return dict(state='stopped_no_retry',attempts=self.calls,completed=len(self.commits))
        finally:
            labels=ab.read_json(self.root/MATERIAL/'group-mapping.separate.json')['labels']
            from companion_service_continuous_gate import review_slots
            items=review_slots({(a,i):self.responses[f'{a}-C{i+1}']['content']
                for a in PROFILES for i in range(4) if f'{a}-C{i+1}' in self.responses},labels)
            ab.write_new(self.folder/'review.actual-or-missing.json',items)
