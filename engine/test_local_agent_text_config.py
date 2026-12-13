"""Owned metadata/credential substitutes only; never imports real config or providers."""
import json
import threading
import time
import unittest

from core import local_agent_text_config as config
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_budget_service import create_service


def owned():
    return {"endpoint": "https://model.invalid/v1", "model": "synthetic-text",
            "credential": "synthetic-credential-sentinel", "epoch": 1,
            "policyRevision": "p1", "networkRevision": "n1", "dailyLimit": 100,
            "maxOutputTokens": 64}


class TextConfigTests(unittest.TestCase):
    def setUp(self):
        self.value = owned()
        self.authority = config.create_authority(enabled=True, source=lambda: self.value)

    def test_default_disabled_does_not_read_source(self):
        def fail():
            self.fail("source accessed")
        self.assertIsNone(config.create_authority(source=fail))

    def test_valid_summary_contains_no_credential_and_is_not_authority(self):
        pin, public, recipient = self.authority.prepare()
        self.assertNotIn("synthetic-credential-sentinel", json.dumps([public, recipient]))
        self.assertEqual(recipient["model"], "synthetic-text")
        self.assertEqual(self.authority.configuration(pin), public)
        public["model"] = "tampered"
        self.assertEqual(self.authority.configuration(pin)["model"], "synthetic-text")
        with self.assertRaisesRegex(wire.PortError, "pin_invalid"):
            self.authority.configuration(object())

    def test_every_relevant_change_revokes_old_pin(self):
        for key, value in [("model", "another"), ("endpoint", "https://another.invalid"),
                           ("credential", "different"), ("epoch", 2), ("policyRevision", "p2"),
                           ("networkRevision", "n2"), ("dailyLimit", 90), ("maxOutputTokens", 32)]:
            with self.subTest(key=key):
                self.value = owned()
                self.authority = config.create_authority(enabled=True, source=lambda: self.value)
                pin, _, _ = self.authority.prepare()
                self.value[key] = value
                with self.assertRaisesRegex(wire.PortError, "configuration_changed"):
                    self.authority.configuration(pin)
                self.value = owned()
                with self.assertRaisesRegex(wire.PortError, "pin_invalid"):
                    self.authority.configuration(pin)

    def test_change_then_restore_epoch_does_not_resurrect(self):
        pin, _, _ = self.authority.prepare()
        self.value["model"] = "other"
        self.value["epoch"] += 1
        self.value["model"] = "synthetic-text"
        self.value["epoch"] += 1
        with self.assertRaisesRegex(wire.PortError, "configuration_changed"):
            self.authority.configuration(pin)

    def test_reader_failure_revokes_without_leaking_error(self):
        pin, _, _ = self.authority.prepare()
        def fail():
            raise RuntimeError("synthetic-credential-sentinel")
        self.authority._source = fail
        with self.assertRaises(wire.PortError) as failure:
            self.authority.configuration(pin)
        self.assertEqual(str(failure.exception), "configuration_unavailable")
        self.authority._source = lambda: owned()
        with self.assertRaisesRegex(wire.PortError, "pin_invalid"):
            self.authority.configuration(pin)

    def test_invalid_endpoint_or_empty_credential_cannot_prepare(self):
        for key, value in [("endpoint", "http://127.0.0.1"), ("endpoint", "https://model.invalid?x=1"),
                           ("credential", ""), ("epoch", True)]:
            with self.subTest(key=key, value=value):
                self.value = owned()
                self.value[key] = value
                with self.assertRaises(wire.PortError):
                    self.authority.prepare()

    def test_one_pin_at_a_time_and_new_revision_after_revoke(self):
        old, first, _ = self.authority.prepare()
        with self.assertRaisesRegex(wire.PortError, "configuration_busy"):
            self.authority.prepare()
        self.authority.revoke(old)
        new, second, _ = self.authority.prepare()
        self.assertNotEqual(first["credentialRevision"], second["credentialRevision"])
        with self.assertRaisesRegex(wire.PortError, "pin_invalid"):
            self.authority.configuration(old)
        self.assertEqual(self.authority.configuration(new), second)


class TextConfigServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_changed_epoch_prevents_service_reservation_and_sender(self):
        value = owned()
        value["dailyLimit"] = None
        authority = config.create_authority(enabled=True, source=lambda: value)
        pin, public, recipient = authority.prepare()
        budget = ComputerRunBudget(1, max_output_tokens=64)
        calls = []

        async def sender(body):
            calls.append(body)
            raise AssertionError("sender must not run")

        deadline = int(time.time() * 1000) + 30000
        binding = {"runId": "a" * 48, "bootRef": "b" * 48, "generation": 1}
        service = create_service(enabled=True, budget=budget, binding=binding,
                                 configuration=lambda: authority.configuration(pin), model_call=sender,
                                 shared_lock=threading.Lock(), expires_at_ms=deadline, remaining_ms=30000)
        value["model"] = "other"
        value["epoch"] += 1
        value["model"] = "synthetic-text"
        value["epoch"] += 1
        payload = {"callId": "1" * 48, "phase": "initial", "messageVersion": wire.MESSAGE,
                   "recipient": recipient, "body": wire.message(recipient, public["maxOutputTokens"], "initial"),
                   "expiresAtMs": deadline, "remainingMs": 30000}
        frame = {"portVersion": wire.VERSION, **binding, "sequence": 1, "operation": "execute", "payload": payload}
        reply = json.loads(await service.handle(wire.canonical(frame)))
        self.assertEqual(reply["code"], "configuration_unavailable")
        self.assertEqual((budget.requests, calls), (0, []))
