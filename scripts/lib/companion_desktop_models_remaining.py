"""Explicit authorization for the six never-attempted slots, inheriting the original eight.

The parent's stopped execution remains immutable and cannot be resumed by its old runner.
No failed slot is retried; no input, model parameter, price assumption or deadline changes.
"""
import copy
import hashlib
import json
from pathlib import Path
import re
import time

import companion_ab_experiment as ab
import companion_desktop_models as models

CHILD='remaining-unattempted-v1'
CODE='scripts/lib/companion_desktop_models_remaining.py'


def parent_context(root,parent,now):
    plan,rows,grant,policies,binding=models.context(root,parent,now)
    parent=Path(parent)
    ab.require(ab.read_json(parent/'started.json')==dict(binding=binding),'remaining_parent_binding_invalid')
    receipt=ab.read_json(parent/'execution-receipt.json')
    ab.require(receipt.get('plan')==plan['id'] and receipt.get('state')=='stopped_no_retry'
        and receipt.get('transportEntries')==2 and receipt.get('responsesReceived')==1
        and receipt.get('transportDenial')=='endpoint_dns_not_public' and receipt.get('retries')==0,
        'remaining_parent_not_reviewed_dns_stop')
    by_id={r['id']:r for r in rows}
    for index,arm in enumerate(('M0','M1')):
        policy=policies[arm]
        job=plan['jobIds'][index]
        ab.require(job==f'0/{arm}','remaining_original_prefix_changed')
        ab.require(ab.read_json(parent/arm/'started.json')==dict(binding=policy['binding']),
                   'remaining_arm_binding_invalid')
        raw=(parent/arm/'journal.jsonl').read_bytes()
        ab.require(raw.endswith(b'\n') and len(raw)<128000,'remaining_parent_journal_invalid')
        events=[ab.decode(line) for line in raw.splitlines()]
        expected=[dict(kind='binding',binding=policy['binding']),dict(kind='reserved',sample=job,
            payloadSHA256=by_id[job]['requestSHA256'],costMicrounits=policy['ticket'],outputTokens=1200)]
        ab.require(len(events)==3 and events[:2]==expected,'remaining_parent_prefix_invalid')
        if arm=='M0':
            ab.require(events[2].get('kind')=='completed' and events[2].get('sample')==job,
                       'remaining_first_result_missing')
            ab.validate_result(events[2].get('result'),policy['inputBound'],max_output=1200)
            ab.require(events[2]['result']['finish_reason']=='stop','remaining_first_result_invalid')
            models.validate_response(events[2]['result'])
        else:
            ab.require(events[2]==dict(kind='stopped_unknown',sample=job),'remaining_failure_not_preserved')
            failed=ab.read_json(parent/'failed-0-M1.json')
            ab.require(failed==dict(sample=job,reason='endpoint_dns_not_public',responseRetained=False),
                       'remaining_failure_evidence_invalid')
    ab.require(not (parent/'completed.json').exists(),'parent_already_completed')
    return plan,rows,grant,policies


def prepare(root,parent,authorization,now=None):
    now=time.time() if now is None else now
    root,parent=Path(root),ab.contained(root,parent)
    plan,rows,grant,policies=parent_context(root,parent,now)
    child=parent/CHILD
    ab.require(not child.exists(),'remaining_already_prepared_no_reset')
    ab.require(isinstance(authorization,str) and authorization.strip(),'explicit_remaining_authorization_required')
    inherited=policies['M0']['ticket']+policies['M1']['ticket']
    value=dict(schema='desktop-models-unattempted-six-v1',parentPlanSHA256=plan['planSHA256'],
        directory=child.relative_to(root).as_posix(),jobIds=plan['jobIds'][2:],
        inheritedAttempts=2,inheritedReservedCostMicrounits=inherited,maxTotalAttempts=8,
        maxFurtherAttempts=6,maxOutputTokens=1200,retries=0,maxCostMicrounits=17000000,
        expires_at=min(g['expires_at'] for g in grant['arms'].values()),
        authorization=authorization,created_at=int(now),
        moduleSHA256=hashlib.sha256((root/CODE).read_bytes()).hexdigest(),
        parentFilesSHA256={str(p.relative_to(parent)):hashlib.sha256(p.read_bytes()).hexdigest()
                          for p in parent.rglob('*') if p.is_file()})
    value['continuationSHA256']=ab.digest(value)
    child.mkdir(exist_ok=False)
    ab.write_new(child/'continuation.json',value)
    context(root,parent,now)
    return child,value


