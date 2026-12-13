"""Run synthetic budget proofs only. No live sender, key reader or app imports."""
import json
import os
from pathlib import Path
import sys
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-modes-prep-20261110-24c57f438a'


if __name__=='__main__':
    if sys.argv[1:]:
        print(json.dumps(dict(state='denied',code='offline_proof_only',calls=0,keyReads=0)));raise SystemExit(2)
    sys.dont_write_bytecode=True
    stage=DEST/('budget-proof-'+uuid.uuid4().hex[:10]);stage.mkdir()
    sys.pycache_prefix=str(stage/'unused-bytecode')
    def audit(event,args):
        if event in {'socket.getaddrinfo','socket.connect','socket.sendto','subprocess.Popen'}:
            raise RuntimeError('budget_proof_external_action_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            if path.is_relative_to(stage):return
            mode=args[1] if len(args)>1 and isinstance(args[1],str) else ''
            flags=args[2] if len(args)>2 and isinstance(args[2],int) else 0
            if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
                raise RuntimeError('budget_proof_write_outside_owned')
            if any(path.is_relative_to(Path(prefix).resolve()) for prefix in (sys.prefix,sys.base_prefix)):return
            if path.suffix=='.py' and (path.is_relative_to(ROOT/'engine') or path.is_relative_to(ROOT/'scripts')):return
            raise RuntimeError('budget_proof_unlisted_read')
    sys.addaudithook(audit)
    guards={}
    for name,event,args in [('network','socket.connect',(None,('127.0.0.1',18281))),
        ('privateEnv','open',(str(ROOT/'engine/.env'),'r',0)),('child','subprocess.Popen',('fixture-never-run',))]:
        try:sys.audit(event,*args)
        except RuntimeError:guards[name]=True
        else:raise RuntimeError('guard_probe_failed')
    sys.path[:0]=[str(ROOT/'scripts/lib'),str(ROOT/'engine')]
    import test_companion_on1_modes_budget as tests
    tests.OWNED_ROOT=stage
    with (stage/'test.log').open('w',encoding='utf-8') as log:
        result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(tests.BudgetTests))
    report=dict(stage=stage.relative_to(ROOT).as_posix(),tests=result.testsRun,failures=len(result.failures),
        errors=len(result.errors),skips=len(result.skipped),exitCode=0 if result.wasSuccessful() else 1,
        reservedMathematicalCNY='5.177344',proposedCeilingCNY='5.18',goodInputLimit=32768,
        exceptionalInputReservation=1048576,outputCap=8192,maxAttempts=24,realCalls=0,keyReads=0,
        fixtureLedgerOnly=True,liveSenderAttached=False,supplierHardCap=False,userModeSelected=False)
    report['guards']=guards
    (stage/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report));raise SystemExit(report['exitCode'])
