"""One shared, persistent reservation ledger for at most three concurrent requests."""
import copy
from contextlib import contextmanager
import hashlib
from pathlib import Path
import threading
import time

import companion_ab_experiment as ab
import companion_scale_materials as material

MAX_CALLS,MAX_ACTIVE,OUTPUT,INPUT_OK,INPUT_GLOBAL=1152,3,32768,32768,1048576
CEILING,UNKNOWN=50000000,2359296
VERSIONS=('deepseek-flash','DeepSeek-V4.1-Flash-1017')


def profile(carry):
    if carry and carry.get('schema')=='on1-continuous-500-carry-v1':
        import companion_scale_continuous as result
    else:import companion_scale_resume as result
    return result


def cost(result,*,output=OUTPUT):
    ab.require(output in (32768,100000),'scale_output_policy_invalid')
    ab.require(result.get('accepted') is True and result.get('errors')==[],'response_not_accepted')
    ab.require(result.get('reportedModel') in VERSIONS and result.get('finishReason')=='stop','model_or_finish_invalid')
    usage=result.get('usage')
    ab.require(isinstance(usage,dict),'usage_missing')
    p,c,t=(usage.get(k) for k in ('prompt_tokens','completion_tokens','total_tokens'))
    ab.require(all(type(n) is int and n>=0 for n in (p,c,t)) and p>0 and c>0 and p+c==t,'usage_invalid')
    ab.require(p<=INPUT_OK and c<=output,'usage_limit_exceeded')
    return p*2+c*8


