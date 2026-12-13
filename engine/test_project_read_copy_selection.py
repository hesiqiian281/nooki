"""Fixed own-source subset and real original-pipe selection handshake only."""
import asyncio
import copy
import json
import secrets
import time
import unittest

from core import project_read_copy_source as sources
from core.local_code_pipe import create_owned_copy_selection_pipe_for_test, create_owned_copy_read_pipe_for_test, PipeError, ROOT
from core.computer_run_budget import ComputerRunBudget
from core import local_code_channel as wire

ROWS=[]
STAGE=ROOT/'.runtime-cache/project-read-t2c2-20261031'

def tearDownModule():
    STAGE.mkdir(exist_ok=True)
    (STAGE/'selection-cases.json').write_text(json.dumps(ROWS,indent=2)+'\n',encoding='utf-8')

class BindingTests(unittest.TestCase):
    def source(self):
        s=sources.OwnedCopySource()
        sources._SOURCES[s]={'root':None,'selected':('docs/info.md','src/a.js'),'claimed':False}
        return s

    def test_subset_once_without_any_disk_or_seed_hash(self):
        s=self.source()
        self.assertEqual(sources.bind_owned_copy_selection(s,['src/a.js']),('src/a.js',))
        with self.assertRaises(ValueError):
            sources.bind_owned_copy_selection(s,['docs/info.md'])

    def test_unsupported_more_files_and_copied_source_cannot_bind(self):
        for value in (['../outside.js'],['unselected/omitted.txt'],['src/a.js','src/a.js'],[]):
            with self.subTest(value=value), self.assertRaises(ValueError):
                sources.bind_owned_copy_selection(self.source(),value)
        with self.assertRaises(ValueError):
            sources.bind_owned_copy_selection(copy.copy(self.source()),['src/a.js'])

