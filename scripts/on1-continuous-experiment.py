"""Finish only frozen repeat-zero continuous chains with HTTP500-only bounded retry."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True;sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_scale_entry as entry
import companion_scale_continuous as scope


def use_owned_cache(folder):
    """Probe only an absent owned cache path; -B keeps all bytecode writes off."""
    cache=Path(folder)/'unused-bytecode'
    ab.require(sys.dont_write_bytecode and not cache.exists(),'continuous_bytecode_guard')
    sys.pycache_prefix=str(cache)


def main():
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('command',choices=('prepare','run'))
    args=parser.parse_args();folder=ROOT/'.runtime-cache/companion-ab-experiment'/scope.RUN_NAME
    if args.command=='prepare':
        plan=entry.prepare(ROOT,folder,continuation='continuous500')
        print(json.dumps(dict(state='unapproved_continuous_only',planSHA256=plan['planSHA256'])));return 0
    plan,_=entry.context(ROOT,folder,entry.time.time())
    ab.require(entry.profile_kind(plan.get('carry'))=='continuous500','continuous_scope_required')
    use_owned_cache(folder)
    spec=importlib.util.spec_from_file_location('continuous_audit_only',ROOT/'scripts/on1-scale-experiment.py')
    cli=importlib.util.module_from_spec(spec);spec.loader.exec_module(cli)
    counters=cli.install_audit(folder,carry=plan['carry'])
    result=entry.run(ROOT,folder);ab.write_new(folder/'process-audit.json',counters)
    print(json.dumps(result));return 0 if result['completed']==468 else 2


if __name__=='__main__':
    try:raise SystemExit(main())
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps(dict(state='blocked_or_stopped',diagnostic=ab.failure_record(error,'runtime'))))
        raise SystemExit(2) from None
