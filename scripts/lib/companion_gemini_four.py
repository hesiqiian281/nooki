"""One fresh four-turn native experiment; no production imports before isolation."""
from contextvars import ContextVar
import copy
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
import time
import uuid

import companion_ab_experiment as ab
import companion_gemini_native as native
import companion_gemini_native_c1 as single
import companion_gemini_display_compare as display
from companion_gemini_native_history import NativeHistory
from companion_continuous_experiment import source_hashes

LIMITS=dict(maxRequests=4,maxOutputTokens=1200,maxPayloadBytes=131072,retries=0)
ENV='WHALE_NATIVE_FOUR_KEY'
CODE=(*single.CODE,'scripts/lib/companion_gemini_native_history.py',
      'scripts/lib/companion_gemini_display_compare.py','scripts/lib/companion_gemini_four.py',
      'scripts/gemini-native-four.py','engine/test_companion_gemini_four.py',
      'engine/test_companion_service_continuous.py')


def plan_folder(root,plan_id):
    ab.require(isinstance(plan_id,str) and re.fullmatch(r'native-four-[0-9a-f]{32}',plan_id),
               'native_four_plan_id_invalid')
    root=Path(root)
    return ab.contained(root,root/'.runtime-cache/companion-ab-experiment'/plan_id)


def pins(root):
    paths=[*dict.fromkeys(CODE),*(native.MATERIAL+'/'+n for n in native.SOURCE_FILES),
           single.DRAFT+'/first-native.request.draft.json']
    return {p:hashlib.sha256((Path(root)/p).read_bytes()).hexdigest() for p in paths}


def prepare(root,storage=None,now=None):
    root=Path(root);now=int(time.time() if now is None else now)
    storage=ab.contained(root,storage or root/'.runtime-cache/companion-ab-experiment')
    folder=storage/('native-four-'+uuid.uuid4().hex)
    turns=ab.read_json(root/native.MATERIAL/native.SOURCE_FILES[1])
    ab.require(len(turns)==4 and all(t['assistantReply'] is None for t in turns),'native_four_turns_invalid')
    plan=dict(id=folder.name,directory=folder.relative_to(root).as_posix(),channel='desktop',
        created_at=now,expires_at=now+86400,limits=LIMITS,model=native.MODEL,endpoint=native.ENDPOINT,
        sourceHashes=pins(root),productionHashes=source_hashes(root),turnsSHA256=ab.digest(turns),
        displayPolicy=display.POLICY,thinking='service_default_unverified_not_disabled',temperature=1.05)
    plan['planSHA256']=ab.digest(plan)
    approval=dict(approved=False,planSHA256=plan['planSHA256'],channel='desktop',model=native.MODEL,
        endpoint=native.ENDPOINT,currency='CNY',authorized_at=None,expires_at=None,maxCostMicrounits=8000000,
        acceptUnverifiedNativeParameters=False,acceptDisplayPolicy=None,billingUncertaintyAccepted=False,
        credential=dict(environmentVariable=ENV,scope='this_plan_only',label='Code0 file'),costReviewSHA256=None)
    review=dict(reviewed=False,planSHA256=plan['planSHA256'],model=native.MODEL,endpoint=native.ENDPOINT,
        currency='CNY',expires_at=None,maxInputTokens=1048576,inputRateMicrounitsPerMillion=1875000,
        outputRateMicrounitsPerMillion=9375000,fixedFeeMicrounitsPerRequest=0,inputBoundVerified=False,
        outputCapCoversAllBillableOutput=False,boundStatus='unverified',
        evidence='Conditional prior user rates; native billing bounds unverified')
    folder.mkdir(parents=True,exist_ok=False)
    for n,v in {'plan.json':plan,'approval.json':approval,'cost-review.json':review,
                'user-turns.pending.json':turns}.items():ab.write_new(folder/n,v)
    return folder


