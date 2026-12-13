"""One frozen cross-topic matrix; reuse existing single-POST, ledger and credential guards."""
import copy
import hashlib
from pathlib import Path
import re
import time
import uuid

import companion_ab_experiment as ab
import companion_ab_tail as shared
from companion_ab_desktop_rules import validate_response as desktop_response

FROZEN='.runtime-cache/companion-cross-topic/20261108/final'
CHECK_SHA='5afaff39cb87c9352336aa80bbb03dde0f97de929a857b898eb53cb4a268158e'
MANIFEST_SHA='29c2b6d2e72d2fe5f16bacf8ca3c89bc768750e49adb4e14cec5321c479a3414'
MODEL,ENDPOINT=shared.MODEL,shared.ENDPOINT
CHANNEL='desktop_and_qq_private'
ENV_NAME='COMPANION_CROSS_TOPIC_BATCH_KEY'
LIMITS=dict(maxRequests=24,maxOutputTokens=1200,maxTotalOutputTokens=28800,retries=0)
RUNNER_FILES=(*shared.RUNNER_FILES,'scripts/lib/companion_ab_desktop_rules.py',
              'scripts/lib/companion_cross_topic_experiment.py')


def runner_hashes(root):
    return {name:hashlib.sha256((Path(root)/name).read_bytes()).hexdigest() for name in RUNNER_FILES}


def materials(root):
    frozen=ab.contained(root,Path(root)/FROZEN)
    ab.require(hashlib.sha256((frozen/'preparation-checks.json').read_bytes()).hexdigest()==CHECK_SHA,
               'cross_topic_frozen_checks_changed')
    base=frozen/'materials'
    raw=(base/'manifest.json').read_bytes()
    ab.require(hashlib.sha256(raw).hexdigest()==MANIFEST_SHA,'cross_topic_frozen_manifest_changed')
    for name,digest in ab.decode(raw).items():
        ab.require(hashlib.sha256(ab.contained(base,base/name).read_bytes()).hexdigest()==digest,
                   'cross_topic_frozen_material_changed')
    design=ab.read_json(base/'design.unapproved.json')
    mapping=ab.read_json(base/'mapping/review-key.json')
    ab.require(design['approved'] is False and design['sendable'] is False
        and design['proposedRequests']==24 and design['repeatsPerCell']==1
        and len(design['schedule'])==len(mapping)==24,'cross_topic_frozen_scope_invalid')
    rows=[]
    for index,(slot,key) in enumerate(zip(design['schedule'],mapping),1):
        request=ab.read_json(ab.contained(base,base/key['requestFile']))
        ab.require(slot==dict(order=index,reviewId=key['id']) and key['order']==index
            and key['replicate']==1 and key['requestSHA256']==ab.digest(request)
            and request==ab.payload_for(dict(request=request),MODEL,max_output=1200),
            'cross_topic_frozen_row_invalid')
        rows.append(dict(id=key['id'],baseRequestId='/'.join(key[k] for k in ('theme','channel','scene','arm')),
            theme=key['theme'],channel=key['channel'],scene=key['scene'],arm=key['arm'],replicate=1,
            request=request,requestSHA256=key['requestSHA256']))
    ab.require(len({r['id'] for r in rows})==24 and all(
        sum((r['theme'],r['channel'],r['scene'],r['arm'])==(t,c,s,a) for r in rows)==1
        for t in ('coaster','calendar') for c in ('desktop','qq_private')
        for s in ('vent','help','corrected_resolved') for a in ('E0','E1')),'cross_topic_matrix_invalid')
    return rows


