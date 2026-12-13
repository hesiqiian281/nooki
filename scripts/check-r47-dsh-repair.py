"""Focused repaired-candidate checks. Fake transports/processes; no app config."""
import asyncio
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import runpy
import socket
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1];OUT=ROOT/'.runtime-cache/r47-dsh-offline-repair-20261116'
OWN=Path(tempfile.mkdtemp(prefix='checks-',dir=OUT))
pkg=types.ModuleType('core');pkg.__path__=[str(OUT/'candidate-source/engine/core')];sys.modules['core']=pkg
from core import dsh_live_io as live,dsh_runtime_adapter as adapter
from core.dsh_lifecycle import Lifecycle,ServiceFault
from core.dsh_service_lease import ServiceLease
from core.dsh_ws_client import SingleOriginConnect
entry=runpy.run_path(str(OUT/'candidate-source/operator/run-one-audit.py'),run_name='offline_entry')
probe=runpy.run_path(str(OUT/'candidate-source/operator/probe-driver.py'),run_name='offline_probe')

def audit(event,args):
    if event in {'socket.connect','socket.bind'}:
        frame=sys._getframe(1)
        while frame and frame.f_code is not socket._fallback_socketpair.__code__:frame=frame.f_back
        if frame is not None and args[1][0] in {'127.0.0.1','::1'} and args[1][1] not in {3080,18298,55471,55472}:return
    if event in {'socket.connect','socket.bind','subprocess.Popen','os.system'}:raise RuntimeError('offline_real_io_denied')
sys.addaudithook(audit)

class ManifestChecks(unittest.TestCase):
    def setUp(self):
        self.base=Path(tempfile.mkdtemp(dir=OWN));self.file=self.base/'candidate-source/example.py';self.file.parent.mkdir();self.file.write_bytes(b'own synthetic source')
        self.row={'file':'candidate-source/example.py','sha256':hashlib.sha256(self.file.read_bytes()).hexdigest()}
    def write(self,value): (self.base/'source-manifest.json').write_text(json.dumps(value),encoding='utf-8')
    def test_sources_key_and_batch_base_from_expected_cwd(self):
        self.write({'sources':[self.row]});previous=Path.cwd()
        try:
            os.chdir(ROOT);self.assertEqual(entry['validate_source_manifest'](self.base),1)
            os.chdir(self.base);self.assertEqual(entry['validate_source_manifest'](self.base),1)
        finally:os.chdir(previous)
        self.assertEqual(entry['OUT'],OUT)
    def test_wrong_key_and_empty_list_refused(self):
        for value in [{'files':[self.row]},{'sources':[]}]:
            self.write(value)
            with self.assertRaisesRegex(RuntimeError,'schema_invalid'):entry['validate_source_manifest'](self.base)
    def test_escape_absolute_backslash_and_wrong_prefix_refused(self):
        for name in ['candidate-source/../../outside.py',str(self.file),'candidate-source\\example.py','engine/example.py','candidate-source/./example.py']:
            self.write({'sources':[{**self.row,'file':name}]})
            with self.assertRaisesRegex(RuntimeError,'path_invalid'):entry['validate_source_manifest'](self.base)
    def test_hash_mismatch_duplicate_and_missing_file_refused(self):
        self.write({'sources':[{**self.row,'sha256':'0'*64}]})
        with self.assertRaisesRegex(RuntimeError,'sealed_source_changed'):entry['validate_source_manifest'](self.base)
        self.write({'sources':[self.row,self.row]})
        with self.assertRaisesRegex(RuntimeError,'path_invalid'):entry['validate_source_manifest'](self.base)
        self.file.unlink();self.write({'sources':[self.row]})
        with self.assertRaisesRegex(RuntimeError,'sealed_source_changed'):entry['validate_source_manifest'](self.base)

class ThreadNow:
    ident=None
    fail_at=0;starts=0
    def __init__(self,target,args=(),**kw):self.target=target;self.args=args
    def start(self):
        ThreadNow.starts+=1
        if ThreadNow.starts==ThreadNow.fail_at:raise RuntimeError('synthetic_thread_failure')
        self.ident=1;self.target(*self.args)
    def join(self,*a):pass
    def is_alive(self):return False

