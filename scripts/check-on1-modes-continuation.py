"""Offline-only continuation proof; no API/key/app entry."""
import json
import os
from pathlib import Path
import sys
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'.runtime-cache/companion-dsh-prompt-review/on1-continuation-check-20261110-0720'


if __name__=='__main__':
    if sys.argv[1:]:
        print(json.dumps(dict(state='denied',code='offline_only',calls=0,keyReads=0)));raise SystemExit(2)
    sys.dont_write_bytecode=True
    stage=DEST/('proof-'+uuid.uuid4().hex[:10]);stage.mkdir()
    sys.pycache_prefix=str(stage/'unused-bytecode')
    parent=ROOT/'.runtime-cache/companion-ab-experiment/on1-off-high-16384-20261110-063237'
    read_files={parent/name for name in ('journal.jsonl','receipt.json','binding.json','currency.json',
        'failure.json','jobs.json','materials.json')}
    read_files.update(DEST/name for name in ('budget-source.used-by-original-run.py.txt','cli-source.used-by-original-run.py.txt'))
    def audit(event,args):
        if event in ('socket.getaddrinfo','socket.connect','socket.sendto','subprocess.Popen'):
            raise RuntimeError('offline_external_action_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            if path.is_relative_to(stage):return
            mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
            if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
                raise RuntimeError('offline_write_denied')
            if path in read_files:return
            if any(path.is_relative_to(Path(x).resolve()) for x in (sys.prefix,sys.base_prefix)):return
            if path.suffix=='.py' and (path.is_relative_to(ROOT/'scripts') or path.is_relative_to(ROOT/'engine')):return
            raise RuntimeError('offline_private_read_denied')
    sys.addaudithook(audit)
    sys.path[:0]=[str(ROOT/'scripts/lib'),str(ROOT/'engine')]
    import test_companion_on1_modes_continuation as tests
    import test_companion_on1_modes_budget as old
    tests.ROOT=ROOT;tests.OWNED_ROOT=stage;old.OWNED_ROOT=stage
    suite=unittest.TestSuite()
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(tests.ContinuationTests))
    suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(old.BudgetTests))
    with (stage/'test.log').open('w',encoding='utf-8') as f:
        result=unittest.TextTestRunner(stream=f,verbosity=2).run(suite)
    report=dict(stage=stage.relative_to(ROOT).as_posix(),tests=result.testsRun,failures=len(result.failures),
        errors=len(result.errors),skips=len(result.skipped),exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
        proposedNewAttempts=13,combinedMaxAttempts=25,combinedMaxResults=24,
        carriedRiskCNY='2.304444',combinedConditionalUpperCNY='6.744508',ceilingCNY='6.76',
        realCalls=0,realCredentialReads=0,fixtureOnly=True)
    (stage/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report));raise SystemExit(report['exitCode'])