def context(root,folder,now):
    root=Path(root);folder=ab.contained(root,folder);p=ab.read_json(folder/'plan.json')
    ab.require(re.fullmatch(r'native-four-[0-9a-f]{32}',folder.name) and p['id']==folder.name
        and p['directory']==folder.relative_to(root).as_posix()
        and p['planSHA256']==ab.digest({k:v for k,v in p.items() if k!='planSHA256'}),'native_four_plan_changed')
    ab.require(p['channel']=='desktop' and p['model']==native.MODEL and p['endpoint']==native.ENDPOINT
        and p['limits']==LIMITS and p['sourceHashes']==pins(root) and p['productionHashes']==source_hashes(root)
        and p['displayPolicy']==display.POLICY and p['temperature']==1.05
        and p['thinking']=='service_default_unverified_not_disabled','native_four_scope_changed')
    ab.require(p['created_at']<=now<p['expires_at']==p['created_at']+86400,'native_four_plan_expired')
    turns=ab.read_json(folder/'user-turns.pending.json')
    ab.require(ab.digest(turns)==p['turnsSHA256'] and turns==ab.read_json(root/native.MATERIAL/native.SOURCE_FILES[1]),
               'native_four_inputs_changed')
    a,r=(ab.read_json(folder/n) for n in ('approval.json','cost-review.json'))
    ab.require(a.get('approved') is True,'fresh_native_four_authorization_required')
    authorized=ab.integer(a.get('authorized_at'),'native_four_grant_time')
    ab.require(authorized<=now<a.get('expires_at',0)<=authorized+3600,'native_four_grant_window')
    ab.require(a.get('acceptUnverifiedNativeParameters') is True and a.get('acceptDisplayPolicy')==display.POLICY,
               'native_four_parameters_and_display_acceptance_required')
    ab.require(a.get('credential',{}).get('environmentVariable')==ENV,'native_four_credential_scope')
    policy=native.budget_policy(p,a,r,now,max_requests=4,
                               user_monitored_billing=a.get('billingUncertaintyAccepted') is True)
    ab.require(not (folder/'CANCEL').exists(),'native_four_cancelled')
    return p,a,r,policy


