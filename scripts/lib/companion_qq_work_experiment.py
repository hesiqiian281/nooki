"""One frozen fixed-A work request: reuse QQ host, one-shot ledger and transport."""
import copy
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_continuous_experiment as continuous
import companion_qq_prefix_experiment as single
import companion_qq_work_baseline as baseline

MODEL,ENDPOINT=single.MODEL,single.ENDPOINT
ENV_NAME='COMPANION_QQ_WORK_BATCH_KEY'
LIMITS=copy.deepcopy(single.LIMITS)
MATERIAL='.runtime-cache/companion-controlled-review/qq-work-baseline-28lurarg/materials'
REQUEST_SHA='36e42878662618bed20ffdf2ecd3c1ffcf3ccc44c75f54c47f10f67c25d5bbd2'
MATERIAL_PINS={
 'runtime/request.synthetic.json':'30f66a4a9c894b3e5f79a94c5145e211aed2a4a94b1deb38b3d8d7d69f9eb7cf',
 'runtime/prefix.messages.synthetic.json':'e9bc5e43ed1b256630c82959f591045f8228c1c320a4585b81db857d8fb9a95c',
 'runtime/conditions.synthetic.json':'0943fd7b2b13270f5634f4a320ea0c37f3b9631728e2e40dc4cf86c6cb659cc5',
 'evidence/capture.synthetic.json':'c58f257052ecab3970701771199eb0373ffdf5c6472454fcef8a87019c7df301',
 'evidence/consistency.json':'f1c5f942ec1d85546df413c6c96c94578fdda3e595252b268e50f118afe9b8ee'}


def inputs(root):
    root=Path(root);binding=baseline.load(root);values={}
    for name,value in MATERIAL_PINS.items():
        ab.require(continuous.sha(root/MATERIAL/name)==value,'qq_work_material_changed')
        values[name]=ab.read_json(root/MATERIAL/name)
    request=values['runtime/request.synthetic.json'];rows=values['runtime/prefix.messages.synthetic.json']
    ab.require(ab.digest(request)==REQUEST_SHA and request==baseline.reference_request(binding)
        and rows==binding['history'],'qq_work_frozen_request_changed')
    baseline.validate(binding,values['evidence/capture.synthetic.json'])
    return request,rows,binding['state'],binding['sources']|{MATERIAL+'/'+n:v for n,v in MATERIAL_PINS.items()}


def source_hashes(root):
    hashes=single.source_hashes(root)
    for name in ('scripts/lib/companion_qq_work_baseline.py','scripts/lib/companion_qq_work_experiment.py',
        'engine/test_companion_qq_work_baseline.py','engine/test_companion_qq_work_entry.py'):
        hashes[name]=continuous.sha(Path(root)/name)
    return hashes


def prepare(root,*,storage=None,now=None):
    root=Path(root);request,rows,_state,materials=inputs(root)
    stamp=int(time.time() if now is None else now)
    ab.require(continuous.sha(root/continuous.shared.LOADER)==single.PARSER_SHA,'qq_work_parser_changed')
    storage=ab.contained(root,storage or root/'.runtime-cache/companion-ab-experiment')
    folder=ab.contained(storage,storage/('qq-work-'+uuid.uuid4().hex))
    plan=dict(schema='companion-qq-single-work-v1',id=folder.name,directory=folder.relative_to(root).as_posix(),
        created_at=stamp,expires_at=stamp+86400,jobIds=['WORK'],channel='qq_private',limits=copy.deepcopy(LIMITS),
        model=MODEL,endpoint=ENDPOINT,policy='A-production-only',thinking='omitted_frozen_provider_default',
        requestSHA256=REQUEST_SHA,prefixSHA256=ab.digest(rows),materialSHA256=materials,sourceSHA256=source_hashes(root),
        credentialLoaderSHA256=single.PARSER_SHA,stopAfterWork=True,U0U1Paused=True)
    plan['planSHA256']=ab.digest(plan)
    folder.mkdir(parents=True,exist_ok=False)
    proposal=dict(approved=False,currency='CNY',maxCostMicrounits=3000000,maxInputTokens=1048576,
        inputRateMicrounitsPerMillion=2000000,outputRateMicrounitsPerMillion=8000000,
        reservationMicrounitsPerRequest=2106752,checkedDate='2026-11-08',source='https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
        credentialScope='Existing credential for this WORK request only, proposed not approved',authorizationHoursProposed=1)
    for name,value in {'plan.json':plan,'approval.json':dict(approved=False,planSHA256=plan['planSHA256']),
        'cost-review.json':dict(reviewed=False,planSHA256=plan['planSHA256']),'cost-proposal.json':proposal,
        'request.frozen.json':request,'prefix.frozen.json':rows}.items():ab.write_new(folder/name,value)
    return folder,plan


