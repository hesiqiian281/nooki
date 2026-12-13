"""No application imports, sockets, DSH processes or private files."""
import asyncio
import contextlib
import dataclasses
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import socket
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/r47-dsh-live-candidate-20261116'
SOURCE=OUT/'candidate-source/engine'
OWN=Path(tempfile.mkdtemp(prefix='io-offline-',dir=OUT))
pkg=types.ModuleType('core');pkg.__path__=[str(SOURCE/'core')];sys.modules['core']=pkg
from core import dsh_live_io as live,dsh_runtime_adapter as adapter
from core.dsh_lifecycle import ServiceFault,OwnedProcess,Lifecycle
from core.dsh_service_lease import ServiceLease
admission=json.loads((OUT/'admission.json').read_text(encoding='utf-8'))
def audit(event,args):
    # Windows' unmodified asyncio uses the stdlib's ephemeral loopback socketpair.
    # Admit only that exact stdlib code object; test service sockets stay denied.
    if event in {'socket.connect','socket.bind'}:
        frame=sys._getframe(1)
        while frame and frame.f_code is not socket._fallback_socketpair.__code__:frame=frame.f_back
        address=args[1]
        if frame is not None and isinstance(address,tuple) and address[0] in {'127.0.0.1','::1'} and address[1] not in {3080,18298,55471}:
            return
    if event in {'socket.connect','socket.bind','subprocess.Popen','os.system'}:raise RuntimeError('offline_real_io_denied')
sys.addaudithook(audit)

def contract(directory=OWN):
    return adapter.prepare_contract(node=str(directory/'bin/node.exe'),installed=admission['installed'],endpoint_url='http://127.0.0.1:55471',
        owned_root=str(directory),profile_name='whale-owned-http-audit',
        profile_sha256=hashlib.sha256((OUT/'candidate-source/runtime/http-profile.cjs').read_bytes()).hexdigest(),pins=tuple(admission['pins'].items()))

class Recorder(io.BytesIO):
    def close(self):self.closed_for_test=True

class Process:
    def __init__(self,nonce,*,exitcode=None,timeout=False,ready_override=None):
        self.code=exitcode;self.timeout=timeout;self.waits=0
        ready={'type':'ready','nonce':nonce,'origin':'http://127.0.0.1:55471','version':'0.2.1-rc.2','tools':[],'providers':[],
               'authenticationUrl':'http://127.0.0.1:55471/connect?token=SYNTHETIC&interactions=answer'}
        ready.update(ready_override or {})
        self.stdin=Recorder();self.stdout=io.BytesIO((json.dumps(ready)+'\n'+json.dumps({'type':'closed','nonce':nonce,'reason':'requested','disposed':True})+'\n').encode());self.stderr=io.BytesIO()
    def poll(self):return self.code
    def wait(self,timeout):
        self.waits+=1
        if self.timeout:raise subprocess.TimeoutExpired('owned-fixture',timeout)
        self.code=0;return 0

class CarrierStub:
    def __init__(self,*a,fail=False):self.fail=fail;self.closed=False
    async def authenticate(self,url):
        if self.fail:raise ServiceFault('auth_failed')
    async def connect(self):pass
    async def close(self):self.closed=True