METRICS={'measurement':'runtime-observed-v1','sessionId':'returned-owned','registeredTools':[],'registeredProviders':[],
    **{k:0 for k in ['modelStreamAttempts','modelPrepareAttempts','modelAdapterAttempts','toolExecuteAttempts','toolPrepareAttempts','toolDispatchAttempts','sessionRequestHeaders','sessionToolCalls']}}
class Process:
    def __init__(self,nonce,*,timeout=False,exitcode=None,metrics=None):
        self.code=exitcode;self.timeout=timeout;self.waits=0;self.kills=0;self.pid=12345
        self.stdin=io.BytesIO();self.stderr=io.BytesIO()
        frames=[{'type':'ready','nonce':nonce,'origin':'http://127.0.0.1:55471','version':'0.2.1-rc.2','tools':[],'providers':[],
                 'authenticationUrl':'http://127.0.0.1:55471/connect?token=SYNTHETIC'},
                {'type':'closed','nonce':nonce,'reason':'requested','disposed':True,'metrics':metrics or METRICS}]
        self.stdout=io.BytesIO(('\n'.join(json.dumps(x) for x in frames)+'\n').encode())
    def poll(self):return self.code
    def wait(self,timeout):
        self.waits+=1
        if self.timeout:raise subprocess.TimeoutExpired('owned-fake',timeout)
        if self.code is None:self.code=0
        return self.code
    def kill(self):self.kills+=1;self.timeout=False;self.code=-9

class Carrier:
    def __init__(self,*a):self.session=types.SimpleNamespace(session_id='returned-owned');self.closed=False
    async def authenticate(self,*a):pass
    async def connect(self):pass
    async def close(self):self.closed=True

class IOChecks(unittest.IsolatedAsyncioTestCase):
    def make(self,*,timeout=False,exitcode=None,metrics=None):
        directory=Path(tempfile.mkdtemp(dir=OWN))
        pins=(('package.json','a'*64),)+tuple(('owned-'+str(n)+'.js','b'*64) for n in range(13))
        contract=adapter.prepare_contract(node=str(directory/'bin/node.exe'),installed=str(directory/'public'),endpoint_url='http://127.0.0.1:55471',
            owned_root=str(directory),profile_name='whale-owned-http-audit',profile_sha256='c'*64,pins=pins)
        plan=adapter.launch_plan(contract)
        grant=live.approve_one_audit(plan,confirmed=entry['ACK'],boundary_evidence='d'*64,expires=200,clock=lambda:100)
        calls=[]
        def allocate(args,**kw):
            value=Process(args[-1],timeout=timeout,exitcode=exitcode,metrics=metrics);calls.append(value);return value
        service=live.MinimalHttpIO(contract,runtime_dir=OUT/'candidate-source/runtime',grant=grant,clock=lambda:100,process_factory=allocate,port_probe=lambda _:None,carrier_factory=Carrier)
        return service,plan,directory,calls
    async def start(self,service,plan,fail_at=0):
        ThreadNow.starts=0;ThreadNow.fail_at=fail_at
        with patch.object(live.threading,'Thread',ThreadNow):return await service.start(plan,'e'*32)
    async def test_first_and_second_reader_failure_keep_owned_child_and_cleanup(self):
        for index in [1,2]:
            service,plan,_,calls=self.make();owned=await self.start(service,plan,index)
            self.assertIs(owned,service.owned);self.assertIs(owned.handle,calls[0])
            with self.assertRaisesRegex(ServiceFault,'connection_failed'):await service.ready(owned,'e'*32,plan.endpoint)
            receipt=await service.stop(owned,'e'*32);self.assertTrue(receipt.closed and receipt.released);self.assertTrue(calls[0].stdout.closed)
            with self.assertRaises(ServiceFault):await service.start(plan,'f'*32)
            self.assertEqual(len(calls),1)
    async def test_original_lifecycle_owns_failed_start_until_close(self):
        service,plan,directory,calls=self.make()
        async def runtime_check(_):return adapter.RuntimeCheck(plan.version,service.contract.node,service.contract.installed,plan.runtime_fingerprint,plan.profile_sha256,14,())
        service.runtime_check=runtime_check
        wrapper=adapter.RuntimeAdapter(service.contract,service,lambda url:ServiceLease(directory,url,'fake-host','fake-birth'))
        owner=Lifecycle(wrapper,plan.endpoint)
        ThreadNow.starts=0;ThreadNow.fail_at=1
        with patch.object(live.threading,'Thread',ThreadNow):
            with self.assertRaises(Exception):await owner.ensure(allow_start=True)
        result=await owner.close();self.assertTrue(result['closed']);self.assertEqual(len(calls),1);self.assertEqual(calls[0].kills,0)
    async def test_timeout_retains_unknown_and_never_kills_dsh_or_restarts(self):
        service,plan,_,calls=self.make(timeout=True);owned=await self.start(service,plan,1)
        receipt=await service.stop(owned,'e'*32);self.assertFalse(receipt.closed);self.assertIs(service.owned,owned);self.assertEqual(calls[0].kills,0)
        with self.assertRaises(ServiceFault):await service.start(plan,'f'*32)
    async def test_crash_closes_known_pipes_without_claiming_successful_exit(self):
        service,plan,_,calls=self.make(exitcode=7);owned=await self.start(service,plan)
        self.assertTrue((await service.stop(owned,'e'*32)).closed);self.assertEqual(service.exitcode,7)
    async def test_observed_metrics_match_exact_session_and_zero_attempts(self):
        service,plan,_,_=self.make();owned=await self.start(service,plan)
        await service.ready(owned,'e'*32,plan.endpoint);await service.stop(owned,'e'*32)
        self.assertTrue(service.metrics_verified);self.assertEqual(service.observed_metrics['sessionId'],'returned-owned')
    async def test_nonzero_missing_and_other_session_metrics_rejected(self):
        service,_,_,_=self.make();service.carrier=Carrier()
        for value in [None,{}, {**METRICS,'modelStreamAttempts':1},{**METRICS,'sessionId':'other'},{**METRICS,'modelStreamAttempts':False}]:self.assertFalse(service._metrics_valid(value))

