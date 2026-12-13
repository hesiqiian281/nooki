"""Bounded six-condition continuous experiment. No application or agent execution."""
import copy
from concurrent.futures import ThreadPoolExecutor,wait,FIRST_COMPLETED
import hashlib
import json
import math
import os
from pathlib import Path
import re
import time
import threading

import companion_ab_experiment as ab
import companion_dsh_review as response_base
import companion_on1_modes_entry as credential
import companion_scale_budget as budget
import companion_scale_materials as material
import companion_scale_resume as resume

INPUTS=('user-materials.synthetic.json','jobs.proposed.json','pilot.ids.json','templates.frozen.json','capture-lineage.json')
PERSONA_INPUTS={
    '.runtime-cache/companion-dsh-prompt-review/current-card-20261110-fd51847e27b0/candidate-drafts/O-current-disk-v1.txt':
        '7e67054956676331a4de1fed36f506f36f2d74c6ab4e89f4a827fa3a50ce0511',
    '.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt':
        '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2'}
SOURCE_FILES=('scripts/lib/companion_scale_entry.py','scripts/lib/companion_scale_budget.py',
    'scripts/lib/companion_scale_materials.py','scripts/lib/companion_ab_experiment.py',
    'scripts/lib/companion_dsh_review.py','scripts/lib/companion_on1_modes_entry.py',
    'scripts/on1-scale-experiment.py','scripts/lib/companion_scale_resume.py','scripts/on1-scale-continuation.py',
    'scripts/lib/companion_scale_continuous.py','scripts/lib/companion_scale_retry_budget.py','scripts/on1-continuous-experiment.py')
CURRENCY_SOURCE='.runtime-cache/companion-ab-experiment/on1-off-high-16384-20261110-063237/currency.json'
PRIOR_METADATA='.runtime-cache/companion-ab-experiment/on1-continuation-13-26k-20261110-063237/materials.json'
NETWORK_TICKET=threading.local()


def network_call(kind,callback,*args):
    ab.require(getattr(NETWORK_TICKET,'kind',None) is None,'nested_network_ticket')
    NETWORK_TICKET.kind=kind;NETWORK_TICKET.dnsUsed=False;NETWORK_TICKET.connectUsed=False
    try:return callback(*args)
    finally:NETWORK_TICKET.kind=None


