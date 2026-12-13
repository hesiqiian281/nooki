"""Resident boot ownership with pre-registered original parents; no real API."""
import asyncio
import json
import unittest
from unittest.mock import patch

from core import local_agent_boot_wire as channel
from core import local_agent_runtime_contract as wire
from core import local_agent_acceptance as admission
from core.local_agent_append_ledger import AppendLedgerError
from core.local_agent_resident_host import create_resident_host
from test_local_agent_registry_meter import RegistryMeterHarness


class ResidentHostTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        # Each isolated boot test models a separate host process. Preserve the
        # suite's original tombstones; NEVER add a runtime reset or raise 64.
        isolated = patch.object(admission, '_BOOTS', set())
        isolated.start(); self.addCleanup(isolated.stop)

    async def make(self):
        h = RegistryMeterHarness(); first = (h.ref, h.claim.copy(), h.budget, h.meter)
        h.new_parent(); second = (h.ref, h.claim.copy(), h.budget, h.meter)
        self.addAsyncCleanup(h.shutdown)
        host = create_resident_host(enabled=True, registry=h.registry, ledger=h.ledger, parent_refs=(first[0], second[0]))
        return h, host, first, second

    async def rpc(self, h, host, operation, payload=None):
        result = await host.dispatch('rpc', dict(parentRef=h.ref, raw=h.frame(operation, payload)))
        return json.loads(result['raw'])

    async def test_default_off_does_not_touch_ports_and_nonboolean_denied(self):
        self.assertIsNone(create_resident_host(registry=object()))
        with self.assertRaises(wire.PortError): create_resident_host(enabled=1)

    async def test_pre_registered_only_and_json_budget_or_path_fields_denied(self):
        h, host, _, _ = await self.make()
        for op, p in [('register',dict(parentRef=h.ref)), ('admit',dict(parentRef=h.ref,proof=h.signed(),budget={})),
                      ('retire',dict(parentRef=h.ref,path='owned')), ('retire',dict(parentRef='e'*48))]:
            with self.assertRaises(wire.PortError): await host.dispatch(op,p)
        self.assertEqual(h.calls, 0)

    async def test_offer_is_copy_and_does_not_grant_admission(self):
        h, host, _, _ = await self.make(); offers = host.offers()
        offers[0]['binding']['runId'] = 'e'*48
        self.assertNotEqual(host.offers()[0]['binding']['runId'], 'e'*48)
        with self.assertRaises(wire.PortError): await host.dispatch('rpc',dict(parentRef=h.ref,raw=h.frame('close')))
        self.assertFalse(h.lock.locked())

    async def test_one_boot_two_original_parents_retire_without_closing_shared_ledger(self):
        h, host, first, second = await self.make()
        for ref, claim, budget, meter in (first, second):
            h.ref, h.claim, h.budget, h.meter, h.seq = ref, claim, budget, meter, 0
            self.assertEqual(await host.dispatch('admit',dict(parentRef=ref,proof=h.signed())),dict(code='admitted'))
            self.assertFalse((await host.dispatch('retire',dict(parentRef=ref)))['closed'])
            for second_call in (False,True):
                self.assertEqual((await self.rpc(h,host,'execute',h.payload(second_call)))['code'],'accepted')
                await h.settled(second_call)
            self.assertEqual((await self.rpc(h,host,'close'))['code'],'closed')
            report = await host.dispatch('retire',dict(parentRef=ref))
            self.assertTrue(report['closed']); self.assertEqual(report['outstanding'],0)
            self.assertFalse(h.ledger.snapshot()['closed'])
            if ref == second[0]:
                await host.dispatch('revoke',dict(parentRef=first[0]))
                self.assertTrue((await host.dispatch('retire',dict(parentRef=first[0])))['closed'])
        self.assertEqual((h.calls,h.ledger.snapshot()['settledAttempts']),(4,4))
        self.assertTrue((await host.close())['closed'])
        with self.assertRaises(wire.PortError): host.offers()

    async def test_revoke_before_admit_has_scoped_actual_retirement(self):
        h, host, _, _ = await self.make()
        await host.dispatch('revoke',dict(parentRef=h.ref))
        report = await host.dispatch('retire',dict(parentRef=h.ref))
        self.assertTrue(report['closed']); self.assertFalse(h.ledger.snapshot()['closed'])
        with self.assertRaises(wire.PortError): await host.dispatch('admit',dict(parentRef=h.ref,proof=h.signed()))

    async def test_resistant_sender_never_retires_early_and_unknown_blocks_next_parent(self):
        h, host, first, second = await self.make()
        h.ref,h.claim,h.budget,h.meter,h.seq=first[0],first[1],first[2],first[3],0
        entered,release=asyncio.Event(),asyncio.Event()
        async def sender():
            entered.set()
            while not release.is_set():
                try: await release.wait()
                except asyncio.CancelledError: pass
        h.hook=sender; self.addCleanup(release.set)
        await host.dispatch('admit',dict(parentRef=h.ref,proof=h.signed()))
        await self.rpc(h,host,'execute',h.payload()); await entered.wait()
        await host.dispatch('revoke',dict(parentRef=h.ref))
        report=await host.dispatch('retire',dict(parentRef=h.ref))
        self.assertFalse(report['closed']); self.assertEqual(report['outstanding'],1); self.assertTrue(h.lock.locked())
        self.assertFalse((await host.close())['closed']); self.assertFalse(h.ledger.snapshot()['closed'])
        release.set()
        for _ in range(100):
            if not h.budget.snapshot()['modelCallsOutstanding']: break
            await asyncio.sleep(.002)
        self.assertEqual(h.budget.snapshot()['modelCallsOutstanding'],0)
        self.assertTrue((await host.close())['closed']); self.assertTrue(h.ledger.snapshot()['usageUnknown'])
        # Different boot host tested separately; closing never resurrects this one.
        with self.assertRaises(wire.PortError): await host.dispatch('admit',dict(parentRef=second[0],proof=h.signed(second[1])))

    async def test_unknown_in_shared_ledger_blocks_fresh_admission_without_constructing_budget(self):
        h, host, _, _=await self.make()
        ticket=h.ledger.reserve(parent_id='a'*48,attempt_id='c'*48,participant='local_candidate',input_bound=20,
            output_cap=40,expires_at_ms=31000,request_hash='c'*64)
        h.ledger.dispatch(ticket);h.ledger.cancel(ticket)
        with self.assertRaisesRegex(wire.PortError,'resident_usage_unknown'):
            await host.dispatch('admit',dict(parentRef=h.ref,proof=h.signed()))
        self.assertEqual(h.budget.requests,0);self.assertEqual(h.calls,0)

    async def test_source_or_closed_ledger_never_falls_back_to_new_store(self):
        h, host, _, _=await self.make();h.ledger.close()
        with self.assertRaises(AppendLedgerError):await host.dispatch('admit',dict(parentRef=h.ref,proof=h.signed()))
        self.assertEqual(h.calls,0)

    async def test_failed_file_close_is_sticky_not_final_success(self):
        h,host,_,_=await self.make();h.ports.fault='close_before'
        self.assertFalse((await host.close())['closed']);self.assertTrue(host.snapshot()['ledger']['cleanupPending'])
        closes=h.ports.closes;h.ports.fault=None
        self.assertFalse((await host.close())['closed']);self.assertEqual(h.ports.closes,closes)

    async def test_foreign_or_duplicate_registered_parents_denied(self):
        h,_,first,_=await self.make()
        for refs in ((first[0],first[0]),('e'*48,),list((first[0],))):
            with self.assertRaises(wire.PortError): create_resident_host(enabled=True,registry=h.registry,ledger=h.ledger,parent_refs=refs)

    async def test_boot_tombstones_still_reject_duplicate_identity(self):
        h,_,_,_=await self.make()
        from core.local_agent_parent_registry import create_registry
        with self.assertRaisesRegex(wire.PortError,'boot_reused'):
            create_registry(enabled=True,key=h.key,boot_ref=h.boot,shared_lock=h.lock,
                configuration=lambda:h.config,model_call=h.model)


class ResidentBootstrapTests(unittest.TestCase):
    def test_resident_boot_is_separate_from_original_parent_proof_bootstrap(self):
        value=dict(version='local-agent-resident-boot-v1',port=12345,bootRef='a'*48,key='71'*32)
        raw=wire.canonical(value)
        self.assertEqual(channel.resident_boot(raw),(12345,'a'*48,b'q'*32))
        with self.assertRaises(wire.PortError):channel.boot(raw)
        for change in (dict(parentProof='untrusted'),dict(budget={}),dict(version=channel.VERSION),dict(port=True),dict(key='X'*64)):
            with self.assertRaises(wire.PortError):channel.resident_boot(wire.canonical(value|change))


if __name__=='__main__':unittest.main()
