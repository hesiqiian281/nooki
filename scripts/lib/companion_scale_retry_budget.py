"""Narrow extension of the shared ledger: durable HTTP500-only delayed retries."""
import copy
from contextlib import contextmanager
import hashlib
from pathlib import Path
import time
import companion_ab_experiment as ab
import companion_scale_budget as base
import companion_scale_materials as material


def retryable_http500(diagnostic):
    if type(diagnostic.get('httpStatus')) is not int or diagnostic['httpStatus']!=500:return False
    if any(k in diagnostic for k in ('cleanupFailure','bodyReadFailure')):return False
    codes=diagnostic.get('errorCodes',{})
    allowed={500,'server_error','api_error','overloaded_error','INTERNAL','UNKNOWN'}
    return isinstance(codes,dict) and all(type(v) in (int,str) and v in allowed for v in codes.values())


class RetryLedger(base.Ledger):
    retryable_http500=staticmethod(retryable_http500)
    def __init__(self,*args,timer=None,**kwargs):
        super().__init__(*args,**kwargs)
        self.timer=timer or time.monotonic;self.allowed=set(self.carry['requestedIds'])
        self.slot_attempts=copy.deepcopy(self.carry['slotAttempts']);self.retry_waiting={}
        self.pilot_ready=True;self.pilot_released=True;self.retry_dispatches=0
        self.assumptions_unverified=False
        self._wait(self.carry['retry'],inherited=True)

    def _wait(self,job,*,inherited=False):
        now=self.clock();mono=self.timer()
        self.event('inherited_retry_wait',job=job,observedAt=now,readyAt=now+20) if inherited else None
        self.retry_waiting[job]=dict(observedAt=now,readyAt=now+20,monotonicStart=mono,inherited=inherited)
        if inherited:self.retry_waiting[job].update(requestSHA256=self.carry['inheritedRetryRequestSHA256'],
            historySHA256=self.carry['inheritedRetryPreviousHistorySHA256'])

    def next_attempt(self,job):return self.slot_attempts.get(job['id'],0)+1

    def _ready(self,waiting):
        return self.clock()>=waiting['readyAt'] and self.timer()-waiting['monotonicStart']>=20

    def eligible(self,job):
        with self.lock:
            initial=self.retry_waiting.get(self.carry['retry'])
            if initial and initial['inherited'] and not self._ready(initial):return False
            waiting=self.retry_waiting.get(job['id'])
            if job['id'] not in self.allowed or (waiting and not self._ready(waiting)):return False
            return super().eligible(job)

    def reserve(self,job,request_hash,history_hash):
        with self.lock:
            ab.require(not self.stopped and not self.failure_signal.is_set(),'retry_batch_stopped')
            if not material.START<=self.clock()<material.EXPIRES or (self.folder/'CANCEL').exists():
                self.stop('cancelled_or_expired');raise ab.Denied('retry_cancelled_or_expired')
            ab.require(job==self.jobs.get(job['id']) and self.eligible(job),'retry_job_not_ready')
            ab.require(self.attempts<min(1152,self.carry['attempts']+637) and len(self.pending)<3,'retry_count_or_concurrency')
            n=self.next_attempt(job);ab.require(n<=2,'retry_slot_attempt_limit')
            waiting=self.retry_waiting.get(job['id']);elapsed=None
            if n==2:
                ab.require(waiting is not None and self._ready(waiting),'retry_delay_not_elapsed')
                elapsed=self.timer()-waiting['monotonicStart']
                # Payload and prior history must match the failed attempt exactly.
                ab.require(request_hash==waiting['requestSHA256'] and history_hash==waiting['historySHA256'],
                           'retry_payload_or_history_changed')
            if self.spent+self.held()+self.unknown_per_request>50000000:
                self.stop('budget_exhausted');raise ab.Denied('retry_budget_exhausted')
            aid=job['id']+'#'+str(n)
            event=self.event('reserved',job=job['id'],attemptId=aid,slotAttempt=n,
                requestSHA256=request_hash,historySHA256=history_hash,heldMicrounits=self.unknown_per_request,
                reservedAt=self.clock(),waitElapsedSeconds=elapsed)
            self.pending[job['id']]=event;self.attempts+=1;self.slot_attempts[job['id']]=n
            self.attempted_slots.add(job['id']);self.peak=max(self.peak,len(self.pending))
            if n==2:self.retry_dispatches+=1;self.retry_waiting.pop(job['id'])
            return event

    @contextmanager
    def post_admission(self,job):
        with self.lock:
            ab.require(not self.stopped and not self.failure_signal.is_set(),'retry_stopped_before_post')
            if self.clock()>=material.EXPIRES or (self.folder/'CANCEL').exists():
                self.stop('cancelled_or_expired');raise ab.Denied('retry_cancelled_or_expired')
            pending=self.pending[job['id']];aid=pending['attemptId']
            ab.require(aid not in self.admissions,'retry_duplicate_post')
            event=self.event('post_admitted',job=job['id'],attemptId=aid)
            self.admissions[aid]=event;self.active_http.add(aid);self.peak_http=max(self.peak_http,len(self.active_http))
            try:yield
            except BaseException:self.fail(job,'http_send_failed');raise

    def success(self,job,result,history_hash):
        with self.lock:
            pending=self.pending[job['id']];aid=pending['attemptId']
            ab.require(aid in self.admissions,'retry_result_not_admitted')
            try:paid=base.cost(result,output=100000)
            except ab.Denied:self.fail(job,'response_or_accounting_invalid');raise
            event=self.event('verified',job=job['id'],attemptId=aid,costMicrounits=paid,
                releasedMicrounits=self.unknown_per_request-paid,
                accounting={k:copy.deepcopy(result[k]) for k in ('accepted','errors','reportedModel','finishReason','usage')},
                historySHA256=history_hash,requestSHA256=pending['requestSHA256'])
            self.pending.pop(job['id']);self.active_http.discard(aid);self.done[job['id']]=event;self.spent+=paid

    def _retire(self,job,reason,*,retry=False,failure_file=None,assumptions_unverified=False):
        pending=self.pending[job['id']];aid=pending['attemptId'];now=self.clock()
        extra={}
        if failure_file is not None:
            path=ab.contained(self.folder,failure_file)
            extra=dict(failureFile=path.relative_to(self.folder).as_posix(),failureSHA256=hashlib.sha256(path.read_bytes()).hexdigest())
        event=self.event('retryable500' if retry else 'unknown',job=job['id'],attemptId=aid,
            heldMicrounits=self.unknown_per_request,reason=reason,observedAt=now,
            readyAt=now+20 if retry else None,exposureAssumptionsUnverified=assumptions_unverified,**extra)
        self.pending.pop(job['id']);self.active_http.discard(aid);self.unknown[aid]=event
        self.assumptions_unverified |= assumptions_unverified
        if retry:
            self._wait(job['id']);self.retry_waiting[job['id']].update(
                requestSHA256=pending['requestSHA256'],historySHA256=pending['historySHA256'])
        else:self.failure_signal.set();self.stopped=True;self.reason=self.reason or reason

    def http500_failure(self,job,failure_file):
        with self.lock:
            diag=ab.read_json(failure_file)
            ab.require(retryable_http500(diag.get('diagnostic',{})),'retry_only_pure_http500')
            allowed=(not self.stopped and not self.failure_signal.is_set() and self.clock()<material.EXPIRES
                and not (self.folder/'CANCEL').exists() and self.slot_attempts[job['id']]<2)
            self._retire(job,'http500_wait20_retry_once' if allowed else 'http500_retry_exhausted_or_cancelled',
                retry=allowed,failure_file=failure_file)

    def before_http500_diagnostic(self,job):
        """Seal a terminal 500 under the POST lock before any diagnostic I/O."""
        with self.lock:
            terminal=(self.stopped or self.failure_signal.is_set() or self.clock()>=material.EXPIRES
                or (self.folder/'CANCEL').exists() or self.slot_attempts[job['id']]>=2)
            if terminal:self.stop('http500_final_attempt_or_cancelled')
            return not terminal

    def fail(self,job,reason,*,assumptions_unverified=False):
        with self.lock:
            if job['id'] not in self.pending:self.stop(reason);return
            self._retire(job,reason,assumptions_unverified=assumptions_unverified)

    def finish(self):
        with self.lock:
            ab.require(not self.pending,'retry_drain_required')
            self.event('finished',reason=self.reason or 'all_repeat0_continuous_completed')
            continuous=len(set(self.done)&self.allowed)
            result=dict(attempts=self.attempts,completed=len(self.done),newAttempts=self.attempts-151,
                newCompleted=len(self.done)-149,continuousCompleted=continuous,targetContinuous=432,
                requestedSlotsRemaining=432-continuous,retainedFixedSuccesses=36,
                unknownResults=len(self.unknown),notAttempted=1152-len(self.attempted_slots),
                spentUpperMicrounits=self.spent,heldUnknownMicrounits=self.held(),
                reservedExposureMicrounits=self.spent+self.held(),peakInFlight=self.peak,
                httpAdmissions=len(self.admissions),peakHTTP=self.peak_http,pilotPassed=True,
                sdkAutomaticRetries=0,boundedHttp500RetryAttempts=self.retry_dispatches,
                waitingRetriesAbandoned=len(self.retry_waiting),stopped=self.stopped,reason=self.reason,
                exposureAssumptionsUnverified=self.assumptions_unverified,
                costUpperBoundConditionsBroken=self.assumptions_unverified,
                supplierHardCap=False,futureCallsAuthorized=False)
            ab.write_new(self.folder/'finished.json',result);return result


