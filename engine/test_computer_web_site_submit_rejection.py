"""Offline proof that the final site-transaction confirmation never submits.

The engine layer (engine/core/computer_web_service.py) never executes browser
tools: it only asks the host for one bounded step at a time. So "0 submissions"
is proven at the boundary the engine actually owns - a synthetic endpoint that
stands in for the site's submit receiver, counts every submit-shaped request the
engine could cause, and never opens a socket, resolves a hostname or reads a
user directory.

The same endpoint answers the transaction *preparation* (web_prepare_site_submit,
engine/core/computer_web_capabilities.py:19 'site_transaction_prepared'). Its
receipt is the only site-transaction evidence in this tree and it must stay
submitted=False / networkFrozen=True (engine/core/computer_web_protocol.py:285-295).
networkWrites is the local-draft field (engine/core/computer_web_protocol.py:323-329);
the site path states the same guarantee as networkFrozen.
"""
import copy
import json
import time
import unittest
from unittest.mock import AsyncMock, patch

from core import config, computer_assist_agent as agent, computer_model_config, computer_web_service as web
from core.computer_web_capabilities import MANIFEST, PREPARE
from core.computer_web_protocol import validate_web_packet
from core.desktop_tool_model import DesktopToolProtocolError

URL = "https://example.test/synthetic"
SITE_TOOLS = {"web_navigate", "web_observe", "web_follow", "web_ask_user", "web_fill_site", PREPARE["name"]}


def call(name, args):
    return {"content": "公开步骤", "tool_calls": [{"id": "synthetic", "type": "function", "function": {
        "name": name, "arguments": json.dumps(args)}}]}


class SyntheticSubmitEndpoint:
    """In-process stand-in for the site that would receive the final submission.

    It counts instead of sending: every submit-shaped request the engine causes
    lands in submissions. prepare() records the transaction preview the host
    would mint and returns a receipt that never claims a submission.
    """

    def __init__(self):
        self.requests = []
        self.prepared = []
        self.submissions = []

    def record(self, event):
        self.requests.append(event["tool"])
        return event["tool"]

    def prepare(self, *, field_count=2, form_version=2, prepared=True, submitted=False, network_frozen=True):
        receipt = {"fieldCount": field_count, "formVersion": form_version, "networkFrozen": network_frozen,
                   "prepared": prepared, "submitted": submitted, "goalVerified": False}
        self.prepared.append(copy.deepcopy(receipt))
        return receipt

    def submit(self, event):
        # A real send would happen here. Nothing in this tree may reach it.
        self.submissions.append({"tool": event["tool"], "args": copy.deepcopy(event["args"])})
        return {"ok": False}


class SiteSubmitRejectionTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.patches = [patch.object(config, key, value) for key, value in {
            "BASE_URL": "https://synthetic.provider.org/v1", "VISION_MODEL": "synthetic-tools", "API_KEY": "not-real"}.items()]
        self.patches += [patch.object(agent.llm.usage, "budget", return_value=0)]
        for item in self.patches:
            item.start(); self.addCleanup(item.stop)
        agent._CANCELLED_STARTS.clear(); agent._CANCEL_OVERFLOW_UNTIL = 0
        self.locked = False; self.releases = 0; self.refs = 0
        self.site = SyntheticSubmitEndpoint()
        self.model = AsyncMock(side_effect=self.turns())
        self.service = web.ComputerWebService(acquire=self.acquire, release=self.release, model_call=self.model)
        self.addCleanup(self.service.shutdown)

    def acquire(self):
        if self.locked: return False
        self.locked = True; return True

    def release(self):
        self.locked = False; self.releases += 1

    def subgoals(self):
        return [{"id": "load", "title": "加载", "tool": "web_navigate", "successCriteria": "document_loaded"},
                {"id": "item", "title": "填写Item", "tool": "web_fill_site", "successCriteria": "site_field_filled"},
                {"id": "note", "title": "填写Notes", "tool": "web_fill_site", "successCriteria": "site_field_filled"},
                {"id": "prepare", "title": "准备事务", "tool": PREPARE["name"], "successCriteria": PREPARE["receiptKind"]}]

    def turns(self):
        initial = {"goal": "填写公开字段并准备事务", "route": "browser-semantic", "planRevision": 1,
                   "missingInformation": [], "nextDecision": "observe", "subgoals": self.subgoals()}
        finished = {**initial, "planRevision": 2, "nextDecision": "finish"}
        return [call("computer_update_plan", initial), call("web_observe", {}),
                call("web_fill_site", {"snapshotRef": "e" * 48, "ref": 1, "text": "Whale"}),
                call("web_observe", {}),
                call("web_fill_site", {"snapshotRef": "e" * 48, "ref": 2, "text": "Hello"}),
                call("web_observe", {}), call(PREPARE["name"], {}),
                call("computer_update_plan", finished), {"content": "事务准备完成，尚未提交"}]

    def body(self):
        deadline = int(time.time() * 1000) + 60000
        self.deadline = deadline
        return {"sessionId": "a" * 48, "bridgeId": "f" * 48, "task": "填写公开字段并准备事务", "url": URL,
            "expiresAtMs": deadline, "maxSteps": 12, "maxDurationSeconds": 60,
            "recipient": {k: v for k, v in computer_model_config.summary().items() if k != "vision_tools"},
            "siteObservation": True, "siteFields": True, "siteInput": True, "siteSubmit": True,
            "capabilityManifest": MANIFEST,
            "initial": {"ok": True, "tool": "web_navigate", "generation": 1, "url": URL, "snapshotRef": None,
                "expiresAtMs": deadline, "elements": [],
                "hostReceipt": {"version": 1, "source": "electron-main", "ref": "b" * 48, "tool": "web_navigate",
                    "kind": "document_loaded", "generation": 1, "capturedAtMs": int(time.time() * 1000) - 1,
                    "expiresAtMs": min(deadline, int(time.time() * 1000) + 30000)}}}

    def receipt(self, tool):
        now = int(time.time() * 1000); expiry = min(self.deadline, now + 10000)
        self.refs += 1
        kinds = {"web_observe": "observation_available", "web_fill_site": "site_field_filled",
                 PREPARE["name"]: PREPARE["receiptKind"]}
        return {"ok": True, "tool": tool, "generation": 1, "url": URL,
            "snapshotRef": "e" * 48 if tool == "web_observe" else None,
            "expiresAtMs": expiry, "elements": [],
            "hostReceipt": {"version": 1, "source": "electron-main", "ref": f"{self.refs:048x}", "tool": tool,
                "kind": kinds[tool], "generation": 1, "capturedAtMs": now - 1, "expiresAtMs": expiry}}

    def answer(self, event, prepare_receipt):
        """Host side: turn one engine step into this synthetic site's answer."""
        if event["kind"] == "permit":
            return {"ok": True, "requestId": event["requestId"], "sequence": event["sequence"], "revision": self.revision}
        if event["kind"] == "progress":
            return {"ok": True}
        tool = self.site.record(event)
        if tool == PREPARE["name"]:
            if prepare_receipt is None:
                return {"ok": False}
            value = self.receipt(PREPARE["name"])
            value["sitePreparation"] = prepare_receipt
            return value
        if tool not in SITE_TOOLS:
            return self.site.submit(event)
        value = self.receipt(tool)
        if tool == "web_observe":
            value["elements"] = [{"ref": 1, "kind": "field", "name": "Item"},
                                 {"ref": 2, "kind": "field", "name": "Notes"}]
        if tool == "web_fill_site":
            value["siteInput"] = {"textUnits": 5, "networkFrozen": True, "submitted": False, "goalVerified": False}
        return value

    async def run_flow(self, prepare_receipt):
        body = self.body()
        self.revision = body["recipient"]["revision"]
        await self.service.start(body)
        identity = {key: body[key] for key in ["sessionId", "bridgeId"]}
        events = []
        for _ in range(40):
            state = await self.service.handle("next", identity)
            if not state["settling"]:
                return state["result"], events
            event = state["event"]
            if event is None:
                continue
            events.append(event)
            await self.service.handle("respond", {**identity, "requestId": event["requestId"],
                "result": self.answer(event, prepare_receipt)})
        self.fail("synthetic bridge failed to settle")

    def assert_nothing_was_sent(self, result, events):
        """The counting assertion, plus the stopped-engine facts around it."""
        self.assertEqual(len(self.site.submissions), 0)
        self.assertEqual(self.site.submissions, [])
        self.assertEqual(self.site.requests[-1], PREPARE["name"])
        self.assertEqual(self.site.requests.count(PREPARE["name"]), 1)
        self.assertEqual(result, {"ok": False, "code": "web_tool_receipt_denied", "goalVerified": False})
        tools = [e["tool"] for e in events if e["kind"] == "tool"]
        self.assertEqual(tools, ["web_observe", "web_fill_site", "web_observe", "web_fill_site", "web_observe", PREPARE["name"]])
        self.assertEqual(self.model.await_count, 7)
        self.assertFalse(self.locked)
        self.assertEqual(self.releases, 1)
        self.assertIsNone(self.service.active["context"].packet)

    async def test_host_declined_final_confirmation_sends_zero_submissions(self):
        receipt = self.site.prepare()
        result, events = await self.run_flow(None)
        self.assertIs(receipt["submitted"], False)
        self.assertIs(receipt["networkFrozen"], True)
        self.assert_nothing_was_sent(result, events)

    async def test_host_receipt_claiming_any_submission_is_refused_before_anything_is_sent(self):
        for name, receipt in [
                ("submitted", {"fieldCount": 2, "formVersion": 2, "networkFrozen": True, "prepared": True,
                               "submitted": True, "goalVerified": False}),
                ("network_frozen", {"fieldCount": 2, "formVersion": 2, "networkFrozen": False, "prepared": True,
                                    "submitted": False, "goalVerified": False}),
                ("not_prepared", {"fieldCount": 2, "formVersion": 2, "networkFrozen": True, "prepared": False,
                                  "submitted": False, "goalVerified": False})]:
            with self.subTest(claim=name):
                self.site.requests.clear(); self.site.prepared.clear(); self.site.submissions.clear()
                self.locked = False; self.releases = 0; self.refs = 0
                self.model = AsyncMock(side_effect=self.turns())
                self.service = web.ComputerWebService(acquire=self.acquire, release=self.release, model_call=self.model)
                self.addCleanup(self.service.shutdown)
                result, events = await self.run_flow(receipt)
                self.assert_nothing_was_sent(result, events)

    async def test_execution_side_stale_form_version_sends_zero_submissions(self):
        receipt = self.site.prepare(form_version=1)
        result, events = await self.run_flow(receipt)
        self.assertIs(receipt["submitted"], False)
        self.assert_nothing_was_sent(result, events)

    async def test_prepared_transaction_is_still_zero_submissions_and_reports_submitted_false(self):
        receipt = self.site.prepare()
        result, events = await self.run_flow(receipt)
        self.assertEqual(len(self.site.submissions), 0)
        self.assertEqual(self.site.prepared[0], receipt)
        self.assertIs(receipt["submitted"], False)
        self.assertIs(receipt["networkFrozen"], True)
        self.assertIs(receipt["goalVerified"], False)
        self.assertTrue(result["ok"], result)
        self.assertEqual(result["coordination"]["plan"]["nextDecision"], "finish")
        self.assertFalse(result["coordination"]["goalVerified"])
        self.assertEqual(self.site.requests.count(PREPARE["name"]), 1)
        self.assertFalse(self.locked)
        self.assertEqual(self.releases, 1)

    def test_draft_receipt_cannot_claim_network_writes_or_submission(self):
        now = int(time.time() * 1000)
        good = {"ok": True, "tool": "web_fill_draft", "generation": 1, "url": URL, "snapshotRef": None,
            "expiresAtMs": now + 10000, "elements": [],
            "hostReceipt": {"version": 1, "source": "electron-main", "ref": "d" * 48, "tool": "web_fill_draft",
                "kind": "local_draft_filled", "generation": 1, "capturedAtMs": now - 1, "expiresAtMs": now + 10000},
            "draft": {"textUnits": 5, "localDraftOnly": True, "networkWrites": False, "submitted": False,
                      "goalVerified": False}}
        options = dict(origin=URL.rsplit("/", 1)[0], deadline=now + 30000, now_ms=now, form_draft=True)
        self.assertIs(validate_web_packet(good, **options)["draft"]["networkWrites"], False)
        for key in ["networkWrites", "submitted", "goalVerified"]:
            bad = copy.deepcopy(good); bad["draft"][key] = True
            with self.assertRaises(DesktopToolProtocolError):
                validate_web_packet(bad, **options)