class IOChecks(unittest.IsolatedAsyncioTestCase):
    def make(self,*,process_options=None,carrier=None,probe=None,authorized=True):
        c=contract();p=adapter.launch_plan(c)
        grant=live.approve_one_audit(p,confirmed='APPROVE_R47_RC2_ONE_300_SECOND_AUDIT',boundary_evidence='a'*64,expires=150,clock=lambda:100) if authorized else None
        calls=[];self.child=None
        def spawn(args,**kw):
            calls.append((args,kw));self.child=Process(args[-1],**(process_options or {}));return self.child
        service=live.MinimalHttpIO(c,runtime_dir=OUT/'candidate-source/runtime',grant=grant,clock=lambda:100,
            process_factory=spawn,port_probe=probe or (lambda _:None),carrier_factory=carrier or CarrierStub)
        return service,p,calls
    async def test_unapproved_start_and_probe_are_denied_without_io(self):
        service,p,calls=self.make(authorized=False)
        with self.assertRaises(ServiceFault):await service.inspect(p.endpoint)
        with self.assertRaises(ServiceFault):await service.start(p,'c'*32)
        self.assertEqual(calls,[])
        with self.assertRaises(ServiceFault):adapter.RuntimeAdapter(service.contract,service,lambda _:None)
    async def test_expired_and_copied_grant_are_invalid(self):
        service,p,calls=self.make();service.clock=lambda:151
        with self.assertRaises(ServiceFault):await service.start(p,'c'*32)
        service.clock=lambda:100;service.grant=dataclasses.replace(service.grant)
        with self.assertRaises(ServiceFault):await service.start(p,'c'*32)
        self.assertFalse(calls)
    async def test_fixed_private_executable_and_sanitized_environment(self):
        service,p,calls=self.make();process=await service.start(p,'c'*32)
        argv,kw=calls[0];self.assertEqual(argv[0],str(OWN/'bin/node.exe'));self.assertIn('--permission',argv)
        self.assertTrue(kw['creationflags']==getattr(subprocess,'CREATE_NO_WINDOW',0));self.assertNotIn('PATH',kw['env']);self.assertNotIn('OPENAI_API_KEY',kw['env'])
        self.assertNotIn(str(Path(admission['installed'])/'lib/bin.js'),argv)
        await service.stop(process,'c'*32)
    async def test_port_conflict_never_connects_or_starts(self):
        def occupied(_):raise ServiceFault('port_conflict')
        service,p,calls=self.make(probe=occupied)
        with self.assertRaisesRegex(ServiceFault,'port_conflict'):await service.inspect(p.endpoint)
        self.assertFalse(calls)
    async def test_real_public_pins_and_profile_check(self):
        service,p,_=self.make();value=await service.runtime_check(p);self.assertEqual(value.exact_files,14);self.assertEqual(value.tools,())
    async def test_reviewed_material_tamper_fails_before_start(self):
        root=OWN/'freeze-fixture';batch=root/'.runtime-cache/check';public=root/'public';batch.mkdir(parents=True);public.mkdir()
        for file in [public/'a.js',batch/'b.py',root/'helper.py']:file.write_text('own synthetic code',encoding='utf-8')
        row=lambda file,name:{'file':name,'sha256':hashlib.sha256(file.read_bytes()).hexdigest()}
        frozen={'public':[row(public/'a.js','a.js')],'candidate':[row(batch/'b.py','b.py')],'helpers':[row(root/'helper.py','helper.py')]}
        (batch/'reviewed-runtime-inputs.json').write_text(json.dumps(frozen),encoding='utf-8')
        live.verify_frozen_files(batch,public)
        (public/'a.js').write_text('tampered',encoding='utf-8')
        with self.assertRaisesRegex(ServiceFault,'incompatible'):live.verify_frozen_files(batch,public)
    async def test_owned_connect_and_exact_shutdown(self):
        service,p,_=self.make();process=await service.start(p,'d'*32);value=await service.ready(process,'d'*32,p.endpoint)
        self.assertTrue(value.authenticated);receipt=await service.stop(process,'d'*32)
        self.assertTrue(receipt.closed and receipt.released);self.assertEqual(service.exitcode,0);self.assertIsNotNone(service.shutdown_receipt)
        self.assertEqual(json.loads(self.child.stdin.getvalue()),{'type':'shutdown','nonce':'d'*32})
        self.assertTrue(self.child.stdout.closed and self.child.stderr.closed)
    async def test_auth_failure_still_allows_owned_cleanup(self):
        service,p,_=self.make(carrier=lambda _:CarrierStub(fail=True));process=await service.start(p,'c'*32)
        with self.assertRaisesRegex(ServiceFault,'auth_failed'):await service.ready(process,'c'*32,p.endpoint)
        self.assertTrue(service.carrier.closed);self.assertTrue((await service.stop(process,'c'*32)).released)
    async def test_wrong_nonce_ready_is_rejected(self):
        service,p,_=self.make(process_options={'ready_override':{'nonce':'e'*32}});process=await service.start(p,'c'*32)
        with self.assertRaises(ServiceFault):await service.ready(process,'c'*32,p.endpoint)
        self.assertTrue((await service.stop(process,'c'*32)).released)
    async def test_crash_is_not_readiness_and_handles_are_closed(self):
        service,p,_=self.make(process_options={'exitcode':7});process=await service.start(p,'c'*32)
        with self.assertRaisesRegex(ServiceFault,'process_exited'):await service.ready(process,'c'*32,p.endpoint)
        result=await service.stop(process,'c'*32);self.assertTrue(result.released);self.assertEqual(service.exitcode,7)
    async def test_hung_shutdown_unknown_no_kill_or_relaunch(self):
        service,p,calls=self.make(process_options={'timeout':True});process=await service.start(p,'c'*32)
        result=await service.stop(process,'c'*32);self.assertFalse(result.closed);self.assertFalse(result.released)
        with self.assertRaises(ServiceFault):await service.start(p,'d'*32)
        self.assertEqual(len(calls),1)
    async def test_external_or_changed_process_cannot_stop(self):
        service,p,_=self.make();process=await service.start(p,'c'*32)
        changed=dataclasses.replace(process)
        with self.assertRaises(ServiceFault):await service.stop(changed,'c'*32)
        self.assertEqual(self.child.waits,0);await service.stop(process,'c'*32)
    async def test_existing_lifecycle_and_lease_own_the_new_io(self):
        directory=Path(tempfile.mkdtemp(dir=OWN));service,p,_=self.make()
        wrapper=adapter.RuntimeAdapter(service.contract,service,lambda target:ServiceLease(directory,target,'offline-host','offline-birth'))
        owner=Lifecycle(wrapper,p.endpoint);await owner.ensure(allow_start=True)
        self.assertEqual(owner.snapshot()['state'],'owned_ready');await owner.close()
        self.assertTrue(wrapper.stop_result.released)