def replay(folder):
    """Cold read never authorizes a restart, refunds unknowns, or starts a process."""
    folder=Path(folder).resolve();binding=ab.read_json(folder/'binding.json')
    ab.require(binding['folderSHA256']==ab.digest(str(folder)),'scale_copied_ledger')
    jobs={j['id']:j for j in binding['jobs']}
    ab.require(len(jobs)==MAX_CALLS and binding['ceiling']==CEILING,'scale_binding_changed')
    carry=binding.get('carry')
    if carry and carry.get('schema')=='on1-continuous-500-carry-v1':
        from companion_scale_retry_budget import replay as retry_replay
        return retry_replay(folder,binding)
    if carry:
        import companion_scale_resume as resume
        resume.validate(carry['root'],carry)
    unknown_per_request=binding.get('unknownPerRequest',UNKNOWN)
    output=binding.get('outputCap',OUTPUT)
    target=carry['targetSuccesses'] if carry else MAX_CALLS
    state=dict(attempts=0,completed=0,spent=0,pending={},unknown={},done={},stopped=False,
               reason=None,pilotReady=False,pilotReleased=False,peakActive=0,exposureAssumptionsUnverified=False,
               admissions={},activeHTTP={},peakHTTP=0)
    state['attemptedSlots']=set()
    if carry:
        state.update(attempts=carry['attempts'],completed=len(carry['done']),spent=carry['spentMicrounits'],
            done=copy.deepcopy(carry['done']),unknown=copy.deepcopy(carry['unknown']),
            attemptedSlots=set(carry['attemptedSlots']))
    previous='0'*64;seq=0
    raw=(folder/'journal.jsonl').read_bytes()
    ab.require(not raw or raw.endswith(b'\n'),'partial_journal_never_resume')
    for line in raw.splitlines():
        event=ab.decode(line);saved=event.pop('eventSHA256',None)
        ab.require(event.get('sequence')==seq and event.get('previousSHA256')==previous
                   and saved==ab.digest(event),'scale_journal_integrity')
        previous=saved;seq+=1
        kind=event['kind'];job=event.get('job')
        if kind=='reserved':
            ab.require(not state['stopped'] and job in jobs and job not in state['done']
                and job not in state['pending'] and job not in state['unknown'],'reserve_after_stop_or_duplicate')
            ab.require(state['attempts']<MAX_CALLS and len(state['pending'])<MAX_ACTIVE,'scale_count_or_concurrency')
            ab.require(state['pilotReleased'] or job in binding['pilotIds'],'before_pilot_release')
            ab.require(not carry or job!=carry['deferred'],'deferred_attempt_cap_slot')
            spec=jobs[job]
            if spec['kind']=='continuous':
                ab.require(not any(jobs[x]['chain']==spec['chain'] for x in state['pending']),'concurrent_same_chain')
                if spec['turn']>1:
                    ab.require(spec['chain']+'/t'+str(spec['turn']-1) in state['done'],'chain_order')
            held=sum(e['heldMicrounits'] for e in (*state['pending'].values(),*state['unknown'].values()))
            ab.require(event['heldMicrounits']==unknown_per_request and state['spent']+held+unknown_per_request<=CEILING,'scale_over_reservation')
            state['pending'][job]=event;state['attempts']+=1
            state['attemptedSlots'].add(job)
            state['peakActive']=max(state['peakActive'],len(state['pending']))
        elif kind=='verified':
            ab.require(job in state['pending'],'settle_without_reserve')
            ab.require(event['requestSHA256']==state['pending'][job]['requestSHA256'],'settled_request_changed')
            expected=cost(event['accounting'],output=output)
            ab.require(event['costMicrounits']==expected and event['releasedMicrounits']==unknown_per_request-expected,'scale_refund_invalid')
            ab.require(job in state['admissions'],'success_without_http_admission')
            state['pending'].pop(job);state['activeHTTP'].pop(job,None);state['done'][job]=event
            state['completed']+=1;state['spent']+=expected
        elif kind=='unknown':
            ab.require(job in state['pending'] and event['heldMicrounits']==unknown_per_request,'unknown_without_reserve')
            state['pending'].pop(job);state['activeHTTP'].pop(job,None);state['unknown'][job]=event
            state['exposureAssumptionsUnverified'] |= event.get('exposureAssumptionsUnverified') is True
            state.update(stopped=True,reason=state['reason'] or event['reason'])
        elif kind=='stopped':
            state.update(stopped=True,reason=state['reason'] or event['reason'])
        elif kind=='post_admitted':
            ab.require(not state['stopped'] and job in state['pending'] and job not in state['admissions'],
                       'http_admitted_after_stop_or_duplicate')
            state['admissions'][job]=event;state['activeHTTP'][job]=event
            state['peakHTTP']=max(state['peakHTTP'],len(state['activeHTTP']))
            ab.require(len(state['activeHTTP'])<=3,'http_concurrency_above_three')
        elif kind=='pilot_ready':
            ab.require(not state['stopped'] and not state['pending'] and len(state['unknown'])==(len(carry['unknown']) if carry else 0)
                and state['attempts']==(carry['pilotCombinedAttempts'] if carry else 36) and state['completed']==36
                and set(state['done'])==set(binding['pilotIds']),'invalid_pilot_gate')
            state['pilotReady']=True
        elif kind=='pilot_released':
            ab.require(state['pilotReady'] and not state['stopped'] and not state['pilotReleased'],'pilot_release_invalid')
            state['pilotReleased']=True
        elif kind=='finished':
            ab.require(not state['pending'],'finish_with_inflight')
        else:raise ab.Denied('scale_unknown_event')
    held=sum(e['heldMicrounits'] for e in (*state['pending'].values(),*state['unknown'].values()))
    state.update(heldMicrounits=held,reservedExposureMicrounits=state['spent']+held,
        sequence=seq,lastEventSHA256=previous,terminal=state['stopped'] or bool(state['pending'])
            or state['completed']==target or (folder/'finished.json').exists(),supplierHardCap=False)
    return state


