"""Offline, no-key, no-network export for the one terminal scale ledger."""
import json
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True;sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_scale_export as export
import companion_scale_materials as material
import companion_scale_resume as resume


def main():
    ab.require(sys.argv[1:] in ([],['--continuation'],['--continuous']),'offline_export_scope_invalid')
    continuation=bool(sys.argv[1:])
    if sys.argv[1:]==['--continuous']:import companion_scale_continuous as resume_scope
    else:resume_scope=resume
    folder=ROOT/'.runtime-cache/companion-ab-experiment'/(resume_scope.RUN_NAME if continuation else material.RUN_NAME)
    allowed={ROOT/material.MATERIAL/n for n in ('templates.frozen.json','review-only/rubric.json')}
    # Lazy retry-ledger replay must read only this reviewed source file. Probe
    # an absent owned cache path; bytecode writes stay disabled.
    allowed.add(ROOT/'scripts/lib/companion_scale_retry_budget.py')
    cache=folder/'unused-export-bytecode'
    ab.require(sys.dont_write_bytecode and not cache.exists(),'offline_export_bytecode_guard')
    sys.pycache_prefix=str(cache)
    if continuation:
        carry=ab.read_json(folder/'plan.json',12_000_000)['carry']
        allowed.add(ROOT/resume_scope.INTAKE)
        allowed.update(ROOT/carry['parent']/n for n in carry['parentFilesSHA256'])
        allowed.update(ROOT/n for n in carry.get('ancestorFilesSHA256',{}))
    def guard(event,args):
        if event.startswith('socket.') or event in ('subprocess.Popen','os.system'):
            raise ab.Denied('offline_export_external_denied')
        if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
            path=Path(os.fsdecode(args[0])).resolve()
            mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
            write=any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
            if write:ab.require(path.is_relative_to(folder/'export-v1'),'offline_export_write_denied')
            else:ab.require(path.is_relative_to(folder) or path in allowed
                or any(path.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)),
                'offline_export_private_read_denied')
    sys.addaudithook(guard)
    metrics=export.export(ROOT,folder)
    print(json.dumps({k:v for k,v in metrics.items() if k!='groups'}))


if __name__=='__main__':main()