class WsChecks(unittest.IsolatedAsyncioTestCase):
    async def test_all_redirect_codes_same_and_other_origin_are_terminal(self):
        from websockets.exceptions import InvalidStatus
        from websockets.http11 import Response
        from websockets.datastructures import Headers
        for status in [300,301,302,303,307,308]:
            for address in ['ws://127.0.0.1:55471/again','ws://192.0.2.1:9/never-contacted']:
                error=InvalidStatus(Response(status,'synthetic',Headers({'Location':address}),b''))
                self.assertIs(object.__new__(SingleOriginConnect).process_redirect(error),error)
    async def test_actual_library_aborts_one_handshake_without_following_or_retrying(self):
        from websockets.exceptions import InvalidStatus
        from websockets.http11 import Response
        from websockets.datastructures import Headers
        instance=object.__new__(SingleOriginConnect);instance.open_timeout=1;instance.additional_headers={};instance.user_agent_header=None
        calls=[];aborts=[]
        error=InvalidStatus(Response(302,'synthetic',Headers({'Location':'ws://192.0.2.1:9/never-contacted'}),b''))
        async def handshake(*a):raise error
        async def open_one():calls.append(1);return types.SimpleNamespace(handshake=handshake,transport=types.SimpleNamespace(abort=lambda:aborts.append(1)))
        instance.open_tcp_connection=open_one
        with self.assertRaises(InvalidStatus):await instance.connect()
        self.assertEqual((len(calls),len(aborts)),(1,1))
    async def test_non_redirect_error_remains_same_terminal_error(self):
        error=RuntimeError('synthetic-handshake-error');self.assertIs(object.__new__(SingleOriginConnect).process_redirect(error),error)

