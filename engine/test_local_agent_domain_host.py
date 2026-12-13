"""Private pre-registered Python host: synthetic parent ports, real owned DB."""
import hashlib
import hmac
import json
from pathlib import Path
import secrets
import unittest

import test_local_agent_domain_broker as fixtures
from core import local_agent_runtime_contract as wire
from core.local_agent_domain_host import VERSION, create_domain_host

ROOT = Path(__file__).resolve().parent.parent


class DomainHostTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.f = fixtures.BrokerTests()
        await self.f.asyncSetUp()
        _, self.client, self.request = self.f.enroll()
        self.key, self.boot = secrets.token_bytes(32), secrets.token_hex(24)
        self.config = json.loads((ROOT/"scripts/fixtures/local-agent-session.fixture.json").read_text(encoding="utf-8"))["configuration"]
        self.wall = 100000
        self.binding = dict(runId=secrets.token_hex(24), bootRef=self.boot, generation=1)
        self.h = create_domain_host(enabled=True, key=self.key, boot_ref=self.boot, configuration=lambda: self.config,
            clock_ms=lambda: self.f.now, wall_ms=lambda: self.wall)
        self.ref = self.h.register(self.client, (self.request,), binding=self.binding, expires_at_ms=130000, remaining_ms=30000)

    async def asyncTearDown(self):
        self.h.close()
        await self.f.asyncTearDown()

    def proof(self, **changes):
        p = dict(admissionVersion="local-agent-admission-v1", **self.binding, nonce=secrets.token_hex(24),
            recipientRevision=wire.configuration(self.config)["revision"], policyRevision=self.config["policyRevision"],
            networkRevision=self.config["networkRevision"], expiresAtMs=130000, remainingMs=30000, localSteps=1, modelSlots=2)
        p.update(changes)
        mac = hmac.new(self.key, ("local-agent-admission-v1\n"+wire.canonical(p)).encode(), hashlib.sha256).hexdigest()
        return wire.canonical(dict(payload=p, mac=mac))

    def admit(self, **changes):
        return self.h.handle("admit", dict(parentRef=self.ref, proof=self.proof(**changes)))

    def rpc(self, op, ref, **extra):
        return self.h.handle("domain", dict(parentRef=self.ref, op=op, ref=ref)|extra)

    async def test_default_off_strict_enablement(self):
        self.assertIsNone(create_domain_host(key=object()))
        for flag in (1, None, "true"):
            with self.assertRaisesRegex(wire.PortError, "enablement_invalid"):
                create_domain_host(enabled=flag)

    async def test_exact_claim_original_client_intent_and_disconnect_unknown(self):
        a = self.admit()
        self.assertEqual(a["domainVersion"], VERSION)
        r = self.rpc("reserve", a["requests"][0])
        self.assertEqual(self.rpc("dispatch", r["ticketRef"]), dict(code="dispatched"))
        self.assertTrue(self.h.close())
        self.assertTrue(self.f.j.snapshot()["usageUnknown"])
        self.assertEqual(self.f.j.snapshot()["reservedTokens"], 60)

    async def test_json_cannot_register_original_parent_or_budget(self):
        other = create_domain_host(enabled=True, key=self.key, boot_ref=self.boot, configuration=lambda: self.config)
        with self.assertRaisesRegex(wire.PortError, "registration_denied"):
            other.register({}, (object(),), binding=self.binding, expires_at_ms=130000, remaining_ms=30000)
        self.assertTrue(other.close())
        with self.assertRaises(wire.PortError):
            self.h.handle("register", dict(budget=1000))
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_same_original_client_cannot_be_registered_again(self):
        other = create_domain_host(enabled=True, key=self.key, boot_ref=self.boot, configuration=lambda: self.config,
            clock_ms=lambda: self.f.now, wall_ms=lambda: self.wall)
        with self.assertRaisesRegex(wire.PortError, "registration_denied"):
            other.register(self.client, (self.request,), binding=self.binding, expires_at_ms=130000, remaining_ms=30000)
        other.close()

    async def test_signed_other_binding_cannot_admit(self):
        with self.assertRaises(wire.PortError):
            self.admit(runId=secrets.token_hex(24))
        self.assertFalse(self.h.snapshot()["admitted"])
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_signed_expiry_extension_denied(self):
        with self.assertRaises(wire.PortError):
            self.admit(expiresAtMs=130001)
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_wrong_signature_and_replay_never_admit(self):
        p = json.loads(self.proof()); p["mac"] = "0"*64
        with self.assertRaises(wire.PortError):
            self.h.handle("admit", dict(parentRef=self.ref, proof=wire.canonical(p)))
        with self.assertRaises(wire.PortError):
            self.admit()
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_admission_replay_after_success_stops_without_new_budget(self):
        self.admit()
        with self.assertRaises(wire.PortError):
            self.admit()
        self.assertTrue(self.h.snapshot()["closed"])

    async def test_caller_cannot_select_budget_account_path_or_publish(self):
        a = self.admit()
        with self.assertRaises(wire.PortError):
            self.rpc("reserve", a["requests"][0], budget=1000, path="claimed", account="claimed")
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_parent_expired_in_lookup_cannot_get_reply(self):
        a = self.admit(); r = self.rpc("reserve", a["requests"][0])
        self.rpc("dispatch", r["ticketRef"])
        self.f.now = 31000
        with self.assertRaises(wire.PortError):
            self.h.check_reply()
        self.h.close()
        self.assertTrue(self.f.j.snapshot()["usageUnknown"])
        self.assertEqual(self.f.j.snapshot()["reservedTokens"], 60)

    async def test_configuration_changed_before_reply_retains_unknown(self):
        a = self.admit(); r = self.rpc("reserve", a["requests"][0])
        self.rpc("dispatch", r["ticketRef"])
        self.config["policyRevision"] = "changed-owned"
        with self.assertRaises(wire.PortError):
            self.h.check_reply()
        self.h.close()
        self.assertTrue(self.f.j.snapshot()["usageUnknown"])

    async def test_original_parent_cancelled_before_reply_denied(self):
        a = self.admit(); r = self.rpc("reserve", a["requests"][0])
        self.rpc("dispatch", r["ticketRef"])
        self.f.parents[self.client._row["proof"]]["active"] = False
        with self.assertRaises(wire.PortError):
            self.h.check_reply()
        self.h.close()
        self.assertTrue(self.f.j.snapshot()["usageUnknown"])

    async def test_cross_parent_ticket_denied(self):
        a = self.admit(); self.rpc("reserve", a["requests"][0])
        with self.assertRaises(wire.PortError):
            self.rpc("dispatch", secrets.token_hex(24))
        self.assertFalse(self.f.j.snapshot()["usageUnknown"])
        self.assertEqual(self.f.j.snapshot()["reservedTokens"], 60)

    async def test_legacy_rpc_and_wire_publish_have_no_authority(self):
        self.admit()
        with self.assertRaises(wire.PortError):
            self.h.handle("rpc", dict(parentRef=self.ref, raw="claimed"))
        self.assertEqual(self.f.j.snapshot()["attempts"], 0)

    async def test_cleanup_failure_pending_no_retry_or_refund(self):
        a = self.admit(); r = self.rpc("reserve", a["requests"][0])
        self.rpc("dispatch", r["ticketRef"])
        calls = []
        def failure(**_):
            calls.append(True)
            raise OSError("owned test")
        self.f.j.mark_transport_unknown = failure
        self.assertFalse(self.h.close()); self.assertFalse(self.h.close())
        self.assertEqual(len(calls), 1)
        self.assertTrue(self.h.snapshot()["cleanupPending"])
        self.assertEqual(self.f.j.snapshot()["reservedTokens"], 60)
