"""Owned process per case; never clear the original budget/boot tombstones."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

from core import local_agent_runtime_contract as wire
from core.local_agent_domain_registry import create_registry_domain_host

ROOT = Path(__file__).resolve().parent.parent


class DefaultsTests(unittest.IsolatedAsyncioTestCase):
    async def test_default_off_and_strict_flag(self):
        self.assertIsNone(await create_registry_domain_host(registry=object()))
        for flag in (1, None, "true"):
            with self.assertRaisesRegex(wire.PortError, "enablement_invalid"):
                await create_registry_domain_host(enabled=flag)


class RegistryDomainCases(unittest.TestCase):
    def probe(self, case):
        result = subprocess.run([sys.executable, str(ROOT/"scripts/local-agent-domain-parent-fixture.py"),
            "--owned-parent-case", case], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=12,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform=="win32" else 0)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stderr, "")
        r = json.loads(result.stdout)
        self.assertFalse(r["providerImported"])
        self.assertTrue(r["budgetIdentityPreserved"])
        self.assertNotRegex(result.stdout, r'"(?:key|mac|nonce|proof|cap)":|OWNED_')
        return r


def case_test(case):
    def run(self):
        r = self.probe(case)
        self.assertEqual(r["calls"], 1 if case=="inflight" else 0)
        if case!="inflight":
            for key in ("modelRequestsReserved", "usageReceiptsReceived", "reportedTotalTokensLowerBound"):
                self.assertEqual(r["budget"][key], r["before"][key])
        if case in {"normal", "preused", "duplicate", "downgrade", "next_parent", "inflight"}:
            self.assertTrue(r["closed"]); self.assertTrue(r["secondClose"])
            self.assertTrue(r["journal"]["usageUnknown"])
            self.assertEqual(r["journal"]["reservedTokens"], 60)
        if case in {"day", "unknown", "exhausted", "budget_mutation", "receiver_cancel", "expired",
                "config_change", "source_delay", "lock_loss", "not_admitted", "missing_d1", "forged_registry", "bad_ref", "wrong_proof",
                "service_binding", "acceptance_binding", "daily_service_budget"}:
            self.assertTrue(r["failures"])
            self.assertEqual(r["journal"]["attempts"], 0)
        if case in {"duplicate", "downgrade", "late_reply"}:
            self.assertTrue(r["failures"])
        if case in {"cleanup_write_fail", "epoch_change", "release_fail"}:
            self.assertFalse(r["closed"]); self.assertFalse(r["secondClose"])
            self.assertTrue(r["lease"]["cleanupFailed"] or r["lease"]["cleanupPending"])
        if case=="release_fail":
            self.assertTrue(r["lockHeld"]); self.assertEqual(r["releaseCalls"], 1)
        if case=="next_parent":
            self.assertTrue(r["newParentLockHeld"]); self.assertTrue(r["oldRefDifferent"])
            self.assertEqual(r["newParentRequests"], 0)
            self.assertFalse(r["lease"]["cleanupPending"])
        if case=="inflight":
            self.assertFalse(r["firstClose"]); self.assertTrue(r["lockDuringPending"])
            self.assertEqual(r["outstandingDuringPending"], 1)
            self.assertEqual(r["budget"]["modelCallsOutstanding"], 0)
        if case=="preused":
            self.assertEqual(r["budget"]["modelRequestsReserved"], 1)
            self.assertEqual(r["budget"]["usageReceiptsReceived"], 1)
    return run


for _case in ("normal", "preused", "not_admitted", "missing_d1", "forged_registry", "bad_ref", "wrong_proof",
        "duplicate", "downgrade", "day", "unknown", "exhausted", "budget_mutation", "receiver_cancel", "expired",
        "source_delay", "config_change", "lock_loss", "epoch_change", "late_reply", "cleanup_write_fail", "release_fail",
        "next_parent", "inflight", "service_binding", "acceptance_binding", "daily_service_budget"):
    setattr(RegistryDomainCases, "test_"+_case, case_test(_case))