def file_hash(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def profile(carry=None,kind=None):
    if kind=='continuous500' or (carry and carry.get('schema')=='on1-continuous-500-carry-v1'):
        import companion_scale_continuous as result
        return result
    return resume


def profile_kind(carry):
    return 'continuous500' if carry and carry.get('schema')=='on1-continuous-500-carry-v1' else bool(carry)


def pins(root,*,continuation=False):
    selected=profile(kind=continuation)
    return {name:file_hash(Path(root)/name) for name in (
        *(material.MATERIAL+'/'+n for n in INPUTS),*SOURCE_FILES,CURRENCY_SOURCE,PRIOR_METADATA,*PERSONA_INPUTS,
        *((selected.INTAKE,) if continuation else ()))}


def limits(carry=None):
    selected=profile(carry)
    return dict(requests=1152,concurrency=3,output=selected.OUTPUT if carry else 32768,
        inputAcceptance=32768,ceilingMicrounits=50000000,unknownReserve=selected.UNKNOWN if carry else 2359296,retries=0)


def ordered_jobs(data,carry=None):
    jobs,pilot=material.jobs_for(data)
    if carry:jobs=[j for j in jobs if j['id']==carry['retry']]+[j for j in jobs if j['id']!=carry['retry']]
    return jobs,pilot


def verify_materials(root,data,templates):
    texts={arm:(Path(root)/name).read_text(encoding='utf-8') for arm,name in zip(('O','N1'),PERSONA_INPUTS)}
    ab.require(all(file_hash(Path(root)/name)==sha for name,sha in PERSONA_INPUTS.items()),'scale_persona_body_changed')
    count=0
    for kind in ('continuous','fixed'):
        for case in data[kind]:
            for index,current in enumerate(case['turns']):
                for arm in ('O','N1'):
                    t=templates[case['id']+f'/t{index+1}/'+arm];count+=1
                    ab.require(t['current']==dict(role='user',content=current['text'])
                        and t['channel']==case['channel'] and t['kind']==kind,'scale_template_input_mismatch')
                    ab.require(t['system']['role']=='system' and t['system']['content'].count(texts[arm])==1,
                        'scale_template_persona_mismatch')
                    ab.require(t['fixedPrefix']==(case['prefix'] if kind=='fixed' else None),'scale_fixed_history_mismatch')
    ab.require(len(templates)==count==192,'scale_template_count')


def prepare(root,folder,*,continuation=False):
    root=Path(root);folder=ab.contained(root,folder);folder.mkdir()
    data=material.source_inputs(root);original_jobs,pilot=material.jobs_for(data)
    selected=profile(kind=continuation);carry=selected.carry(root) if continuation else None
    jobs,pilot=ordered_jobs(data,carry)
    verify_materials(root,data,ab.read_json(root/material.MATERIAL/'templates.frozen.json',8_000_000))
    ab.require(original_jobs==ab.read_json(root/material.MATERIAL/'jobs.proposed.json')
        and pilot==ab.read_json(root/material.MATERIAL/'pilot.ids.json'),'scale_matrix_changed')
    plan=dict(schema='on1-scale-plan-v1',id=selected.RUN_NAME if carry else material.RUN_NAME,
        authId=selected.AUTH_ID if carry else material.AUTH_ID,
        directory=folder.relative_to(root).as_posix(),startsAt=material.START,expiresAt=material.EXPIRES,
        jobs=jobs,pilotIds=pilot,inputAndCodeSHA256=pins(root,continuation=continuation),
        limits=limits(carry),
        connectTimeoutSeconds=30,readTimeoutSeconds=600,totalRequestTimeoutSeconds=900)
    if carry:plan['carry']=carry
    plan['planSHA256']=ab.digest(plan)
    ab.write_new(folder/'plan.json',plan)
    ab.write_new(folder/'grant.json',grant_for(plan,approved=False))
    (folder/'requests').mkdir();(folder/'responses').mkdir();(folder/'failures').mkdir();(folder/'history').mkdir()
    return plan


def grant_for(plan,*,approved=False):
    carry=plan.get('carry');selected=profile(carry)
    grant=dict(schema='on1-scale-grant-v1',approved=approved,planSHA256=plan['planSHA256'],
        authId=selected.AUTH_ID if carry else material.AUTH_ID,endpoint=material.ENDPOINT,model=material.MODEL,maxRequests=1152,
        concurrency=3,maxOutput=selected.OUTPUT if carry else 32768,currency='CNY',maxCostMicrounits=50000000,
        startsAt=material.START,expiresAt=material.EXPIRES,credentialLoads=1,maxCurrencyChecks=1,
        clientRetries=0,pilotIncluded=36,stopNewDispatchOnFirstAnomaly=True,
        drainAlreadyInflight=True,hiddenReasoningPersisted=False,noNewWindowOnRestart=True)
    if profile_kind(carry)=='continuous500':
        grant.update(maxNewAttempts=637,parentAttempts=151,parentSuccessesRetained=149,
            parentExposureMicrounits=6411966,maxCombinedAttempts=788,targetContinuous=432,targetCombinedSuccesses=468,
            stopNewDispatchOnFirstAnomaly=False,stopOnAnyErrorExceptFirstEligibleHttp500=True,
            boundedHttp500DelaySeconds=20,maxSlotAttempts=2,inheritedFailedSlotLastRetry=selected.FAILED,
            sdkAutomaticRetries=0,repeat=0,continuousOnly=True)
        grant['maxCurrencyChecks']=0
    elif carry:grant.update(maxNewAttempts=1121,parentAttempts=31,parentSuccessesRetained=30,
        parentExposureMicrounits=2593192,explicitFailedSlotRepeat=resume.FAILED,failedSlotRepeatLimit=1,
        deferredForAttemptCap=resume.DEFERRED,maxCombinedSuccessfulSlots=1151)
    return grant


def context(root,folder,now,*,fixture=False):
    root=Path(root);folder=ab.contained(root,folder)
    plan=ab.read_json(folder/'plan.json',12_000_000);grant=ab.read_json(folder/'grant.json')
    carry=plan.get('carry')
    selected=profile(carry)
    if carry:selected.validate(root,carry)
    ab.require(plan.get('planSHA256')==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'}),'scale_plan_hash')
    ab.require(grant==grant_for(plan,approved=True),'scale_fresh_direct_authorization_required')
    ab.require(material.START<=now<material.EXPIRES,'scale_window_expired')
    ab.require(plan['inputAndCodeSHA256']==pins(root,continuation=profile_kind(carry)),'scale_sources_or_materials_changed')
    data=material.source_inputs(root);jobs,pilot=ordered_jobs(data,carry)
    ab.require(plan['jobs']==jobs and plan['pilotIds']==pilot and len(jobs)==1152,'scale_jobs_changed')
    ab.require(plan['limits']==limits(carry),'scale_limits_changed')
    ab.require(plan['startsAt']==material.START and plan['expiresAt']==material.EXPIRES
        and plan['authId']==(selected.AUTH_ID if carry else material.AUTH_ID)
        and plan['id']==(selected.RUN_NAME if carry else material.RUN_NAME),'scale_window_or_identity_changed')
    ab.require((plan['connectTimeoutSeconds'],plan['readTimeoutSeconds'],plan['totalRequestTimeoutSeconds'])==(30,600,900),
               'scale_timeouts_changed')
    if not fixture:
        ab.require(folder==root/'.runtime-cache/companion-ab-experiment'/(selected.RUN_NAME if carry else material.RUN_NAME)
                   and plan['directory']==folder.relative_to(root).as_posix(),'scale_live_folder_changed')
    ab.require(not (folder/'CANCEL').exists(),'scale_cancelled_before_start')
    return plan,grant


def audit(raw,mode,key,*,output=32768):
    try:parsed=ab.decode(raw)
    except ab.Denied:parsed=None
    model=parsed.get('model') if isinstance(parsed,dict) else None
    result=response_base.response_audit(raw,expected_model=model if model in budget.VERSIONS else material.MODEL,
                                       max_output=output,input_bound=1048576)
    result['requestedModel']=material.MODEL
    usage=parsed.get('usage') if isinstance(parsed,dict) else None
    details=usage.get('completion_tokens_details') if isinstance(usage,dict) else None
    reasoning=details.get('reasoning_tokens') if isinstance(details,dict) else None
    result['reportedReasoningTokens']=reasoning if type(reasoning) is int else None
    if mode!='off' and type(reasoning) is not int:result['errors'].append('thinking_usage_missing')
    if reasoning is not None and (type(reasoning) is not int or reasoning<0):result['errors'].append('reasoning_usage_invalid')
    p=usage.get('prompt_tokens') if isinstance(usage,dict) else None
    c=usage.get('completion_tokens') if isinstance(usage,dict) else None
    if type(reasoning) is int and type(c) is int and reasoning>c:result['errors'].append('reasoning_usage_inconsistent')
    if mode=='off' and (result['reasoningContentPresent'] or (type(reasoning) is int and reasoning>0)):
        result['errors'].append('disabled_thinking_contradicted')
    if type(p) is int and p>32768:result['errors'].append('input_above_32k')
    if (type(p) is int and p<=0) or (type(c) is int and c<=0):result['errors'].append('nonpositive_usage_for_visible_reply')
    hit=usage.get('prompt_cache_hit_tokens') if isinstance(usage,dict) else None
    miss=usage.get('prompt_cache_miss_tokens') if isinstance(usage,dict) else None
    result['cacheHitTokens']=hit if type(hit) is int else None
    result['cacheMissTokens']=miss if type(miss) is int else None
    if hit is not None or miss is not None:
        if not (type(hit) is int and type(miss) is int and hit>=0 and miss>=0 and hit+miss==p):
            result['errors'].append('cache_usage_inconsistent')
    fp=parsed.get('system_fingerprint') if isinstance(parsed,dict) else None
    result['systemFingerprint']=fp if isinstance(fp,str) and re.fullmatch(r'[A-Za-z0-9_.:/-]{1,160}',fp) else None
    if fp is not None and result['systemFingerprint'] is None:result['errors'].append('fingerprint_invalid')
    result['exposureAssumptionsUnverified']=(model is not None and model not in budget.VERSIONS) or (
        type(p) is int and p>1048576) or (type(c) is int and c>output)
    result['errors']=list(dict.fromkeys(result['errors']));result['accepted']=not result['errors']
    ab.require(ab._secret_free_text(json.dumps(result,ensure_ascii=False),key),'scale_response_contains_credential')
    if isinstance(result.get('usage'),dict):
        result['usage']={k:v if type(v) is int else None for k,v in result['usage'].items()}
    if result.get('finishReason') not in ('stop','length','content_filter','tool_calls','insufficient_system_resource','aborted',None):
        result['finishReason']=None
    return result


def history_path(folder,job):
    return Path(folder)/'history'/(ab.digest(job['chain'] if job['kind']=='continuous' else job['id'])[:32]
                                 +'-t'+str(job['turn'])+'.json')


def validate_request(job,request,*,output=32768):
    fields={'model','messages','max_tokens','stream','thinking'}
    if job['mode']!='off':fields.add('reasoning_effort')
    ab.require(set(request)==fields and request['model']==material.MODEL
        and request['max_tokens']==output and request['stream'] is False,'scale_payload_protocol_changed')
    ab.require(request['thinking']=={'type':'disabled' if job['mode']=='off' else 'enabled'}
        and (job['mode']=='off' or request['reasoning_effort']==job['mode']),'scale_thinking_field_changed')
    messages=request['messages']
    ab.require(isinstance(messages,list) and len(messages)>=2 and messages[0]['role']=='system'
        and all(isinstance(x.get('content'),str) for x in messages)
        and all(x.get('role') in ('user','assistant') for x in messages[1:]),'scale_payload_messages')


def request_for(folder,job,templates,ledger):
    template=templates[job['template']]
    ab.require((template['arm'],template['scene'],template['turn'])==(job['arm'],job['scene'],job['turn']),
               'template_identity_changed')
    if job['kind']=='fixed':
        history=copy.deepcopy(template['fixedPrefix']);previous_hash=ab.digest(history)
    elif job['turn']==1:
        history=[];previous_hash=ab.digest([])
    else:
        previous=dict(job,turn=job['turn']-1)
        path=history_path(folder,previous)
        carry=getattr(ledger,'carry',None)
        if not path.exists() and carry and job['chain']+'/t'+str(job['turn']-1) in carry['done']:
            origin=carry.get('doneSources',{}).get(job['chain']+'/t'+str(job['turn']-1),carry['parent'])
            path=history_path(Path(carry['root'])/origin,previous)
        saved=ab.read_json(path,4_000_000)
        expected=ledger.done[job['chain']+'/t'+str(job['turn']-1)]['historySHA256']
        ab.require(ab.digest(saved)==expected and saved['chain']==job['chain']
                   and saved['throughTurn']==job['turn']-1,'scale_cross_chain_or_modified_history')
        history=saved['messages'];previous_hash=expected
        ab.require(len(history)==2*(job['turn']-1),'scale_history_count')
    ab.require(all(m.get('role') in ('user','assistant') and isinstance(m.get('content'),str) for m in history),
               'scale_history_shape')
    request=material.envelope(template,job['mode'],history)
    output=getattr(ledger,'output',32768);request['max_tokens']=output
    validate_request(job,request,output=output)
    ab.require(len(json.dumps(request,ensure_ascii=False).encode())<=2_000_000,'scale_request_bytes')
    return request,history,previous_hash


def commit_history(folder,job,history,request,result):
    saved=dict(chain=job['chain'],throughTurn=job['turn'],
               messages=[*history,copy.deepcopy(request['messages'][-1]),dict(role='assistant',content=result['content'])])
    path=history_path(folder,job);ab.write_new(path,saved)
    reloaded=ab.read_json(path,4_000_000)
    ab.require(reloaded==saved and reloaded['messages'][-1]['content']==result['content'],'scale_reload_changed_body')
    return ab.digest(reloaded)


def atomic_status(folder,value):
    target=Path(folder)/'status.json';temp=Path(folder)/'status.pending'
    with temp.open('w',encoding='utf-8') as f:
        json.dump(value,f,ensure_ascii=False,indent=2);f.flush();os.fsync(f.fileno())
    os.replace(temp,target)


def key_source_metadata():
    stat=credential.KEY_PATH.stat()
    return dict(pathSHA256=ab.digest(str(credential.KEY_PATH.resolve())),mtimeNs=stat.st_mtime_ns,size=stat.st_size)


def verify_pilot(folder,plan,templates,ledger):
    by_id={j['id']:j for j in plan['jobs']};groups={}
    for identifier in plan['pilotIds']:
        job=by_id[identifier];name=ab.digest(identifier)[:32]
        carry=plan.get('carry');old=carry and identifier in carry['done']
        source=Path(carry['root'])/carry['parent'] if old else Path(folder)
        request=ab.read_json(source/'requests'/(name+'.json'),4_000_000)
        response=ab.read_json(source/'responses'/(name+'.json'),4_000_000)
        expected,_,_=request_for(folder,job,templates,ledger)
        if old:expected['max_tokens']=32768
        ab.require(request==expected and ab.digest(request)==response['requestSHA256']
            ==ledger.done[identifier]['requestSHA256'],'pilot_request_or_history_mismatch')
        budget.cost(response,output=ledger.output)
        groups[job['condition']]=groups.get(job['condition'],0)+1
    ab.require(set(groups)==set(material.CONDITIONS) and all(n==6 for n in groups.values()),'pilot_six_conditions')
    return dict(configurationHistoryAccountingPassed=True,groups=groups,requests=36,
                naturalnessAccepted=False,additionalProbeCalls=0)


def run(root,folder,*,fixture=False,reader=None,post=None,currency_get=None,clock=None,timer=None,waiter=None):
    root=Path(root);folder=ab.contained(root,folder);clock=clock or time.time;timer=timer or time.monotonic
    plan,grant=context(root,folder,clock(),fixture=fixture)
    carry=plan.get('carry');selected=profile(carry);output=selected.OUTPUT if carry else 32768
    retrying=profile_kind(carry)=='continuous500'
    if fixture:ab.require(reader is not None and post is not None and currency_get is not None,'fixture_dependencies_required')
    else:ab.require(reader is None and post is None and currency_get is None and waiter is None,'scale_live_dependencies')
    waiter=waiter or time.sleep
    templates=ab.read_json(root/material.MATERIAL/'templates.frozen.json',8_000_000)
    reader=reader or credential.read_r19_key_once;currency_get=currency_get or ab.official_currency_bytes_once
    post=post or (lambda payload,key,gate:ab.post_bytes_once(material.ENDPOINT,payload,key,
        connect_timeout=30,read_timeout=600,total_timeout=max(1,min(900,int(material.EXPIRES-clock()))),
        send_gate=gate))
    grant_hash=file_hash(folder/'grant.json')
    key=None;key_loads=0;account_queries=0;received=set();responses_lock=__import__('threading').Lock()
    with ab.exclusive(folder):
        ledger_class=budget.Ledger;extra={}
        if retrying:
            from companion_scale_retry_budget import RetryLedger
            ledger_class=RetryLedger;extra['timer']=timer
        ledger=ledger_class(folder,plan['jobs'],plan['pilotIds'],plan['planSHA256'],clock=clock,fixture=fixture,carry=carry,**extra)
        def fresh():
            ab.require(file_hash(folder/'grant.json')==grant_hash,'scale_grant_changed')
            ab.require(plan['inputAndCodeSHA256']==pins(root,continuation=profile_kind(carry)),'scale_sources_changed_during_run')
            if carry:selected.validate(root,carry)
            ab.require(clock()<material.EXPIRES and not (folder/'CANCEL').exists(),'scale_expired_or_cancelled')
        def worker(job,request,history,previous_hash,attempt_number=None):
            identifier=ab.digest(job['id'])[:32];start=timer()
            failure_id=identifier+('-a'+str(attempt_number) if retrying else '')
            try:
                fresh()
                ab.require(not ledger.failure_signal.is_set(),'scale_stopped_before_post')
                validate_request(job,request,output=output)
                raw=network_call('model',post,request,key,lambda:ledger.post_admission(job))
                with responses_lock:received.add(job['id'])
                with ledger.lock:
                    result=audit(raw,job['mode'],key,output=output)
                    if not result['accepted']:
                        ledger.fail(job,'response_invalid',assumptions_unverified=result['exposureAssumptionsUnverified'])
                elapsed=timer()-start
                ab.require(type(elapsed) in (int,float) and math.isfinite(elapsed) and elapsed>=0,'scale_clock_invalid')
                result.update(latencySeconds=elapsed,requestSHA256=ab.digest(request),
                    previousHistorySHA256=previous_hash,effectiveFields={k:v for k,v in request.items() if k!='messages'})
                ab.write_new(folder/'responses'/(identifier+'.json'),result)
                if not result['accepted']:return
                committed=commit_history(folder,job,history,request,result)
                ledger.success(job,result,committed)
            except BaseException as error:
                diagnostic=ab.failure_record(error,'transport',secret=key);diagnostic['latencySeconds']=timer()-start
                path=folder/'failures'/(failure_id+'.json')
                pure500=retrying and isinstance(error,ab.HttpStatusDenied) and ledger.retryable_http500(error.diagnostic)
                if pure500:
                    diagnostic['candidateRetryBeforePersistence']=ledger.before_http500_diagnostic(job)
                    try:ab.write_new(path,diagnostic)
                    except BaseException:
                        ledger.stop('http500_diagnostic_persistence_failure');raise
                    ledger.http500_failure(job,path)
                else:
                    ledger.fail(job,'transport_context_or_persistence_failure')
                    ab.write_new(path,diagnostic)
        try:
            fresh()
            metadata_before=None if fixture else key_source_metadata()
            ab.write_new(folder/'credential-load-started.json',dict(loadAttempts=1,valuesPersisted=False))
            key_loads=1;key,public=reader()
            ab.require(isinstance(key,str) and 8<=len(key)<=4096,'scale_key_unavailable')
            ab.require(ab._secret_free_text(json.dumps(public,ensure_ascii=False),key),'scale_metadata_key_echo')
            ab.write_new(folder/'configuration.nonsecret.json',public)
            prior=ab.read_json(root/PRIOR_METADATA)
            reused=False
            if not fixture:
                reused=key_source_metadata()==metadata_before==prior['credentialFileMetadata']
                if retrying:ab.require(reused,'continuous_cny_source_changed_no_get_authorized')
            if reused:
                currency=ab.read_json(root/CURRENCY_SOURCE)
                ab.require(currency.get('currency')=='CNY','scale_prior_currency_invalid')
                currency=dict(currency='CNY',evidence='unchanged_R19_source_metadata_and_prior_official_CNY',
                              newAccountQueries=0,cryptographicKeyIdentityClaimed=False)
            else:
                account_queries=1
                currency=credential.currency_only(network_call('currency',currency_get,key))
                currency.update(newAccountQueries=1)
            ab.write_new(folder/'currency.json',currency)
            with ThreadPoolExecutor(max_workers=3,thread_name_prefix='on1-scale') as pool:
                futures={}
                try:
                    while True:
                        if clock()>=material.EXPIRES or (folder/'CANCEL').exists():
                            ledger.stop('time_exhausted_or_cancelled')
                        while len(futures)<3 and not ledger.failure_signal.is_set():
                            candidate=next((j for j in plan['jobs'] if ledger.eligible(j)),None)
                            if candidate is None:break
                            try:
                                fresh()
                                request,history,prior_hash=request_for(folder,candidate,templates,ledger)
                                identifier=ab.digest(candidate['id'])[:32]
                                canonical=folder/'requests'/(identifier+'.json');number=None
                                if retrying:
                                    number=ledger.next_attempt(candidate)
                                    if canonical.exists():ab.require(ab.read_json(canonical,4_000_000)==request,'retry_request_changed')
                                    else:ab.write_new(canonical,request)
                                    ab.write_new(folder/'requests'/(identifier+'-a'+str(number)+'.json'),request)
                                else:ab.write_new(canonical,request)
                                ledger.reserve(candidate,ab.digest(request),prior_hash)
                                if ledger.failure_signal.is_set():
                                    ledger.fail(candidate,'stopped_before_dispatch');break
                                future=pool.submit(worker,candidate,request,history,prior_hash,number)
                                futures[future]=candidate
                            except BaseException as error:
                                ledger.stop('dispatch_context_budget_or_persistence_failure')
                                if candidate['id'] in ledger.pending:ledger.fail(candidate,'dispatch_failed')
                                ab.write_new(folder/'dispatch-failure.json',ab.failure_record(error,'preflight',secret=key))
                                break
                        atomic_status(folder,dict(attempts=ledger.attempts,completed=len(ledger.done),
                            inFlight=len(ledger.pending),unknown=len(ledger.unknown),stopped=ledger.stopped,
                            reason=ledger.reason,pilotPassed=ledger.pilot_released,
                            spentUpperMicrounits=ledger.spent,heldMicrounits=ledger.held(),
                            retryWaitCount=len(getattr(ledger,'retry_waiting',{}))))
                        if not futures:
                            if ledger.stopped or ledger.failure_signal.is_set() or len(ledger.done)==ledger.target:break
                            if not ledger.pilot_released and len(ledger.done)==36:
                                summary=verify_pilot(folder,plan,templates,ledger)
                                ab.write_new(folder/'pilot-summary.json',summary)
                                proof=ledger.pilot_close()
                                ab.write_new(folder/'pilot-check.json',proof)
                                fresh();ledger.pilot_release(proof)
                                print(json.dumps(dict(phase='pilot_passed',attempts=ledger.attempts,completed=36,
                                    outputCap=output,inheritedSuccesses=len(carry['done']) if carry else 0,spent=ledger.spent)),flush=True)
                                continue
                            if retrying and ledger.retry_waiting:
                                # Poll cancel/deadline each second; never sleep through a 20s retry gate.
                                waiter(1);continue
                            ledger.stop('no_eligible_job');break
                        done,_=wait(futures,timeout=1,return_when=FIRST_COMPLETED)
                        for future in done:
                            job=futures.pop(future)
                            try:future.result()
                            except BaseException as error:
                                ledger.fail(job,'worker_or_storage_failure')
                                path=folder/'failures'/(ab.digest(job['id'])[:32]+'-outer.json')
                                ab.write_new(path,ab.failure_record(error,'runtime',secret=key))
                except BaseException as error:
                    # Stop is recorded while the executor is still open. Only then drain.
                    ledger.stop('scheduler_failure')
                    ab.write_new(folder/'scheduler-failure.json',ab.failure_record(error,'runtime',secret=key))
                finally:
                    for future,job in list(futures.items()):
                        try:future.result()
                        except BaseException as error:
                            ledger.fail(job,'worker_or_storage_failure_during_drain')
                            ab.write_new(folder/'failures'/(ab.digest(job['id'])[:32]+'-drain.json'),
                                         ab.failure_record(error,'runtime',secret=key))
        except BaseException as error:
            ledger.stop('preflight_or_runtime_failure')
            ab.write_new(folder/'failure.json',ab.failure_record(error,'runtime',secret=key))
        finally:key=None
        finished=ledger.finish()
        finished.update(credentialLoads=key_loads,accountQueries=account_queries,
                        responsesReceived=len(received),realQqMessages=0,hiddenReasoningPersisted=False)
        ab.write_new(folder/'receipt.json',finished)
        atomic_status(folder,dict(finished,state='completed' if finished['completed']==ledger.target else 'stopped'))
        return finished