def context(root,folder,now=None):
    root=Path(root);folder=ab.contained(root,folder);now=time.time() if now is None else now
    plan=ab.read_json(folder/'plan.json')
    ab.require(plan.get('schema')=='companion-qq-single-work-v1' and re.fullmatch(r'qq-work-[0-9a-f]{32}',plan.get('id',''))
        and folder.name==plan['id'] and plan.get('directory')==folder.relative_to(root).as_posix(),'qq_work_identity_invalid')
    ab.require(plan.get('planSHA256')==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'}),'qq_work_plan_hash_invalid')
    created=ab.integer(plan.get('created_at'),'qq_work_time_invalid')
    ab.require(plan.get('expires_at')==created+86400 and created<=now<plan['expires_at'],'qq_work_expired')
    ab.require(plan.get('jobIds')==['WORK'] and plan.get('limits')==LIMITS and plan.get('channel')=='qq_private'
        and plan.get('model')==MODEL and plan.get('endpoint')==ENDPOINT and plan.get('policy')=='A-production-only'
        and plan.get('thinking')=='omitted_frozen_provider_default' and plan.get('stopAfterWork') is True
        and plan.get('U0U1Paused') is True,'qq_work_scope_changed')
    approval,cost=(ab.read_json(folder/n) for n in ('approval.json','cost-review.json'))
    policy=ab.validate_approval(plan,approval,cost,now,max_requests=1,max_output=1200)
    ab.require(approval['model']==MODEL and approval['endpoint']==ENDPOINT and approval['currency']=='CNY'
        and approval['expires_at']<=now+3600 and policy['ceiling']<=3000000
        and approval['credential']['environmentVariable']==ENV_NAME,'qq_work_approval_scope_changed')
    ab.require(cost['maxInputTokens']==1048576 and cost['inputRateMicrounitsPerMillion']==2000000
        and cost['outputRateMicrounitsPerMillion']==8000000 and cost['fixedFeeMicrounitsPerRequest']==0,'qq_work_cost_changed')
    ab.require(plan['sourceSHA256']==source_hashes(root) and plan['credentialLoaderSHA256']==continuous.sha(root/continuous.shared.LOADER)==single.PARSER_SHA,'qq_work_source_changed')
    request,rows,state,materials=inputs(root)
    ab.require(plan['materialSHA256']==materials and plan['requestSHA256']==REQUEST_SHA and plan['prefixSHA256']==ab.digest(rows)
        and ab.read_json(folder/'request.frozen.json')==request and ab.read_json(folder/'prefix.frozen.json')==rows,'qq_work_material_changed')
    return plan,approval,cost,policy,request,rows,state


class Gateway(single.Gateway):
    context_reader=staticmethod(context)
    job='WORK'


async def host(gateway):
    from companion_qq_prefix_host import run_host
    return await run_host(gateway,history_rows=gateway.bound[5],user_text=baseline.WORK,job='WORK',
        messages_name='chain.messages.json',pending_name='work.review.pending.json',
        pending_review=dict(status='actual_output_waiting_review',catMention=None,repeatedOldAnswer=None,
            workAccuracy=None,unnecessaryAdvice=None,questionBurden=None,unsupportedDetails=None,
            evidenceQuotes=[],disputedInterpretations=[],humanExperienceReviewPending=True,
            independentBlindReview=False,furtherCallsAuthorized=False,U0U1Paused=True))


async def execute(root,folder,*,transport,credential_reader):
    return await single.execute(root,folder,transport=transport,credential_reader=credential_reader,
        context_reader=context,gateway_type=Gateway,host_runner=host,job='WORK',
        extra_output_names=('chain.messages.json','work.review.pending.json'),review_flag='workReviewPending')


def live(root,folder):
    return continuous.live(root,folder,context_reader=context,execute_runner=execute,runtime_scope='qq-work-runtime',max_requests=1)
