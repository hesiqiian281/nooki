"""Prepare/verify one native C1 check; live run requires a new complete grant."""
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
import companion_gemini_native_c1 as entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['prepare','verify','run'])
    parser.add_argument('--plan-id')
    args = parser.parse_args()
    if args.command == 'prepare':
        folder = entry.prepare(ROOT)
        print(json.dumps(dict(directory=str(folder), approved=False)))
        return 0
    if args.command == 'verify':
        sys.path.insert(0, str(ROOT/'engine'))
        from test_companion_gemini_native_c1 import C1Tests
        result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(C1Tests))
        return 0 if result.wasSuccessful() and not result.skipped else 1
    ab.require(args.plan_id is not None, 'native_c1_plan_required')
    folder = ab.contained(ROOT, ROOT/'.runtime-cache/companion-ab-experiment'/args.plan_id)
    entry.context(ROOT, folder, time.time())  # Reject before any key access/network.
    ticket, audit = entry.network_guard()
    sys.addaudithook(audit)
    print(json.dumps(entry.run(ROOT, folder, ticket=ticket)))
    return 0


if __name__ == '__main__':
    try: raise SystemExit(main())
    except ab.Denied as exc:
        print(json.dumps(dict(state='blocked', code=str(exc))))
        raise SystemExit(2)
    except Exception as error:
        print(json.dumps(dict(state='blocked', code='native_c1_exception_details_withheld',
                              localDiagnostic=ab.exception_diagnostic(error, 'runtime'))))
        raise SystemExit(2)
