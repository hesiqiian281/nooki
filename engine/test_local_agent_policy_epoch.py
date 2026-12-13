"""Synthetic private policy authority only; no app config or network access."""
import types
import unittest

from core import local_agent_backend_bootstrap as bootstrap
from core import local_agent_policy_epoch as policy
from core import local_agent_runtime_contract as wire
from core import local_agent_text_config as config


class PolicyTests(unittest.TestCase):
    def test_default_off_and_fabricated_object_are_not_authority(self):
        self.assertIsNone(policy.create())
        self.assertFalse(policy.is_authority({"policyRevision": "p1"}))
        fake = types.ModuleType("core.config")
        fake._reload_without_local_agent_guard = lambda: None
        boot = bootstrap.start(enabled=True, config_module=fake)
        with self.assertRaisesRegex(wire.PortError, "policy_binding_invalid"):
            boot.bind_policy(lambda: {})

    def test_change_then_restore_still_advances_private_policy_and_network(self):
        authority, control = policy.create(enabled=True, daily_limit=100, max_output_tokens=64)
        first = authority.snapshot()
        authority.set_limits(control, daily_limit=90, max_output_tokens=32)
        authority.set_limits(control, daily_limit=100, max_output_tokens=64)
        authority.network_changed(control)
        final = authority.snapshot()
        self.assertEqual((first["dailyLimit"], first["maxOutputTokens"]), (final["dailyLimit"], final["maxOutputTokens"]))
        self.assertNotEqual(first["policyRevision"], final["policyRevision"])
        self.assertNotEqual(first["networkRevision"], final["networkRevision"])

    def test_policy_change_revokes_text_pin_even_after_values_restore(self):
        authority, control = policy.create(enabled=True, daily_limit=100, max_output_tokens=64)
        def source():
            return {"endpoint": "https://model.invalid/v1", "model": "synthetic", "credential": "synthetic-secret",
                    "epoch": 1, **authority.snapshot()}
        text = config.create_authority(enabled=True, source=source)
        pin, _, _ = text.prepare()
        authority.set_limits(control, daily_limit=90, max_output_tokens=64)
        authority.set_limits(control, daily_limit=100, max_output_tokens=64)
        with self.assertRaisesRegex(wire.PortError, "configuration_changed"):
            text.configuration(pin)

    def test_unauthorized_controller_cannot_mutate_or_disable_policy(self):
        authority, control = policy.create(enabled=True, daily_limit=None, max_output_tokens=64)
        before = authority.snapshot()
        with self.assertRaisesRegex(wire.PortError, "policy_denied"):
            authority.set_limits(object(), daily_limit=1, max_output_tokens=32)
        with self.assertRaisesRegex(wire.PortError, "policy_denied"):
            authority.network_changed(object())
        self.assertEqual(authority.snapshot(), before)
        authority.network_changed(control)
        self.assertNotEqual(authority.snapshot(), before)

    def test_invalid_update_and_contention_fail_closed(self):
        authority, control = policy.create(enabled=True, daily_limit=None, max_output_tokens=64)
        with self.assertRaisesRegex(wire.PortError, "policy_invalid"):
            authority.set_limits(control, daily_limit=True, max_output_tokens=64)
        with self.assertRaisesRegex(wire.PortError, "policy_unavailable"):
            authority.snapshot()
        other, key = policy.create(enabled=True, daily_limit=None, max_output_tokens=64)
        other._lock.acquire()
        try:
            with self.assertRaisesRegex(wire.PortError, "policy_unavailable"):
                other.network_changed(key)
        finally:
            other._lock.release()
        with self.assertRaisesRegex(wire.PortError, "policy_unavailable"):
            other.snapshot()

    def test_epoch_overflow_blocks_future_snapshots(self):
        authority, control = policy.create(enabled=True, daily_limit=None, max_output_tokens=64)
        authority._network_epoch = 1000000
        with self.assertRaisesRegex(wire.PortError, "policy_unavailable"):
            authority.network_changed(control)
        with self.assertRaisesRegex(wire.PortError, "policy_unavailable"):
            authority.snapshot()
