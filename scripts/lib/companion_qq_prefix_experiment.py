"""One QQ-synthetic presence reply only; reuse shared approval, ledger, loader and transport."""
import copy
import json
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_continuation as observation
import companion_continuous_experiment as continuous
import companion_unanswered_review as review

MODEL, ENDPOINT = continuous.MODEL, continuous.ENDPOINT
ENV_NAME = 'COMPANION_QQ_PREFIX_BATCH_KEY'
LIMITS = dict(maxRequests=1,maxOutputTokens=1200,maxTotalOutputTokens=1200,maxPayloadBytes=131072,retries=0)
PREFIX_SHA = 'dae9e67838636f96a1bb120b3d4cc5e9e8e63be62e9182e602834570147690ba'
PARSER_SHA = '046daaceaf61d2c5dca0e94dbf0f7a7054c2473045a543a817862ec0dd62d014'


def inputs(root):
    bound=review.load(root)
    prefix=bound['sequence'][1]
    request=copy.deepcopy(prefix['captures'][0]['request'])
    ab.require(ab.digest(request)==PREFIX_SHA and request['messages'][-1]==dict(role='user',content='在吗'), 'qq_prefix_frozen_request_changed')
    ab.require(len(request['messages'])==3 and request['messages'][1]['content']==bound['failedRow']['content']
        and all(m['role']!='assistant' for m in request['messages']), 'qq_prefix_must_not_contain_fake_reply')
    state=continuous.inputs(root)[1]
    return request,copy.deepcopy(bound['failedRow']),state,bound['sourceHashes']


def source_hashes(root):
    values=continuous.source_hashes(root)
    for name in ('scripts/lib/companion_qq_prefix_experiment.py','scripts/lib/companion_qq_prefix_host.py',
                 'scripts/lib/companion_unanswered_review.py','engine/test_companion_qq_prefix_entry.py','engine/test_companion_old_topic_audit.py'):
        values[name]=continuous.sha(Path(root)/name)
    return values


def prepare(root,*,storage=None,now=None):
    root=Path(root);request,row,_state,materials=inputs(root)
    ab.require(continuous.sha(root/continuous.shared.LOADER)==PARSER_SHA,'qq_prefix_parser_changed')
    stamp=int(time.time() if now is None else now)
    storage=ab.contained(root,storage or root/'.runtime-cache/companion-ab-experiment')
    folder=ab.contained(storage,storage/('qq-prefix-'+uuid.uuid4().hex))
    plan=dict(schema='companion-qq-presence-prefix-v1',id=folder.name,directory=folder.relative_to(root).as_posix(),
        channel='qq_private',created_at=stamp,expires_at=stamp+86400,jobIds=['PRESENCE'],limits=copy.deepcopy(LIMITS),
        model=MODEL,endpoint=ENDPOINT,policy='A-production-only',thinking='omitted_frozen_provider_default',
        requestSHA256=PREFIX_SHA,failedRowSHA256=ab.digest(row),materialSHA256=materials,sourceSHA256=source_hashes(root),
        credentialLoaderSHA256=PARSER_SHA,stopAfterPrefix=True,humanReviewRequired=True)
    plan['planSHA256']=ab.digest(plan)
    proposal=dict(approved=False,currency='CNY',maxCostMicrounits=3000000,maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000,outputRateMicrounitsPerMillion=8000000,
        reservationMicrounitsPerRequest=2106752,checkedDate='2026-11-08',source='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
        credentialScope='Existing credential proposed only for this one synthetic presence request; not authorized.')
    folder.mkdir(parents=True,exist_ok=False)
    for name,value in {'plan.json':plan,'approval.json':dict(approved=False,planSHA256=plan['planSHA256']),
        'cost-review.json':dict(reviewed=False,planSHA256=plan['planSHA256']),'cost-proposal.json':proposal,
        'request.frozen.json':request,'failed-row.synthetic.json':row}.items():ab.write_new(folder/name,value)
    return folder,plan