class Session:
    def __init__(self,root,folder,transport=None,reader=None,clock=None):
        self.root,self.folder=Path(root),Path(folder)
        self.clock=time.time if clock is None else clock
        self.bound=context(root,folder,self.clock())
        self.transport=ab.post_bytes_once if transport is None else transport
        self.reader=single.read_key if reader is None else reader
        self.ticket=ContextVar('native_four_single_post',default=False)
        self.calls=self.reads=0;self.key=None;self.raws={};self.results={};self.commits=set();self.host=[]

    def network_allowed(self,event,args):
        if not self.ticket.get():return False
        if event=='socket.getaddrinfo':return args[:2]==('code0.ai',443)
        if event=='socket.connect':return args[1][1]==443 and ipaddress.ip_address(args[1][0]).is_global
        return False

    def fresh(self):
        ab.require(context(self.root,self.folder,self.clock())==self.bound,'native_four_binding_changed')

    def send(self,index,body):
        self.fresh()
        ab.require(index==self.calls<4,'native_four_order_or_count')
        ab.require((self.calls+1)*self.bound[3]['ticket']<=self.bound[3]['ceiling'],'native_four_budget_exhausted')
        state=ab.read_json(self.root/native.MATERIAL/native.SOURCE_FILES[0])
        for block in (*state['productionExpressionRules'].values(),state['continuousExamples']):
            ab.require(body['systemInstruction']['parts'][0]['text'].count(block)==1,'native_four_A_or_examples_changed')
        turns=ab.read_json(self.folder/'user-turns.pending.json')
        ab.require(ab.decode(body['contents'][-1]['parts'][0]['text'])['current_request']==turns[index]['userText'],
                   'native_four_current_user_changed')
        if index==0:
            ab.require(body==ab.read_json(self.root/single.DRAFT/'first-native.request.draft.json'),
                       'native_four_first_request_changed')
        ab.require(len(json.dumps(body,ensure_ascii=False).encode())<=LIMITS['maxPayloadBytes'],
                   'native_four_payload_too_large')
        name=f'C{index+1}'
        ab.write_new(self.folder/f'request-{name}.json',body)
        ab.append_event(self.folder/'journal.jsonl',dict(kind='reserved',sample=name,
            payloadSHA256=ab.digest(body),costMicrounits=self.bound[3]['ticket'],outputTokens=1200))
        self.calls+=1
        self.fresh()
        token=self.ticket.set(True)
        try:raw=self.transport(native.ENDPOINT,body,self.key)
        except BaseException as error:
            ab.write_new(self.folder/f'failure-{name}.json',ab.failure_record(error,'transport',secret=self.key))
            raise
        finally:self.ticket.reset(token)
        ab.require(isinstance(raw,bytes) and len(raw)<=1000000,'native_four_raw_invalid')
        ab.require(self.key.encode() not in raw,'native_four_key_echo_denied')
        # Scan decoded outer strings too, without rewriting a malformed response.
        try:outer=ab.decode(raw)
        except ab.Denied:outer=None
        if outer is not None:ab.require(self.key not in json.dumps(outer,ensure_ascii=False),'native_four_key_echo_denied')
        with (self.folder/f'response-{name}.http.bin').open('xb') as stream:
            stream.write(raw);stream.flush();os.fsync(stream.fileno())
        self.raws[index]=raw
        metadata={}
        try:result=native.from_native(raw,self.bound[3]['inputBound'],native_metadata=metadata)
        except BaseException as error:
            ab.write_new(self.folder/f'failure-{name}.json',ab.failure_record(error,'native_protocol',secret=self.key))
            raise
        ab.require(self.key not in result['content'],'native_four_key_echo_denied')
        ab.write_new(self.folder/f'result-{name}.json',result)
        ab.write_new(self.folder/f'native-metadata-{name}.json',metadata)
        self.results[index]=result
        return raw,result

    def export_review(self):
        turns=ab.read_json(self.folder/'user-turns.pending.json');items=[]
        for i,turn in enumerate(turns):
            raw_reply=None;raw_visible=None;visible=None;comparison=None
            if i in self.raws:
                try:
                    outer=ab.decode(self.raws[i]);parts=outer['candidates'][0]['content']['parts']
                    raw_visible=''.join(p['text'] for p in parts if isinstance(p,dict) and isinstance(p.get('text'),str) and p.get('thought') is not True)
                except (ab.Denied,KeyError,IndexError,TypeError):pass
            if i in self.results:raw_reply=ab.decode(self.results[i]['content'])['reply']
            if i<len(self.host) and self.host[i].get('hostResult',{}).get('ok') is True:
                after=self.host[i].get('historyAfter') or []
                if after and isinstance(after[-1],dict):visible=after[-1].get('content')
            if i in self.commits:comparison=display.compare(raw_reply,visible)
            items.append(dict(turn=turn['id'],user=turn['userText'],rawVisibleContent=raw_visible,rawReply=raw_reply,visibleReply=visible,
                comparison=comparison,status='completed' if i in self.commits else
                'received_not_committed' if i in self.raws else 'missing',assessment=None))
        (self.folder/'review').mkdir(exist_ok=True)
        ab.write_new(self.folder/'review/items.json',items)

    async def run(self,stage):
        with ab.exclusive(self.folder):
            ab.require(not any((self.folder/n).exists() for n in ('started.json','journal.jsonl','receipt.json')),
                       'native_four_already_started_no_resume')
            ab.write_new(self.folder/'started.json',dict(binding=self.bound[3]['binding']))
            try:
                self.fresh();self.reads+=1;self.key=self.reader()
                ab.require(isinstance(self.key,str) and 8<=len(self.key)<=1000 and self.key.isascii()
                           and not any(c.isspace() for c in self.key),'native_four_key_invalid')
                from test_companion_service_continuous import Chain,TURNS
                import httpx
                owner=self
                class Host(Chain):
                    def make_raw(self,_turn):return None

                    async def fake_post(case,url,**kwargs):
                        ab.require(url=='https://fixture.invalid/chat/completions','native_four_fixture_route')
                        frames=[];frame=sys._getframe();options=None
                        while frame:
                            if frame.f_code.co_name in ('_send_chat','generate','chat_with_history','_post'):
                                frames.append(frame.f_code.co_name)
                            if frame.f_code.co_name=='_post' and Path(frame.f_code.co_filename).name=='llm.py':
                                kw=frame.f_locals['kw'];options=dict(retry_limit=kw.get('retry_limit'),naturalMemoryPolicyPresent=kw.get('natural_memory_policy') is not None)
                            frame=frame.f_back
                        ab.require({'generate','chat_with_history','_post'}<=set(frames)
                            and options==dict(retry_limit=0,naturalMemoryPolicyPresent=True),'native_four_actual_route')
                        wire=dict(request=copy.deepcopy(kwargs['json']),rawFakeContent=None,frames=frames,transport=options)
                        case.wires.append(wire)
                        body=case.provider.request(kwargs['json'])
                        raw,result=owner.send(case.completed,body)
                        case.pending=(body,raw,result);wire['rawFakeContent']=result['content']
                        return httpx.Response(200,json=dict(choices=[dict(finish_reason='stop',
                            message=dict(role='assistant',content=result['content']))],usage=dict(
                            prompt_tokens=result['prompt_tokens'],completion_tokens=result['completion_tokens'])),
                            request=httpx.Request('POST',url))

                    def assert_success(case,record,turn,index):
                        owner.fresh()
                        body,raw,result=case.pending;after=record['historyAfter'];before=record['historyBefore']
                        ab.require(record['hostResult'].get('ok') is True and len(after)==2*(index+1)
                            and after[:-2]==before and after[-2]['content']==turn['userText'],'native_four_visible_history_changed')
                        compared=display.compare(ab.decode(result['content'])['reply'],after[-1]['content'])
                        case.provider.append(body,raw,after)
                        case.provider=NativeHistory(case.provider.folder,owner.folder.name,display_policy=display.POLICY)
                        ab.append_event(owner.folder/'journal.jsonl',dict(kind='committed',sample=f'C{index+1}',
                            visibleHistorySHA256=ab.digest(after),comparison=compared))
                        owner.commits.add(index)
                Host.setUpClass()
                case=Host()
                try:
                    case.setUp();case.variant='M1'
                    ab.require(case.turns==TURNS==ab.read_json(owner.folder/'user-turns.pending.json'),'native_four_turns_changed')
                    case.provider=NativeHistory(owner.folder/'native-history',owner.folder.name,display_policy=display.POLICY)
                    await case.run_prefix()
                    ab.require(case.completed==self.calls==len(self.commits)==4 and case.stop is None,'native_four_chain_stopped')
                finally:
                    self.host=copy.deepcopy(getattr(case,'records',[]))
                    case.doCleanups();Host.tearDownClass()
                ab.write_new(self.folder/'completed.json',dict(attempts=4,completed=4))
                return dict(state='completed_stop_for_review',attempts=4,completed=4)
            except BaseException as error:
                failure=ab.failure_record(error,'runtime',secret=self.key)
                ab.write_new(self.folder/'failure-session.json',failure)
                code=failure['code']
                ab.append_event(self.folder/'journal.jsonl',dict(kind='stopped_batch',attempts=self.calls,
                    completed=len(self.commits),code=code))
                return dict(state='stopped_no_retry',attempts=self.calls,completed=len(self.commits),code=code)
            finally:
                self.key=None
                ab.write_new(self.folder/'host.offline-or-live.json',self.host)
                self.export_review()
                ab.write_new(self.folder/'receipt.json',dict(attempts=self.calls,responsesReceived=len(self.raws),
                    completed=len(self.commits),credentialReads=self.reads,retries=0))
