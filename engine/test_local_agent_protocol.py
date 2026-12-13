"""Canonical cross-language metadata shape, no configuration/provider imports."""
import json
from pathlib import Path
import subprocess
import sys
import unittest

from core import local_agent_protocol as wire

ROOT = Path(__file__).resolve().parents[1]
FIXTURE = json.loads((ROOT / "scripts/fixtures/local-agent-transport.fixture.json").read_text(encoding="utf-8"))


def frame(**changes):
    return {"wireVersion": wire.VERSION, "kind": "state", "runId": "a" * 48, "bridgeRef": "b" * 48,
            "requestId": "c" * 48, "sequence": 1, "generation": 0, **changes}


class ProtocolTests(unittest.TestCase):
    def test_shared_valid_and_invalid_vectors(self):
        for row in FIXTURE["valid"]:
            with self.subTest(row=row):
                value = frame(**row)
                self.assertEqual(wire.decode(wire.encode(value)), value)
        for row in FIXTURE["invalid"]:
            with self.subTest(row=row), self.assertRaises(wire.LocalAgentProtocolError):
                wire.encode(frame(**row))

    def test_noncanonical_duplicates_and_json_quirks(self):
        raw = wire.encode(frame()).decode()
        for changed in (raw + " ", " " + raw, raw.replace('"sequence":1', '"sequence":1.0'),
                        raw.replace('"sequence":1', '"sequence":NaN'),
                        raw.replace('"sequence":1', '"sequence":1,"sequence":1'),
                        raw.replace('"generation":0', '"generation":-0'), b"\xff", b"x" * 16385):
            with self.subTest(changed=repr(changed)[:80]), self.assertRaises(wire.LocalAgentProtocolError):
                wire.decode(changed)

    def test_ids_types_depth_and_limits(self):
        for change in ({"runId": "A" * 48}, {"runId": "a" * 49}, {"sequence": False}, {"sequence": 0},
                       {"generation": -1}, {"generation": 1.5}, {"kind": []}, {"kind": "unknown"}):
            with self.subTest(change=change), self.assertRaises(wire.LocalAgentProtocolError):
                wire.encode(frame(**change))
        for value in (float("nan"), float("inf"), 2 ** 53, "\ud800", {1: "bad"}):
            with self.subTest(value=repr(value)), self.assertRaises(wire.LocalAgentProtocolError):
                wire.canonical(value)
        deep = []
        for _ in range(14):
            deep = [deep]
        for value in (deep, [0] * 513):
            with self.assertRaises(wire.LocalAgentProtocolError):
                wire.canonical(value)

    def test_permit_accepts_only_fixed_or_canonical_metadata(self):
        payload = {"permitRef": "d" * 48, "content": wire.FIXED_TASK, "remainingMs": 100, "expiresAtMs": 10000}
        for text in (wire.FIXED_TASK, wire.canonical({"status": "read_verified", "byteCount": 439, "truncated": False})):
            self.assertEqual(wire.decode(wire.encode(frame(kind="reply", operation="model_permit", code="reserved",
                                                         payload={**payload, "content": text})))["payload"]["content"], text)
        for text in ("SENTINEL_CONTENT", '{"status":"read_verified","byteCount":439,"truncated":false}',
                     wire.canonical({"status": "read_verified", "byteCount": 8193, "truncated": False})):
            with self.assertRaises(wire.LocalAgentProtocolError):
                wire.encode(frame(kind="reply", operation="model_permit", code="reserved", payload={**payload, "content": text}))

    def test_budget_import_does_not_load_provider_or_config(self):
        command = ("import sys; from core.local_agent_adapter import LocalAgentAdapterForTest; "
                   "assert not any(k in sys.modules for k in ['core.llm','core.desktop_tool_model','config']); "
                   "print('pure_import_ok')")
        completed = subprocess.run([sys.executable, "-c", command], cwd=ROOT / "engine", capture_output=True, text=True, timeout=10)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.strip(), "pure_import_ok")

    def test_original_exception_export_identity(self):
        from core.desktop_tool_model import DesktopToolProtocolError
        from core.desktop_tool_errors import DesktopToolProtocolError as PureError
        from core.computer_run_budget import ComputerBudgetExceeded
        self.assertIs(DesktopToolProtocolError, PureError)
        self.assertTrue(issubclass(ComputerBudgetExceeded, DesktopToolProtocolError))