class Ledger:
    """Single process/three threads; cross-process claim and owner lock are external."""
    def __init__(self,folder,jobs,pilot_ids,plan_hash,*,clock=None,fixture=False,carry=None):
        self.folder=Path(folder).resolve();self.clock=clock or time.time
        self.lock=threading.RLock();self.jobs={j['id']:copy.deepcopy(j) for j in jobs}
        self.failure_signal=threading.Event()
        ab.require(len(jobs)==MAX_CALLS and len(self.jobs)==MAX_CALLS,'scale_jobs_not_1152')
        ab.require(len(pilot_ids)==36 and len(set(pilot_ids))==36 and set(pilot_ids)<=set(self.jobs),'scale_pilot_not_36')
        self.pilot=set(pilot_ids);self.pilot_ready=False;self.pilot_released=False
        self.pending={};self.unknown={};self.done={};self.attempts=0;self.spent=0
        self.carry=copy.deepcopy(carry);self.attempted_slots=set()
        self.output=OUTPUT;self.unknown_per_request=UNKNOWN;self.target=MAX_CALLS
        auth_id=material.AUTH_ID
        if carry:
            resume=profile(carry)
            resume.validate(carry['root'],carry)
            self.output=resume.OUTPUT;self.unknown_per_request=resume.UNKNOWN;self.target=carry['targetSuccesses']
            self.attempts=carry['attempts'];self.spent=carry['spentMicrounits']
            self.done=copy.deepcopy(carry['done']);self.unknown=copy.deepcopy(carry['unknown'])
            self.attempted_slots=set(carry['attemptedSlots']);auth_id=resume.AUTH_ID
        self.admissions={};self.active_http=set();self.peak_http=0
        self.stopped=False;self.reason=None;self.sequence=0;self.last='0'*64;self.peak=0
        ab.write_new(self.folder.parent/(auth_id+'.claim.json'),
            dict(folderSHA256=ab.digest(str(self.folder)),planSHA256=plan_hash))
        ab.write_new(self.folder/'binding.json',dict(schema='on1-scale-ledger-v1',fixtureOnly=fixture,
            folderSHA256=ab.digest(str(self.folder)),planSHA256=plan_hash,jobs=jobs,pilotIds=pilot_ids,
            ceiling=CEILING,unknownPerRequest=self.unknown_per_request,outputCap=self.output,
            carry=self.carry,maxActive=MAX_ACTIVE,expiresAt=material.EXPIRES))
        self.journal=self.folder/'journal.jsonl'
        with self.journal.open('xb') as f:f.flush()
        self.journal_hash=hashlib.sha256(b'').hexdigest()

    def event(self,kind,**values):
        try:
            ab.require(hashlib.sha256(self.journal.read_bytes()).hexdigest()==self.journal_hash,'scale_journal_changed')
            event=dict(kind=kind,sequence=self.sequence,previousSHA256=self.last,**values)
            digest=ab.digest(event);event['eventSHA256']=digest
            ab.append_event(self.journal,event)
        except BaseException:
            self.failure_signal.set();self.stopped=True;self.reason=self.reason or 'persistence_failure';raise
        self.sequence+=1;self.last=digest;self.journal_hash=hashlib.sha256(self.journal.read_bytes()).hexdigest()
        return event

    def stop(self,reason):
        with self.lock:
            self.failure_signal.set()
            if not self.stopped:
                self.stopped=True;self.reason=reason;self.event('stopped',reason=reason)

    def eligible(self,job):
        with self.lock:
            if self.carry and job['id']==self.carry['deferred']:return False
            if self.stopped or self.failure_signal.is_set() or job['id'] in self.done or job['id'] in self.pending or job['id'] in self.unknown:return False
            if not self.pilot_released and job['id'] not in self.pilot:return False
            if job['kind']=='continuous':
                if any(self.jobs[x]['chain']==job['chain'] for x in self.pending):return False
                if job['turn']>1 and job['chain']+'/t'+str(job['turn']-1) not in self.done:return False
            return True

    def reserve(self,job,request_hash,history_hash):
        with self.lock:
            ab.require(not self.stopped and not self.failure_signal.is_set(),'scale_batch_stopped')
            if not material.START<=self.clock()<material.EXPIRES:
                self.stop('time_exhausted');raise ab.Denied('scale_time_exhausted')
            if (self.folder/'CANCEL').exists():
                self.stop('user_cancelled');raise ab.Denied('scale_cancelled')
            ab.require(job==self.jobs.get(job['id']),'scale_job_changed')
            ab.require(self.eligible(job),'scale_job_not_ready_or_duplicate')
            ab.require(self.attempts<MAX_CALLS and len(self.pending)<MAX_ACTIVE,'scale_capacity')
            held=self.held()
            if self.spent+held+self.unknown_per_request>CEILING:
                self.stop('budget_exhausted');raise ab.Denied('scale_budget_exhausted')
            event=self.event('reserved',job=job['id'],requestSHA256=request_hash,historySHA256=history_hash,
                             heldMicrounits=self.unknown_per_request)
            self.pending[job['id']]=event;self.attempts+=1;self.peak=max(self.peak,len(self.pending))
            self.attempted_slots.add(job['id'])
            return event

    def success(self,job,result,history_hash):
        with self.lock:
            ab.require(job['id'] in self.pending and job['id'] in self.admissions,'scale_result_not_admitted')
            try:paid=cost(result,output=self.output)
            except ab.Denied:
                self.fail(job,'accounting_or_response_invalid');raise
            accounting={k:copy.deepcopy(result[k]) for k in ('accepted','errors','reportedModel','finishReason','usage')}
            event=self.event('verified',job=job['id'],costMicrounits=paid,releasedMicrounits=self.unknown_per_request-paid,
                accounting=accounting,historySHA256=history_hash,
                requestSHA256=self.pending[job['id']]['requestSHA256'])
            self.pending.pop(job['id']);self.active_http.discard(job['id'])
            self.done[job['id']]=event;self.spent+=paid

    def fail(self,job,reason,*,assumptions_unverified=False):
        with self.lock:
            self.failure_signal.set()
            if job['id'] not in self.pending:
                self.stop(reason);return
            self.stopped=True;self.reason=self.reason or reason
            event=self.event('unknown',job=job['id'],heldMicrounits=self.unknown_per_request,reason=reason,
                             exposureAssumptionsUnverified=assumptions_unverified)
            self.pending.pop(job['id']);self.active_http.discard(job['id']);self.unknown[job['id']]=event

    @contextmanager
    def post_admission(self,job):
        """Linearization point: fsynced admission + HTTP send under the stop lock.

        Yield encloses only connection.request(), never TLS or getresponse/read.
        An admitted request is already non-retractable; stop drains it. Reserved
        workers not admitted before stop cannot acquire this gate.
        """
        with self.lock:
            ab.require(not self.stopped and not self.failure_signal.is_set(),'scale_stopped_before_http_admission')
            if self.clock()>=material.EXPIRES or (self.folder/'CANCEL').exists():
                self.stop('send_window_closed');raise ab.Denied('scale_send_window_closed')
            ab.require(job['id'] in self.pending and job['id'] not in self.admissions,'scale_duplicate_http_admission')
            event=self.event('post_admitted',job=job['id'])
            self.admissions[job['id']]=event;self.active_http.add(job['id'])
            self.peak_http=max(self.peak_http,len(self.active_http))
            try:yield
            except BaseException:
                self.fail(job,'http_send_failed');raise

    def pilot_close(self):
        with self.lock:
            ab.require(not self.stopped and not self.pending and len(self.unknown)==(len(self.carry['unknown']) if self.carry else 0)
                       and self.attempts==(self.carry['pilotCombinedAttempts'] if self.carry else 36)
                       and self.pilot==set(self.done),'scale_pilot_incomplete')
            self.event('pilot_ready');self.pilot_ready=True
            return dict(planSHA256=ab.read_json(self.folder/'binding.json')['planSHA256'],
                        verifiedPilotSHA256=ab.digest(self.done),attempts=self.attempts,completed=36,
                        interpretation='configuration_accounting_history_only_not_naturalness_acceptance')

    def pilot_release(self,record):
        with self.lock:
            ab.require(self.pilot_ready and not self.stopped and not self.pilot_released,'scale_release_not_ready')
            expected=dict(planSHA256=ab.read_json(self.folder/'binding.json')['planSHA256'],
                          verifiedPilotSHA256=ab.digest(self.done),attempts=self.attempts,completed=36,
                          interpretation='configuration_accounting_history_only_not_naturalness_acceptance')
            ab.require(record==expected,'scale_release_scope_mismatch')
            self.event('pilot_released');self.pilot_released=True

    def finish(self):
        with self.lock:
            ab.require(not self.pending,'scale_must_drain_inflight')
            self.event('finished',reason=self.reason or 'all_requested_jobs_completed')
            result=dict(attempts=self.attempts,completed=len(self.done),unknownResults=len(self.unknown),
                notAttempted=MAX_CALLS-len(self.attempted_slots),spentUpperMicrounits=self.spent,
                heldUnknownMicrounits=self.held(),
                reservedExposureMicrounits=self.spent+self.held(),
                peakInFlight=self.peak,stopped=self.stopped,reason=self.reason,
                httpAdmissions=len(self.admissions),peakHTTP=self.peak_http,
                pilotPassed=self.pilot_released,automaticRetries=0,supplierHardCap=False)
            if self.carry:result.update(newAttempts=self.attempts-self.carry['attempts'],
                newCompleted=len(self.done)-len(self.carry['done']),retainedOldUnknownResults=len(self.carry['unknown']),
                outputCap=self.output,deferredForTotalAttemptCap=self.carry['deferred'])
            ab.write_new(self.folder/'finished.json',result)
            return result

    def held(self):
        return sum(e['heldMicrounits'] for e in (*self.pending.values(),*self.unknown.values()))
