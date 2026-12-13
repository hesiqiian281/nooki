"""Replay the explicit owned six-process fixture in the offline gate."""
import json
from pathlib import Path
import subprocess
import sys
import unittest


class JournalProcessTests(unittest.TestCase):
    def test_owned_process_competition_crash_and_fencing(self):
        root = Path(__file__).resolve().parent.parent
        run = subprocess.run([sys.executable, str(root / "scripts/local-agent-domain-journal-probe.py"),
            "--owned-journal-probe"], cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=25)
        self.assertEqual(run.returncode, 0, run.stderr[:1000])
        result = json.loads(run.stdout)
        self.assertTrue(result["passed"])
        self.assertEqual(result["watchdogKills"], 0)
        self.assertFalse(result["globalHardLimitGuaranteed"])
        race = result["cases"]["race"]
        self.assertEqual(sum(e["fakeSenderEntries"] for e in race["results"]), 1)
        self.assertEqual(race["reservedTokens"], 60)
        self.assertTrue(race["bothAlive"])
        self.assertEqual(result["cases"]["intent"]["nextCode"], "journal_usage_unknown")
        self.assertEqual(result["cases"]["fencing"]["result"]["fakeSenderEntries"], 0)