def context(root,parent,now):
    root,parent=Path(root),ab.contained(root,parent)
    plan,rows,grant,policies=parent_context(root,parent,now)
    child=ab.contained(parent,parent/CHILD)
    value=ab.read_json(child/'continuation.json')
    ab.require(value.get('continuationSHA256')==ab.digest({k:v for k,v in value.items()
        if k!='continuationSHA256'}),'remaining_hash_invalid')
    ab.require(value.get('schema')=='desktop-models-unattempted-six-v1'
        and value.get('parentPlanSHA256')==plan['planSHA256']
        and value.get('directory')==child.relative_to(root).as_posix()
        and value.get('jobIds')==plan['jobIds'][2:]
        and value.get('inheritedAttempts')==2 and value.get('maxTotalAttempts')==8
        and value.get('maxFurtherAttempts')==6 and value.get('maxOutputTokens')==1200
        and value.get('retries')==0 and value.get('maxCostMicrounits')==17000000,
        'remaining_scope_changed')
    ab.require(value.get('moduleSHA256')==hashlib.sha256((root/CODE).read_bytes()).hexdigest(),
               'remaining_module_changed')
    inherited=sum(policies[a]['ticket'] for a in models.PROFILES)
    deadline=min(g['expires_at'] for g in grant['arms'].values())
    ab.require(value.get('inheritedReservedCostMicrounits')==inherited
        and value.get('expires_at')==deadline and value.get('created_at',now+1)<=now<deadline
        and isinstance(value.get('authorization'),str) and value['authorization'].strip(),
        'remaining_authorization_or_budget_changed')
    ab.require(inherited+sum(policies[r['arm']]['ticket'] for r in rows[2:])<=17000000,
               'remaining_total_budget_exceeded')
    expected=value.get('parentFilesSHA256')
    ab.require(isinstance(expected,dict) and len(expected)>=12,'remaining_parent_manifest_invalid')
    for relative,digest in expected.items():
        target=ab.contained(parent,parent/relative)
        ab.require(not target.is_relative_to(child)
                   and hashlib.sha256(target.read_bytes()).hexdigest()==digest,'remaining_parent_file_changed')
    return child,value,plan,rows,grant,policies


def states(child,value,rows,grant,policies):
    done={}
    for arm in models.PROFILES:
        folder=child/arm
        folder.mkdir(exist_ok=True)
        subset={r['id']:r for r in rows[2:] if r['arm']==arm}
        ab.require(len(subset)==3,'remaining_arm_quota_invalid')
        done[arm]=ab.journal_state(folder,dict(jobIds=list(subset)),policies[arm],subset,
            grant['arms'][arm],max_requests=3,max_output=1200)
    return done


