"""Prepare a frozen, one-channel A/B plan. No live action is the default."""
import argparse
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts/lib'))
from companion_ab_experiment import CHANNELS, Denied, contained, prepare, run


def verify(*, tail=False, examples=False, history=False, desktop=False, small_trouble=False, cross_topic=False, desktop_models=False):
    stage = Path(tempfile.mkdtemp(prefix='verify-', dir=ROOT / '.runtime-cache/companion-ab-experiment'))
    for key in list(os.environ):
        if key.lower() not in {'systemroot', 'windir', 'path', 'comspec', 'pathext', 'programfiles',
                               'programfiles(x86)', 'programw6432', 'os', 'processor_architecture',
                               'number_of_processors'}:
            del os.environ[key]
    for key in ('TEMP', 'TMP', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE'):
        os.environ[key] = str(stage / key)
        Path(os.environ[key]).mkdir()
    sys.dont_write_bytecode = True

    def guard(event, args):
        if event in {'socket.getaddrinfo', 'socket.connect', 'socket.sendto', 'subprocess.Popen'}:
            raise RuntimeError('ab_verification_external_action_denied')
        if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
            target = Path(os.fsdecode(args[0])).resolve()
            if ((ROOT / 'engine/data') in target.parents or target.name == '.env'
                    or target.name.startswith('.env.')):
                raise RuntimeError('ab_verification_private_data_denied')

    sys.addaudithook(guard)
    sys.path.insert(0, str(ROOT / 'engine'))
    names = ['test_companion_ab_experiment', 'test_companion_ab_continuation', 'test_companion_ab_final_remaining']
    if tail:
        names.append('test_companion_ab_tail')
    if examples:
        names.append('test_companion_ab_examples')
    if history:
        names.append('test_companion_ab_history')
    if desktop:
        names.append('test_companion_ab_desktop_rules')
    if small_trouble:
        names.append('test_companion_small_trouble_experiment')
    if cross_topic:
        names.append('test_companion_cross_topic_experiment')
    if desktop_models:
        names.append('test_companion_desktop_models')
    suite = unittest.defaultTestLoader.loadTestsFromNames(names)
    with (stage / 'test.log').open('w', encoding='utf-8') as log:
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(suite)
    receipt = dict(tests=result.testsRun, failures=len(result.failures), errors=len(result.errors),
        skipped=len(result.skipped), exitCode=0 if result.wasSuccessful() and not result.skipped else 1,
        realApiCalls=0, actualCredentialsRead=False, userAppsOperated=False,
        applicationImported=any(name in sys.modules for name in ('core.config', 'plugins.desktop_app', 'nonebot')),
        stage=str(stage))
    if receipt['applicationImported']:
        receipt['exitCode'] = 1
    (stage / 'result.json').write_text(json.dumps(receipt, indent=2), encoding='utf-8')
    print(json.dumps(receipt))
    return receipt['exitCode']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest='command')
    make = commands.add_parser('prepare', help='Create an unapproved plan; no credential read or request')
    make.add_argument('--channel', choices=CHANNELS, default='desktop')
    commands.add_parser('verify', help='Run offline fake-transport guard tests only')
    commands.add_parser('prepare-desktop-models', help='Prepare eight desktop literal model-service draws, unapproved')
    commands.add_parser('verify-desktop-models', help='Offline route isolation, budget, stop and old ledger checks')
    models_run = commands.add_parser('run-desktop-models', help='Requires fresh two-route credential/cost/uncertainty approval')
    models_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-cross-topic', help='Prepare the frozen coaster/calendar matrix, unapproved')
    commands.add_parser('verify-cross-topic', help='Offline new matrix and existing budget/stop regressions')
    cross_run=commands.add_parser('run-cross-topic', help='24 frozen draws only after fresh exact authorization')
    cross_run.add_argument('--plan-id',required=True)
    commands.add_parser('prepare-small-trouble', help='Prepare frozen 24-draw one-example scope, unapproved')
    commands.add_parser('verify-small-trouble', help='Offline frozen two-channel scope, budget and no-retry tests')
    trouble_run = commands.add_parser('run-small-trouble', help='24 draws only after fresh scope, credential and cost approval')
    trouble_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-tail', help='Prepare the fixed eight B0/B1 requests, unapproved')
    commands.add_parser('verify-tail', help='Offline eight-request guards plus original guard regressions')
    tail_run = commands.add_parser('run-tail', help='Explicitly authorized eight-request one-shot only')
    tail_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-examples', help='Prepare the fixed E0/E1 eight-request plan, unapproved')
    commands.add_parser('verify-examples', help='Offline E0/E1 scope and prior guard regressions')
    example_run = commands.add_parser('run-examples', help='Authorized E0/E1 eight-request one-shot only')
    example_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-history', help='Prepare the frozen H0/H1 24-draw schedule, unapproved')
    commands.add_parser('verify-history', help='Offline H0/H1 guards plus earlier guard regressions')
    history_run = commands.add_parser('run-history', help='Authorized H0/H1 fixed 24-draw one-shot only')
    history_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-desktop-rules', help='Prepare frozen natural-memory A/B 24 draws, unapproved')
    commands.add_parser('verify-desktop-rules', help='Offline 1200-token JSON guards and prior regressions')
    desktop_run = commands.add_parser('run-desktop-rules', help='Authorized natural-memory desktop A/B one-shot only')
    desktop_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-continuous-w1-w3', help='Prepare unapproved dynamic three-turn source experiment')
    commands.add_parser('verify-continuous-w1-w3', help='Guarded offline dynamic-host and budget tests only')
    continuous_run = commands.add_parser('run-continuous-w1-w3', help='One-shot after fresh explicit plan/credential/cost approval')
    continuous_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-followup-w4-w5', help='Prepare unapproved two-turn continuation from saved real synthetic prefix')
    commands.add_parser('verify-followup-w4-w5', help='Offline two-turn scope, budget and actual-host guards')
    followup_run = commands.add_parser('run-followup-w4-w5', help='One-shot W4/W5 only after fresh credential and cost approval')
    followup_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-social-s1-s5', help='Prepare unapproved fixed-A five-turn social chain')
    commands.add_parser('verify-social-s1-s5', help='Offline five-turn budget, history and stop guards')
    social_run = commands.add_parser('run-social-s1-s5', help='Five calls only after fresh plan, credential and cost approval')
    social_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-qq-prefix', help='Prepare unapproved one-call synthetic QQ presence prefix')
    commands.add_parser('verify-qq-prefix', help='Offline exact QQ payload, one-call budget and stop guards')
    prefix_run = commands.add_parser('run-qq-prefix', help='One presence call only after fresh approval; stop for human review')
    prefix_run.add_argument('--plan-id', required=True)
    commands.add_parser('prepare-qq-work', help='Prepare unapproved one-call fixed-A work baseline from frozen request')
    commands.add_parser('verify-qq-work', help='Offline one-call work budget, no retry and exact prefix guards')
    work_run = commands.add_parser('run-qq-work', help='One work request only after fresh plan, cost and credential approval')
    work_run.add_argument('--plan-id', required=True)
    execute = commands.add_parser('run', help='Future use: requires explicit plan/model/credential/cost approval')
    execute.add_argument('--plan-id', required=True)
    remaining = commands.add_parser('continue', help='Explicitly authorized remaining IDs; inherited budget retained')
    remaining.add_argument('--plan-id', required=True)
    final = commands.add_parser('continue-final', help='Explicit final17 scope; reviewed length failures are not retried')
    final.add_argument('--plan-id', required=True)
    args = parser.parse_args()
    if args.command is None:
        parser.print_help()
        return 0
    storage = ROOT / '.runtime-cache/companion-ab-experiment'
    if args.command == 'prepare-desktop-models':
        from companion_desktop_models import prepare as prepare_models
        folder, plan = prepare_models(ROOT)
        print(json.dumps(dict(state='awaiting_approval_and_billing_evidence', directory=str(folder),
            planSHA256=plan['planSHA256'], limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'verify-desktop-models':
        storage.mkdir(parents=True, exist_ok=True)
        return verify(desktop_models=True, small_trouble=True, cross_topic=True)
    if args.command == 'run-desktop-models':
        from companion_desktop_models import run as run_models
        folder = contained(storage, storage / args.plan_id)
        print(json.dumps(run_models(ROOT, folder)))
        return 0
    if args.command == 'prepare-qq-work':
        from companion_qq_work_experiment import prepare as prepare_work
        folder, plan = prepare_work(ROOT)
        print(json.dumps(dict(state='awaiting_approval',directory=str(folder),planSHA256=plan['planSHA256'],
            limits=plan['limits'],credentialRead=False,apiCalls=0)))
        return 0
    if args.command == 'verify-qq-work':
        import importlib.util
        spec=importlib.util.spec_from_file_location('qq_work_offline_guarded_tests',ROOT/'scripts/companion-controlled-review.py')
        module=importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main(argv=['--scope','qq-work-entry-verify'])
    if args.command == 'prepare-cross-topic':
        from companion_cross_topic_experiment import prepare as prepare_cross
        folder,plan=prepare_cross(ROOT)
        print(json.dumps(dict(state='awaiting_approval',directory=str(folder),planSHA256=plan['planSHA256'],
            limits=plan['limits'],credentialRead=False,apiCalls=0)))
        return 0
    if args.command == 'verify-cross-topic':
        storage.mkdir(parents=True,exist_ok=True)
        return verify(small_trouble=True,cross_topic=True)
    if args.command == 'prepare-small-trouble':
        from companion_small_trouble_experiment import prepare as prepare_trouble
        folder, plan = prepare_trouble(ROOT)
        print(json.dumps(dict(state='awaiting_approval',directory=str(folder),planSHA256=plan['planSHA256'],
            limits=plan['limits'],credentialRead=False,apiCalls=0)))
        return 0
    if args.command == 'verify-small-trouble':
        storage.mkdir(parents=True, exist_ok=True)
        return verify(small_trouble=True)
    if args.command == 'prepare-qq-prefix':
        from companion_qq_prefix_experiment import prepare as prepare_prefix
        folder, plan = prepare_prefix(ROOT)
        print(json.dumps(dict(state='awaiting_approval',directory=str(folder),planSHA256=plan['planSHA256'],
            limits=plan['limits'],credentialRead=False,apiCalls=0)))
        return 0
    if args.command == 'verify-qq-prefix':
        import importlib.util
        spec = importlib.util.spec_from_file_location('qq_prefix_offline_guarded_tests',ROOT/'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main(argv=['--scope','qq-prefix-entry-verify'])
    if args.command == 'prepare-social-s1-s5':
        from companion_social_experiment import prepare as prepare_social
        folder, plan = prepare_social(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
            limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'verify-social-s1-s5':
        import importlib.util
        spec = importlib.util.spec_from_file_location('social_offline_guarded_tests', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main(argv=['--scope', 'social-chain-entry-verify'])
    if args.command == 'prepare-followup-w4-w5':
        from companion_followup_experiment import prepare as prepare_followup
        folder, plan = prepare_followup(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
            limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'verify-followup-w4-w5':
        import importlib.util
        spec = importlib.util.spec_from_file_location('followup_offline_guarded_tests', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main(argv=['--scope', 'continuous-w4-w5-entry-verify'])
    if args.command == 'prepare-continuous-w1-w3':
        from companion_continuous_experiment import prepare as prepare_continuous
        folder, plan = prepare_continuous(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
            limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'verify-continuous-w1-w3':
        import importlib.util
        spec = importlib.util.spec_from_file_location('continuous_offline_guarded_tests', ROOT / 'scripts/companion-controlled-review.py')
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module.main(argv=['--scope', 'continuous-w1-w3-entry-verify'])
    if args.command == 'prepare':
        folder, plan = prepare(ROOT, args.channel)
        print(json.dumps(dict(state='awaiting_approval', plan=str(folder / 'plan.json'),
            planSHA256=plan['planSHA256'], limits=plan['limits'], channel=plan['channel'],
            credentialRead=False, apiCalls=0)))
        return 0
    if args.command in ('verify', 'verify-tail', 'verify-examples', 'verify-history', 'verify-desktop-rules'):
        storage.mkdir(parents=True, exist_ok=True)
        return verify(tail=args.command != 'verify', examples=args.command in ('verify-examples', 'verify-history', 'verify-desktop-rules'),
                      history=args.command in ('verify-history', 'verify-desktop-rules'),
                      desktop=args.command == 'verify-desktop-rules')
    if args.command == 'prepare-desktop-rules':
        from companion_ab_desktop_rules import prepare as prepare_desktop
        folder, plan = prepare_desktop(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
                              limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'prepare-history':
        from companion_ab_history import prepare as prepare_history
        folder, plan = prepare_history(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
                              limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'prepare-examples':
        from companion_ab_examples import prepare as prepare_examples
        folder, plan = prepare_examples(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
                              limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    if args.command == 'prepare-tail':
        from companion_ab_tail import prepare as prepare_tail
        folder, plan = prepare_tail(ROOT)
        print(json.dumps(dict(state='awaiting_approval', directory=str(folder), planSHA256=plan['planSHA256'],
                              limits=plan['limits'], credentialRead=False, apiCalls=0)))
        return 0
    import re
    if args.command == 'run-cross-topic':
        if not re.fullmatch(r'cross-topic-[0-9a-f]{32}',args.plan_id):
            raise Denied('cross_topic_plan_id_invalid')
        from companion_cross_topic_experiment import live as live_cross
        result=live_cross(ROOT,contained(storage,storage/args.plan_id))
        print(json.dumps(result),flush=True)
        return 0 if result['state']=='completed' else 2
    if args.command == 'run-small-trouble':
        if not re.fullmatch(r'small-trouble-[0-9a-f]{32}',args.plan_id):
            raise Denied('small_trouble_plan_id_invalid')
        from companion_small_trouble_experiment import live as live_trouble
        result=live_trouble(ROOT,contained(storage,storage/args.plan_id))
        print(json.dumps(result),flush=True)
        return 0 if result['state']=='completed' else 2
    if args.command == 'run-qq-work':
        if not re.fullmatch(r'qq-work-[0-9a-f]{32}',args.plan_id):
            raise Denied('qq_work_plan_id_invalid')
        from companion_qq_work_experiment import live as live_work
        result=live_work(ROOT,contained(storage,storage/args.plan_id))
        print(json.dumps(result),flush=True)
        return 0 if result['state']=='completed' else 2
    if args.command == 'run-qq-prefix':
        if not re.fullmatch(r'qq-prefix-[0-9a-f]{32}',args.plan_id):
            raise Denied('qq_prefix_plan_id_invalid')
        from companion_qq_prefix_experiment import live as live_prefix
        result = live_prefix(ROOT,contained(storage,storage/args.plan_id))
        print(json.dumps(result),flush=True)
        return 0 if result['state']=='completed' else 2
    if args.command == 'run-social-s1-s5':
        if not re.fullmatch(r'social-[0-9a-f]{32}', args.plan_id):
            raise Denied('social_plan_id_invalid')
        from companion_social_experiment import live as live_social
        result = live_social(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-followup-w4-w5':
        if not re.fullmatch(r'followup-[0-9a-f]{32}', args.plan_id):
            raise Denied('followup_plan_id_invalid')
        from companion_followup_experiment import live as live_followup
        result = live_followup(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-continuous-w1-w3':
        if not re.fullmatch(r'continuous-[0-9a-f]{32}', args.plan_id):
            raise Denied('continuous_plan_id_invalid')
        from companion_continuous_experiment import live as live_continuous
        result = live_continuous(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-desktop-rules':
        if not re.fullmatch(r'desktop-rules-[0-9a-f]{32}', args.plan_id):
            raise Denied('desktop_plan_id_invalid')
        from companion_ab_desktop_rules import live as live_desktop
        result = live_desktop(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-history':
        if not re.fullmatch(r'history-[0-9a-f]{32}', args.plan_id):
            raise Denied('history_plan_id_invalid')
        from companion_ab_history import live as live_history
        result = live_history(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-examples':
        if not re.fullmatch(r'examples-[0-9a-f]{32}', args.plan_id):
            raise Denied('examples_plan_id_invalid')
        from companion_ab_examples import live as live_examples
        result = live_examples(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if args.command == 'run-tail':
        if not re.fullmatch(r'tail-[0-9a-f]{32}', args.plan_id):
            raise Denied('tail_plan_id_invalid')
        from companion_ab_tail import live
        result = live(ROOT, contained(storage, storage / args.plan_id))
        print(json.dumps(result), flush=True)
        return 0 if result['state'] == 'completed' else 2
    if not re.fullmatch(r'ab-[0-9a-f]{32}', args.plan_id):
        raise Denied('plan_id_invalid')
    folder = contained(storage, storage / args.plan_id)
    if args.command == 'continue-final':
        from companion_ab_continuation import run_final
        print(json.dumps(run_final(ROOT, folder)))
    elif args.command == 'continue':
        from companion_ab_continuation import run as run_remaining
        print(json.dumps(run_remaining(ROOT, folder)))
    else:
        print(json.dumps(run(ROOT, folder)))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except Denied as error:
        print(json.dumps(dict(state='blocked', code=str(error))), file=sys.stderr)
        raise SystemExit(2)
    except KeyboardInterrupt:
        print(json.dumps(dict(state='cancelled_no_retry')), file=sys.stderr)
        raise SystemExit(130)
    except Exception:
        # Do not print arbitrary transport exceptions, response bodies or env values.
        print(json.dumps(dict(state='blocked', code='experiment_io_or_configuration_error')), file=sys.stderr)
        raise SystemExit(2)
