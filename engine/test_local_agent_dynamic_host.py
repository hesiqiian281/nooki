"""Original signed proof + live-owner challenge + original root budget tests.

Only owned in-memory v2/D1/fake model ports. Real process/Node-owner evidence
lives in local-agent-dynamic-root.test.js; these grants are synthetic.
"""
import asyncio
import hashlib
import hmac
import json
import secrets
import unittest
from unittest.mock import patch

from core import local_agent_acceptance as admission
from core import local_agent_runtime_contract as wire
from core import local_agent_boot_wire as channel
from core.local_agent_dynamic_host import create_dynamic_host
from test_local_agent_root_tasks import RootHarness


class DynamicHostTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        namespace = patch.object(admission, '_BOOTS', set())
        namespace.start(); self.addCleanup(namespace.stop)

    async def make(self):
        self.h = RootHarness()
        self.h.boot = secrets.token_hex(24)
        self.h.claim = dict(bootRef=self.h.boot, runId=self.h.request, generation=7)
        self.main = channel.Codec(self.h.key, self.h.boot, 'main')
        self.queue = asyncio.Queue()
        async def send(raw):await self.queue.put(raw)
        self.host = create_dynamic_host(enabled=True, key=self.h.key, boot_ref=self.h.boot, ledger=self.h.ledger,
            shared_lock=self.h.lock, configuration=lambda:self.h.config, parent_ports=self.h.parent_ports,
            model_call=self.h.model, send=send, clock=lambda:self.h.mono, wall=lambda:self.h.wall)
        self.h.producer = self.host._producer
        self.addAsyncCleanup(self.host.close)
        await self.host.start(); self.assertEqual((await self.pop())['payload'], dict(rootMode='fixed-local-text-v1'))
        return self.h

    async def pop(self):
        return self.main.decode(await asyncio.wait_for(self.queue.get(), 1))

    def proof(self, **change):
        p = dict(admissionVersion=admission.VERSION, **self.h.claim, nonce=secrets.token_hex(24),
            recipientRevision=wire.configuration(self.h.config)['revision'], policyRevision=self.h.config['policyRevision'],
            networkRevision=self.h.config['networkRevision'], expiresAtMs=1025000, remainingMs=25000,
            localSteps=1, modelSlots=2) | change
        mac = hmac.new(self.h.key, (admission.VERSION+'\n'+wire.canonical(p)).encode(), hashlib.sha256).hexdigest()
        return wire.canonical(dict(payload=p, mac=mac))

    async def request(self, operation, payload):
        await self.host.receive(self.main.encode('request', dict(operation=operation, payload=payload)))

    async def check(self, proof=None):
        await self.request('root_accept', dict(proof=proof or self.proof()))
        frame = await self.pop(); self.assertEqual(frame['kind'], 'root_check')
        self.assertEqual((len(self.h.parents), self.host.snapshot()['budgetsCreated'], self.h.lock.acquires), (0, 0, 0))
        return frame['payload']

    def grant(self, check, **change):
        return dict(requestSequence=check['requestSequence'], runId=check['runId'], challenge=check['challenge'],
            allowed=True, expiresAtMs=check['expiresAtMs'], remainingMs=20000) | change

    async def allow(self, check, **change):
        await self.host.receive(self.main.encode('root_authority', self.grant(check, **change)))
        reply = await self.pop(); self.assertEqual(reply['kind'], 'reply')
        return reply['payload']['result']

    def payload(self):
        # Original signed parent is shorter than the older root-only fixture.
        return self.h.payload() | dict(expiresAtMs=1025000, remainingMs=20000)

    async def test_disabled_factory_reads_no_ports_and_rejects_integer_enable(self):
        def forbidden(*_):self.fail('disabled source touched')
        self.assertIsNone(create_dynamic_host(send=forbidden))
        for value in (0, 1, None):
            with self.assertRaises(wire.PortError):create_dynamic_host(enabled=value)

    async def test_live_grant_creates_one_original_budget_and_preserves_original_generation(self):
        h = await self.make(); c = await self.check()
        result = await self.allow(c)
        self.assertEqual(result, dict(code='admitted', binding=h.claim))
        self.assertEqual((len(h.parents), h.calls, h.lock.acquires), (1, 0, 1))
        root = h.producer._current
        self.assertLessEqual(root['deadline'], 21)
        self.assertEqual(root['expires'], 1025000)
        child = h.producer._registry._receiver._row
        self.assertIs(child['service'].budget, root['budget'])
        self.assertLessEqual(child['deadline'], root['deadline'])
        self.assertIs(h.parents[0][0], root['budget'])

    async def test_root_rpc_returns_exact_original_reply_not_nested_raw(self):
        h = await self.make(); await self.allow(await self.check())
        await self.request('rpc', dict(parentRef=h.request, raw=h.frame('execute', self.payload())))
        reply = (await self.pop())['payload']['result']
        self.assertIs(type(reply['raw']), str)
        self.assertEqual(json.loads(reply['raw'])['code'], 'accepted')
        for _ in range(50):
            if h.parents[0][0].snapshot()['modelCallsOutstanding'] == 0:break
            await asyncio.sleep(.002)
        self.assertEqual(h.calls, 1)

    async def test_cancel_before_live_grant_tombstones_late_true_without_budget(self):
        h = await self.make(); c = await self.check()
        await self.host.receive(self.main.encode('root_stop', dict(runId=h.request)))
        result = await self.allow(c)
        self.assertIn('error', result)
        self.assertEqual((len(h.parents), h.calls, h.lock.acquires), (0, 0, 0))

    async def test_declined_live_grant_never_creates_budget(self):
        h = await self.make()
        result = await self.allow(await self.check(), allowed=False, expiresAtMs=0, remainingMs=0)
        self.assertIn('error', result); self.assertEqual(len(h.parents), 0)

    async def test_cancellation_before_root_delivery_cannot_be_erased_by_valid_proof(self):
        h = await self.make()
        await self.host.receive(self.main.encode('root_stop', dict(runId=h.request)))
        await self.request('root_accept', dict(proof=self.proof()))
        self.assertIn('error', (await self.pop())['payload']['result'])
        self.assertEqual(len(h.parents), 0)

    async def test_expired_original_proof_denied_before_live_check(self):
        h = await self.make()
        await self.request('root_accept', dict(proof=self.proof(expiresAtMs=999000)))
        reply = await self.pop(); self.assertEqual(reply['kind'], 'reply')
        self.assertIn('error', reply['payload']['result']); self.assertEqual(h.lock.acquires, 0)

    async def test_wrong_policy_or_recipient_cannot_request_a_new_budget(self):
        h = await self.make()
        await self.request('root_accept', dict(proof=self.proof(recipientRevision='b'*64)))
        self.assertIn('error', (await self.pop())['payload']['result']); self.assertEqual(len(h.parents), 0)

    async def test_wrong_grant_sequence_nonce_and_boolean_sequence_are_denied(self):
        h = await self.make(); c = await self.check()
        for change in (dict(requestSequence=True), dict(requestSequence=9), dict(challenge='e'*48),
                       dict(runId='d'*48), dict(allowed=1)):
            with self.assertRaises(wire.PortError):
                await self.host.receive(self.main.encode('root_authority', self.grant(c, **change)))
        self.assertEqual(len(h.parents), 0)
        self.assertEqual((await self.allow(c))['code'], 'admitted')

    async def test_copied_grant_new_frame_cannot_create_second_budget(self):
        h = await self.make(); c = await self.check(); await self.allow(c)
        await self.host.receive(self.main.encode('root_authority', self.grant(c)))
        self.assertEqual((len(h.parents), h.lock.acquires), (1, 1))

    async def test_replayed_signed_parent_never_rewraps_original_budget(self):
        h = await self.make(); proof = self.proof(); await self.allow(await self.check(proof))
        await h.producer.cancel(h.request)
        await self.request('root_accept', dict(proof=proof))
        self.assertIn('error', (await self.pop())['payload']['result'])
        self.assertEqual(len(h.parents), 1)

    async def test_expired_during_live_check_creates_no_budget(self):
        h = await self.make(); c = await self.check(); h.mono += 26
        result = await self.allow(c)
        self.assertIn('error', result); self.assertEqual(len(h.parents), 0)

    async def test_changed_config_during_check_is_not_an_approved_recipient(self):
        h = await self.make(); c = await self.check(); h.config['epoch'] += 1
        self.assertIn('error', await self.allow(c)); self.assertEqual(len(h.parents), 0)

    async def test_live_grant_cannot_extend_original_wall_expiry(self):
        h = await self.make(); c = await self.check()
        with self.assertRaises(wire.PortError):await self.allow(c, expiresAtMs=c['expiresAtMs']+1)
        self.assertEqual(len(h.parents), 0)

    async def test_live_grant_remaining_does_not_renew_original_monotonic_window(self):
        h = await self.make(); c = await self.check(); h.mono += 10
        await self.allow(c, remainingMs=30000)
        self.assertLessEqual(h.producer._current['deadline'], 26)

    async def test_wire_budget_and_register_operations_do_not_construct_objects(self):
        h = await self.make()
        for op,payload in [('register',dict(budget={})), ('root_accept',dict(proof=self.proof(),budget={})),
                          ('admit',dict(parentRef=h.request,proof=self.proof()))]:
            await self.request(op,payload)
            self.assertIn('error', (await self.pop())['payload']['result'])
        self.assertEqual((len(h.parents), h.calls, h.lock.acquires), (0, 0, 0))

    async def test_bad_hmac_and_replayed_channel_frame_denied(self):
        h = await self.make()
        raw = self.main.encode('root_stop', dict(runId=h.request))
        bad = json.loads(raw); bad['mac'] = 'f'*64
        with self.assertRaises(wire.PortError):await self.host.receive(wire.canonical(bad))
        await self.host.receive(raw)
        with self.assertRaises(wire.PortError):await self.host.receive(raw)
        self.assertEqual(len(h.parents), 0)

    async def test_close_while_check_pending_creates_no_budget_or_fake_clean_before_task_end(self):
        h = await self.make(); await self.check()
        state = await self.host.close()
        self.assertTrue(state['closed']); self.assertFalse(state['pending']); self.assertEqual(len(h.parents), 0)
        self.assertTrue(h.ledger.snapshot()['closed'])

    async def test_config_failure_returns_precise_failure_ack_and_zero_sends(self):
        h = await self.make(); await self.allow(await self.check()); h.config['epoch'] += 1
        raw = h.frame('execute', self.payload())
        await self.request('rpc',dict(parentRef=h.request,raw=raw))
        reply = json.loads((await self.pop())['payload']['result']['raw'])
        self.assertEqual(reply['code'], 'configuration_changed')
        self.assertEqual(reply['sequence'], json.loads(raw)['sequence']); self.assertEqual(h.calls, 0)

    async def test_reply_transport_failure_and_later_close_share_original_shutdown(self):
        h = await self.make(); await self.allow(await self.check())
        entered = asyncio.Event()
        async def mark_entry():entered.set()
        async def lost(_raw):
            await asyncio.wait_for(entered.wait(), 1)
            raise ConnectionError('owned reply lost')
        h.model_hook = mark_entry
        self.host._send = lost
        await self.request('rpc', dict(parentRef=h.request, raw=h.frame('execute', self.payload())))
        await asyncio.wait_for(self.host._processing, 1)
        for _ in range(2):
            state = await self.host.close()
            self.assertTrue(state['failed']); self.assertFalse(state['closed'])
            self.assertFalse(state['pending']); self.assertTrue(state['roots']['closed'])
        self.assertEqual(h.calls, 1); self.assertEqual(h.lock.releases, 1)
        self.assertEqual(len(h.parents), 1)

    async def test_cancelled_root_allows_only_readonly_state_and_never_execute_again(self):
        h = await self.make(); await self.allow(await self.check())
        await self.host.receive(self.main.encode('root_stop', dict(runId=h.request)))
        await self.request('rpc',dict(parentRef=h.request,raw=h.frame('state', {'callId':'1'*48})))
        self.assertEqual(json.loads((await self.pop())['payload']['result']['raw'])['code'], 'state')
        await self.request('rpc',dict(parentRef=h.request,raw=h.frame('execute',self.payload())))
        self.assertEqual(json.loads((await self.pop())['payload']['result']['raw'])['code'], 'cancelled')
        self.assertEqual(h.calls, 0)

    async def test_dynamic_boot_is_not_a_legacy_resident_boot(self):
        h = await self.make()
        p = dict(version='local-agent-root-boot-v1',port=12345,bootRef=h.boot,key=h.key.hex())
        self.assertEqual(channel.root_boot(wire.canonical(p))[:2], (12345,h.boot))
        with self.assertRaises(wire.PortError):channel.resident_boot(wire.canonical(p))
        p['version']='local-agent-resident-boot-v1'
        with self.assertRaises(wire.PortError):channel.root_boot(wire.canonical(p))
