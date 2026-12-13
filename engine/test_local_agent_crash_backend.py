"""Private lifecycle + original dynamic host on owned files; no live app/config."""
import ast
import asyncio
import copy
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from core import local_agent_acceptance as admission
from core import local_agent_boot_wire as channel
from core import local_agent_runtime_contract as wire
from core import local_agent_crash_backend as backend
from core import local_agent_request_meter as metering
from core import desktop_memory_natural
from core.local_agent_crash_store import CONTRACT,open_crash_store,CrashStoreError
from core.local_agent_daily_guard import create_daily_guard
from test_local_agent_request_meter import actual_owned_prompt_tokens

ROOT=Path(__file__).resolve().parent.parent
CONFIG=json.loads((ROOT/'scripts/fixtures/local-agent-session.fixture.json').read_text('utf-8'))['configuration']
BINDING=dict(domainId='d'*48,epoch=1,usageDay='2026-10-30',configuredLimit=50000,initialUsed=0,revision=CONTRACT)


def app_factory(lock):
    tree=ast.parse((ROOT/'engine/plugins/desktop_app.py').read_text('utf-8'))
    node=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_create_crash_budget_backend')
    space={'_SCREEN_ANALYSIS_LOCK':lock}
    exec(compile(ast.Module(body=[node],type_ignores=[]),'owned_crash_backend_factory','exec'),space)
    return space[node.name]


def app_scope(lock):
    tree=ast.parse((ROOT/'engine/plugins/desktop_app.py').read_text('utf-8'))
    names={'_create_crash_budget_backend','_start_crash_budget_backend','_stop_crash_budget_backend','_cancel_pending_desktop_tools'}
    nodes=[n for n in tree.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef)) and n.name in names]
    for node in nodes:node.decorator_list=[]
    events=[]
    async def background_stop():events.append('background')
    async def memory_stop():events.append('memory')
    space=dict(_SCREEN_ANALYSIS_LOCK=lock,_CRASH_BUDGET_BACKEND=None,
        _OWNED_DRAFT_SERVICE=SimpleNamespace(shutdown=lambda:events.append('draft')),
        _WEB_COMPUTER_SERVICE=SimpleNamespace(shutdown=lambda:events.append('web')),
        desktop_tool_broker=SimpleNamespace(broker=SimpleNamespace(cancel_all=lambda:events.append('broker'))),
        computer_assist_agent=SimpleNamespace(_ACTIVE_RUNS={}),
        desktop_background_tasks=SimpleNamespace(manager=SimpleNamespace(shutdown=background_stop)),
        desktop_memory_natural=SimpleNamespace(pending=desktop_memory_natural.PendingProposals()),
        desktop_memory=SimpleNamespace(shutdown=memory_stop),logger=SimpleNamespace(warning=lambda _:events.append('warning')))
    exec(compile(ast.Module(body=nodes,type_ignores=[]),'owned_actual_shutdown_hook','exec'),space)
    return space,events


