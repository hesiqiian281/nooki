"""Deterministic owned concurrency fixtures; no actual config import or reload."""
import threading
import time
import unittest
import json

from core import local_agent_config_guard as guard
from core import local_agent_text_config as config
from core import local_agent_runtime_contract as wire
from core.computer_run_budget import ComputerRunBudget
from core.local_agent_budget_service import create_service


def owned():
    return {"endpoint": "https://model.invalid/v1", "model": "synthetic", "credential": "synthetic-secret",
            "policyRevision": "p1", "networkRevision": "n1", "dailyLimit": None, "maxOutputTokens": 64}


class GuardTests(unittest.TestCase):
    def test_disabled_never_calls_reader_or_reloader(self):
        def fail():
            self.fail("disabled guard accessed port")
        self.assertIsNone(guard.create_guard(reader=fail, reloader=fail))

    def test_reload_invalidates_pin_even_if_values_restored(self):
        value = owned()
        guarded = guard.create_guard(enabled=True, reader=lambda: value, reloader=lambda: None)
        authority = config.create_authority(enabled=True, source=guarded.snapshot)
        pin, before, _ = authority.prepare()
        guarded.reload()
        self.assertEqual(guarded.snapshot()["model"], "synthetic")
        self.assertGreater(guarded.snapshot()["epoch"], before["epoch"])
        with self.assertRaisesRegex(wire.PortError, "configuration_changed"):
            authority.configuration(pin)

    def test_partial_reload_rejects_snapshot_immediately_and_revokes_old_pin(self):
        value = owned()
        entered, release = threading.Event(), threading.Event()
        def reload_partial():
            value["model"] = "partially-updated"
            entered.set()
            if not release.wait(3):
                raise RuntimeError("test timeout")
            value["endpoint"] = "https://new.invalid/v1"
        guarded = guard.create_guard(enabled=True, reader=lambda: value, reloader=reload_partial)
        authority = config.create_authority(enabled=True, source=guarded.snapshot)
        pin, _, _ = authority.prepare()
        errors = []
        def worker():
            try:
                guarded.reload()
            except Exception as error:
                errors.append(error)
        thread = threading.Thread(target=worker)
        thread.start()
        try:
            self.assertTrue(entered.wait(2))
            with self.assertRaisesRegex(wire.PortError, "configuration_busy"):
                guarded.snapshot()
            with self.assertRaisesRegex(wire.PortError, "configuration_unavailable"):
                authority.configuration(pin)
        finally:
            release.set()
            thread.join(3)
        self.assertFalse(thread.is_alive())
        self.assertEqual(errors, [])
        with self.assertRaisesRegex(wire.PortError, "pin_invalid"):
            authority.configuration(pin)
        self.assertEqual(guarded.snapshot()["model"], "partially-updated")
        self.assertEqual(guarded.snapshot()["endpoint"], "https://new.invalid/v1")

    def test_failed_reload_stays_unavailable_until_another_success(self):
        value = owned()
        failing = [True]
        def reload():
            value["model"] = "changed"
            if failing[0]:
                raise ValueError("synthetic-secret")
        guarded = guard.create_guard(enabled=True, reader=lambda: value, reloader=reload)
        with self.assertRaises(wire.PortError) as error:
            guarded.reload()
        self.assertEqual(str(error.exception), "configuration_reload_failed")
        with self.assertRaisesRegex(wire.PortError, "configuration_unavailable"):
            guarded.snapshot()
        failing[0] = False
        guarded.reload()
        self.assertEqual(guarded.snapshot()["epoch"], 3)
        self.assertEqual(guarded.snapshot()["model"], "changed")


class GuardServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_partial_reload_does_not_reserve_budget_or_start_sender(self):
        value = owned()
        entered, release = threading.Event(), threading.Event()
        def reload_partial():
            value["model"] = "partially-updated"
            entered.set()
            if not release.wait(3):
                raise RuntimeError("test timeout")
            value["endpoint"] = "https://new.invalid/v1"
        guarded = guard.create_guard(enabled=True, reader=lambda: value, reloader=reload_partial)
        authority = config.create_authority(enabled=True, source=guarded.snapshot)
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
        thread = threading.Thread(target=guarded.reload)
        thread.start()
        try:
            self.assertTrue(entered.wait(2))
            payload = {"callId": "1" * 48, "phase": "initial", "messageVersion": wire.MESSAGE,
                       "recipient": recipient, "body": wire.message(recipient, public["maxOutputTokens"], "initial"),
                       "expiresAtMs": deadline, "remainingMs": 30000}
            frame = {"portVersion": wire.VERSION, **binding, "sequence": 1, "operation": "execute", "payload": payload}
            response = json.loads(await service.handle(wire.canonical(frame)))
            self.assertEqual(response["code"], "configuration_unavailable")
            self.assertEqual((budget.requests, calls), (0, []))
        finally:
            release.set()
            thread.join(3)
        self.assertFalse(thread.is_alive())
