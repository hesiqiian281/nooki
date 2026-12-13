"""Offline-only scale checks; key files, sockets, subprocesses and reviewer input denied."""
import json
import os
from pathlib import Path
import sys
import unittest
import uuid

ROOT=Path(__file__).resolve().parents[1]
DEST=ROOT/'.runtime-cache/companion-scale-review/on1-three-modes-20261110'


if __name__=='__main__':
    sys.dont_write_bytecode=True
    if sys.argv[1:] not in ([],['--boundaries'],['--resume'],['--continuous'],['--continuous-race'],['--continuous-fast']):raise SystemExit('offline checks only')
    base_material=DEST
    if sys.argv[1:]==['--resume']:DEST=ROOT/'.runtime-cache/companion-scale-review/on1-100k-resume-20261110'
    if sys.argv[1:] in (['--continuous'],['--continuous-race'],['--continuous-fast']):DEST=ROOT/'.runtime-cache/companion-scale-review/on1-continuous-500-20261110'
    stage=DEST/('proof-'+uuid.uuid4().hex[:10]);stage.mkdir()
    sys.pycache_prefix=str(stage/'unused-bytecode')
    allowed={base_material/n for n in ('user-materials.synthetic.json','jobs.proposed.json','pilot.ids.json',
        'templates.frozen.json','capture-lineage.json','review-only/rubric.json')}
    if sys.argv[1:]==['--resume']:
        intake=DEST/'intake.json';allowed.add(intake)
        parent=ROOT/'.runtime-cache/companion-ab-experiment/on1-scale-20261110-081608'
        allowed.update(parent/n for n in json.loads(intake.read_text(encoding='utf-8'))['originalFiles'])
    if sys.argv[1:] in (['--continuous'],['--continuous-race'],['--continuous-fast']):
        intake=DEST/'intake.json';allowed.add(intake);evidence=json.loads(intake.read_text(encoding='utf-8'))
        parent=ROOT/'.runtime-cache/companion-ab-experiment/on1-scale-100k-resume-20261110-081608'
        allowed.update(parent/n for n in evidence['parentFilesSHA256'])
        allowed.update(ROOT/n for n in evidence['ancestorFilesSHA256'])
    allowed.update(ROOT/n for n in (
        '.runtime-cache/companion-ab-experiment/on1-off-high-16384-20261110-063237/currency.json',
        '.runtime-cache/companion-ab-experiment/on1-continuation-13-26k-20261110-063237/materials.json',
        '.runtime-cache/companion-dsh-prompt-review/current-card-20261110-fd51847e27b0/candidate-drafts/O-current-disk-v1.txt',
        '.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt'))
    def audit(event,args):
        if event in ('socket.getaddrinfo','socket.connect','socket.sendto','subprocess.Popen','os.system'):
            raise RuntimeError('scale_offline_external_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            if path.is_relative_to(stage):return
            mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
            if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):
                raise RuntimeError('scale_offline_write_denied')
            if path in allowed:return
            if any(path.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)):return
            if path.suffix=='.py' and (path.is_relative_to(ROOT/'engine') or path.is_relative_to(ROOT/'scripts')):return
            raise RuntimeError('scale_offline_private_read_denied')
    sys.addaudithook(audit)
    sys.path[:0]=[str(ROOT/'scripts/lib'),str(ROOT/'engine')]
    import test_companion_scale_entry as tests
    import test_companion_scale_boundaries as boundaries
    import test_companion_ab_experiment as legacy
    import test_companion_http_diagnostics as http
    import test_companion_scale_export as export
    import test_companion_scale_resume as resume
    import test_companion_scale_continuous as continuous
    tests.ROOT=ROOT;tests.OWNED_ROOT=stage
    boundaries.ROOT=ROOT;boundaries.OWNED_ROOT=stage
    export.ROOT=ROOT;export.OWNED_ROOT=stage
    resume.ROOT=ROOT;resume.OWNED_ROOT=stage
    continuous.ROOT=ROOT;continuous.OWNED_ROOT=stage
    suite=unittest.TestSuite()
    if not sys.argv[1:]:
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(tests.ScaleEntryTests))
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(tests.ScaleBudgetTests))
    if sys.argv[1:]==['--continuous-race']:
        suite.addTest(continuous.ContinuousTests('test_terminal500_stops_before_diagnostic_write_can_block'))
    elif sys.argv[1:]==['--continuous-fast']:
        for name in unittest.defaultTestLoader.getTestCaseNames(continuous.ContinuousTests):
            if name!='test_319_missing_complete_with_one_500_retry_only_468_targets':suite.addTest(continuous.ContinuousTests(name))
    elif sys.argv[1:]==['--continuous']:
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(continuous.ContinuousTests))
    elif sys.argv[1:]==['--resume']:
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(resume.ScaleResumeTests))
    else:
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(boundaries.ScaleBoundaryTests))
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(legacy.TransportTests))
        suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(export.ScaleExportTests))
        for name in unittest.defaultTestLoader.getTestCaseNames(http.HttpDiagnosticTests):
            if name!='test_four_entry_persists_diagnostic_without_second_send':
                suite.addTest(http.HttpDiagnosticTests(name))
    with (stage/'test.log').open('w',encoding='utf-8') as f:
        result=unittest.TextTestRunner(stream=f,verbosity=2).run(suite)
    report=dict(stage=stage.relative_to(ROOT).as_posix(),tests=result.testsRun,failures=len(result.failures),
        errors=len(result.errors),skips=len(result.skipped),exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
        realCalls=0,realKeyReads=0)
    (stage/'summary.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report));raise SystemExit(report['exitCode'])
