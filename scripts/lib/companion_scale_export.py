"""Read-only result aggregation; no model, credential, application or grading calls."""
from collections import defaultdict
from decimal import Decimal
import math
from pathlib import Path

import companion_ab_experiment as ab
import companion_scale_budget as budget
import companion_scale_materials as material


def percentile(values,p):
    if not values:return None
    ordered=sorted(values);position=(len(ordered)-1)*p
    low=math.floor(position);high=math.ceil(position)
    return ordered[low]+(ordered[high]-ordered[low])*(position-low)


def cny(microunits):return str(Decimal(microunits)/Decimal(1000000))


def export(root,folder):
    root=Path(root);folder=ab.contained(root,folder)
    plan=ab.read_json(folder/'plan.json',12_000_000)
    ab.require(plan['planSHA256']==ab.digest({k:v for k,v in plan.items() if k!='planSHA256'})
        ==ab.read_json(folder/'binding.json')['planSHA256'],'export_plan_integrity')
    state=budget.replay(folder)
    carry=plan.get('carry');output_cap=carry['outputCap'] if carry else 32768
    ab.require(state['terminal'] and not state['pending'],'export_only_after_drain')
    templates=ab.read_json(root/material.MATERIAL/'templates.frozen.json',8_000_000)
    output=folder/'export-v1';output.mkdir()
    review=output/'review';review.mkdir()
    jobs=plan['jobs'];units=defaultdict(list);groups={};mapping=[];revealed=[]
    attempted=state['attemptedSlots']
    events=[ab.decode(line) for line in (folder/'journal.jsonl').read_bytes().splitlines()]
    order={};attempt_rows=[];by_job={j['id']:j for j in jobs}
    if carry:
        directories={carry['parent'],*carry.get('doneSources',{}).values()}
        for directory in directories:
            source=Path(carry['root'])/directory;binding=ab.read_json(source/'binding.json',4_000_000)
            offset=(binding.get('carry') or {}).get('attempts',0)
            old_events=[ab.decode(line) for line in (source/'journal.jsonl').read_bytes().splitlines()]
            for n,e in enumerate(e for e in old_events if e['kind']=='reserved'):
                ordinal=offset+n+1
                if ordinal>order.get(e['job'],0):order[e['job']]=ordinal
                attempt_rows.append(dict(sendOrder=ordinal,job=e['job'],source=directory,
                    attemptId=e.get('attemptId'),slotAttempt=e.get('slotAttempt'),requestSHA256=e['requestSHA256']))
    order.update({e['job']:n+1+(carry['attempts'] if carry else 0)
        for n,e in enumerate(e for e in events if e['kind']=='reserved')})
    for n,e in enumerate(e for e in events if e['kind']=='reserved'):
        attempt_rows.append(dict(sendOrder=n+1+(carry['attempts'] if carry else 0),job=e['job'],source='current',
            attemptId=e.get('attemptId'),slotAttempt=e.get('slotAttempt'),requestSHA256=e['requestSHA256'],
            reservedAt=e.get('reservedAt'),waitElapsedSeconds=e.get('waitElapsedSeconds')))
    attempt_rows.sort(key=lambda e:e['sendOrder'])
    for job in jobs:
        unit=job['chain'] if job['kind']=='continuous' else job['id']
        units[unit].append(job)
        group=groups.setdefault(job['condition'],dict(planned=0,completed=0,unknown=0,notAttempted=0,
            receivedNotCommitted=0,promptTokens=0,completionTokens=0,reportedReasoningTokens=0,outputCapsCounts={},
            reasoningCountMissing=0,cacheCountMissing=0,cacheHitTokens=0,cacheMissTokens=0,
            knownPeakCostMicrounits=0,unknownHeldMicrounits=0,latencies=[],failedLatencies=[]))
        group['planned']+=1
        name=ab.digest(job['id'])[:32]
        prior=carry and job['id'] in carry['done']
        origin=carry.get('doneSources',{}).get(job['id'],carry['parent']) if prior else None
        source=Path(carry['root'])/origin if prior else folder
        path=source/'responses'/(name+'.json')
        result=ab.read_json(path,4_000_000) if path.exists() else None
        completed=job['id'] in state['done']
        if completed:
            ab.require(result is not None and ab.digest(ab.read_json(source/'requests'/(name+'.json'),4_000_000))
                ==result['requestSHA256']==state['done'][job['id']]['requestSHA256'],'export_request_integrity')
            paid=budget.cost(result,output=output_cap)
            ab.require(paid==state['done'][job['id']]['costMicrounits'],'export_cost_integrity')
            group['completed']+=1;group['knownPeakCostMicrounits']+=paid
            cap=str(result.get('effectiveFields',{}).get('max_tokens',32768 if prior or not carry else output_cap))
            group['outputCapsCounts'][cap]=group['outputCapsCounts'].get(cap,0)+1
            group['promptTokens']+=result['usage']['prompt_tokens']
            group['completionTokens']+=result['usage']['completion_tokens']
            reasoning=result.get('reportedReasoningTokens')
            if type(reasoning) is int:group['reportedReasoningTokens']+=reasoning
            else:group['reasoningCountMissing']+=1
            hit,miss=result.get('cacheHitTokens'),result.get('cacheMissTokens')
            if type(hit) is int and type(miss) is int:
                group['cacheHitTokens']+=hit;group['cacheMissTokens']+=miss
            else:group['cacheCountMissing']+=1
            group['latencies'].append(result['latencySeconds'])
            status='completed'
        elif job['id'] in attempted:
            group['unknown']+=1
            status='received_not_committed' if result is not None else 'attempted_no_visible_response'
            if result is not None:group['receivedNotCommitted']+=1
            failure=folder/'failures'/(name+'.json')
            if not failure.exists():
                candidates=sorted((folder/'failures').glob(name+'-a*.json'))
                if candidates:failure=candidates[-1]
            diagnostic=ab.read_json(failure) if failure.exists() else None
            latency=(result or diagnostic or {}).get('latencySeconds')
            if type(latency) in (int,float) and math.isfinite(latency):group['failedLatencies'].append(latency)
        else:group['notAttempted']+=1;status='not_attempted'
        current=templates[job['template']]['current']['content']
        group['unknownHeldMicrounits']+=sum(e['heldMicrounits'] for e in state['unknown'].values() if e.get('job')==job['id'])
        job['_review']=dict(turn=job['turn'],status=status,currentUserMessage=current,
            completeVisibleOutput=result.get('content') if result else None,assessment=None)
        revealed.append(dict(job=job['id'],condition=job['condition'],sendOrder=order.get(job['id']),
            outputCap=result.get('effectiveFields',{}).get('max_tokens') if result else output_cap,
            segment='retained_prior' if prior else 'current',**job['_review']))
    items=[]
    ordered=sorted(units,key=lambda u:ab.digest(dict(auth=material.AUTH_ID,unit=u)))
    for n,unit in enumerate(ordered,1):
        label='R%03d'%n;rows=sorted(units[unit],key=lambda j:j['turn']);first=rows[0]
        prefix=templates[first['template']]['fixedPrefix'] if first['kind']=='fixed' else []
        items.append(dict(label=label,kind=first['kind'],syntheticInitialPrefix=prefix,
            turns=[j['_review'] for j in rows],wholeChainAssessment=None))
        mapping.append(dict(label=label,unit=unit,condition=first['condition'],scene=first['scene'],
            repeat=first['repeat'],jobs=[dict(id=j['id'],sendOrder=order.get(j['id'])) for j in rows]))
    for value in groups.values():
        for field in ('latencies','failedLatencies'):
            values=value.pop(field)
            value[field+'Summary']=dict(count=len(values),mean=sum(values)/len(values) if values else None,
                p50=percentile(values,.5),p95=percentile(values,.95),maximum=max(values) if values else None)
        value['knownPeakCostCNY']=cny(value['knownPeakCostMicrounits'])
        value['cacheAdjustedPeakEstimateCNY']=None if value['cacheCountMissing'] else cny(
            Decimal(value['cacheHitTokens'])*Decimal('.04')+value['cacheMissTokens']*2+value['completionTokens']*8)
    metrics=dict(attempts=state['attempts'],completed=state['completed'],unknown=len(state['unknown']),
        notAttempted=1152-len(state['attemptedSlots']),peakInFlight=state['peakActive'],peakHTTP=state['peakHTTP'],
        httpAdmissions=len(state['admissions']),pilotPassed=state['pilotReleased'],reason=state['reason'],
        knownPeakCostCNY=cny(state['spent']),heldUnknownCNY=cny(state['heldMicrounits']),
        reservedExposureCNY=cny(state['reservedExposureMicrounits']),ceilingCNY='50',groups=groups,
        supplierHardCap=False,actualBillQueried=False,hiddenReasoningPersisted=False,futureCallsAuthorized=False,
        exposureAssumptionsUnverified=state.get('exposureAssumptionsUnverified',False))
    if carry:metrics.update(newAttempts=state['attempts']-carry['attempts'],newCompleted=state['completed']-len(carry['done']),
        retainedPriorUnknownCNY=cny(carry['oldUnknownRetainedMicrounits']),
        conditionChange='Prior30 output32768; continuation output100000; not a fully identical condition study',
        maxSuccessfulSlots=carry['targetSuccesses'],deferredForAttemptCap=carry['deferred'])
    if carry and carry.get('schema')=='on1-continuous-500-carry-v1':
        metrics.update(targetContinuous=432,continuousCompleted=sum(j['id'] in state['done'] for j in jobs
            if j['id'] in carry['requestedIds']),retainedFixed=36,
            conditionChange='Retain old30 output32768 and prior119 output100000; all newly sent output100000',
            sdkAutomaticRetries=0,boundedRetryPolicy='HTTP500 only, wait20s, max2 total attempts per slot')
    ab.require(sum(x['completed'] for x in groups.values())==state['completed'],'export_count_mismatch')
    ab.write_new(review/'items.json',items);ab.write_new(output/'mapping.private.json',mapping)
    ab.write_new(output/'revealed.full.json',revealed);ab.write_new(output/'metrics.json',metrics)
    ab.write_new(output/'attempts.private.json',[dict(e,condition=by_job[e['job']]['condition']) for e in attempt_rows])
    paragraphs=['# 匿名完整连续链与独立检查点\n\n准备者知分组，非独立盲评。缺失保持缺失，不补题。']
    for item in items:
        paragraphs.append('## '+item['label'])
        if item['syntheticInitialPrefix']:
            paragraphs.append('固定合成前史：\n\n'+'\n\n'.join(m['role']+'：\n'+m['content'] for m in item['syntheticInitialPrefix']))
        for row in item['turns']:
            paragraphs.append('### 轮次 '+str(row['turn'])+'\n\n状态：'+row['status']+'\n\n用户：\n'+row['currentUserMessage']
                +'\n\n助手完整可见回复：\n'+(row['completeVisibleOutput'] if row['completeVisibleOutput'] is not None else '（无可见回复）'))
    with (review/'full-transcript.md').open('x',encoding='utf-8') as f:f.write('\n\n'.join(paragraphs)+'\n')
    rubric=(root/material.MATERIAL/'review-only/rubric.json').read_text(encoding='utf-8')
    with (review/'rubric.json').open('x',encoding='utf-8') as f:f.write(rubric)
    return metrics
