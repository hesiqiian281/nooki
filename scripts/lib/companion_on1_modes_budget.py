"""Narrow offline 24-call budget ledger. No credentials, HTTP or paid authorization.

Bounds assume Flash peak prices and service-enforced 1M input / the explicitly
bound 8192 or 16384 completion profile. Not a supplier limit or authorization.
"""
import copy
from contextlib import contextmanager
import hashlib
from pathlib import Path
import time

import companion_ab_experiment as ab
import companion_dsh_review as base

COUNT, INPUT_OK, INPUT_GLOBAL, OUTPUT = 24, 32768, 1048576, 8192
INPUT_RATE, OUTPUT_RATE = 2, 8  # CNY micro-units per token; all input treated uncached.
GOOD_MAX = INPUT_OK*INPUT_RATE + OUTPUT*OUTPUT_RATE
UNKNOWN_MAX = INPUT_GLOBAL*INPUT_RATE + OUTPUT*OUTPUT_RATE
MATHEMATICAL_MAX = 23*GOOD_MAX + UNKNOWN_MAX
CEILING = 5180000
MODEL = 'deepseek-flash'
VERSIONS = (MODEL,'DeepSeek-V4.1-Flash-1017')


def limits(output_cap=OUTPUT, profile='base24'):
    ab.require(type(output_cap) is int and output_cap in (8192,16384),'unsupported_output_profile')
    ab.require(profile in ('base24','resume13-26k'),'unsupported_budget_profile')
    if profile=='resume13-26k':
        ab.require(output_cap==16384,'resume_output_changed')
        good=26624*INPUT_RATE+output_cap*OUTPUT_RATE
        unknown=INPUT_GLOBAL*INPUT_RATE+output_cap*OUTPUT_RATE
        carry=2304444
        return dict(output=output_cap,good=good,unknown=unknown,mathematical=carry+12*good+unknown,
            ceiling=6760000,count=13,inputOK=26624,carry=carry,segmentMathematical=12*good+unknown)
    good=INPUT_OK*INPUT_RATE+output_cap*OUTPUT_RATE
    unknown=INPUT_GLOBAL*INPUT_RATE+output_cap*OUTPUT_RATE
    mathematical=23*good+unknown
    return dict(output=output_cap,good=good,unknown=unknown,mathematical=mathematical,
                ceiling=((mathematical+9999)//10000)*10000)


def request_mode(request, output_cap=OUTPUT):
    ab.require(set(request) <= {'model','messages','max_tokens','stream','thinking','reasoning_effort'},'request_fields')
    ab.require(request.get('model')==MODEL and request.get('max_tokens')==output_cap and request.get('stream') is False,'request_limits')
    if request.get('thinking')=={'type':'disabled'}:
        ab.require('reasoning_effort' not in request,'off_effort_present');return 'off'
    ab.require(request.get('thinking')=={'type':'enabled'} and request.get('reasoning_effort') in ('high','max'),'enabled_mode')
    return request['reasoning_effort']


def audit_response(raw, mode, output_cap=OUTPUT, input_ok=INPUT_OK):
    try:data=ab.decode(raw)
    except ab.Denied:return dict(accepted=False,errors=['json_invalid'],exposureAssumptionsViolated=False)
    declared=data.get('model') if isinstance(data,dict) else None
    result=base.response_audit(raw,expected_model=declared if declared in VERSIONS else MODEL,
                               max_output=output_cap,input_bound=INPUT_GLOBAL)
    result['requestedModel']=MODEL
    usage=data.get('usage') if isinstance(data,dict) else None
    detail=usage.get('completion_tokens_details') if isinstance(usage,dict) else None
    reasoning=detail.get('reasoning_tokens') if isinstance(detail,dict) else None
    result['reportedReasoningTokens']=reasoning
    if reasoning is not None:
        if type(reasoning) is not int or reasoning<0:result['errors'].append('reasoning_usage_invalid')
        elif isinstance(usage,dict) and type(usage.get('completion_tokens')) is int and reasoning>usage['completion_tokens']:
            result['errors'].append('reasoning_usage_inconsistent')
    if mode=='off' and (result.get('reasoningContentPresent') or (type(reasoning) is int and reasoning>0)):
        result['errors'].append('disabled_mode_contradicted')
    p=usage.get('prompt_tokens') if isinstance(usage,dict) else None
    c=usage.get('completion_tokens') if isinstance(usage,dict) else None
    if type(p) is int and p>input_ok:
        result['errors'].append('input_above_32k_stop_whole_batch' if input_ok==INPUT_OK else 'input_above_26k_stop_segment')
    result['exposureAssumptionsViolated']=(type(p) is int and p>INPUT_GLOBAL) or (type(c) is int and c>output_cap)
    fp=data.get('system_fingerprint') if isinstance(data,dict) else None
    result['systemFingerprint']=fp if isinstance(fp,str) and len(fp)<=160 and all(32<=ord(c)<127 for c in fp) else None
    if fp is not None and result['systemFingerprint'] is None:result['errors'].append('fingerprint_invalid')
    result['fingerprintUnavailable']=result['systemFingerprint'] is None
    result['errors']=list(dict.fromkeys(result['errors']));result['accepted']=not result['errors']
    return result


def replay(folder):
    """Cold read only. It never resumes a ledger or restores available quota."""
    folder=Path(folder).resolve();binding=ab.read_json(folder/'binding.json')
    policy=limits(binding.get('outputCap',OUTPUT),binding.get('profile','base24'));unknown=policy['unknown']
    count=policy.get('count',COUNT);carry=policy.get('carry',0)
    ab.require(binding.get('carriedExposureMicrounits',0)==carry,'carried_risk_changed')
    ab.require(binding['ceilingMicrounits']==policy['ceiling'],'binding_budget_changed')
    ab.require(binding['folderSHA256']==ab.digest(str(folder)),'copied_ledger_path')
    events=[ab.decode(line) for line in (folder/'journal.jsonl').read_bytes().splitlines()]
    spent=0;attempts=0;pending=None;stopped=False;accepted=0;broken=False
    for e in events:
        ab.require(not stopped,'event_after_stop')
        kind=e.get('kind')
        if kind=='reserved':
            ab.require(pending is None and attempts<count and e['index']==attempts,'reserve_order')
            ab.require(e['job']==binding['jobs'][attempts]['id'] and e['payloadSHA256']==binding['jobs'][attempts]['sha256'],'reserved_identity')
            ab.require(e['heldMicrounits']==unknown and carry+spent+unknown<=binding['ceilingMicrounits'],'reserve_budget')
            pending=e['job'];attempts+=1
        elif kind=='verified':
            ab.require(pending==e['job'],'commit_order')
            p=ab.integer(e['promptTokens'],'verified_input',0,policy.get('inputOK',INPUT_OK))
            c=ab.integer(e['completionTokens'],'verified_output',0,policy['output'])
            cost=p*INPUT_RATE+c*OUTPUT_RATE
            ab.require(e['costUpperMicrounits']==cost and e['releasedMicrounits']==unknown-cost,'release_invalid')
            spent+=cost;accepted+=1;pending=None
        elif kind=='stopped':
            ab.require(pending==e['job'] and e['heldMicrounits']==unknown,'stop_order')
            stopped=True;broken=e.get('exposureAssumptionsViolated') is True
        else:raise ab.Denied('unknown_budget_event')
    return dict(attempts=attempts,accepted=accepted,verifiedUpperMicrounits=spent,
        heldUnknownMicrounits=unknown if pending else 0,terminal=stopped or pending is not None or attempts==count or (folder/'halt.json').exists(),
        pendingOrStopped=pending is not None,exposureAssumptionsViolated=broken,
        carriedExposureMicrounits=carry,reservedExposureMicrounits=carry+spent+(unknown if pending else 0),
        conditionalExposureUpperMicrounits=None if broken else carry+spent+(unknown if pending else 0),supplierHardCap=False)


class OfflineBudgetLedger:
    """Budget-layer counters; only an independently authorized host may send.

    Caller still needs independently bound user authorization, credential policy,
    fixed storage identity and real single-POST transport before any live use.
    """
    def __init__(self, proof_root, folder, batch_id, jobs, *, clock=None,expires_at=None,ceiling=CEILING,currency='CNY',
                 output_cap=OUTPUT,authorization_binding=None,profile='base24'):
        self.root=Path(proof_root).resolve();self.root.mkdir(parents=True,exist_ok=True)
        self.folder=ab.contained(self.root,Path(folder));self.folder.mkdir(exist_ok=True)
        self.policy=limits(output_cap,profile);self.count=self.policy.get('count',COUNT);self.carry=self.policy.get('carry',0)
        ab.require(len(jobs)==self.count and len({j['id'] for j in jobs})==self.count,'jobs_count_changed')
        stages=['off']*12+['enabled']*12 if profile=='base24' else ['off']+['enabled']*12
        ab.require([j['stage'] for j in jobs]==stages,'stage_order')
        ab.require(isinstance(batch_id,str) and batch_id.isalnum() and 1<=len(batch_id)<=80,'batch_id')
        self.jobs=copy.deepcopy(jobs);self.clock=clock or time.time
        self.expires=expires_at if expires_at is not None else self.clock()+7200
        ab.require(type(ceiling) is int and ceiling==self.policy['ceiling'] and currency=='CNY','budget_or_currency_not_this_proof')
        self.ceiling=ceiling;self.closed=False;self.index=0;self.spent=0
        entries=[]
        enabled_modes=set()
        for job in jobs:
            mode=request_mode(job['request'],output_cap)
            ab.require((job['stage']=='off')==(mode=='off'),'stage_mode_mismatch')
            if mode!='off':enabled_modes.add(mode)
            entries.append(dict(id=job['id'],sha256=ab.digest(job['request'])))
        ab.require(len(enabled_modes)==1,'mixed_enabled_strengths')
        # Fixed run identity prevents accidental new-directory or new-key restarts.
        # A new authorization root/batch identity is the future host's responsibility.
        try:
            ab.write_new(self.root/(batch_id+'.claim.json'),dict(folderSHA256=ab.digest(str(self.folder)),jobsSHA256=ab.digest(entries)))
        except FileExistsError:
            raise ab.Denied('batch_claim_exists_no_rebind') from None
        ab.write_new(self.folder/'binding.json',dict(schema='on1-budget-ledger-v2',fixtureOnly=authorization_binding is None,
            authorizationBinding=authorization_binding,outputCap=output_cap,profile=profile,
            carriedExposureMicrounits=self.carry,
            folderSHA256=ab.digest(str(self.folder)),jobs=entries,ceilingMicrounits=ceiling,
            mathematicalMaxMicrounits=self.policy['mathematical'],expiresAt=self.expires,currency=currency))
        self.journal=self.folder/'journal.jsonl'
        with self.journal.open('xb') as f:f.flush()
        self.journal_hash=hashlib.sha256(b'').hexdigest()

    @contextmanager
    def locked(self):
        try:
            with ab.exclusive(self.folder):yield
        except BaseException as error:
            self.closed=True
            try:ab.write_new(self.folder/'halt.json',dict(reasonType=type(error).__name__,neverResume=True))
            except OSError:pass  # Claim still blocks reopening if storage itself fails.
            raise

    def execute(self, job, transport):
        ab.require(not self.closed and self.index<self.count,'batch_terminal')
        with self.locked():
            try:
                ab.require(not self.closed and self.index<self.count,'batch_terminal')
                ab.require(self.clock()<self.expires,'batch_expired')
                ab.require(job==self.jobs[self.index],'job_or_payload_changed')
                mode=request_mode(job['request'],self.policy['output'])
                ab.require(hashlib.sha256(self.journal.read_bytes()).hexdigest()==self.journal_hash,'journal_changed')
                ab.require(self.carry+self.spent+self.policy['unknown']<=self.ceiling,'cannot_reserve_unknown')
            except BaseException:
                self.closed=True;raise
            # Durable reservation before invoking the transport, even if it fails.
            try:
                ab.append_event(self.journal,dict(kind='reserved',index=self.index,job=job['id'],
                    payloadSHA256=ab.digest(job['request']),heldMicrounits=self.policy['unknown']))
            except BaseException:
                self.closed=True;raise
            self.index+=1
            try:
                raw=transport(copy.deepcopy(job['request']))
                result=audit_response(raw,mode,self.policy['output'],self.policy.get('inputOK',INPUT_OK))
                if not result['accepted']:
                    self.closed=True
                    ab.append_event(self.journal,dict(kind='stopped',job=job['id'],heldMicrounits=self.policy['unknown'],
                        reasons=result['errors'],exposureAssumptionsViolated=result['exposureAssumptionsViolated']))
                    return result
                p=result['usage']['prompt_tokens'];c=result['usage']['completion_tokens'];cost=p*INPUT_RATE+c*OUTPUT_RATE
                ab.append_event(self.journal,dict(kind='verified',job=job['id'],promptTokens=p,completionTokens=c,
                    costUpperMicrounits=cost,releasedMicrounits=self.policy['unknown']-cost,
                    model=result['reportedModel'],fingerprint=result['systemFingerprint'],finish=result['finishReason']))
                self.spent+=cost
                if self.index==self.count:self.closed=True
                return result
            except BaseException as error:
                self.closed=True
                # Do not store raw exception messages or try another credential.
                ab.append_event(self.journal,dict(kind='stopped',job=job['id'],heldMicrounits=self.policy['unknown'],
                    reasons=['transport_or_interruption'],exceptionType=type(error).__name__,exposureAssumptionsViolated=False))
                raise
            finally:
                self.journal_hash=hashlib.sha256(self.journal.read_bytes()).hexdigest()