class ProbeChecks(unittest.TestCase):
    def make(self,*,timeout=False,kill_fails=False,reply=None):
        value=Process('e'*32,timeout=timeout);value.returncode=0
        def communicate(input,timeout):
            if value.timeout:raise subprocess.TimeoutExpired('owned-canary',timeout)
            value.code=0;return json.dumps(reply or {'status':'access_denied_needs_wfp_correlation'}).encode(),b''
        value.communicate=communicate
        if kill_fails:
            def fail_kill():value.kills+=1;raise OSError('synthetic kill denied')
            value.kill=fail_kill
        c=probe['OwnedCanary'](probe['allowed_commands']()[0],{},factory=lambda *a,**k:value)
        return c,value
    def test_command_allowlist_has_exact_seven_cases_and_no_dns_or_dsh(self):
        commands=probe['allowed_commands']();self.assertEqual(len(commands),7)
        self.assertFalse(any('lib/bin.js' in arg or arg=='dns' for cmd in commands for arg in cmd))
        c=probe['OwnedCanary'](('arbitrary.exe','command'),{},factory=lambda *a,**k:self.fail('should not allocate'))
        with self.assertRaisesRegex(RuntimeError,'allowlisted'):c.start()
    def test_normal_exit_is_closed_and_idempotent(self):
        c,p=self.make();c.run(1);self.assertTrue(c.closed);self.assertTrue(c.close());self.assertEqual(p.kills,0)
    def test_timed_out_canary_kills_only_retained_handle_and_reaps(self):
        c,p=self.make(timeout=True)
        with self.assertRaises(subprocess.TimeoutExpired):c.run(1)
        self.assertTrue(c.closed and c.forced);self.assertEqual(p.kills,1)
    def test_failed_kill_stays_unknown_and_does_not_repeat(self):
        c,p=self.make(timeout=True,kill_fails=True)
        with self.assertRaisesRegex(RuntimeError,'cleanup_unknown'):c.run(1)
        self.assertFalse(c.close());self.assertIs(c.process,p);self.assertEqual(p.kills,1)
    def test_listener_reader_start_failure_still_reaps_canary(self):
        c,p=self.make();ThreadNow.starts=0;ThreadNow.fail_at=1
        with patch.object(probe['threading'],'Thread',ThreadNow):
            with self.assertRaisesRegex(RuntimeError,'synthetic_thread_failure'):c.listen(55471)
        self.assertTrue(c.closed);self.assertEqual(p.kills,0)
    def test_expired_probe_deadline_refuses_before_allocation(self):
        c=probe['OwnedCanary'](probe['allowed_commands']()[0],{},factory=lambda *a,**k:self.fail('allocation forbidden'),deadline=0)
        with self.assertRaisesRegex(RuntimeError,'batch_deadline'):c.start()

