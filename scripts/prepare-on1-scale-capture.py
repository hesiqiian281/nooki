"""Reuse the isolated real-handler capture host, never a live sender."""
import importlib.util
import json
from pathlib import Path
import sys
import unittest

ROOT=Path(__file__).resolve().parents[1]
MATERIAL=ROOT/'.runtime-cache/companion-scale-review/on1-three-modes-20261110'
PERSONAS=ROOT/'.runtime-cache/companion-controlled-review/dsh-persona-offline-rkcconfb/persona-cards.synthetic.json'
spec=importlib.util.spec_from_file_location('prior_capture',ROOT/'scripts/prepare-dsh-persona-review.py')
prior=importlib.util.module_from_spec(spec);spec.loader.exec_module(prior)


class Preparation(prior.Preparation):
    def allow_open(self,path,args,stage):
        if path in (MATERIAL/'user-materials.synthetic.json',PERSONAS):
            mode=args[1] if isinstance(args[1],str) else ''
            return not any(c in mode for c in 'wax+')
        return super().allow_open(path,args,stage)

    def run(self,stage,guards):
        import companion_ab_experiment as ab
        from test_companion_scale_capture import ScaleCaptureTests
        test=ScaleCaptureTests('test_frozen_templates_actual_handlers_and_persona_packages')
        with (stage/'test.log').open('w',encoding='utf-8') as log:
            result=unittest.TextTestRunner(stream=log,verbosity=2).run(unittest.TestSuite([test]))
        records=getattr(test,'records',[])
        ab.write_new(stage/'templates.captured.json',records)
        ab.write_new(stage/'persona-cards.synthetic.json',getattr(test,'cards',{}))
        ab.write_new(stage/'persona-package-diffs.json',getattr(test,'pair_audits',[]))
        summary=dict(stage=stage.relative_to(ROOT).as_posix(),tests=result.testsRun,
            failures=len(result.failures),errors=len(result.errors),skips=len(result.skipped),
            captures=len(records),guards=guards,liveCalls=0,keyReads=0,
            exitCode=0 if result.wasSuccessful() and len(records)==192 and not result.skipped else 1)
        ab.write_new(stage/'summary.json',summary);print(json.dumps(summary));return summary['exitCode']


if __name__=='__main__':
    if sys.argv[1:]:raise SystemExit('offline capture only')
    spec=importlib.util.spec_from_file_location('controller',ROOT/'scripts/companion-controlled-review.py')
    controller=importlib.util.module_from_spec(spec);spec.loader.exec_module(controller)
    raise SystemExit(controller.main(argv=['--scope','dsh-persona-offline'],offline_callback=Preparation()))
