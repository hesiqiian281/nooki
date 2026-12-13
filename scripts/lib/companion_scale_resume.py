"""One explicit 100K continuation; the original terminal ledger is read-only."""
import copy
from pathlib import Path

import companion_ab_experiment as ab
import companion_scale_materials as material

RUN_NAME='on1-scale-100k-resume-20261110-081608'
AUTH_ID='on1scale100kresume20261110081608'
STAGE='.runtime-cache/companion-scale-review/on1-100k-resume-20261110'
INTAKE=STAGE+'/intake.json'
PARENT='.runtime-cache/companion-ab-experiment/'+material.RUN_NAME
OUTPUT=100000
UNKNOWN=2897152
NEW_ATTEMPTS=1121
PARENT_PLAN='40b4b5ac49407872a4415187fd59fd5f3f57de8d876e9702fcfdbf171c2c5d84'
FAILED='continuous/S01/r0/O/high/t2'
DEFERRED='continuous/S12/r1/O/high/t6'


def carry(root):
    from companion_scale_budget import replay
    root=Path(root).resolve();parent=root/PARENT;intake=ab.read_json(root/INTAKE,4_000_000)
    for name,expected in intake['originalFiles'].items():
        ab.require(ab.hashlib.sha256((parent/name).read_bytes()).hexdigest()==expected,'resume_parent_file_changed')
    plan=ab.read_json(parent/'plan.json',12_000_000)
    state=replay(parent)
    ab.require(plan['planSHA256']==PARENT_PLAN and plan['jobs'][-1]['id']==DEFERRED,'resume_parent_plan_changed')
    ab.require(state['terminal'] and not state['pending'] and state['attempts']==31
        and state['completed']==30 and set(state['unknown'])=={FAILED}
        and state['spent']==233896 and state['heldMicrounits']==2359296
        and not state['pilotReleased'],'resume_parent_counts_or_risk_changed')
    ab.require(state['unknown'][FAILED]['heldMicrounits']==2359296,'resume_parent_unknown_changed')
    pilot=set(plan['pilotIds'])
    ab.require(set(state['done'])<pilot and len(pilot-set(state['done']))==6,'resume_original_pilot_changed')
    return dict(schema='on1-scale-100k-carry-v1',root=str(root),parent=PARENT,parentPlanSHA256=PARENT_PLAN,
        parentFilesSHA256=copy.deepcopy(intake['originalFiles']),
        attempts=31,spentMicrounits=233896,done=copy.deepcopy(state['done']),
        unknown={'parent::'+FAILED:copy.deepcopy(state['unknown'][FAILED])},
        attemptedSlots=sorted(set(state['done'])|{FAILED}),retry=FAILED,deferred=DEFERRED,
        maxNewAttempts=NEW_ATTEMPTS,outputCap=OUTPUT,unknownPerRequest=UNKNOWN,
        targetSuccesses=1151,pilotSuccesses=36,pilotCombinedAttempts=37,
        oldUnknownRetainedMicrounits=2359296)


def validate(root,value):
    ab.require(value==carry(root),'resume_carry_or_original_evidence_changed')
    return value
