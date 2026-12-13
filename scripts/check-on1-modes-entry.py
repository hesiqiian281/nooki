"""Offline-only integration checks. Arguments, real sockets and private files denied."""
import json
import os
from pathlib import Path
import sys
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-16384-20261110-14eff620fbb4'


if __name__=='__main__':
    if sys.argv[1:]:
        print(json.dumps(dict(state='denied',code='offline_only',calls=0,keyReads=0)))
        raise SystemExit(2)
    sys.dont_write_bytecode=True
    stage=DEST/('entry-proof-'+uuid.uuid4().hex[:10]);stage.mkdir()
    sys.pycache_prefix=str(stage/'unused-bytecode')
    source=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-modes-prep-20261110-24c57f438a/draft-requests.off-high.json'
    def audit(event,args):
        if event in ('socket.getaddrinfo','socket.connect','socket.sendto','subprocess.Popen'):
            raise RuntimeError('offline_external_action_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            if path.is_relative_to(stage):return
            mode=args[1] if len(args)>1 and isinstance(args[1],str) else ''
            flags=args[2] if len(args)>2 and isinstance(args[2],int) else 0
            if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
                raise RuntimeError('offline_write_outside_owned')
            if path==source.resolve():return
            if any(path.is_relative_to(Path(prefix).resolve()) for prefix in (sys.prefix,sys.base_prefix)):return
            if path.suffix=='.py' and (path.is_relative_to(ROOT/'engine') or path.is_relative_to(ROOT/'scripts')):return
            raise RuntimeError('offline_unlisted_read')
    sys.addaudithook(audit)
    guards={}
    for name,event,args in [('network','socket.connect',(None,('127.0.0.1',18281))),
        ('privateEnv','open',(str(ROOT/'engine/.env'),'r',0)),('child','subprocess.Popen',('never-run',))]:
        try:sys.audit(event,*args)
        except RuntimeError:guards[name]=True
        else:raise RuntimeError('offline_guard_not_enforced')
    sys.path[:0]=[str(ROOT/'scripts/lib'),str(ROOT/'engine')]
    import test_companion_on1_modes_entry as tests
    import test_companion_on1_modes_budget as old
    tests.ROOT=ROOT;tests.OWNED_ROOT=stage;old.OWNED_ROOT=stage
    suite=unittest.TestSuite()
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(tests.EntryTests))
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(old.BudgetTests))
    with (stage/'test.log').open('w',encoding='utf-8') as log:
        result=unittest.TextTestRunner(stream=log,verbosity=2).run(suite)
    report=dict(stage=stage.relative_to(ROOT).as_posix(),tests=result.testsRun,failures=len(result.failures),
        errors=len(result.errors),skips=len(result.skipped),exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
        guards=guards,outputCap=16384,mathematicalCNY='6.750208',proposedCeilingCNY='6.76',
        realCalls=0,realKeyReads=0,fixtureOnly=True,liveRunStarted=False)
    (stage/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report))
    raise SystemExit(report['exitCode'])
