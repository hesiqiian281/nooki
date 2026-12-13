"""Fixed 13-attempt continuation. Terminal original batch is not reopened."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_on1_modes_continuation as segment


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['run']);parser.parse_args()
    folder=ROOT/'.runtime-cache/companion-ab-experiment'/segment.RUN_NAME
    grant=ab.read_json(folder/'grant.json')
    segment.validate(ROOT,folder,grant,segment.time.time())
    spec=importlib.util.spec_from_file_location('on1_audit_only',ROOT/'scripts/on1-modes-experiment.py')
    cli=importlib.util.module_from_spec(spec);spec.loader.exec_module(cli)
    cli.install_live_audit(folder,auth_id=segment.AUTH_ID)
    receipt=segment.run(ROOT,folder)
    print(json.dumps(receipt))
    return 0 if receipt['newCompleted']==13 else 2


if __name__=='__main__':
    try:raise SystemExit(main())
    except BaseException as error:
        if isinstance(error,SystemExit):raise
        print(json.dumps(dict(state='blocked_no_retry',diagnostic=ab.failure_record(error,'preflight'))))
        raise SystemExit(2) from None
