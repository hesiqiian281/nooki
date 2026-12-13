"""New narrow audit: no asyncio loop, real process, thread, socket or app import.

Counterexamples are recorded as blockers, not corrected in the sealed candidate.
"""
import ast
import hashlib
import io
import json
from pathlib import Path
import sys
import types
from unittest.mock import patch

sys.dont_write_bytecode=True
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'.runtime-cache/r47-dsh-live-candidate-20261116'
OUT=ROOT/'.runtime-cache/r47-dsh-preflight-review-20261116'
ENTRY=ROOT/'scripts/run-r47-dsh-one-audit.py'
observations=[]

def record(name,passed,**evidence):
    observations.append({'check':name,'passed':passed,**evidence})

def audit(event,args):
    if event in {'socket.__new__','socket.bind','socket.connect','subprocess.Popen','os.system'}:
        raise RuntimeError('review_forbids_real_io')
sys.addaudithook(audit)

entry_text=ENTRY.read_text(encoding='utf-8');tree=ast.parse(entry_text)
execute=next(n for n in tree.body if isinstance(n,ast.AsyncFunctionDef) and n.name=='execute')
loop=next(n for n in ast.walk(execute) if isinstance(n,ast.For) and ast.unparse(n.iter)=="seal['files']")
seal=json.loads((BASE/'source-manifest.json').read_text(encoding='utf-8'))
try:
    exec(compile(ast.Module(body=[loop],type_ignores=[]),str(ENTRY),'exec'),{'seal':seal})
except KeyError as error:
    record('sealed_manifest_contract_matches_real_entry',False,exception='KeyError',key=str(error),
        actualKeys=list(seal),entryLine=loop.lineno,realIoCalls=0)
else:raise AssertionError('expected baseline mismatch was not reproduced')

# Read-only proposed contract; NOT a modified or executable deployment candidate.
rows=seal['sources'];matches=[]
for row in rows:
    relative=Path(row['file']);assert not relative.is_absolute() and '..' not in relative.parts
    matches.append(hashlib.sha256((BASE/relative).read_bytes()).hexdigest()==row['sha256'])
record('proposed_sources_key_and_batch_base_match_all_rows',all(matches),files=len(matches),applied=False)
wrong_base_missing=sum(not (ROOT/row['file']).exists() for row in rows)
record('root_relative_interpretation_matches_manifest',wrong_base_missing==0,missingAtProjectRoot=wrong_base_missing,rows=len(rows),expectedBase=str(BASE))

pkg=types.ModuleType('r47_review_core');pkg.__path__=[str(BASE/'candidate-source/engine/core')];sys.modules[pkg.__name__]=pkg
from r47_review_core import dsh_live_io as live,dsh_runtime_adapter as adapter

def immediate(coroutine):
    """Our chosen fake-I/O coroutines must complete without scheduling a loop."""
    try:coroutine.send(None)
    except StopIteration as done:return done.value
    else:coroutine.close();raise AssertionError('unexpected suspension in fake-only replay')

fake_root=OUT/'not-created-fake-root'
contract=adapter.prepare_contract(node=str(fake_root/'bin/node.exe'),installed=str(OUT/'not-created-public-install'),
    endpoint_url='http://127.0.0.1:55471',owned_root=str(fake_root),profile_name='whale-owned-http-audit',
    profile_sha256='a'*64,pins=(('package.json','b'*64),)+tuple(('module-'+str(n)+'.js','c'*64) for n in range(13)))
plan=adapter.launch_plan(contract)
# This is an in-memory synthetic admission for fake I/O, never a saved live grant.
grant=live.approve_one_audit(plan,confirmed='APPROVE_R47_RC2_ONE_300_SECOND_AUDIT',boundary_evidence='d'*64,expires=200,clock=lambda:100)
allocated=[]
class FakeProcess:
    def __init__(self):self.stdin=io.BytesIO();self.stdout=io.BytesIO();self.stderr=io.BytesIO()
    def poll(self):return None
def fake_spawn(*a,**kw):
    value=FakeProcess();allocated.append(value);return value
class ThreadUnavailable:
    def __init__(self,*a,**kw):pass
    def start(self):raise RuntimeError('synthetic_thread_start_unavailable')
service=live.MinimalHttpIO(contract,runtime_dir=BASE/'candidate-source/runtime',grant=grant,
    process_factory=fake_spawn,port_probe=lambda _:None,clock=lambda:100)
with patch.object(live.threading,'Thread',ThreadUnavailable):
    try:immediate(service.start(plan,'e'*32))
    except RuntimeError as error:assert str(error)=='synthetic_thread_start_unavailable'
    else:raise AssertionError('thread failure not replayed')
record('allocated_child_is_adoptable_after_thread_start_failure',service.owned is not None,
    allocatedFakeProcesses=len(allocated),retainedRawProcess=service.process is allocated[0],
    typedOwnedProcessPresent=service.owned is not None,realProcessStarts=0)
try:immediate(service.identity(live.OwnedProcess(allocated[0],'audit-'+('e'*32),'e'*32,'e'*32),'e'*32))
except live.ServiceFault as error:
    record('post_allocation_failure_has_existing_cleanup_identity',False,observedCode=error.code,realProcessStarts=0)
else:raise AssertionError('unexpected adopted identity')

unapproved=live.MinimalHttpIO(contract,runtime_dir=BASE/'candidate-source/runtime',process_factory=fake_spawn,port_probe=lambda _:None,clock=lambda:100)
before=len(allocated)
try:immediate(unapproved.start(plan,'f'*32))
except live.ServiceFault as error:assert error.code=='invalid_evidence'
else:raise AssertionError('unapproved fake start should be refused')
record('unapproved_entry_still_refuses_before_even_fake_allocation',len(allocated)==before)

result={'scope':'new_counterexamples_not_old_suite_rerun','observations':observations,
    'candidateReadyForRealRun':False,'realProcessStarts':0,'realThreadsStarted':0,'realSockets':0,
    'actualApprovalIssued':False,'baselineUnmodified':True}
(OUT/'python-observations.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
print(json.dumps({'newObservations':len(observations),'unmetInvariants':sum(not r['passed'] for r in observations),'realProcessStarts':0},ensure_ascii=False))
sys.exit(1 if any(not r['passed'] for r in observations) else 0)
