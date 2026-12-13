"""Prepare/verify a new one-call C4 plan; no old permit or ledger is resumed."""
import argparse
import json
from pathlib import Path
import sys
import time
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_c4 as entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['prepare', 'verify', 'run'])
    parser.add_argument('--plan-id')
    args = parser.parse_args()
    if args.command == 'prepare':
        folder = entry.prepare(ROOT)
        print(json.dumps(dict(directory=str(folder), approved=False)))
        return 0
    if args.command == 'verify':
        sys.path.insert(0, str(ROOT/'engine'))
        from test_companion_gemini_c4 import C4Tests
        result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(C4Tests))
        return 0 if result.wasSuccessful() and not result.skipped else 1
    ab.require(args.plan_id is not None, 'native_c4_plan_required')
    folder = entry.plan_folder(ROOT, args.plan_id)
    entry.context(ROOT, folder, time.time())  # Reject before credential/network access.
    ticket, audit = entry.single.network_guard()
    sys.addaudithook(audit)
    outcome = entry.run(ROOT, folder, ticket=ticket)
    print(json.dumps(outcome))
    return 0 if outcome['state'] == 'completed_stop_for_review' else 2


if __name__ == '__main__':
    try: raise SystemExit(main())
    except ab.Denied as error:
        print(json.dumps(dict(state='blocked', code=str(error))))
        raise SystemExit(2)
    except Exception as error:
        print(json.dumps(dict(state='blocked', code='native_c4_exception_details_withheld',
                              localDiagnostic=ab.exception_diagnostic(error, 'runtime'))))
        raise SystemExit(2)