def replay(folder,binding):
    from companion_scale_continuous import validate
    carry=binding['carry'];validate(carry['root'],carry);folder=Path(folder)
    state=dict(attempts=151,completed=149,spent=1155518,pending={},unknown=copy.deepcopy(carry['unknown']),
        done=copy.deepcopy(carry['done']),attemptedSlots=set(carry['attemptedSlots']),stopped=False,reason=None,
        admissions={},activeHTTP={},peakActive=0,peakHTTP=0,pilotReady=True,pilotReleased=True,
        exposureAssumptionsUnverified=False)
    counts=copy.deepcopy(carry['slotAttempts']);waiting={};previous='0'*64;sequence=0
    raw=(folder/'journal.jsonl').read_bytes();ab.require(not raw or raw.endswith(b'\n'),'retry_partial_journal')
    for line in raw.splitlines():
        e=ab.decode(line);sha=e.pop('eventSHA256',None)
        ab.require(e['sequence']==sequence and e['previousSHA256']==previous and sha==ab.digest(e),'retry_journal_integrity')
        sequence+=1;previous=sha;k=e['kind'];job=e.get('job');aid=e.get('attemptId')
        if k=='inherited_retry_wait':
            ab.require(sequence==1 and job==carry['retry'] and e['readyAt']==e['observedAt']+20,'retry_initial_wait')
            waiting[job]=dict(e,requestSHA256=carry['inheritedRetryRequestSHA256'],
                historySHA256=carry['inheritedRetryPreviousHistorySHA256'])
        elif k=='reserved':
            ab.require(not state['stopped'] and job in carry['requestedIds'] and job not in state['done']
                and job not in state['pending'] and len(state['pending'])<3 and state['attempts']<788,'retry_invalid_reserve')
            n=counts.get(job,0)+1
            ab.require(n<=2 and e['slotAttempt']==n and aid==job+'#'+str(n),'retry_attempt_count')
            spec=next(j for j in binding['jobs'] if j['id']==job)
            ab.require(not any(x.rsplit('/t',1)[0]==spec['chain'] for x in state['pending']),'retry_chain_concurrent')
            if spec['turn']>1:ab.require(spec['chain']+'/t'+str(spec['turn']-1) in state['done'],'retry_chain_order')
            if n==2:
                w=waiting[job]
                ab.require(e['reservedAt']>=w['readyAt'] and e['waitElapsedSeconds']>=20,'retry_wait_too_short')
                if 'requestSHA256' in w:
                    ab.require(e['requestSHA256']==w['requestSHA256'] and e['historySHA256']==w['historySHA256'],'retry_changed_payload')
                waiting.pop(job)
            held=sum(x['heldMicrounits'] for x in (*state['pending'].values(),*state['unknown'].values()))
            ab.require(e['heldMicrounits']==2897152 and state['spent']+held+2897152<=50000000,'retry_budget_exceeded')
            counts[job]=n;state['pending'][job]=e;state['attempts']+=1;state['attemptedSlots'].add(job)
            state['peakActive']=max(state['peakActive'],len(state['pending']))
        elif k=='post_admitted':
            ab.require(not state['stopped'] and state['pending'][job]['attemptId']==aid and aid not in state['admissions'],'retry_post_invalid')
            state['admissions'][aid]=e;state['activeHTTP'][aid]=e;state['peakHTTP']=max(state['peakHTTP'],len(state['activeHTTP']))
        elif k=='verified':
            pending=state['pending'][job];paid=base.cost(e['accounting'],output=100000)
            ab.require(pending['attemptId']==aid and aid in state['admissions'] and e['requestSHA256']==pending['requestSHA256']
                and e['costMicrounits']==paid and e['releasedMicrounits']==2897152-paid,'retry_invalid_settlement')
            state['pending'].pop(job);state['activeHTTP'].pop(aid,None);state['done'][job]=e
            state['completed']+=1;state['spent']+=paid
        elif k in ('unknown','retryable500'):
            pending=state['pending'][job]
            ab.require(pending['attemptId']==aid and e['heldMicrounits']==2897152,'retry_unknown_invalid')
            state['pending'].pop(job);state['activeHTTP'].pop(aid,None);state['unknown'][aid]=e
            state['exposureAssumptionsUnverified'] |= e.get('exposureAssumptionsUnverified') is True
            if k=='retryable500':
                failure=ab.contained(folder,folder/e['failureFile']);diagnostic=ab.read_json(failure)
                ab.require(not state['stopped'] and counts[job]==1 and e['readyAt']==e['observedAt']+20
                    and hashlib.sha256(failure.read_bytes()).hexdigest()==e['failureSHA256']
                    and diagnostic.get('diagnostic',{}).get('httpStatus')==500,'retry_not_eligible500')
                ab.require(retryable_http500(diagnostic.get('diagnostic',{})),'retry_secondary_failure_not_allowed')
                waiting[job]=dict(e,requestSHA256=pending['requestSHA256'],historySHA256=pending['historySHA256'])
            else:state.update(stopped=True,reason=state['reason'] or e['reason'])
        elif k=='stopped':state.update(stopped=True,reason=state['reason'] or e['reason'])
        elif k=='finished':ab.require(not state['pending'],'retry_finish_inflight')
        else:raise ab.Denied('retry_unknown_event')
    held=sum(x['heldMicrounits'] for x in (*state['pending'].values(),*state['unknown'].values()))
    state.update(heldMicrounits=held,reservedExposureMicrounits=state['spent']+held,
        terminal=state['stopped'] or bool(state['pending']) or bool(waiting) or state['completed']==468 or (folder/'finished.json').exists(),
        retryWaiting=waiting,slotAttempts=counts,supplierHardCap=False)
    return state
