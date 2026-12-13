"""Review plan by default. Real execution requires NEW explicit host approval.

This never imports bot.py, app config, user sessions or the production bridge.
It embeds the reviewed rc.2 components, not the original R47 startup entry.
"""
import argparse
import asyncio
import hashlib
import json
import os
from pathlib import Path
import shutil
import secrets
import sys
import time
import types

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/r47-dsh-live-candidate-20261116'
SOURCE=OUT/'candidate-source/engine'
RUNTIME=OUT/'candidate-source/runtime'
ORIGIN='http://127.0.0.1:55471'
LIVE=OUT/'live-check-001'
ACK='APPROVE_R47_RC2_ONE_300_SECOND_AUDIT'

def plan():
    return {'realStartupAuthorized':False,'mode':'isolated_component_embedding_not_R47_or_original_DSH_CLI',
        'origin':ORIGIN,'ownedRoot':str(LIVE),'version':'0.2.1-rc.2','maxInstances':1,'maxSeconds':300,
        'maxHttpRequests':5,'maxWebsockets':1,'logicalStreams':['$events','session/follow'],
        'modelRequests':0,'tools':[],'clientRetries':0,'connectExternal':False,
        'requiresNewApproval':['private Node copy','new local synthetic signing store',
          '300 second owned DSH component process and local protocol operations',
          'separately reviewed firewall/boundary probes before this entry'],
        'notVerified':['real socket','real Windows process cleanup','OS network data plane']}

def no_links(directory):
    directory=directory.absolute()
    for part in [directory,*directory.parents]:
        if part.exists():
            stat=part.lstat()
            if part.is_symlink() or getattr(stat,'st_file_attributes',0)&0x400:raise RuntimeError('reparse_point_denied')

def verify_reviewed():
    pkg=types.ModuleType('core');pkg.__path__=[str(SOURCE/'core')];sys.modules['core']=pkg
    from core.dsh_live_io import verify_frozen_files
    admission=json.loads((OUT/'admission.json').read_text(encoding='utf-8'))
    verify_frozen_files(OUT,admission['installed'])
    frozen=json.loads((OUT/'reviewed-runtime-inputs.json').read_text(encoding='utf-8'))
    if hashlib.sha256(Path(admission['node']).read_bytes()).hexdigest()!=frozen['nodeSha256']:raise RuntimeError('reviewed_node_changed')

def prepare(args):
    if args.confirm!=ACK:raise RuntimeError('new_explicit_approval_required')
    verify_reviewed()
    no_links(OUT)
    if LIVE.exists():raise RuntimeError('owned_root_already_exists_no_overwrite')
    admission=json.loads((OUT/'admission.json').read_text(encoding='utf-8'))
    for file,expected in admission['pins'].items():
        if hashlib.sha256((Path(admission['installed'])/file).read_bytes()).hexdigest()!=expected:raise RuntimeError('installed_pins_changed')
    for directory in ['bin','home','work','tmp','agents','lease','file-canary']: (LIVE/directory).mkdir(parents=True,exist_ok=False)
    node=LIVE/'bin/node.exe';shutil.copyfile(admission['node'],node)
    sha=hashlib.sha256(node.read_bytes()).hexdigest()
    if sha!=hashlib.sha256(Path(admission['node']).read_bytes()).hexdigest():raise RuntimeError('node_copy_mismatch')
    (LIVE/'preparation.json').write_text(json.dumps({'schema':1,'nodeSha256':sha,'realStartupAuthorized':False,'started':False}),encoding='utf-8')
    print(json.dumps({'prepared':str(LIVE),'nodeSha256':sha,'realDshStarted':False}))

