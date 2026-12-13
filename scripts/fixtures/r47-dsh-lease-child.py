"""Fixed synthetic OS-lock child. No DSH, networking, shell or user files."""
import importlib.util
import json
import os
import re
import sys
import types
from pathlib import Path

ROOT=Path(__file__).resolve().parents[2]
BATCH=ROOT/'.runtime-cache/r47-dsh-adapter-boundary-20261115'
SOURCE=BATCH/'candidate-source/engine'
FROZEN=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/bundle/win-unpacked/resources/engine'
if len(sys.argv)!=7:raise SystemExit(2)
engine,owned,url,owner,birth,mode=sys.argv[1:]
owned=Path(owned).resolve()
if (Path(engine).resolve()!=SOURCE.resolve() or not owned.is_relative_to(BATCH.resolve())
        or not any(p.name.startswith('host-owned-') for p in (owned,*owned.parents))
        or url!='http://127.0.0.1:54321' or owner not in {'child-a','child-b','child-crash'}
        or birth!='birth-'+owner or mode!='hold'):raise SystemExit(2)
sys.stdout.reconfigure(encoding='utf-8');sys.dont_write_bytecode=True
allowed={SOURCE/'core/dsh_service_lease.py',FROZEN/'core/jsonstore.py'}
def audit(event,args):
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        file=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else ''
        flags=args[2] if isinstance(args[2],int) else 0
        if file.is_relative_to(owned):return
        if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):raise RuntimeError('fixture_write_denied')
        if file in allowed or any(file.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('fixture_private_read_denied')
    if event.startswith(('socket.','subprocess.')) or event in {'os.system','os.startfile'}:
        raise RuntimeError('fixture_external_denied')
    if event in {'os.rename','os.remove','os.mkdir'}:
        paths=args[:2] if event=='os.rename' else args[:1]
        if any(not Path(os.fsdecode(p)).resolve().is_relative_to(owned) for p in paths):raise RuntimeError('fixture_mutation_denied')
sys.addaudithook(audit)
core=types.ModuleType('core');core.__path__=[];sys.modules['core']=core
def load(name,path):
    spec=importlib.util.spec_from_file_location(name,path)
    module=importlib.util.module_from_spec(spec);sys.modules[name]=module
    exec(compile(path.read_text(encoding='utf-8'),str(path),'exec'),module.__dict__)
    return module
core.jsonstore=load('core.jsonstore',FROZEN/'core/jsonstore.py')
lease_module=load('core.dsh_service_lease',SOURCE/'core/dsh_service_lease.py')
try:
    lease=lease_module.ServiceLease(owned,url,owner,birth)
    token=lease.acquire();lease.mark_starting(token);lease.mark_owned(token,'synthetic-'+owner,'synthetic-process-'+owner)
except lease_module.LeaseError as exc:
    print(json.dumps({'error':exc.code}),flush=True);raise SystemExit(3)
print(json.dumps({'state':'owned','owner':owner}),flush=True)
command=sys.stdin.readline()
if command=='crash\n':os._exit(23)
if command=='close\n':
    lease.release(token,confirmed_closed=True);print(json.dumps({'state':'closed'}),flush=True);raise SystemExit(0)
lease.release(token,confirmed_closed=False);raise SystemExit(5)
