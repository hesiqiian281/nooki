"""Offline private boot: synthetic keys, local original ledgers, no provider."""
import asyncio
import copy
import json
import secrets
import threading
import unittest

from core import local_agent_boot_wire as bootwire
from core import local_agent_runtime_contract as wire
from core.local_agent_parent_registry import create_registry
from core.computer_run_budget import ComputerRunBudget
from test_local_agent_acceptance import Harness, FIXTURE, USAGE


class RegistryHarness(Harness):
    def __init__(self):
        self.key, self.boot = b"q" * 32, secrets.token_hex(24)
        self.config = copy.deepcopy(FIXTURE["configuration"])
        self.budget, self.lock = ComputerRunBudget(1, max_output_tokens=64), threading.Lock()
        self.mono, self.wall, self.calls, self.seq = 1., 1000., 0, 0
        self.hook, self.usage = None, USAGE
        self.claim = {"admissionVersion": "local-agent-admission-v1", "bootRef": self.boot,
            "runId": secrets.token_hex(24), "generation": 1, "nonce": secrets.token_hex(24),
            "recipientRevision": wire.configuration(self.config)["revision"],
            "policyRevision": self.config["policyRevision"], "networkRevision": self.config["networkRevision"],
            "expiresAtMs": 1030000, "remainingMs": 30000, "localSteps": 1, "modelSlots": 2}
        self.registry = create_registry(enabled=True, key=self.key, boot_ref=self.boot, shared_lock=self.lock,
            configuration=lambda: self.config, model_call=self.model, clock=lambda: self.mono, wall=lambda: self.wall)
        self.ref = self.register()

    def register(self):
        return self.registry.register(self.budget, binding={k: self.claim[k] for k in ("runId", "bootRef", "generation")},
            expires_at_ms=self.claim["expiresAtMs"], remaining_ms=self.claim["remainingMs"])

    async def admit(self):
        return await self.registry.dispatch("admit", {"parentRef": self.ref, "proof": self.signed()})

    async def rpc(self, operation, payload=None):
        result = await self.registry.dispatch("rpc", {"parentRef": self.ref, "raw": self.frame(operation, payload)})
        return json.loads(result["raw"])


