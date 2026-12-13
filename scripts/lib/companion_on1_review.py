"""O/current card versus unchanged N1: offline-only experiment support."""
import copy
import re

import companion_ab_experiment as ab
import companion_dsh_review as prior

MODEL, ENDPOINT = prior.MODEL, prior.ENDPOINT
REPORTED_MODELS = (MODEL, 'DeepSeek-V4.1-Flash-1017')
MAX_REQUESTS, MAX_OUTPUT = 12, 1200
O_SHA = '7e67054956676331a4de1fed36f506f36f2d74c6ab4e89f4a827fa3a50ce0511'
N1_SHA = '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2'


def experimental_envelope(handler_payload):
    result = copy.deepcopy(handler_payload)
    ab.require(result['model'] == MODEL and result['max_tokens'] == 1200 and result['stream'] is False,
               'on1_handler_limits_changed')
    ab.require(result.get('temperature')==1.05,'on1_temperature_changed')
    for key in ('top_p','frequency_penalty','presence_penalty'):
        result.pop(key,None)
    result['thinking'] = {'type':'disabled'}
    ab.require(not set(result)-{'model','messages','max_tokens','stream','thinking','temperature'}, 'on1_protocol_unexpected')
    return result


def audit_pair(o,n1,o_text,n1_text,o_sample,n1_sample,o_anchor,n1_anchor):
    expected=copy.deepcopy(o);text=expected['messages'][0]['content']
    ab.require(text.count(o_text)==1 and n1['messages'][0]['content'].count(n1_text)==1,'on1_main_count')
    text=text.replace(o_text,n1_text,1)
    if o_sample:
        ab.require(text.count(o_sample)==1,'on1_sample_count')
        text=text.replace(o_sample,n1_sample,1) if n1_sample else text.replace(o_sample+'\n\n','',1)
    else:ab.require(not n1_sample,'on1_unplanned_new_sample')
    if o_anchor:
        ab.require(bool(n1_anchor) and text.count(o_anchor)==1,'on1_anchor_count')
        text=text.replace(o_anchor,n1_anchor,1)
    else:ab.require(not n1_anchor,'on1_unplanned_new_anchor')
    expected['messages'][0]['content']=text
    ab.require(expected==n1,'on1_outside_persona_package_drift')
    return dict(onlyDeclaredPersonaPackageChanges=True,mainFragmentChanged=True,
        auxiliarySampleChanged=o_sample!=n1_sample,periodicAnchorChanged=o_anchor!=n1_anchor,
        sameNonSystemMessages=o['messages'][1:]==n1['messages'][1:],
        sameParameters={k:v for k,v in o.items() if k!='messages'}=={k:v for k,v in n1.items() if k!='messages'})


def response_audit(raw):
    try: parsed=ab.decode(raw)
    except ab.Denied:return prior.response_audit(raw)
    declared=parsed.get('model') if isinstance(parsed,dict) else None
    expected=declared if declared in REPORTED_MODELS else MODEL
    result=prior.response_audit(raw,expected_model=expected,max_output=MAX_OUTPUT)
    result['requestedModel']=MODEL
    fp=parsed.get('system_fingerprint') if isinstance(parsed,dict) else None
    result['systemFingerprint']=None
    result['systemFingerprintState']='missing_or_null'
    if fp is not None:
        if isinstance(fp,str) and re.fullmatch(r'[A-Za-z0-9_.:/-]{1,160}',fp):
            result['systemFingerprint']=fp;result['systemFingerprintState']='reported'
        else:result['errors'].append('fingerprint_invalid')
    usage=parsed.get('usage') if isinstance(parsed,dict) else None
    detail=usage.get('completion_tokens_details') if isinstance(usage,dict) else None
    reasoning=detail.get('reasoning_tokens') if isinstance(detail,dict) else None
    result['reportedReasoningTokens']=reasoning
    if reasoning is not None:
        if type(reasoning) is not int or reasoning<0:result['errors'].append('reasoning_usage_invalid')
        elif reasoning>0:result['errors'].append('reasoning_generated_despite_disabled')
    if result['reasoningContentPresent']:result['errors'].append('reasoning_generated_despite_disabled')
    result['errors']=list(dict.fromkeys(result['errors']));result['accepted']=not result['errors']
    return result


def approval_policy(plan,approval,review,now):
    ab.require(plan.get('limits')==dict(maxRequests=12,maxOutputTokens=1200,maxTotalOutputTokens=14400,retries=0),
               'on1_limits_changed')
    ab.require(len(plan.get('jobIds',[]))==12 and len(set(plan['jobIds']))==12,'on1_jobs_changed')
    ab.require(approval.get('model')==MODEL and approval.get('endpoint')==ENDPOINT,'on1_route_changed')
    return ab.validate_approval(plan,approval,review,now,max_requests=12,max_output=1200)


def audit_fixture_stream(stream):
    iterator=iter(stream);records=[]
    while len(records)<MAX_REQUESTS:
        try:raw=next(iterator)
        except StopIteration:return dict(stopped=False,records=records,attempts=len(records))
        result=response_audit(raw);records.append(result)
        if not result['accepted']:return dict(stopped=True,records=records,attempts=len(records))
    return dict(stopped=True,reason='quota_exhausted',records=records,attempts=len(records))