class SelectionTests(unittest.IsolatedAsyncioTestCase):
    def make(self, callback, lifetime=8):
        binding=dict(runId=secrets.token_hex(24),parentRef=secrets.token_hex(24),rootRef=secrets.token_hex(24),
            rootVersion='owned-selection-v1',recipientVersion='local-only-v1',generation=1)
        budget=ComputerRunBudget(4,max_output_tokens=10)
        n=budget.reserve([{'role':'user','content':'fixed prior fake request'}],semantic=True); budget.complete_request(n)
        current=dict(binding)
        pipe=create_owned_copy_selection_pipe_for_test(enabled=True,binding=binding,budget=budget,current=lambda:current,
            deadline=time.monotonic()+lifetime,expires_at_ms=time.time_ns()//1000000+int(lifetime*1000),
            source=dict(variant='normal',fault='none',readBytes=524288,ackDelayMs=0),on_copy_selection=callback)
        self.addAsyncCleanup(pipe.aclose,1)
        return pipe,budget,current

    async def start(self, callback, lifetime=8):
        p,b,c=self.make(callback,lifetime); await p.start(); p.claim(p.binding,p.deadline,p.expires_at_ms,budget=b); return p,b,c

    async def query(self,p,kind,data=None):
        request=dict(version=wire.VERSION,binding=p.binding,requestId=secrets.token_hex(24),sequence=p._sequence+1,
            operation='query',arguments=dict(kind=kind,data=data or {}))
        reply=wire.decode(await p.exchange(wire.encode(request))); self.assertTrue(reply['ok'],reply); return reply['result']

    async def close(self,p):
        p.cancel()
        for _ in range(4):
            status=await p.aclose(1)
            if status['cleanup']=='complete':
                break
        self.assertEqual(status['cleanup'],'complete',status)
        self.assertTrue(all(w['exited'] for w in status['nativeWorkers']))
        ROWS.append({'test':self.id(),'status':status,'receipt':p.receipt})
        return status

    async def test_default_off_and_old_factory_cannot_smuggle_a_selector(self):
        self.assertIsNone(create_owned_copy_selection_pipe_for_test())
        with self.assertRaises(PipeError):
            create_owned_copy_read_pipe_for_test(on_copy_selection=lambda _:None)

    async def test_one_selected_file_drives_metadata_body_and_original_audit(self):
        calls=[]
        async def choose(r):
            calls.append(r['selectionRef']); return {'cancelled':False,'relativeFiles':['src/a.js']}
        p,b,_=await self.start(choose)
        selected=await self.query(p,'select')
        self.assertEqual(selected['phase'],'awaiting_confirmation',selected)
        self.assertEqual(selected['io']['readBytes'],0)
        self.assertEqual(selected['confirmation']['files'],[{'relative':'src/a.js','byteCount':25}])
        conf=selected['confirmation']
        ready=await self.query(p,'approve',dict(nativeDecision=True,contractVersion=conf['contractVersion'],metadataDigest=conf['metadataDigest']))
        self.assertEqual(ready['phase'],'ready',ready); self.assertEqual(ready['io']['readBytes'],25)
        self.assertEqual(ready['actionsUsed'],8); self.assertEqual(b.requests,1); self.assertEqual(len(calls),1)
        self.assertTrue(ready['native']['exited']); await self.close(p)

    async def test_cancel_picker_prevents_metadata_and_body(self):
        async def choose(_): return {'cancelled':True}
        p,_,_=await self.start(choose)
        result=await self.query(p,'select')
        self.assertNotEqual(result['phase'],'ready'); self.assertEqual(result['io']['readBytes'],0)
        self.assertEqual(result['io']['openAttempts'],0)
        again=await self.query(p,'select'); self.assertEqual(again['io']['readBytes'],0)
        await self.close(p)

    async def test_scope_widening_bad_shape_and_extra_files_rejected_before_native_prepare(self):
        for choice in (True,{'cancelled':False,'relativeFiles':['../outside.js']},
                       {'cancelled':False,'relativeFiles':['unselected/omitted.txt']},
                       {'cancelled':False,'relativeFiles':['src/a.js'],'rootPath':'D:\\user'}):
            async def choose(_, answer=choice): return answer
            p,_,_=await self.start(choose)
            with self.assertRaises(PipeError): await self.query(p,'select')
            await self.close(p)
            self.assertEqual(p.receipt['parent']['sourceImport']['io']['readBytes'],0)

    async def test_original_expiry_while_selection_waits_does_not_renew_budget(self):
        entered=asyncio.Event()
        async def choose(_):
            entered.set(); await asyncio.Future()
        # Use the existing standard lifetime for a case requiring native startup.
        # The original deadline is never renewed, including while the picker waits.
        p,b,_=await self.start(choose)
        original=(p.deadline,p.expires_at_ms,p.effective_deadline,p.effective_expires_at_ms)
        pending=asyncio.create_task(self.query(p,'select'))
        entering=asyncio.create_task(entered.wait())
        try:
            done,_=await asyncio.wait({pending,entering},timeout=9,return_when=asyncio.FIRST_COMPLETED)
            self.assertIn(entering,done,'original deadline ended before selection callback; no unbounded wait')
            with self.assertRaisesRegex(PipeError,'expired'): await asyncio.wait_for(pending,9)
        finally:
            entering.cancel()
            await asyncio.gather(entering,return_exceptions=True)
        self.assertEqual(original,(p.deadline,p.expires_at_ms,p.effective_deadline,p.effective_expires_at_ms))
        await self.close(p); self.assertEqual(b.requests,1)

    async def test_short_original_deadline_never_hangs_waiting_for_picker(self):
        async def choose(_): await asyncio.Future()
        p,b,_=await self.start(choose,lifetime=.8)
        with self.assertRaisesRegex(PipeError,'expired'):
            await asyncio.wait_for(self.query(p,'select'),3)
        await self.close(p)
        self.assertEqual(b.requests,1)
        self.assertEqual(p.receipt['parent']['sourceImport']['io']['readBytes'],0)

    async def test_binding_change_after_picker_before_scope_binding_is_rejected(self):
        entered,release=asyncio.Event(),asyncio.Event()
        async def choose(_):
            entered.set(); await release.wait(); return {'cancelled':False,'relativeFiles':['src/a.js']}
        p,_,current=await self.start(choose)
        pending=asyncio.create_task(self.query(p,'select')); await entered.wait(); current['generation']+=1; release.set()
        with self.assertRaisesRegex(PipeError,'scope_changed'): await pending
        await self.close(p)

    async def test_cancel_and_late_selection_never_replays_or_claims_pending_is_complete(self):
        entered,release=asyncio.Event(),asyncio.Event()
        async def choose(_):
            entered.set()
            try: await release.wait()
            except asyncio.CancelledError: await release.wait()
            return {'cancelled':False,'relativeFiles':['src/a.js']}
        p,_,_=await self.start(choose)
        pending=asyncio.create_task(self.query(p,'select')); await entered.wait(); p.cancel()
        with self.assertRaisesRegex(PipeError,'cancelled'): await pending
        status=await p.aclose(.02); self.assertEqual(status['cleanup'],'pending')
        release.set(); await self.close(p)
        self.assertEqual(p.receipt['parent']['sourceImport']['io']['readBytes'],0)
