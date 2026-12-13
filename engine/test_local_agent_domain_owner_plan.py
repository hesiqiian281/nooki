"""Real owned negative experiments. Passing means risk reproduced, NOT owner safety."""
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest


@unittest.skipUnless(os.name == "nt", "Windows owned mutex/process evidence")
class OwnerPlanEvidenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parent.parent
        p = subprocess.run([sys.executable, str(root/"scripts/local-agent-domain-owner-probe.py"), "--owned-owner-probe"],
            cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=40,
            creationflags=subprocess.CREATE_NO_WINDOW)
        if p.returncode or p.stderr:
            raise AssertionError("Owned owner probe failed: "+p.stderr)
        cls.raw, cls.r = p.stdout, json.loads(p.stdout)

    def test_actual_independent_node_hosts_both_admit_60(self):
        r = self.r["cases"]["two_node_hosts"]
        self.assertTrue(r["sameSyntheticDomainLabel"]); self.assertTrue(r["bothAliveAtIntents"])
        self.assertEqual(r["combinedHold"], 120); self.assertEqual(r["configuredLimit"], 100)
        self.assertTrue(all(x["originalSlots"] == 1 for x in r["intents"]))

    def test_actual_distinct_python_stores_keep_unknown_no_refund(self):
        a, b = self.r["cases"]["two_node_hosts"]["closed"]
        self.assertNotEqual(a["ownedDirectory"], b["ownedDirectory"])
        for x in (a, b):
            self.assertEqual(x["hold"], 60); self.assertTrue(x["usageUnknown"])
            self.assertTrue(x["actualOwnerClosed"]); self.assertEqual(x["watchdogKills"], 0)

    def test_same_kernel_name_is_busy_while_original_owner_holds(self):
        self.assertEqual(self.r["cases"]["normal_mutex"]["busy"], 258)

    def test_wrong_thread_cannot_release_original_mutex(self):
        r = self.r["cases"]["normal_mutex"]
        self.assertFalse(r["wrongThread"]["released"])
        self.assertNotEqual(r["wrongThread"]["error"], 0)
        self.assertEqual(r["afterWrongThread"], 258)
        self.assertEqual(r["afterRelease"], 0)

    def test_abandoned_wait_differs_from_normal_release(self):
        r = self.r["cases"]["abandon_and_restart"]
        self.assertEqual(r["process"]["exitCode"], 23)
        self.assertEqual(r["abandonedWait"], 128)
        self.assertEqual(self.r["cases"]["normal_mutex"]["process"]["exitCode"], 0)

    def test_fresh_kernel_object_does_not_erase_existing_unknown(self):
        r = self.r["cases"]["abandon_and_restart"]
        self.assertFalse(r["freshKernelObject"]["existed"])
        self.assertEqual(r["freshKernelObject"]["wait"], 0)
        self.assertEqual(r["beforeCrashHold"], 60)
        self.assertEqual(r["retainedHold"], 60)
        self.assertEqual(r["nextCode"], "journal_usage_unknown")

    def test_different_kernel_names_do_not_coordinate_same_synthetic_domain(self):
        r = self.r["cases"]["different_names"]
        self.assertEqual(r["waitCodes"], [0, 0])
        self.assertTrue(r["sameSyntheticDomainLabel"])
        self.assertFalse(r["canonicalMappingImplemented"])

    def test_owned_processes_reaped_no_provider_or_secret_export(self):
        for p in self.r["cases"]["two_node_hosts"]["processes"]:
            self.assertEqual(p["exitCode"], 0)
            self.assertTrue(p["originalHandleClosed"]); self.assertTrue(p["stdioClosed"])
        self.assertFalse(self.r["productionEnabled"]); self.assertFalse(self.r["globalHardLimitGuaranteed"])
        self.assertFalse(self.r["providerImported"]); self.assertEqual(self.r["realApiCalls"], 0)
        self.assertEqual(self.r["watchdogKills"], 0)
        self.assertNotRegex(self.raw, r'"(?:key|mac|nonce|proof|cap)":')
