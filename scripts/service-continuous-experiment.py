"""Explicit independent service-chain preparation, offline verification, or fresh-authorized run."""
import argparse
import ast
import importlib.util
import json
import mmap
import os
from pathlib import Path
import sys
import time

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_service_continuous_entry as entry
from companion_desktop_models import PROFILES


def guarded(callback):
    spec=importlib.util.spec_from_file_location('service_existing_guard',ROOT/'scripts/companion-controlled-review.py')
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module.main(argv=['--scope','continuous-w1-w3-runtime'],entry_callback=callback)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command',choices=['prepare','verify','run'])
    parser.add_argument('--plan-id')
    args=parser.parse_args()
    if args.command=='prepare':
        folder,plan=entry.prepare(ROOT)
        print(json.dumps(dict(directory=str(folder),planSHA256=plan['planSHA256'],approved=False)))
        return 0
    if args.command=='verify':
        class Verify:
            @staticmethod
            def network_allowed(event,args):return False
            async def run(self,stage):
                from test_companion_service_entry import verify
                return await verify(stage)
        return guarded(Verify())
    ab.require(args.plan_id is not None,'plan_id_required')
    folder=ab.contained(ROOT,ROOT/'.runtime-cache/companion-ab-experiment'/args.plan_id)
    plan,grant,*_=entry.context(ROOT,folder)
    ab.require(not (folder/'started.json').exists(),'service_already_started_no_resume')
    receipt=dict(credentialReads={'M0':0,'M1':0})
    # Reuse only the reviewed reader definition, never the old main or permit.
    old=ROOT/'.runtime-cache/companion-desktop-models/20261108/monitored-execution/execute-once.py'
    tree=ast.parse(old.read_text(encoding='utf-8'))
    function=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='main')
    readers=[n for n in function.body if isinstance(n,ast.FunctionDef) and n.name=='reader']
    ab.require(len(readers)==1,'reviewed_reader_changed')
    path=ROOT/'.runtime-cache/companion-ab-experiment/ab-d02e698675bc40f082b550ebea33562a/execute-authorized-once.py'
    spec=importlib.util.spec_from_file_location('service_field_parser',path)
    loader=importlib.util.module_from_spec(spec);spec.loader.exec_module(loader)
    namespace=dict(ab=ab,models=type('Profiles',(),dict(PROFILES=PROFILES)),Path=Path,os=os,mmap=mmap,
        time=time,loader=loader,receipt=receipt,record=dict(expires_at=min(a['expires_at'] for a in grant['arms'].values())))
    exec(compile(ast.Module(body=readers,type_ignores=[]),str(old),'exec'),namespace)
    with ab.exclusive(folder):
        keys={}
        for profile in PROFILES.values():
            entry.context(ROOT,folder)
            ab.require(not (folder/'CANCEL').exists(),'service_cancelled_before_credentials')
            name=profile['environmentVariable']
            keys[name]=namespace['reader'](name)
        session=entry.Session(ROOT,folder,ab.post_once,keys.get)
        try:code=guarded(session)
        finally:
            keys.clear()
            ab.write_new(folder/'credential-use.receipt.json',receipt)
        return code


if __name__=='__main__':
    try:raise SystemExit(main())
    except ab.Denied as exc:
        print(json.dumps(dict(state='blocked',code=str(exc))))
        raise SystemExit(2)
    except Exception:
        print(json.dumps(dict(state='blocked',code='service_entry_exception_details_withheld')))
        raise SystemExit(2)