async def execute(args):
    # No grant can be created in --plan mode. JSON is evidence, not approval.
    if args.confirm!=ACK:raise RuntimeError('new_explicit_approval_required')
    verify_reviewed()
    evidence_path=Path(args.boundary_evidence).absolute()
    if evidence_path.parent!=OUT or evidence_path.name!='approved-boundary-evidence.json':raise RuntimeError('boundary_path_invalid')
    proof=evidence_path.read_bytes();evidence=json.loads(proof)
    frozen_inputs=(OUT/'reviewed-runtime-inputs.json').read_bytes()
    required={'schema':1,'privateNode':str(LIVE/'bin/node.exe'),'origin':ORIGIN,
        'nodeSha256':json.loads(frozen_inputs)['nodeSha256'],'reviewedInputsSha256':hashlib.sha256(frozen_inputs).hexdigest(),
        'activeRulesVerified':True,'wfpDataPlaneVerified':True,'fileCanaryVerified':True,
        'dnsDelegationReviewed':True,'realStartupAuthorized':False}
    if any(evidence.get(k)!=v for k,v in required.items()):raise RuntimeError('boundary_not_proven')
    if not time.time()<evidence.get('expiresEpoch',0)<=time.time()+3600:raise RuntimeError('boundary_expired')
    no_links(OUT)
    # Preparation copies only public Node and creates empty owned directories.
    # It grants no startup; only this later entry may consume a start once.
    no_links(LIVE)
    prep=json.loads((LIVE/'preparation.json').read_text(encoding='utf-8'))
    node=LIVE/'bin/node.exe'
    if prep.get('started') is not False or prep.get('nodeSha256')!=hashlib.sha256(node.read_bytes()).hexdigest():raise RuntimeError('private_node_changed')
    if (LIVE/'attempt-started.json').exists():raise RuntimeError('already_attempted_no_replay')
    admission=json.loads((OUT/'admission.json').read_text())
    seal=json.loads((OUT/'source-manifest.json').read_text())
    for entry in seal['files']:
        if hashlib.sha256((ROOT/entry['file']).read_bytes()).hexdigest()!=entry['sha256']:raise RuntimeError('sealed_source_changed')
    for f,h in admission['pins'].items():
        if hashlib.sha256((Path(admission['installed'])/f).read_bytes()).hexdigest()!=h:raise RuntimeError('installed_runtime_changed')
    pkg=types.ModuleType('core');pkg.__path__=[str(SOURCE/'core')];sys.modules['core']=pkg
    from core.dsh_live_io import MinimalHttpIO,approve_one_audit,probe_unused
    from core.dsh_runtime_adapter import prepare_contract,RuntimeAdapter,launch_plan
    from core.dsh_service_lease import ServiceLease
    from core.dsh_lifecycle import Lifecycle
    probe_unused(ORIGIN)
    if hashlib.sha256(node.read_bytes()).hexdigest()!=hashlib.sha256(Path(admission['node']).read_bytes()).hexdigest():raise RuntimeError('node_copy_mismatch')
    contract=prepare_contract(node=str(node),installed=admission['installed'],endpoint_url=ORIGIN,owned_root=str(LIVE),
        profile_name='whale-owned-http-audit',profile_sha256=hashlib.sha256((RUNTIME/'http-profile.cjs').read_bytes()).hexdigest(),
        pins=tuple(admission['pins'].items()))
    grant=approve_one_audit(launch_plan(contract),confirmed=args.confirm,boundary_evidence=hashlib.sha256(proof).hexdigest(),expires=time.monotonic()+300)
    io=MinimalHttpIO(contract,runtime_dir=RUNTIME,grant=grant)
    host_id=secrets.token_hex(16)
    adapter=RuntimeAdapter(contract,io,lambda target:ServiceLease(LIVE/'lease',target,'audit-host-'+host_id,'birth-'+host_id))
    owner=Lifecycle(adapter,ORIGIN,startup_timeout=30);receipt={'ok':False,'result':'unknown','originalR47Entry':False}
    with (LIVE/'attempt-started.json').open('x',encoding='utf-8') as stream:json.dump({'startedOnce':True,'modelCallsAuthorized':0},stream)
    try:
        await owner.ensure(allow_start=True)
        receipt.update(await io.carrier.audit_session(str(LIVE/'work')));receipt['result']='matched_protocol_receipt'
    finally:
        await owner.close()
        receipt.update({'lifecycle':owner.snapshot(),'exitcode':io.exitcode,'matchingShutdownReceipt':io.shutdown_receipt is not None})
        receipt['ok']=receipt['result']=='matched_protocol_receipt' and io.exitcode==0 and io.shutdown_receipt is not None and adapter.stop_result is not None and adapter.stop_result.released
        (LIVE/'sanitized-result.json').write_text(json.dumps(receipt,ensure_ascii=False,indent=2),encoding='utf-8')
        print(json.dumps(receipt,ensure_ascii=False))
    if not receipt['ok']:raise RuntimeError('live_audit_not_passed_no_replay')

if __name__=='__main__':
    p=argparse.ArgumentParser();group=p.add_mutually_exclusive_group();group.add_argument('--approved-run',action='store_true');group.add_argument('--approved-prepare',action='store_true');p.add_argument('--confirm');p.add_argument('--boundary-evidence')
    a=p.parse_args()
    if a.approved_prepare:prepare(a)
    elif a.approved_run:
        # Refuse before creating Windows asyncio's internal socketpair.
        if a.confirm!=ACK:raise RuntimeError('new_explicit_approval_required')
        asyncio.run(execute(a))
    else:print(json.dumps(plan(),ensure_ascii=False,indent=2))
