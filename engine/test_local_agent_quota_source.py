"""Owned public metadata, original policy/index and AST app functions only."""
import ast
import asyncio
import copy
from datetime import datetime,timezone,timedelta
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
from types import ModuleType
import unittest
from unittest.mock import patch

from core import local_agent_quota_source as source
from core import local_agent_quota_index as index
from core import local_agent_acceptance as admission
from core.local_agent_crash_backend import CrashBackendError
from core import local_agent_policy_epoch as policy
from core import local_agent_request_meter as metering
from core.local_agent_daily_guard import create_daily_guard
from test_local_agent_crash_backend import Harness,CONFIG,app_factory,app_scope

ROOT=Path(__file__).resolve().parent.parent
NOW=datetime(2026,10,30,12,tzinfo=timezone(timedelta(hours=8))).timestamp()


def public_config(limits):
    return copy.deepcopy(CONFIG)|limits|dict(epoch=1,model=metering.MODEL)


class SourceTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='quota-source-owned-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup)
        self.data=Path(self.temp.name)/'data';self.data.mkdir()
        self.config=ModuleType('core.config');self.config.DATA_DIR=self.data;self.config.OWNED_DRAFT_CONFIG_EPOCH=1
        def forbidden(name):raise AssertionError('forbidden config field '+name)
        self.config.__getattr__=forbidden  # API_KEY/ENV/loader are absent and must never be requested
        p=patch.dict(sys.modules,{'core.config':self.config});p.start();self.addCleanup(p.stop)
        self.authority,self.control=policy.create(enabled=True,daily_limit=100,max_output_tokens=64)
        self.wall,self.mono=NOW,10.;self.sources=[];self.addCleanup(self.close_all)

    def close_all(self):
        for s in reversed(self.sources):s.close()

    def make(self,**change):
        s=source.create_quota_source(**(dict(enabled=True,config_module=self.config,policy=self.authority,
            wall=lambda:self.wall,monotonic=lambda:self.mono)|change));self.sources.append(s);return s

    def init(self,initial=17):
        s=self.make();view,ticket=s.preview_initialization(initial_used=initial);s.initialize(ticket);return s,view

    def consume(self,s,number=1):
        ledger=s.index.ledger;t=ledger.reserve(parent_id='a'*48,attempt_id=f'{number:048x}',participant='local_candidate',
            input_bound=20,output_cap=40,expires_at_ms=ledger._clock()+10000,request_hash='b'*64)
        ledger.dispatch(t);ledger.settle(t,request_hash='b'*64,usage_day=s._index._state['currentDay'],
            receipt_id=f'{number:064x}',prompt_tokens=10,completion_tokens=5,total_tokens=15)

    def test_default_off_and_bool_validation_touch_no_config_or_clock(self):
        self.assertIsNone(source.create_quota_source(config_module=object(),policy=object(),wall=object()))
        for flag in (0,1,None,'true'):
            with self.assertRaises(source.QuotaSourceError):source.create_quota_source(enabled=flag)
        self.assertFalse((self.data/source.LEAF).exists())

    def test_original_module_identity_and_original_policy_are_required(self):
        for change in (dict(config_module=ModuleType('core.config')),dict(policy=dict(allowed=True)),dict(config_module=object())):
            with self.assertRaises(source.QuotaSourceError):self.make(**change)

    def test_preview_is_readonly_and_returns_concrete_baseline_without_secret_reads(self):
        s=self.make();view,ticket=s.preview_initialization(initial_used=17)
        self.assertEqual(view['root'],str(self.data/source.LEAF));self.assertEqual(view['policy']['initialUsed'],17)
        self.assertEqual(view['policy']['cutoverDay'],'2026-10-30');self.assertFalse((self.data/source.LEAF).exists())
        self.assertNotIn('API_KEY',json.dumps(view));self.assertFalse(view['nativeHumanConsentVerified'])
        self.assertNotIn(view['previewHash'],repr(ticket))

    def test_baseline_must_be_explicit_integer_and_none_limit_does_not_mean_unlimited(self):
        for value in (None,True,-1,'0'):
            with self.assertRaises(source.QuotaSourceError):self.make().preview_initialization(initial_used=value)
        unconfigured,_=policy.create(enabled=True,daily_limit=None,max_output_tokens=64)
        with self.assertRaisesRegex(source.QuotaSourceError,'not_configured'):
            self.make(policy=unconfigured).preview_initialization(initial_used=0)

    def test_copied_json_ticket_or_other_owner_cannot_initialize(self):
        s=self.make();view,t=s.preview_initialization(initial_used=17);other=self.make()
        for fake in (view,copy.copy(t),True,None):
            with self.assertRaises(source.QuotaSourceError):s.initialize(fake)
        with self.assertRaises(source.QuotaSourceError):other.initialize(t)
        view['policy']['initialUsed']=0
        self.assertEqual(s.initialize(t).snapshot()['assessment']['observedUsed'],17)
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)

    def test_30_second_deadline_is_bounded_and_expired_ticket_is_consumed(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17);self.mono+=30.001
        with self.assertRaisesRegex(source.QuotaSourceError,'stale'):s.initialize(t)
        self.assertTrue(t.used);self.assertFalse((self.data/source.LEAF).exists())
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)

    def test_midnight_uses_fixed_utc8_not_machine_timezone_and_denies_old_ticket(self):
        self.wall=datetime(2026,10,30,15,59,59,tzinfo=timezone.utc).timestamp()
        s=self.make();view,t=s.preview_initialization(initial_used=17);self.assertEqual(view['policy']['day'],'2026-10-30')
        self.wall+=1
        with self.assertRaisesRegex(source.QuotaSourceError,'stale'):s.initialize(t)
        self.assertEqual(self.make().preview_initialization(initial_used=17)[0]['policy']['day'],'2026-10-31')

    def test_config_epoch_change_restore_and_policy_roundtrip_do_not_revive_ticket(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17)
        self.config.OWNED_DRAFT_CONFIG_EPOCH=2
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)
        self.config.OWNED_DRAFT_CONFIG_EPOCH=1
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)
        fresh=self.make();_,ticket=fresh.preview_initialization(initial_used=17)
        self.authority.set_limits(self.control,daily_limit=200,max_output_tokens=64)
        self.authority.set_limits(self.control,daily_limit=100,max_output_tokens=64)
        with self.assertRaises(source.QuotaSourceError):fresh.initialize(ticket)

    def test_data_path_or_directory_identity_change_refuses_without_creating_new_pool(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17)
        self.data.rename(Path(self.temp.name)/'retained-data');self.data.mkdir()
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)
        self.assertFalse((self.data/source.LEAF).exists())

    def test_module_replacement_and_invalid_public_path_or_epoch_are_refused(self):
        for value in (Path('relative'),self.data/'..'/'outside',str(self.data)):
            self.config.DATA_DIR=value
            with self.assertRaises(source.QuotaSourceError):self.make().preview_initialization(initial_used=17)
        self.config.DATA_DIR=self.data;self.config.OWNED_DRAFT_CONFIG_EPOCH=True
        with self.assertRaises(source.QuotaSourceError):self.make().preview_initialization(initial_used=17)
        self.config.OWNED_DRAFT_CONFIG_EPOCH=1;s=self.make();_,ticket=s.preview_initialization(initial_used=17)
        with patch.dict(sys.modules,{'core.config':ModuleType('core.config')}):
            with self.assertRaises(source.QuotaSourceError):s.initialize(ticket)

    def test_original_index_baseline_and_consumption_cold_recover_without_new_identity(self):
        s,view=self.init();self.consume(s);old_id=view['policy']['domainId'];s.close()
        recovered=self.make();owner=recovered.recover(expected_domain_id=old_id)
        self.assertEqual(owner.snapshot()['assessment']['observedUsed'],32)
        self.assertEqual(owner._policy['domainId'],old_id)
        with self.assertRaises(source.QuotaSourceError):recovered.recover()

    def test_missing_root_index_or_day_never_fallback_initializes(self):
        with self.assertRaises(source.QuotaSourceError):self.make().recover()
        self.assertFalse((self.data/source.LEAF).exists())
        s,_=self.init();s.close();day=self.data/source.LEAF/'day-2026-10-30.bin';day.unlink()
        with self.assertRaises(source.QuotaSourceError):self.make().recover()
        self.assertFalse(day.exists())
        with self.assertRaisesRegex(source.QuotaSourceError,'root_exists'):self.make().preview_initialization(initial_used=0)

    def test_existing_root_and_wrong_domain_limit_cannot_reset_balance(self):
        s,_=self.init();s.close();path=self.data/source.LEAF/'index.json';raw=path.read_bytes()
        with self.assertRaises(source.QuotaSourceError):self.make().recover(expected_domain_id='e'*48)
        changed,_=policy.create(enabled=True,daily_limit=200,max_output_tokens=64)
        with self.assertRaises(source.QuotaSourceError):self.make(policy=changed).recover()
        self.assertEqual(path.read_bytes(),raw)

    def test_second_source_cannot_steal_lease(self):
        s,_=self.init()
        with self.assertRaises(source.QuotaSourceError):self.make().recover()
        self.assertEqual(s.index.snapshot()['assessment']['observedUsed'],17)

    def test_torn_or_hardlinked_manifest_is_preserved_and_rejected(self):
        s,_=self.init();s.close();p=self.data/source.LEAF/'index.json';raw=p.read_bytes();p.write_bytes(raw[:-1])
        with self.assertRaises(source.QuotaSourceError):self.make().recover()
        self.assertEqual(p.read_bytes(),raw[:-1]);p.write_bytes(raw)
        link=Path(self.temp.name)/'owned-index-link';os.link(p,link)
        with self.assertRaises(source.QuotaSourceError):self.make().recover()
        self.assertTrue(link.exists());self.assertEqual(link.read_bytes(),raw)

    def test_clock_backwards_or_nonfinite_cannot_be_used_as_source(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17);self.wall-=1
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)
        self.wall=NOW
        for value in (float('nan'),True,-1):
            with self.assertRaises(source.QuotaSourceError):self.make(wall=lambda:value).preview_initialization(initial_used=17)

    def test_preview_initialize_day_or_config_failure_cannot_retry_new_location(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17);new=Path(self.temp.name)/'other';new.mkdir();self.config.DATA_DIR=new
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)
        self.assertFalse((new/source.LEAF).exists());self.assertFalse((self.data/source.LEAF).exists())

    def test_backend_admission_uses_committed_baseline_and_freezes_original_parent_limit(self):
        s,_=self.init();raw=public_config(self.authority.snapshot());reader=s.backend_source(lambda:raw)
        self.assertEqual(reader()['configuration']['dailyLimit'],83);self.consume(s)
        self.assertEqual(reader()['configuration']['dailyLimit'],83)
        self.assertEqual(s.backend_source(lambda:raw)()['configuration']['dailyLimit'],68)
        self.assertEqual(s.index.snapshot()['assessment']['observedUsed'],32)

    def test_zero_is_explicit_unlimited_and_exhausted_baseline_creates_no_parent(self):
        unlimited,_=policy.create(enabled=True,daily_limit=0,max_output_tokens=64)
        s=self.make(policy=unlimited);_,t=s.preview_initialization(initial_used=17);s.initialize(t)
        self.assertIsNone(s.backend_source(lambda:public_config(unlimited.snapshot()))()['configuration']['dailyLimit'])
        s.close()
        # Different explicitly owned data root, not a fallback after recovery failure.
        data=Path(self.temp.name)/'exhausted';data.mkdir();self.config.DATA_DIR=data
        full,_=self.init(initial=100)
        with self.assertRaisesRegex(source.QuotaSourceError,'exhausted'):
            full.backend_source(lambda:public_config(self.authority.snapshot()))()

    def test_raw_configuration_mismatch_does_not_poison_source(self):
        s,_=self.init();raw=public_config(self.authority.snapshot())
        for change in (dict(dailyLimit=200),dict(maxOutputTokens=32),dict(epoch=2),dict(policyRevision='p2')):
            with self.assertRaises(source.QuotaSourceError):s.backend_source(lambda:raw|change)()
            self.assertFalse(s._failed)
        self.assertEqual(s.backend_source(lambda:raw)()['configuration']['dailyLimit'],83)

    def test_malformed_public_configuration_does_not_poison_metadata_source(self):
        s,_=self.init();raw=public_config(self.authority.snapshot())
        with self.assertRaises(source.QuotaSourceError):s.backend_source(lambda:raw|dict(extra=True))()
        self.assertFalse(s._failed)
        self.assertEqual(s.backend_source(lambda:raw)()['configuration']['dailyLimit'],83)

    def test_descriptor_close_failure_retains_original_fd_and_cannot_report_closed(self):
        s,_=self.init();s.close();fresh=self.make();original=os.close
        def fault(fd):
            if fd in fresh._fds:raise OSError('owned-close-fault')
            return original(fd)
        try:
            with patch.object(source.os,'close',side_effect=fault):
                with self.assertRaises(source.QuotaSourceError):fresh.recover()
            self.assertEqual(len(fresh._fds),1);self.assertFalse(fresh.close());self.assertTrue(fresh.snapshot()['cleanupPending'])
        finally:
            for fd in tuple(fresh._fds):original(fd)
            fresh._fds.clear();fresh._fd_failed=False;fresh.close()  # TEST-ONLY original-fd disposition

    def test_original_open_cleanup_pending_is_not_hidden_by_source(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17);error=index.QuotaIndexError('owned-open-failure');error.cleanup_pending=True
        try:
            with patch.object(source,'open_quota_index',side_effect=error):
                with self.assertRaises(source.QuotaSourceError):s.initialize(t)
            self.assertFalse(s.close());self.assertTrue(s.snapshot()['cleanupPending'])
        finally:s._open_pending=False;s.close()  # modeled pending flag, no actual fd in this injected case

    def test_wrong_thread_and_reentrant_clock_cannot_initialize(self):
        s=self.make();_,t=s.preview_initialization(initial_used=17);errors=[]
        def other():
            try:s.initialize(t)
            except source.QuotaSourceError:errors.append(True)
        thread=threading.Thread(target=other);thread.start();thread.join();self.assertEqual(errors,[True])
        s._wall=lambda:s.preview_initialization(initial_used=0)
        with self.assertRaises(source.QuotaSourceError):s.initialize(t)

    def test_real_data_dir_assignment_and_desktop_env_path_match_candidate_location(self):
        tree=ast.parse((ROOT/'engine/core/config.py').read_text('utf-8'))
        node=next(n for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='DATA_DIR' for t in n.targets))
        def public(name,default):self.assertEqual(name,'BOT_DATA_DIR');return str(self.data)
        scope=dict(Path=Path,PROJECT_ROOT=Path(self.temp.name)/'engine',_str_or_default=public)
        exec(compile(ast.Module(body=[node],type_ignores=[]),'owned_original_DATA_DIR_assignment','exec'),scope)
        self.assertEqual(scope['DATA_DIR'],self.data)
        text=(ROOT/'desktop/backend-bridge.js').read_text('utf-8')
        self.assertIn("const dataDir = deps.path.join(deps.appDataDir, 'data');",text);self.assertIn('BOT_DATA_DIR: dataDir',text)

    def test_factory_and_status_keep_all_production_authorities_false(self):
        for key in ('productionReady','actualAppStartupEnabled','runtimeAuthorizationIssued','nativeHumanConsentVerified',
                    'productionProfileAllowed','accountGlobalCoverage','antiRollbackGuaranteed'):
            self.assertIs(source.contract_status()[key],False)