class ProbeFlowChecks(unittest.TestCase):
    def exercise(self,fail_kind=None):
        batch=Path(tempfile.mkdtemp(dir=OWN));owned=batch/'live-check-001'
        for name in ['bin','home','work','tmp','lease','file-canary']:(owned/name).mkdir(parents=True,exist_ok=True)
        public=batch/'public-node.exe';public.write_bytes(b'not executable; fake process only')
        (owned/'bin/node.exe').write_bytes(public.read_bytes());(owned/'preparation.json').write_text('{}',encoding='utf-8')
        (batch/'admission.json').write_text(json.dumps({'node':str(public)}),encoding='utf-8')
        children=[];requests=[];checks=[]
        class Child(Process):
            def __init__(self,argv):
                super().__init__('e'*32);self.returncode=0;self.kind=argv[-1]
                port=55471 if self.kind=='--approved-private-listener' else 55472
                self.stdout=io.BytesIO((json.dumps({'bound':True,'port':port,'pid':self.pid})+'\n').encode())
            def communicate(self,input,timeout):
                if self.kind==fail_kind:self.timeout=True;raise subprocess.TimeoutExpired('fake-probe',timeout)
                self.code=0
                return json.dumps({'kind':self.kind,'status':'access_denied_needs_wfp_correlation','wfpProof':False}).encode(),b''
        def spawn(argv,**kw):value=Child(argv);children.append(value);return value
        Real=probe['OwnedCanary']
        def owned_canary(argv,env,**kw):return Real(argv,env,factory=spawn,**kw)
        class Http:
            def __init__(self,host,port,timeout):self.host=host;self.port=port;checks.append((host,port))
            def request(self,method,target):requests.append((method,target))
            def getresponse(self):return types.SimpleNamespace(status=200,read=lambda _:b'R47-OWNED-CANARY')
            def close(self):pass
        g=probe['execute'].__globals__
        descriptor={'verify_reviewed':lambda:None,'no_links':lambda _:None,'types':types,'sys':sys}
        ThreadNow.starts=0;ThreadNow.fail_at=0
        with patch.dict(g,{'OUT':batch,'OWN':owned,'OwnedCanary':owned_canary}),patch.object(probe['runpy'],'run_path',lambda *a,**k:descriptor),patch.object(live,'probe_unused',lambda _:None),patch.object(probe['http'].client,'HTTPConnection',Http),patch.object(probe['threading'],'Thread',ThreadNow):
            if fail_kind:
                with self.assertRaises(subprocess.TimeoutExpired):probe['execute'](probe['ACK'])
            else:probe['execute'](probe['ACK'])
            count=len(children)
            with self.assertRaises(FileExistsError):probe['execute'](probe['ACK'])
            self.assertEqual(len(children),count)
        result=json.loads((batch/'probe-result.json').read_text(encoding='utf-8'))
        self.assertTrue(result['cleanupConfirmed']);self.assertFalse(result['wfpProof']);self.assertFalse(result['dshStarted'])
        self.assertEqual(checks,[('127.0.0.1',55471)]);self.assertEqual(requests,[('GET','/')])
        if fail_kind:self.assertLess(len(children),7);self.assertEqual(sum(c.kills for c in children),1)
        else:self.assertEqual(len(children),7);self.assertEqual(sum(c.kills for c in children),0)
    def test_fixed_seven_canary_flow_one_get_and_no_replay(self):self.exercise()
    def test_probe_timeout_stops_later_cases_and_reaps_owned_children(self):self.exercise('tcp4')