def prepare(root,*,storage=None,now=None):
    root=Path(root)
    rows=materials(root)
    stamp=int(time.time() if now is None else now)
    storage=ab.contained(root,storage or root/'.runtime-cache/companion-ab-experiment')
    folder=ab.contained(storage,storage/('cross-topic-'+uuid.uuid4().hex))
    base=root/FROZEN/'materials'
    files={'requests.actual.synthetic.json':rows,
           'mapping/review-key.json':ab.read_json(base/'mapping/review-key.json'),
           'review/items.template.json':ab.read_json(base/'review/items.pending.json')}
    plan=dict(schema='companion-cross-topic-v1',id=folder.name,channel=CHANNEL,
        directory=folder.relative_to(root).as_posix(),created_at=stamp,expires_at=stamp+86400,
        jobIds=[r['id'] for r in rows],limits=copy.deepcopy(LIMITS),stopOnAnyNonStop=True,
        frozenSHA256=MANIFEST_SHA,runnerSHA256=runner_hashes(root),
        credentialLoaderSHA256=hashlib.sha256((root/shared.LOADER).read_bytes()).hexdigest(),
        filesSHA256={n:ab.digest(v) for n,v in files.items()})
    plan['planSHA256']=ab.digest(plan)
    folder.mkdir(parents=True,exist_ok=False)
    for name,value in {**files,'plan.json':plan,
        'approval.json':dict(approved=False,planSHA256=plan['planSHA256']),
        'cost-review.json':dict(reviewed=False,planSHA256=plan['planSHA256'])}.items():
        target=folder/name;target.parent.mkdir(parents=True,exist_ok=True)
        ab.write_new(target,value)
    for name in ('RUBRIC.md','CHECKPOINTS.json'):
        with (folder/'review'/name).open('xb') as stream:stream.write((base/'review'/name).read_bytes())
    return folder,plan


def context(root,folder,now):
    root,folder=Path(root),ab.contained(root,folder)
    plan=ab.read_json(folder/'plan.json')
    ab.require(plan.get('schema')=='companion-cross-topic-v1'
        and re.fullmatch(r'cross-topic-[0-9a-f]{32}',plan.get('id','')) and folder.name==plan['id']
        and plan.get('directory')==folder.relative_to(root).as_posix(),'cross_topic_identity_invalid')
    ab.require(plan.get('limits')==LIMITS and plan.get('channel')==CHANNEL
        and plan.get('stopOnAnyNonStop') is True and plan.get('frozenSHA256')==MANIFEST_SHA,
        'cross_topic_scope_changed')
    ab.require(plan.get('runnerSHA256')==runner_hashes(root),'cross_topic_runner_changed')
    ab.require(plan.get('planSHA256')==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'}),
               'cross_topic_plan_hash_invalid')
    created=ab.integer(plan.get('created_at'),'cross_topic_time_invalid')
    ab.require(plan.get('expires_at')==created+86400 and created<=now<plan['expires_at'],'cross_topic_expired')
    base=materials(root)
    names=('requests.actual.synthetic.json','mapping/review-key.json','review/items.template.json')
    files={n:ab.read_json(ab.contained(folder,folder/n)) for n in names}
    ab.require(plan.get('filesSHA256')=={n:ab.digest(v) for n,v in files.items()},'cross_topic_files_changed')
    frozen=root/FROZEN/'materials'
    ab.require(files[names[0]]==base and plan.get('jobIds')==[r['id'] for r in base]
        and files[names[1]]==ab.read_json(frozen/'mapping/review-key.json')
        and files[names[2]]==ab.read_json(frozen/'review/items.pending.json'),'cross_topic_request_or_mapping_changed')
    approval,review=(ab.read_json(folder/n) for n in ('approval.json','cost-review.json'))
    policy=ab.validate_approval(plan,approval,review,now,max_requests=24,max_output=1200)
    granted=ab.integer(approval.get('granted_at'),'cross_topic_grant_time_required')
    ab.require(created<=granted<=now and approval['expires_at']<=granted+3600,'cross_topic_grant_lifetime_invalid')
    ab.require(approval['model']==MODEL and approval['endpoint']==ENDPOINT and approval['currency']=='CNY'
        and policy['ceiling']<=51000000 and approval['credential']['environmentVariable']==ENV_NAME,
        'cross_topic_authorized_scope_changed')
    ab.require(review['maxInputTokens']==1048576 and review['inputRateMicrounitsPerMillion']==2000000
        and review['outputRateMicrounitsPerMillion']==8000000 and review['fixedFeeMicrounitsPerRequest']==0,
        'cross_topic_cost_assumptions_changed')
    return plan,approval,review,policy,{r['id']:r for r in base}


def run(root,folder,**kwargs):
    rows=ab.read_json(ab.contained(root,Path(folder))/'requests.actual.synthetic.json')
    index=0

    def validate_response(result):
        nonlocal index
        ab.require(index<len(rows),'cross_topic_response_order_invalid')
        if rows[index]['channel']=='desktop':desktop_response(result)
        index+=1

    return shared.run(root,folder,validator=context,max_requests=24,max_output=1200,
        require_stop=True,response_validator=validate_response,**kwargs)


def live(root,folder):
    return shared.live(root,folder,validator=context,runner=run,max_requests=24,max_output=1200)
