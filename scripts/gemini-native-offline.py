"""Independent native Gemini preparation/verification only. No credential reader."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_native as native


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['prepare', 'verify', 'run'])
    args = parser.parse_args()
    if args.command == 'run':
        native.run()
    if args.command == 'prepare':
        print(json.dumps(dict(directory=str(native.prepare(ROOT)), approved=False)))
        return 0
    spec = importlib.util.spec_from_file_location('native_existing_guard', ROOT/'scripts/companion-controlled-review.py')
    guard = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(guard)

    class Offline:
        @staticmethod
        def network_allowed(_event, _args):
            return False

        async def run(self, stage):
            from test_companion_gemini_native import verify
            return await verify(stage)

    return guard.main(argv=['--scope', 'continuous-w1-w3-runtime'], entry_callback=Offline())


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except ab.Denied as exc:
        print(json.dumps(dict(state='blocked', code=str(exc))))
        raise SystemExit(2)