def context(root,folder,now=None):
    root=Path(root);folder=ab.contained(root,folder);now=time.time() if now is None else now
    plan=ab.read_json(folder/'plan.json')
    ab.require(plan.get('schema')=='companion-qq-presence-prefix-v1' and re.fullmatch(r'qq-prefix-[0-9a-f]{32}',plan.get('id',''))
        and folder.name==plan['id'] and plan.get('directory')==folder.relative_to(root).as_posix(),'qq_prefix_identity_invalid')
    ab.require(plan.get('planSHA256')==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'}),'qq_prefix_plan_hash_invalid')
    created=ab.integer(plan.get('created_at'),'qq_prefix_time_invalid')
    ab.require(plan.get('expires_at')==created+86400 and created<=now<plan['expires_at'],'qq_prefix_expired')
    ab.require(plan.get('jobIds')==['PRESENCE'] and plan.get('limits')==LIMITS and plan.get('channel')=='qq_private'
        and plan.get('model')==MODEL and plan.get('endpoint')==ENDPOINT and plan.get('policy')=='A-production-only'
        and plan.get('thinking')=='omitted_frozen_provider_default' and plan.get('stopAfterPrefix') is True
        and plan.get('humanReviewRequired') is True,'qq_prefix_scope_changed')
    approval,cost=(ab.read_json(folder/n) for n in ('approval.json','cost-review.json'))
    policy=ab.validate_approval(plan,approval,cost,now,max_requests=1,max_output=1200)
    ab.require(approval['expires_at']<=now+3600,'qq_prefix_authorization_exceeds_one_hour')
    ab.require(approval['model']==MODEL and approval['endpoint']==ENDPOINT and approval['currency']=='CNY'
        and policy['ceiling']<=3000000 and approval['credential']['environmentVariable']==ENV_NAME,'qq_prefix_approval_scope_changed')
    ab.require(cost['maxInputTokens']==1048576 and cost['inputRateMicrounitsPerMillion']==2000000
        and cost['outputRateMicrounitsPerMillion']==8000000 and cost['fixedFeeMicrounitsPerRequest']==0,'qq_prefix_cost_changed')
    ab.require(plan['sourceSHA256']==source_hashes(root) and plan['credentialLoaderSHA256']==continuous.sha(root/continuous.shared.LOADER)==PARSER_SHA,'qq_prefix_source_changed')
    request,row,state,materials=inputs(root)
    ab.require(plan['materialSHA256']==materials and plan['requestSHA256']==ab.digest(request)==PREFIX_SHA
        and plan['failedRowSHA256']==ab.digest(row) and ab.read_json(folder/'request.frozen.json')==request
        and ab.read_json(folder/'failed-row.synthetic.json')==row,'qq_prefix_material_changed')
    return plan,approval,cost,policy,request,row,state


class Gateway:
    context_reader=staticmethod(context)
    job='PRESENCE'
    def __init__(self,root,folder,transport,reader):
        self.root,self.folder=Path(root),Path(folder)
        self.bound=self.context_reader(root,folder);self.policy=self.bound[3]
        self.transport,self.reader=transport,reader
        self.attempts=0;self.stopped=None;self.key=None

    def stop(self,code):
        if self.stopped is None:
            self.stopped=code
            ab.append_event(self.folder/'journal.jsonl',dict(kind='stopped',reason=code,attempts=self.attempts))

    def send(self,url,payload,observed):
        fresh=self.context_reader(self.root,self.folder)
        ab.require(fresh[:4]==self.bound[:4],'qq_prefix_authorization_changed')
        if self.attempts or self.stopped:
            self.stop('qq_prefix_second_model_request_denied')
            raise ab.Denied('qq_prefix_second_model_request_denied')
        ab.require(url=='https://fixture.invalid/chat/completions' and observed==dict(retry_limit=None,naturalMemoryPolicyPresent=False),'qq_prefix_host_transport_changed')
        ab.require(payload==self.bound[4] and len(json.dumps(payload,ensure_ascii=False).encode())<=131072,'qq_prefix_payload_drift')
        self.key=self.reader(self.policy['environmentVariable'])
        ab.require(isinstance(self.key,str) and 8<=len(self.key)<=4096 and not re.search(r'[\r\n\x00]',self.key),'credential_unavailable')
        ab.require(self.policy['ticket']<=self.policy['ceiling'],'qq_prefix_budget_exhausted')
        ab.write_new(self.folder/('request-'+self.job+'.json'),payload)
        ab.append_event(self.folder/'journal.jsonl',dict(kind='reserved',turn=self.job,costMicrounits=self.policy['ticket'],outputTokens=1200,payloadSHA256=ab.digest(payload)))
        self.attempts=1
        try:
            result=self.transport(ENDPOINT,copy.deepcopy(payload),self.key)
            ab.append_event(self.folder/'transport-observations.jsonl',dict(turn=self.job,result=observation.observation(result,self.key)))
            ab.validate_result(result,self.policy['inputBound'],max_output=1200)
            ab.require(self.key not in result['content'],'response_contains_credential')
            ab.write_new(self.folder/('response-'+self.job+'.json'),result)
            ab.require(result['finish_reason']=='stop','qq_prefix_nonstop_no_retry')
            from core import reply
            _clean,actions=reply.parse(result['content'])
            marker=r'[\[【<＜]\s*(?:表情|表情包|语音|记住|更正|提醒|承诺|重要|好感变化|信任变化|心情变化|激动变化)\s*[:：]'
            ab.require(not actions and not re.search(marker,result['content']) and '[不接]' not in result['content'],'qq_prefix_action_or_silence_requires_review')
            return result
        except BaseException as error:
            allowed={'http_status_failed_no_retry','endpoint_dns_not_public','response_content_invalid','response_output_cap_exceeded',
                'response_usage_missing','response_finish_reason_invalid','response_contains_credential','response_tools_denied',
                'qq_prefix_nonstop_no_retry','qq_prefix_action_or_silence_requires_review'}
            self.stop(str(error) if isinstance(error,ab.Denied) and str(error) in allowed else 'qq_prefix_transport_or_response_failed')
            raise ab.Denied(self.stopped) from None


async def execute(root,folder,*,transport,credential_reader,context_reader=context,gateway_type=Gateway,
                  host_runner=None,job='PRESENCE',extra_output_names=('prefix.messages.json','prefix.review.pending.json'),
                  review_flag='humanPrefixReviewPending'):
    bound=context_reader(root,folder);folder=Path(folder)
    with ab.exclusive(folder):
        cold=continuous.completed_read(folder,bound[3],expected=1)
        if cold:return cold
        ab.require(not any((folder/n).exists() for n in ('started.json','journal.jsonl')),'qq_prefix_started_no_resume')
        ab.write_new(folder/'started.json',dict(binding=bound[3]['binding']))
        ab.append_event(folder/'journal.jsonl',dict(kind='binding',binding=bound[3]['binding']))
        gateway=gateway_type(root,folder,transport,credential_reader)
        try:
            if host_runner is None:
                from companion_qq_prefix_host import run_host
                host_runner=run_host
            record=await host_runner(gateway)
            ab.require(gateway.stopped is None and gateway.attempts==1,'qq_prefix_incomplete')
            ab.write_new(folder/('turn-'+job+'.json'),record)
            ab.append_event(folder/'journal.jsonl',dict(kind='committed',turn=job,recordSHA256=ab.digest(record)))
            result=dict(state='completed',attempts=1,completed=1,callsThisRun=1,reservedCostMicrounits=gateway.policy['ticket'],currency='CNY',**{review_flag:True})
            names=['request-'+job+'.json','response-'+job+'.json','turn-'+job+'.json',*extra_output_names]
            ab.write_new(folder/'completed.json',dict(binding=gateway.policy['binding'],**result,journalSHA256=continuous.sha(folder/'journal.jsonl'),filesSHA256={n:continuous.sha(folder/n) for n in names}))
            return result
        except BaseException as error:
            gateway.stop(str(error) if isinstance(error,ab.Denied) else 'qq_prefix_host_failed')
            if isinstance(error,(KeyboardInterrupt,SystemExit)):raise
            return dict(state='stopped_no_retry',attempts=gateway.attempts,completed=0,callsThisRun=gateway.attempts,code=gateway.stopped)
        finally:gateway.key=None


def live(root,folder):
    return continuous.live(root,folder,context_reader=context,execute_runner=execute,runtime_scope='qq-prefix-runtime',max_requests=1)
