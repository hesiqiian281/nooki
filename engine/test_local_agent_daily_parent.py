"""Actual receiver/registry in owned subprocesses, no global tombstone resets."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parent.parent


class DailyParentTests(unittest.TestCase):
    def probe(self, scenario):
        child = subprocess.run([sys.executable, str(ROOT / "scripts/local-agent-daily-parent-fixture.py"),
            "--owned-daily-parent-case", scenario], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=10,
            env={"SystemRoot": os.environ.get("SystemRoot", "C:\\Windows"), "PYTHONIOENCODING": "utf-8"})
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(child.stderr, "")
        result = json.loads(child.stdout)
        self.assertFalse(result["providerImported"])
        return result

    def test_registry_uses_original_daily_budget_for_two_calls(self):
        result = self.probe("registry_normal")
        self.assertEqual(result["calls"], 2)
        self.assertEqual(result["budget"]["modelRequestsReserved"], 2)
        self.assertEqual(result["budget"]["reportedTotalTokenLimit"], 90)
        self.assertEqual(result["budget"]["usageReceiptsReceived"], 2)
        self.assertFalse(result["lockHeld"])
        self.assertFalse(result["receiver"]["receiver"]["busy"])
        self.assertTrue(all(row["code"] == "model_settled" for row in result["stages"]))


def scenario_test(scenario):
    def check(self):
        r = self.probe(scenario)
        positive = scenario in {"acceptance_normal", "precheck_readonly", "preused_registry", "next_parent"}
        self.assertEqual(r["calls"], 2 if positive else 1 if scenario in {"cancel_inflight", "result_exhausted"} else 0)
        self.assertEqual(r["budget"]["modelRequestsReserved"], 3 if scenario == "preused_registry" else r["calls"])
        self.assertEqual(r["budget"]["usageReceiptsReceived"], 3 if scenario == "preused_registry" else r["calls"])
        self.assertEqual(r["budget"]["modelCallsOutstanding"], 0)
        self.assertEqual(r["budget"]["reportedTotalTokenLimit"], 1000 if scenario == "post_registration_budget" else 90)
        self.assertEqual(r["lockHeld"], scenario == "release_failure")
        receiver = r["receiver"] if scenario.startswith("acceptance_") or scenario == "precheck_readonly" else r["receiver"]["receiver"]
        self.assertEqual(receiver["busy"], scenario == "release_failure")
        self.assertEqual(receiver["cleanupFailed"], scenario == "release_failure")
        self.assertNotIn("owned release failure", json.dumps(r))
        if positive:
            self.assertTrue(all(row["code"] == "model_settled" for row in r["stages"]))
        elif scenario not in {"cancel_inflight", "result_exhausted", "admission_source_delay"}:
            self.assertTrue(r["failures"])
        if scenario.startswith("registration_"):
            self.assertEqual(r["registeredAfterFailure"], 0)
            self.assertEqual(r["failures"][-1], "parent_registration_denied")
        if scenario == "wire_injection":
            self.assertTrue(r["snapshotContentFree"])
            self.assertEqual(r["failures"], ["private_operation_denied"] * 5)
        if scenario == "cancel_inflight":
            self.assertTrue(r["cancelReply"]["cleanupPending"])
            self.assertTrue(r["lockBeforeSettlement"])
            self.assertEqual(r["outstandingBeforeSettlement"], 1)
            self.assertEqual(r["stages"][0]["code"], "cancelled")
            self.assertEqual(r["unwrittenLateUsage"], 3)
        if scenario == "result_exhausted":
            self.assertEqual(r["resultReply"]["code"], "budget_exhausted")
        if scenario == "precheck_readonly":
            self.assertEqual(r["beforeAdmissionRequests"], 0)
        if scenario == "next_parent":
            self.assertTrue(r["newParentLockStillHeld"])
        if scenario == "admission_source_delay":
            self.assertEqual(r["expiredReply"]["code"], "expired")
    return check


for _scenario in ("acceptance_normal", "acceptance_copy", "acceptance_missing", "acceptance_wrong_binding", "acceptance_wrong_budget",
                  "precheck_readonly", "preused_registry", "registration_bad_ticket", "registration_wrong_guard", "registration_missing_guard",
                  "registration_source_failed", "registration_deadline_spent", "post_registration_expired", "post_registration_day",
                  "post_registration_unknown", "post_registration_exhausted", "post_registration_budget", "wire_injection", "before_admit_revoked",
                  "closed_registry", "construction_failure", "release_failure", "cancel_inflight", "result_exhausted", "next_parent", "admission_source_delay"):
    setattr(DailyParentTests, "test_" + _scenario, scenario_test(_scenario))