class FiniteHarness(Harness):
    def parent_ports(self,budget,binding,ledger,clock_ms):
        def read():
            state=ledger.snapshot()
            return dict(configuredDailyLimit=50000,usageDay=ledger._binding['usageDay'],observedDailyUsed=state['committedTokens'],
                unknownUsage=state['usageUnknown'],sampleMonotonicMs=clock_ms(),localMaxOutputTokens=64,
                policyRevision=self.config['policyRevision'],networkRevision=self.config['networkRevision'])
        daily=create_daily_guard(enabled=True,source=read,clock=clock_ms);ticket,_=daily.prepare();daily.bind(ticket,budget)
        meter=metering.create_request_meter(enabled=True,settlement_enabled=True,profile=metering.PROFILE,
            budget=budget,binding=binding,ledger=ledger,clock_ms=clock_ms)
        self.parents.append((budget,meter));return dict(daily_guard=daily,daily_ticket=ticket,request_meter=meter)


class SourceAppTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        p=patch.object(admission,'_BOOTS',set());p.start();self.addCleanup(p.stop)
        self.temp=tempfile.TemporaryDirectory(prefix='quota-source-app-owned-',dir=ROOT/'.runtime-cache')
        self.addCleanup(self.temp.cleanup);self.data=Path(self.temp.name)/'data';self.data.mkdir()
        self.config=ModuleType('core.config');self.config.DATA_DIR=self.data;self.config.OWNED_DRAFT_CONFIG_EPOCH=1
        self.config.__getattr__=lambda name:(_ for _ in ()).throw(AssertionError('forbidden '+name))
        p=patch.dict(sys.modules,{'core.config':self.config});p.start();self.addCleanup(p.stop)
        self.authority,_=policy.create(enabled=True,daily_limit=50000,max_output_tokens=64)
        self.wall,self.mono=NOW,10.;self.hosts=[];self.sources=[];self.lock=threading.Lock();self.addAsyncCleanup(self.dispose)

    async def dispose(self):
        for h in reversed(self.hosts):
            for _ in range(30):
                r=await h.host.close()
                if r['closed'] or r['cleanupFailed']:break
                await asyncio.sleep(.005)
        for s in reversed(self.sources):s.close()

    def create(self):
        tree=ast.parse((ROOT/'engine/plugins/desktop_app.py').read_text('utf-8'))
        node=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_create_crash_budget_source')
        scope=dict(config=self.config)
        exec(compile(ast.Module(body=[node],type_ignores=[]),'owned_original_quota_source_factory','exec'),scope)
        self.assertIsNone(scope[node.name](policy=object()))
        s=scope[node.name](enabled=True,policy=self.authority,wall=lambda:self.wall,monotonic=lambda:self.mono)
        self.sources.append(s);return s

    async def make(self,s):
        reader=s.backend_source(lambda:public_config(self.authority.snapshot()))
        h=FiniteHarness(self.data/source.LEAF/f'day-{s._index._state["currentDay"]}.bin');h.lock=self.lock
        h.config=reader()['configuration']
        h.host=app_factory(self.lock)(enabled=True,source=reader,key=h.key,boot_ref=h.boot,parent_ports=h.parent_ports,
            model_call=h.model,send=h.send,quota_owner=s.index,clock=lambda:self.mono,wall=lambda:h.wall)
        self.hosts.append(h);await h.host.start();await h.pop();return h

    async def test_finite_original_parent_after_nonzero_baseline_and_cold_recovery(self):
        s=self.create();_,t=s.preview_initialization(initial_used=17);s.initialize(t);h=await self.make(s)
        self.assertEqual((await h.admit())['code'],'admitted');self.assertEqual(h.parents[0][0].reported_total_limit,49983)
        await h.rpc('execute',h.payload());await h.settled();self.assertEqual(h.calls,1)
        used=s.index.snapshot()['assessment']['observedUsed'];self.assertEqual(used,706)
        await h.host.close();s.close();new=self.create();new.recover();second=await self.make(new)
        self.assertEqual((await second.admit())['code'],'admitted');self.assertEqual(second.parents[0][0].reported_total_limit,50000-used)
        await second.rpc('execute',second.payload());await second.settled()
        self.assertEqual(new.index.snapshot()['assessment']['observedUsed'],1395)
        print(json.dumps(dict(ownedQuotaSourceJoint=True,explicitBaseline=17,originalBudgets=2,fakeModelCalls=2,
            parentLimits=[49983,49294],recoveredUsed=706,finalUsed=1395,realApiCalls=0)))

    async def test_actual_shutdown_body_retires_original_backend_then_closes_same_index(self):
        s=self.create();_,t=s.preview_initialization(initial_used=0);s.initialize(t);h=await self.make(s)
        scope,events=app_scope(self.lock);scope['_CRASH_BUDGET_BACKEND']=h.host
        await scope['_cancel_pending_desktop_tools']()
        self.assertTrue(h.host.snapshot()['indexLeaseReleased']);self.assertTrue(s.snapshot()['closed'])
        self.assertTrue(h.host._store.snapshot()['closed']);self.assertEqual(events,['draft','web','broker','background','memory'])

    async def test_real_profile_remains_denied_before_original_budget_or_provider(self):
        s=self.create();_,t=s.preview_initialization(initial_used=0);s.initialize(t)
        h=FiniteHarness(self.data/source.LEAF/'day-2026-10-30.bin');h.lock=self.lock
        raw=public_config(self.authority.snapshot())|dict(model='deepseek-flash')
        h.host=app_factory(self.lock)(enabled=True,source=s.backend_source(lambda:raw),key=h.key,boot_ref=h.boot,
            parent_ports=h.parent_ports,model_call=h.model,send=h.send,quota_owner=s.index)
        self.hosts.append(h)
        with self.assertRaises(CrashBackendError):await h.host.start()
        self.assertEqual((h.calls,len(h.parents)),(0,0));self.assertFalse(s._index.snapshot()['backendAttached'])

    async def test_shutdown_retains_index_while_original_provider_ignores_cancellation(self):
        s=self.create();_,t=s.preview_initialization(initial_used=0);s.initialize(t);h=await self.make(s)
        entered,release=asyncio.Event(),asyncio.Event()
        async def pending():
            entered.set()
            try:await release.wait()
            except asyncio.CancelledError:await release.wait()
        h.model_hook=pending;scope,events=app_scope(self.lock);scope['_CRASH_BUDGET_BACKEND']=h.host
        try:
            await h.admit();await h.rpc('execute',h.payload());await entered.wait()
            await scope['_cancel_pending_desktop_tools']()
            self.assertFalse(s._index._closed);self.assertTrue(s._index.snapshot()['backendAttached']);self.assertIn('warning',events)
        finally:release.set()
        for _ in range(40):
            r=await scope['_stop_crash_budget_backend']()
            if r['closed']:break
            await asyncio.sleep(.005)
        self.assertTrue(r['closed']);self.assertTrue(s.snapshot()['closed']);self.assertEqual(h.calls,1)

    async def test_shutdown_index_close_failure_is_not_reported_as_closed(self):
        s=self.create();_,t=s.preview_initialization(initial_used=0);s.initialize(t);h=await self.make(s)
        scope,_events=app_scope(self.lock);scope['_CRASH_BUDGET_BACKEND']=h.host
        with patch.object(s._index,'close',return_value=False):
            report=await scope['_stop_crash_budget_backend']();self.assertFalse(report['closed']);self.assertTrue(report['cleanupPending'])
        self.assertTrue((await scope['_stop_crash_budget_backend']())['closed'])


if __name__=='__main__':unittest.main()