class RegistryTests(unittest.IsolatedAsyncioTestCase):
    async def make(self):
        h = RegistryHarness()
        self.addAsyncCleanup(h.registry.close)
        return h

    async def test_default_off_and_no_json_registration(self):
        self.assertIsNone(create_registry(configuration=lambda: self.fail("read")))
        h = await self.make()
        for op, payload in [("register", {}), ("admit", {"parentRef": h.ref, "proof": h.signed(), "budget": {}}),
                            ("admit", {"parentRef": "f" * 48, "proof": h.signed()})]:
            with self.assertRaises(wire.PortError):
                await h.registry.dispatch(op, payload)
        self.assertEqual((h.budget.requests, h.calls), (0, 0))

    async def test_exact_preused_ledger_two_calls_and_actual_release(self):
        h = await self.make()
        n = h.budget.reserve([{"content": "prior"}], semantic=True)
        h.budget.report_usage(n, USAGE)
        h.budget.complete_request(n)
        self.assertEqual(await h.admit(), {"code": "admitted"})
        self.assertTrue(h.lock.locked())
        for second in (False, True):
            await h.rpc("execute", h.payload(second))
            await h.settled(second)
        self.assertEqual((h.budget.requests, h.calls), (3, 2))
        await h.rpc("close")
        self.assertFalse(h.lock.locked())
        with self.assertRaises(wire.PortError):
            h.register()
        with self.assertRaises(wire.PortError):
            await h.admit()

    async def test_wrong_parent_binding_consumes_attempt_but_no_budget(self):
        h = await self.make()
        h.claim["runId"] = "e" * 48
        with self.assertRaisesRegex(wire.PortError, "parent_binding_denied"):
            await h.admit()
        with self.assertRaisesRegex(wire.PortError, "parent_already_used"):
            await h.admit()
        self.assertEqual(h.budget.requests, 0)
        self.assertFalse(h.lock.locked())

    async def test_cancel_before_admission_and_closed_channel_never_reopen(self):
        h = await self.make()
        await h.registry.dispatch("revoke", {"parentRef": h.ref})
        with self.assertRaises(wire.PortError):
            await h.admit()
        await h.registry.close()
        with self.assertRaisesRegex(wire.PortError, "channel_closed"):
            await h.registry.dispatch("revoke", {"parentRef": h.ref})
        self.assertEqual(h.budget.requests, 0)

    async def test_original_deadline_is_not_renewed_at_admission(self):
        h = await self.make()
        h.mono += 29
        await h.admit()
        h.mono += 1.01
        await asyncio.sleep(.05)
        self.assertFalse(h.lock.locked())
        self.assertEqual((await h.rpc("execute", h.payload()))["code"], "expired")
        self.assertEqual(h.budget.requests, 0)
        self.assertEqual(h.calls, 0)

    async def test_expired_and_backwards_clock_denied(self):
        for delta in (-1, 31):
            h = await self.make()
            h.mono += delta
            with self.assertRaisesRegex(wire.PortError, "parent_expired"):
                await h.admit()
            self.assertFalse(h.lock.locked())

    async def test_old_revoke_cannot_stop_next_registered_original_parent(self):
        h = await self.make()
        old = h.ref
        await h.admit()
        await h.rpc("close")
        h.budget = ComputerRunBudget(1, max_output_tokens=64)
        h.claim.update(runId=secrets.token_hex(24), generation=2, nonce=secrets.token_hex(24))
        h.ref, h.seq = h.register(), 0
        await h.admit()
        await h.registry.dispatch("revoke", {"parentRef": old})
        self.assertTrue(h.lock.locked())
        await h.rpc("execute", h.payload())
        await h.settled()
        self.assertEqual(h.calls, 1)


class BootCodecTests(unittest.TestCase):
    def test_authenticated_bidirectional_sequence_and_no_reflection(self):
        key, ref = b"z" * 32, "a" * 48
        a, b = bootwire.Codec(key, ref, "main"), bootwire.Codec(key, ref, "backend")
        raw = a.encode("request", {"operation": "state"})
        with self.assertRaises(wire.PortError):
            a.decode(raw)
        self.assertEqual(b.decode(raw)["sequence"], 1)
        with self.assertRaises(wire.PortError):
            b.decode(raw)
        self.assertEqual(a.decode(b.encode("reply", {}))["sequence"], 1)

    def test_wrong_key_boot_sequence_duplicate_keys_and_mac(self):
        key, ref = b"z" * 32, "a" * 48
        a = bootwire.Codec(key, ref, "main")
        raw = a.encode("request", {})
        second = a.encode("request", {})
        for bad in [second, raw.replace('"mac":', '"extra":0,"mac":'), raw.replace('"mac":', '"mac":"x","mac":'),
                    bootwire.Codec(b"y" * 32, ref, "main").encode("request", {}),
                    bootwire.Codec(key, "b" * 48, "main").encode("request", {})]:
            with self.subTest(bad=bad[:40]), self.assertRaises(wire.PortError):
                bootwire.Codec(key, ref, "backend").decode(bad)

    def test_bounded_frame_count_and_payload(self):
        codec = bootwire.Codec(b"z" * 32, "a" * 48, "main")
        for _ in range(1024):
            codec.encode("request", {})
        with self.assertRaisesRegex(wire.PortError, "private_channel_limit"):
            codec.encode("request", {})
        with self.assertRaises(Exception):
            bootwire.Codec(b"z" * 32, "a" * 48, "main").encode("request", {"text": "x" * 17000})

    def test_invalid_boot_never_returns_key(self):
        for raw in ('{}', 'null', '{"key":"sensitive-synthetic"}', '{"port":1,"port":2}'):
            with self.assertRaisesRegex(wire.PortError, "^private_boot_denied$"):
                bootwire.boot(raw)