def run(root,parent,*,transport,credential_reader,clock=time.time):
    parent=Path(parent)
    child,value,plan,rows,grant,policies=context(root,parent,clock())
    binding=value['continuationSHA256']
    with ab.exclusive(child):
        if (child/'completed.json').exists():
            done=states(child,value,rows,grant,policies)
            ab.require(all(len(v)==3 for v in done.values()),'remaining_completed_counts_invalid')
            ab.require(ab.read_json(child/'completed.json')==dict(binding=binding,
                furtherAttempts=6,furtherCompleted=6,totalAttempts=8,totalCompleted=7),
                'remaining_completed_receipt_invalid')
            return dict(furtherAttempts=6,furtherCompleted=6,totalAttempts=8,totalCompleted=7,coldRead=True)
        ab.require(not (child/'started.json').exists(),'remaining_previous_attempt_no_resume')
        ab.require(all(not (child/a).exists() for a in models.PROFILES),'remaining_unexpected_arm_state')
        ab.write_new(child/'started.json',dict(binding=binding))
        keys={}
        for arm,profile in models.PROFILES.items():
            _,current,*_=context(root,parent,clock())
            ab.require(current['continuationSHA256']==binding and not (parent/'CANCEL').exists()
                and not (child/'CANCEL').exists(),'remaining_cancelled_or_changed')
            key=credential_reader(profile['environmentVariable'])
            ab.require(isinstance(key,str) and key.strip()==key and 8<=len(key)<=1000
                and key not in keys.values(),'remaining_credential_invalid')
            keys[arm]=key
        calls=0
        for row in rows[2:]:
            _,current,*_=context(root,parent,clock())
            ab.require(current['continuationSHA256']==binding and not (parent/'CANCEL').exists()
                and not (child/'CANCEL').exists(),'remaining_cancelled_or_changed')
            done=states(child,value,rows,grant,policies)
            ab.require(sum(map(len,done.values()))==calls and calls<6,'remaining_attempt_count_invalid')
            arm=row['arm']
            ab.require(2+calls+1<=8 and value['inheritedReservedCostMicrounits']+
                       sum(policies[r['arm']]['ticket'] for r in rows[2:2+calls+1])<=17000000,
                       'remaining_total_budget_exceeded')
            journal=child/arm/'journal.jsonl'
            ab.append_event(journal,dict(kind='reserved',sample=row['id'],payloadSHA256=row['requestSHA256'],
                costMicrounits=policies[arm]['ticket'],outputTokens=1200))
            calls+=1
            result=None
            try:
                result=transport(models.PROFILES[arm]['endpoint'],copy.deepcopy(row['request']),keys[arm])
                ab.validate_result(result,policies[arm]['inputBound'],max_output=1200)
                ab.require(result['finish_reason']=='stop','remaining_truncation_no_retry')
                ab.require(not any(k in result['content'] for k in keys.values()),'remaining_credential_echo')
                models.validate_response(result)
                ab.append_event(journal,dict(kind='completed',sample=row['id'],result=result))
            except Exception as error:
                reason=str(error) if isinstance(error,ab.Denied) else 'transport_or_local_failure'
                if not re.fullmatch(r'[a-z_]{1,100}',reason) or any(k in reason for k in keys.values()):
                    reason='failure_details_withheld'
                observation=dict(sample=row['id'],reason=reason,responseRetained=False)
                if isinstance(result,dict):
                    try:
                        raw=json.dumps(result,ensure_ascii=False,allow_nan=False)
                    except (TypeError,ValueError):
                        raw=''
                    if raw and len(raw.encode('utf-8'))<=128000 and not any(k in raw for k in keys.values()):
                        observation.update(responseRetained=True,unvalidatedResult=result)
                ab.write_new(child/('failed-'+row['id'].replace('/','-')+'.json'),observation)
                ab.append_event(journal,dict(kind='stopped_unknown',sample=row['id']))
                raise ab.Denied('remaining_failed_whole_batch_stopped_no_retry') from None
        done=states(child,value,rows,grant,policies)
        ab.require(all(len(v)==3 for v in done.values()),'remaining_completed_counts_invalid')
        ab.write_new(child/'completed.json',dict(binding=binding,furtherAttempts=6,
            furtherCompleted=6,totalAttempts=8,totalCompleted=7))
        return dict(furtherAttempts=6,furtherCompleted=6,totalAttempts=8,totalCompleted=7,coldRead=False)