class EntryChecks(unittest.IsolatedAsyncioTestCase):
    async def exercise(self,*,metrics=True,business_error=False):
        project=Path(tempfile.mkdtemp(dir=OWN));batch=project/'.runtime-cache/isolated';batch.mkdir(parents=True)
        runtime=batch/'candidate-source/runtime';runtime.mkdir(parents=True)
        profile=runtime/'http-profile.cjs';profile.write_bytes(b'own synthetic profile fixture')
        sha=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
        (batch/'source-manifest.json').write_text(json.dumps({'sources':[{'file':'candidate-source/runtime/http-profile.cjs','sha256':sha(profile)}]}),encoding='utf-8')
        public=batch/'public';public.mkdir();pins={}
        for name in ['package.json']+['module-'+str(n)+'.js' for n in range(13)]:
            file=public/name;file.write_bytes(b'own synthetic public fixture');pins[name]=sha(file)
        node=public/'node.exe';node.write_bytes(b'not executable; fake process only')
        helper=project/'fixture-helper.py';helper.write_bytes(b'own test helper')
        frozen={'public':[{'file':'package.json','sha256':pins['package.json']}],
            'candidate':[{'file':'candidate-source/runtime/http-profile.cjs','sha256':sha(profile)}],
            'helpers':[{'file':'fixture-helper.py','sha256':sha(helper)}],'nodeSha256':sha(node)}
        inputs=batch/'reviewed-runtime-inputs.json';inputs.write_text(json.dumps(frozen),encoding='utf-8')
        (batch/'admission.json').write_text(json.dumps({'node':str(node),'installed':str(public),'pins':pins}),encoding='utf-8')
        run=batch/'live-check-001'
        for d in ['bin','lease','work']: (run/d).mkdir(parents=True,exist_ok=True)
        private=run/'bin/node.exe';private.write_bytes(node.read_bytes())
        (run/'preparation.json').write_text(json.dumps({'started':False,'nodeSha256':sha(private)}),encoding='utf-8')
        import time
        proof=batch/'approved-boundary-evidence.json'
        proof.write_text(json.dumps({'schema':1,'privateNode':str(private),'origin':'http://127.0.0.1:55471',
            'nodeSha256':sha(private),'reviewedInputsSha256':sha(inputs),'activeRulesVerified':True,'wfpDataPlaneVerified':True,
            'fileCanaryVerified':True,'dnsDelegationReviewed':True,'realStartupAuthorized':False,'expiresEpoch':time.time()+60,
            'fixtureOnly':'fake project and non-executable Node; cannot authorize actual entry'}),encoding='utf-8')
        counters={'starts':0,'stops':0,'business':0}
        from core.dsh_lifecycle import OwnedProcess,ServiceEvidence,StopEvidence,PROTOCOL
        class FakeIO:
            synthetic_only=True
            def __init__(self,c,**kw):
                self.c=c;self.plan=adapter.launch_plan(c);self.process=None;self.exitcode=None;self.shutdown_receipt=None;self.observed_metrics=None;self.metrics_verified=False
                async def business(cwd):
                    counters['business']+=1
                    if business_error:raise ConnectionError('synthetic business failure')
                    return {'sessionId':'returned-owned','matchedSnapshot':True,'cancelAccepted':True,'revokedCookie401':True}
                self.carrier=types.SimpleNamespace(audit_session=business)
            def admitted_for(self,*a):return True
            async def inspect(self,*a):return None
            async def runtime_check(self,p):return adapter.RuntimeCheck(p.version,self.c.node,self.c.installed,p.runtime_fingerprint,p.profile_sha256,14,())
            async def start(self,p,nonce):counters['starts']+=1;self.process=OwnedProcess(object(),'owned-fake','fake-birth',nonce);return self.process
            async def ready(self,p,n,target):return ServiceEvidence(target,p.instance_id,self.c.version,PROTOCOL,True,'slash-args')
            async def identity(self,p,n):return p
            async def stop(self,p,n):
                counters['stops']+=1;self.exitcode=0;self.shutdown_receipt={'fixture':True};self.observed_metrics=METRICS;self.metrics_verified=metrics
                return StopEvidence(p.instance_id,n,True,True)
            async def detach(self,*a):raise AssertionError('external detach not expected')
        g=entry['execute'].__globals__
        with patch.dict(g,{'ROOT':project,'OUT':batch,'LIVE':run,'RUNTIME':runtime}),patch.object(live,'MinimalHttpIO',FakeIO),patch.object(live,'probe_unused',lambda _:None):
            args=types.SimpleNamespace(confirm=entry['ACK'],boundary_evidence=str(proof))
            if business_error:
                with self.assertRaises(ConnectionError):await entry['execute'](args)
            elif not metrics:
                with self.assertRaisesRegex(RuntimeError,'not_passed'):await entry['execute'](args)
            else:await entry['execute'](args)
            with self.assertRaisesRegex(RuntimeError,'already_attempted'):await entry['execute'](args)
        result=json.loads((run/'sanitized-result.json').read_text(encoding='utf-8'))
        self.assertEqual(counters,{'starts':1,'stops':1,'business':1});self.assertEqual(result['ok'],metrics and not business_error)
    async def test_full_entry_preflight_to_existing_lifecycle_and_final_receipt(self):await self.exercise()
    async def test_full_entry_missing_measurement_is_not_success(self):await self.exercise(metrics=False)
    async def test_full_entry_business_error_still_closes_once_no_replay(self):await self.exercise(business_error=True)

if __name__=='__main__':
    suite=unittest.TestSuite()
    classes=[WsChecks] if '--ws' in sys.argv else [ManifestChecks,IOChecks,WsChecks,ProbeChecks,ProbeFlowChecks,EntryChecks]
    for cls in classes:suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(cls))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    (OWN/'result.json').write_text(json.dumps({'tests':result.testsRun,'failures':len(result.failures),'errors':len(result.errors),'realDsh':0,'realProbes':0}),encoding='utf-8')
    print('owned evidence:',OWN)
    sys.exit(not result.wasSuccessful())