class Reply:
    def __init__(self,status,body=None,headers=None):self.status_code=status;self.headers=headers or {};self.body=body
    async def aiter_bytes(self):yield json.dumps(self.body).encode() if self.body is not None else b''

class Http:
    def __init__(self,fail_at=0):self.calls=[];self.closed=False;self.fail_at=fail_at
    @contextlib.asynccontextmanager
    async def stream(self,method,url,headers,json):
        self.calls.append((method,url,headers,json));n=len(self.calls)
        if n==self.fail_at:yield Reply(401);return
        if n<=2:yield Reply(302,headers={'set-cookie':'dsh-auth-test=v2.body.signature; HttpOnly','location':'./api/remote.mux'})
        elif n==5:yield Reply(401)
        else:yield Reply(200,{'type':'server-response','rpcId':json['rpcId'],'result':{'ok':True,'value':{'sessionId':'actual-returned','agentPreset':'whale-owned-http-audit'} if n==3 else {'accepted':True}}})
    async def aclose(self):self.closed=True

class WS:
    def __init__(self):self.sent=[];self.closed=False
    async def send(self,raw):self.sent.append(json.loads(raw))
    async def recv(self):
        row=self.sent[-1]
        if row['endpoint']=='$events':value={'type':'ready','clientId':'actual-client','host':{}}
        else:value={'type':'snapshot','header':{'id':'actual-returned','cwd':str(OWN/'work'),'agentPreset':'whale-owned-http-audit'},'cursor':0,'records':[]}
        return json.dumps({'type':'item','streamId':row['streamId'],'value':value})
    async def close(self):self.closed=True

class CarrierChecks(unittest.IsolatedAsyncioTestCase):
    async def make(self,fail_at=0):
        http=Http(fail_at);ws=WS();ws_calls=[]
        async def connect(*a,**kw):ws_calls.append((a,kw));return ws
        carrier=live.LocalCarrier('http://127.0.0.1:55471',http=http,websocket=connect)
        return carrier,http,ws,ws_calls
    async def test_complete_bounded_business_receipts_and_resource_close(self):
        c,h,w,calls=await self.make();await c.authenticate('http://127.0.0.1:55471/connect?token=SYNTHETIC&interactions=answer');await c.connect()
        result=await c.audit_session(str(OWN/'work'));self.assertEqual(result['sessionId'],'actual-returned');self.assertEqual(len(h.calls),5);self.assertEqual(len(calls),1)
        self.assertIsNone(calls[0][1]['proxy']);self.assertEqual(w.sent[1]['payload']['args']['request']['address']['sessionId'],'actual-returned')
        await c.close();self.assertTrue(h.closed and w.closed);self.assertIsNone(c.cookie)
    async def test_auth_failure_not_retried(self):
        c,h,_,calls=await self.make(1)
        with self.assertRaises(ServiceFault):await c.authenticate('http://127.0.0.1:55471/connect?token=x')
        self.assertEqual(len(h.calls),1);self.assertTrue(c.failed);self.assertFalse(calls);await c.close()
    async def test_external_authority_and_arbitrary_endpoint_refused(self):
        c,h,_,_=await self.make()
        with self.assertRaises(ServiceFault):await c.authenticate('http://outside.invalid/connect?token=x')
        with self.assertRaises(ServiceFault):await c.request('POST','/api/session/prompt',body={})
        self.assertFalse(h.calls)
    async def test_connection_not_ready_no_session_request(self):
        c,h,_,_=await self.make()
        with self.assertRaises(ServiceFault):await c.audit_session(str(OWN/'work'))
        self.assertFalse(h.calls)
    async def test_disconnect_is_unknown_no_reconnect(self):
        c,h,w,calls=await self.make();await c.authenticate('http://127.0.0.1:55471/connect?token=x')
        async def disconnected():raise ConnectionError('synthetic')
        w.recv=disconnected
        with self.assertRaises(ConnectionError):await c.connect()
        with self.assertRaises(ServiceFault):await c.connect()
        self.assertEqual(len(calls),1);await c.close()
    async def test_bad_business_rpc_id_rejects_success_status(self):
        c,h,w,_=await self.make();await c.authenticate('http://127.0.0.1:55471/connect?token=x');await c.connect()
        original=h.stream
        @contextlib.asynccontextmanager
        async def bad(*a,**k):
            async with original(*a,**k) as response:
                if response.body is not None:response.body['rpcId']='wrong'
                yield response
        h.stream=bad
        with self.assertRaises(ServiceFault):await c.audit_session(str(OWN/'work'))
        self.assertTrue(c.failed);self.assertEqual(len(h.calls),3);await c.close()

if __name__=='__main__':
    suite=unittest.TestSuite([unittest.defaultTestLoader.loadTestsFromTestCase(IOChecks),unittest.defaultTestLoader.loadTestsFromTestCase(CarrierChecks)])
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    (OWN/'result.json').write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'realDshStarts':0,'realSocketOperations':0,'realCredentialsRead':0}),encoding='utf-8')
    print('evidence:',OWN)
    sys.exit(not result.wasSuccessful())
