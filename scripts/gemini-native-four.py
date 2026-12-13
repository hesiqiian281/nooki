"""Fresh four-turn native host. Preparation/verification never reads credentials."""
import argparse
import importlib.util
import json
from pathlib import Path
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_four as entry


def guarded(callback):
    spec=importlib.util.spec_from_file_location('four_existing_guard',ROOT/'scripts/companion-controlled-review.py')
    guard=importlib.util.module_from_spec(spec);spec.loader.exec_module(guard)
    return guard.main(argv=['--scope','continuous-w1-w3-runtime'],entry_callback=callback)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['prepare','verify','run'])
    parser.add_argument('--plan-id')
    args=parser.parse_args()
    if args.command=='prepare':
        print(json.dumps(dict(directory=str(entry.prepare(ROOT)),approved=False)))
        return 0
    if args.command=='verify':
        class Offline:
            @staticmethod
            def network_allowed(_event,_args):return False
            async def run(self,stage):
                from test_companion_gemini_four import verify
                return await verify(stage)
        return guarded(Offline())
    ab.require(args.plan_id is not None,'native_four_plan_required')
    folder=entry.plan_folder(ROOT,args.plan_id)
    entry.context(ROOT,folder,time.time())
    session=entry.Session(ROOT,folder)
    class Live:
        def network_allowed(self,event,values):
            return session.network_allowed(event,values)
        async def run(self,stage):
            result=await session.run(stage)
            result['state']='completed' if result['state']=='completed_stop_for_review' else result['state']
            return result
    return guarded(Live())


if __name__=='__main__':
    try:raise SystemExit(main())
    except ab.Denied as error:
        print(json.dumps(dict(state='blocked',code=str(error))))
        raise SystemExit(2)
    except Exception as error:
        print(json.dumps(dict(state='blocked',code='native_four_details_withheld',
                              localDiagnostic=ab.exception_diagnostic(error,'runtime'))))
        raise SystemExit(2)
