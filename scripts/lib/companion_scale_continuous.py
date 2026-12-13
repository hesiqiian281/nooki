"""Frozen repeat-zero six-turn completion; only HTTP500 has one bounded retry."""
import copy
from pathlib import Path
import companion_ab_experiment as ab
import companion_scale_resume as previous

RUN_NAME='on1-continuous-500-20261110-081608'
AUTH_ID='on1continuous50020261110081608'
STAGE='.runtime-cache/companion-scale-review/on1-continuous-500-20261110'
INTAKE=STAGE+'/intake.json'
PARENT='.runtime-cache/companion-ab-experiment/'+previous.RUN_NAME
OUTPUT=100000
UNKNOWN=2897152
NEW_ATTEMPTS=637
FAILED='continuous/S04/r0/O/off/t2'


def carry(root):
    import companion_scale_budget as budget
    root=Path(root).resolve();intake=ab.read_json(root/INTAKE,4_000_000)
    for name,sha in intake['ancestorFilesSHA256'].items():
        ab.require(ab.hashlib.sha256((root/name).read_bytes()).hexdigest()==sha,'continuous_ancestor_changed')
    for name,sha in intake['parentFilesSHA256'].items():
        ab.require(ab.hashlib.sha256((root/PARENT/name).read_bytes()).hexdigest()==sha,'continuous_parent_changed')
    parent_plan=ab.read_json(root/PARENT/'plan.json',12_000_000);state=budget.replay(root/PARENT)
    ab.require(state['terminal'] and not state['pending'] and state['attempts']==151 and state['completed']==149
        and len(state['unknown'])==2 and state['spent']==1155518 and state['heldMicrounits']==5256448
        and state['pilotReleased'],'continuous_parent_state_changed')
    jobs=parent_plan['jobs'];wanted=[j['id'] for j in jobs if j['kind']=='continuous' and j['repeat']==0]
    missing=set(wanted)-set(state['done'])
    ab.require(len(wanted)==432 and len(missing)==319 and FAILED in missing
        and len(set(wanted)&set(state['done']))==113,'continuous_scope_counts')
    slot_attempts={};inherited=None
    for folder in (root/previous.PARENT,root/PARENT):
        for line in (folder/'journal.jsonl').read_bytes().splitlines():
            e=ab.decode(line)
            if e['kind']=='reserved':
                slot_attempts[e['job']]=slot_attempts.get(e['job'],0)+1
                if e['job']==FAILED:inherited=e
    ab.require(sum(slot_attempts.values())==151 and slot_attempts[FAILED]==1
        and sum(2-slot_attempts.get(j,0) for j in missing)==637,'continuous_retry_count')
    origins={j:(parent_plan['carry']['parent'] if j in parent_plan['carry']['done'] else PARENT) for j in state['done']}
    return dict(schema='on1-continuous-500-carry-v1',root=str(root),parent=PARENT,
        parentPlanSHA256=parent_plan['planSHA256'],parentFilesSHA256=copy.deepcopy(intake['parentFilesSHA256']),
        ancestorFilesSHA256=copy.deepcopy(intake['ancestorFilesSHA256']),
        attempts=151,spentMicrounits=1155518,done=copy.deepcopy(state['done']),doneSources=origins,
        unknown={'parent::'+k:copy.deepcopy(v) for k,v in state['unknown'].items()},
        attemptedSlots=sorted(state['attemptedSlots']),slotAttempts=slot_attempts,requestedIds=wanted,
        retry=FAILED,deferred=None,maxNewAttempts=637,outputCap=100000,unknownPerRequest=UNKNOWN,
        inheritedRetryRequestSHA256=inherited['requestSHA256'],
        inheritedRetryPreviousHistorySHA256=inherited['historySHA256'],
        targetSuccesses=468,pilotAlreadyReleased=True,oldUnknownRetainedMicrounits=5256448,
        http500DelaySeconds=20,maxAttemptsPerSlot=2,sdkRetries=0)


def validate(root,value):
    ab.require(value==carry(root),'continuous_carry_or_scope_changed');return value