class Harness:
    def __init__(self,path):
        self.path,self.mono,self.wall=path,10.,1000.
        self.config=copy.deepcopy(CONFIG);self.config.update(model=metering.MODEL,dailyLimit=None)
        self.binding=dict(BINDING);self.key,self.boot=b'q'*32,secrets.token_hex(24)
        self.main=channel.Codec(self.key,self.boot,'main');self.queue=asyncio.Queue()
        self.lock=threading.Lock();self.parents=[];self.calls=0;self.parent_hook=self.model_hook=self.send_hook=self.source_hook=None
        self.source_calls=0;self.host=None

    def source(self):
        self.source_calls+=1
        if self.source_hook:self.source_hook()
        return dict(contract=CONTRACT,host_path=str(self.path),binding=dict(self.binding),configuration=copy.deepcopy(self.config))

    def parent_ports(self,budget,binding,ledger,clock_ms):
        def source():
            state=ledger.snapshot()
            return dict(configuredDailyLimit=0,usageDay=self.binding['usageDay'],observedDailyUsed=state['committedTokens'],
                unknownUsage=state['usageUnknown'],sampleMonotonicMs=clock_ms(),localMaxOutputTokens=64,
                policyRevision=self.config['policyRevision'],networkRevision=self.config['networkRevision'])
        daily=create_daily_guard(enabled=True,source=source,clock=clock_ms);ticket,remaining=daily.prepare()
        assert remaining is None;daily.bind(ticket,budget)
        meter=metering.create_request_meter(enabled=True,settlement_enabled=True,profile=metering.PROFILE,
            budget=budget,binding=binding,ledger=ledger,clock_ms=clock_ms)
        self.parents.append((budget,meter))
        if self.parent_hook:self.parent_hook()
        return dict(daily_guard=daily,daily_ticket=ticket,request_meter=meter)

    async def model(self,body):
        self.calls+=1
        assert self.lock.locked()
        if self.model_hook:await self.model_hook()
        count=actual_owned_prompt_tokens(body)
        return dict(usage=dict(prompt_tokens=count,completion_tokens=1,total_tokens=count+1))

    async def send(self,raw):
        if self.send_hook:await self.send_hook()
        await self.queue.put(raw)

    def construct(self):
        self.host=app_factory(self.lock)(enabled=True,source=self.source,key=self.key,boot_ref=self.boot,
            parent_ports=self.parent_ports,model_call=self.model,send=self.send,clock=lambda:self.mono,wall=lambda:self.wall)
        return self.host

    async def pop(self):return self.main.decode(await asyncio.wait_for(self.queue.get(),1))

    def proof(self,run=None):
        self.run=run or secrets.token_hex(24)
        value=dict(admissionVersion=admission.VERSION,bootRef=self.boot,runId=self.run,generation=1,nonce=secrets.token_hex(24),
            recipientRevision=wire.configuration(self.config)['revision'],policyRevision=self.config['policyRevision'],
            networkRevision=self.config['networkRevision'],expiresAtMs=int(self.wall*1000)+25000,remainingMs=25000,localSteps=1,modelSlots=2)
        mac=hmac.new(self.key,(admission.VERSION+'\n'+wire.canonical(value)).encode(),hashlib.sha256).hexdigest()
        return wire.canonical(dict(payload=value,mac=mac))

    async def request(self,op,payload):
        await self.host.receive(self.main.encode('request',dict(operation=op,payload=payload)))

    async def admit(self,*,allow=True):
        await self.request('root_accept',dict(proof=self.proof()))
        frame=await self.pop()
        if frame['kind']=='reply':return frame['payload']['result']
        assert frame['kind']=='root_check';p=frame['payload']
        await self.host.receive(self.main.encode('root_authority',dict(requestSequence=p['requestSequence'],runId=p['runId'],
            challenge=p['challenge'],allowed=allow,expiresAtMs=p['expiresAtMs'] if allow else 0,remainingMs=20000 if allow else 0)))
        reply=(await self.pop())['payload']['result']
        if 'binding' in reply:self.claim=reply['binding']
        return reply

    async def rpc(self,op,payload=None):
        self.seq=getattr(self,'seq',0)+1
        raw=wire.canonical(dict(portVersion=wire.VERSION,**self.claim,sequence=self.seq,operation=op,payload=payload or {}))
        await self.request('rpc',dict(parentRef=self.run,raw=raw));result=(await self.pop())['payload']['result']
        return json.loads(result['raw'])

    def payload(self):
        recipient=wire.configuration(self.config)
        return dict(callId='1'*48,phase='initial',messageVersion=wire.MESSAGE,recipient=recipient,
            body=wire.message(recipient,64,'initial'),expiresAtMs=int(self.wall*1000)+20000,remainingMs=20000)

    async def settled(self):
        for _ in range(100):
            value=(await self.rpc('state',dict(callId='1'*48)))['payload']
            if value['stage']=='settled':return value
            await asyncio.sleep(.002)
        raise AssertionError('owned sender did not settle')


class BackendTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        p=patch.object(admission,'_BOOTS',set());p.start();self.addCleanup(p.stop)
        self.temp=tempfile.TemporaryDirectory(prefix='crash-backend-owned-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup);self.path=Path(self.temp.name)/'ledger.bin';self.harnesses=[]
        self.addAsyncCleanup(self.dispose)

    async def dispose(self):
        for h in reversed(self.harnesses):
            if h.host:
                for _ in range(20):
                    state=await h.host.close()
                    if state['closed'] or state['cleanupFailed']:break
                    await asyncio.sleep(.01)

    def seed(self):
        store=open_crash_store(enabled=True,contract=CONTRACT,host_path=self.path,binding=dict(BINDING),mode='create')
        self.assertTrue(store.close())

    async def make(self):
        h=Harness(self.path);self.harnesses.append(h);host=h.construct();await host.start()
        self.assertEqual((await h.pop())['kind'],'ready');return h

    def test_disabled_core_and_actual_factory_touch_no_source_or_file(self):
        def forbidden(*a,**k):self.fail('disabled source touched')
        self.assertIsNone(backend.create_crash_backend(source=forbidden))
        self.assertIsNone(app_factory(threading.Lock())(source=forbidden))
        for factory in (backend.create_crash_backend,app_factory(threading.Lock())):
            for flag in (0,1,None,'true'):
                with self.assertRaises(ValueError):factory(enabled=flag)
        self.assertFalse(self.path.exists())

    async def test_construction_is_lazy_and_start_close_single_owner(self):
        self.seed();h=Harness(self.path);self.harnesses.append(h);host=h.construct()
        self.assertEqual(h.source_calls,0);self.assertIsNone(host.snapshot()['store'])
        await host.start();await h.pop();self.assertEqual(host.snapshot()['reason'],'ready')
        with self.assertRaises(backend.CrashBackendError):await host.start()
        self.assertTrue((await host.close())['closed']);self.assertTrue((await host.close())['closed'])

    async def test_missing_corrupt_or_wrong_day_recovery_never_creates_or_replaces(self):
        for kind in ('missing','corrupt','wrong_day'):
            if self.path.exists():self.path.unlink()
            if kind=='corrupt':self.path.write_bytes(b'broken')
            if kind=='wrong_day':self.seed()
            before=self.path.read_bytes() if self.path.exists() else None
            h=Harness(self.path);self.harnesses.append(h)
            if kind=='wrong_day':h.binding['usageDay']='2026-10-31'
            host=h.construct()
            with self.assertRaises(backend.CrashBackendError):await host.start()
            self.assertTrue(host.snapshot()['closed']);self.assertEqual(h.calls,0);self.assertEqual(len(h.parents),0)
            self.assertEqual(self.path.read_bytes() if self.path.exists() else None,before)

    async def test_second_backend_cannot_steal_file_or_stop_original(self):
        self.seed();first=await self.make();second=Harness(self.path);self.harnesses.append(second);second.construct()
        with self.assertRaises(backend.CrashBackendError):await second.host.start()
        self.assertEqual((await first.admit())['code'],'admitted')
        self.assertFalse(first.host.snapshot()['store']['closed']);self.assertEqual(second.calls,0)

    async def test_original_root_budget_meter_service_on_store_once_and_cold_cost(self):
        self.seed();h=await self.make();self.assertEqual((await h.admit())['code'],'admitted')
        self.assertEqual((await h.rpc('execute',h.payload()))['code'],'accepted');await h.settled()
        store=h.host._store;root=h.host._host._producer
        self.assertEqual((h.calls,len(h.parents),h.parents[0][0].requests),(1,1,1))
        self.assertIs(h.parents[0][1]._ledger,store.ledger)
        self.assertIs(root._registry._receiver._row['service'].budget,h.parents[0][0])
        used=store.snapshot()['ledger']['committedTokens'];self.assertGreater(used,0)
        self.assertTrue((await h.host.close())['closed']);self.assertFalse(h.lock.locked())
        new=await self.make();self.assertEqual(new.host.snapshot()['store']['ledger']['committedTokens'],used)
        self.assertNotEqual(new.boot,h.boot)
        print(json.dumps(dict(ownedCrashBackendProbe=True,modelCalls=1,originalBudgets=1,committedTokens=used,
            recoveredTokens=new.host.snapshot()['store']['ledger']['committedTokens'],productionReady=False)))

    async def test_live_grant_rejection_has_zero_budgets_and_sends(self):
        self.seed();h=await self.make();self.assertIn('error',await h.admit(allow=False))
        self.assertEqual((len(h.parents),h.calls),(0,0))

    async def test_real_model_profile_refused_before_store_open(self):
        self.seed();h=Harness(self.path);h.config['model']='deepseek-flash';self.harnesses.append(h);h.construct()
        with self.assertRaises(backend.CrashBackendError):await h.host.start()
        self.assertIsNone(h.host.snapshot()['store']);self.assertEqual(h.calls,0)

    async def test_source_changes_each_identity_dimension_stop_new_intake(self):
        for field in ('path','domain','day','limit','initial','epoch','epoch_bool','network','credential','output'):
            if self.path.exists():self.path.unlink()
            self.seed();h=await self.make()
            if field=='path':h.path=h.path.with_name('other.bin')
            elif field in ('domain','day','limit','initial','epoch','epoch_bool'):
                key={'domain':'domainId','day':'usageDay','limit':'configuredLimit','initial':'initialUsed','epoch':'epoch','epoch_bool':'epoch'}[field]
                h.binding[key]={'domain':'e'*48,'day':'2026-10-31','limit':49999,'initial':1,'epoch':2,'epoch_bool':True}[field]
            else:h.config[{'network':'networkRevision','credential':'credentialRevision','output':'maxOutputTokens'}[field]]={
                'network':'changed','credential':'e'*64,'output':32}[field]
            with self.assertRaises(backend.CrashBackendError):await h.admit()
            self.assertTrue(h.host.snapshot()['stopping']);self.assertEqual((len(h.parents),h.calls),(0,0))
            self.assertTrue((await h.host.close())['closed'])

    async def test_changed_source_in_parent_callback_does_not_reach_model(self):
        self.seed();h=await self.make();h.parent_hook=lambda:h.config.update(networkRevision='changed')
        self.assertIn('error',await h.admit());self.assertEqual(h.calls,0)
        self.assertTrue(h.host.snapshot()['stopping'])

    async def test_source_exception_is_finite_and_no_raw_value_exposed(self):
        self.seed();h=await self.make()
        def broken():raise RuntimeError('OWNED_PRIVATE_CONTENT')
        h.source_hook=broken
        with self.assertRaises(backend.CrashBackendError) as e:await h.admit()
        self.assertNotIn('OWNED_PRIVATE',str(e.exception));self.assertEqual(h.host.snapshot()['reason'],'source_unavailable')

    async def test_reload_revokes_old_boot_no_reopen_or_budget_renewal(self):
        self.seed();h=await self.make();await h.admit()
        report=await h.host.reload();self.assertTrue(report['closed']);self.assertEqual(report['reason'],'configuration_changed')
        with self.assertRaises(backend.CrashBackendError):await h.host.start()
        with self.assertRaises(backend.CrashBackendError):await h.admit()
        self.assertEqual((len(h.parents),h.calls),(1,0))

    async def test_startup_cancel_keeps_file_until_original_ready_io_settles(self):
        self.seed();h=Harness(self.path);self.harnesses.append(h);host=h.construct()
        entered,release=asyncio.Event(),asyncio.Event()
        async def held():entered.set();await release.wait()
        h.send_hook=held;task=asyncio.create_task(host.start())
        await asyncio.wait_for(entered.wait(),1);task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        state=await host.close();self.assertFalse(state['closed']);self.assertTrue(state['startupPending'])
        with self.assertRaises(CrashStoreError):open_crash_store(enabled=True,contract=CONTRACT,host_path=self.path,binding=dict(BINDING))
        release.set();await asyncio.wait_for(host._startup,1)
        self.assertTrue((await host.close())['closed']);self.assertEqual(h.calls,0)

    async def test_ready_transport_failure_cleans_original_store_without_intake(self):
        self.seed();h=Harness(self.path);self.harnesses.append(h);host=h.construct()
        async def lost():raise ConnectionError('OWNED_PRIVATE')
        h.send_hook=lost
        with self.assertRaises(backend.CrashBackendError):await host.start()
        self.assertTrue(host.snapshot()['closed']);self.assertEqual(h.calls,0)

    async def test_inflight_provider_ignoring_cancel_keeps_original_lock_and_file(self):
        self.seed();h=await self.make();await h.admit()
        entered,release=asyncio.Event(),asyncio.Event()
        async def held():
            entered.set()
            try:await release.wait()
            except asyncio.CancelledError:await release.wait()
        h.model_hook=held
        await h.rpc('execute',h.payload());await asyncio.wait_for(entered.wait(),1)
        state=await h.host.close();self.assertFalse(state['closed']);self.assertTrue(state['cleanupPending'])
        self.assertFalse(state['store']['closed']);self.assertTrue(h.lock.locked())
        with self.assertRaises(CrashStoreError):open_crash_store(enabled=True,contract=CONTRACT,host_path=self.path,binding=dict(BINDING))
        self.assertEqual(h.calls,1);release.set()
        for _ in range(40):
            state=await h.host.close()
            if state['closed']:break
            await asyncio.sleep(.01)
        self.assertTrue(state['closed']);self.assertFalse(h.lock.locked())
        self.assertEqual((len(h.parents),h.parents[0][0].requests),(1,1))

    async def test_file_close_failure_does_not_reopen_or_claim_closed(self):
        self.seed();h=await self.make();store=h.host._store;fd=store._fd
        import os
        actual=os.close
        try:
            with patch('core.local_agent_crash_store._RETAINED',[]),patch('core.local_agent_crash_store.os.close',side_effect=OSError('OWNED_PRIVATE')) as close:
                state=await h.host.close();self.assertFalse(state['closed'])
                self.assertTrue(state['cleanupFailed'])
                await h.host.close();self.assertEqual(close.call_count,1)
                self.assertTrue(store.snapshot()['cleanupPending'])
        finally:actual(fd)  # fixture disposal only, never a product clean receipt

    async def test_failed_open_and_failed_disposal_never_claim_resource_closed(self):
        import os
        self.path.write_bytes(b'broken');h=Harness(self.path);self.harnesses.append(h);h.construct();actual=os.close
        with patch('core.local_agent_crash_store._RETAINED',[]) as retained,patch('core.local_agent_crash_store.os.close',side_effect=OSError('OWNED_PRIVATE')):
            with self.assertRaises(backend.CrashBackendError):await h.host.start()
            fd=retained[0]._fd
        actual(fd)  # owned fixture disposal, not a backend close acknowledgement
        self.assertFalse(h.host.snapshot()['closed'])
        self.assertTrue(h.host.snapshot()['cleanupFailed']);self.assertTrue(h.host.snapshot()['cleanupPending'])

    async def test_cancelled_shutdown_waiter_does_not_cancel_original_shutdown(self):
        self.seed();h=await self.make();entered,release=asyncio.Event(),asyncio.Event();original=h.host._host.close
        async def held():entered.set();await release.wait();return await original()
        with patch.object(h.host._host,'close',side_effect=held):
            task=asyncio.create_task(h.host.close());await asyncio.wait_for(entered.wait(),1);task.cancel()
            with self.assertRaises(asyncio.CancelledError):await task
            self.assertTrue(h.host.snapshot()['shutdownPending']);self.assertFalse(h.host.snapshot()['store']['closed'])
            release.set();await asyncio.wait_for(h.host._shutdown,1)
        self.assertTrue((await h.host.close())['closed'])

    async def test_original_deadline_exhausted_during_grant_has_zero_budget(self):
        self.seed();h=await self.make();await h.request('root_accept',dict(proof=h.proof()))
        p=(await h.pop())['payload'];h.mono+=26
        await h.host.receive(h.main.encode('root_authority',dict(requestSequence=p['requestSequence'],runId=p['runId'],
            challenge=p['challenge'],allowed=True,expiresAtMs=p['expiresAtMs'],remainingMs=30000)))
        self.assertIn('error',(await h.pop())['payload']['result'])
        self.assertEqual((len(h.parents),h.calls),(0,0))

    async def test_old_proof_cannot_be_admitted_after_new_cold_boot(self):
        self.seed();old=await self.make();proof=old.proof();await old.host.close();new=await self.make()
        await new.request('root_accept',dict(proof=proof));self.assertIn('error',(await new.pop())['payload']['result'])
        self.assertEqual((len(new.parents),new.calls),(0,0))

    async def test_app_default_start_and_real_shutdown_hook_do_not_open_files(self):
        space,events=app_scope(threading.Lock())
        self.assertIsNone(await space['_start_crash_budget_backend'](source=object()))
        await space['_cancel_pending_desktop_tools']()
        self.assertIsNone(space['_CRASH_BUDGET_BACKEND']);self.assertFalse(self.path.exists())
        self.assertEqual(events,['draft','web','broker','background','memory'])

    async def test_actual_shutdown_also_clears_private_memory_proposals(self):
        space,events=app_scope(threading.Lock())
        pending=space['desktop_memory_natural'].pending
        pending._rows['owned-pending']=object()
        await space['_cancel_pending_desktop_tools']()
        self.assertEqual(pending._rows,{})
        self.assertEqual(events,['draft','web','broker','background','memory'])

    async def test_actual_app_slot_and_shutdown_hook_close_the_same_private_owner(self):
        self.seed();h=Harness(self.path);self.harnesses.append(h);space,events=app_scope(h.lock)
        h.host=await space['_start_crash_budget_backend'](enabled=True,source=h.source,key=h.key,boot_ref=h.boot,
            parent_ports=h.parent_ports,model_call=h.model,send=h.send,clock=lambda:h.mono,wall=lambda:h.wall)
        await h.pop();self.assertIs(space['_CRASH_BUDGET_BACKEND'],h.host)
        await space['_cancel_pending_desktop_tools']();self.assertTrue(h.host.snapshot()['closed'])
        self.assertIs(space['_CRASH_BUDGET_BACKEND'],h.host);self.assertEqual(h.calls,0)
        self.assertEqual(events,['draft','web','broker','background','memory'])
        with self.assertRaisesRegex(ValueError,'slot_used'):await space['_start_crash_budget_backend'](enabled=True)

    async def test_actual_app_slot_survives_cancelled_startup_and_late_ready(self):
        self.seed();h=Harness(self.path);self.harnesses.append(h);space,_=app_scope(h.lock)
        entered,release=asyncio.Event(),asyncio.Event()
        async def held():entered.set();await release.wait()
        h.send_hook=held
        task=asyncio.create_task(space['_start_crash_budget_backend'](enabled=True,source=h.source,key=h.key,boot_ref=h.boot,
            parent_ports=h.parent_ports,model_call=h.model,send=h.send,clock=lambda:h.mono,wall=lambda:h.wall))
        await asyncio.wait_for(entered.wait(),1);h.host=space['_CRASH_BUDGET_BACKEND'];task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        self.assertFalse((await space['_stop_crash_budget_backend']())['closed'])
        self.assertIs(space['_CRASH_BUDGET_BACKEND'],h.host)
        release.set();await asyncio.wait_for(h.host._startup,1);await space['_cancel_pending_desktop_tools']()
        self.assertTrue(h.host.snapshot()['closed'])

    async def test_app_shutdown_failure_preserves_owner_and_other_legacy_cleanup(self):
        space,events=app_scope(threading.Lock())
        class Failed:
            async def close(self):raise RuntimeError('OWNED_PRIVATE')
        owner=Failed();space['_CRASH_BUDGET_BACKEND']=owner
        await space['_cancel_pending_desktop_tools']()
        self.assertIs(space['_CRASH_BUDGET_BACKEND'],owner)
        self.assertEqual(events,['warning','draft','web','broker','background','memory'])
