"""Synthetic-only bounded content protocol, lifetime and private loop tests."""
import copy
import hashlib
import json
import time
import unittest
from unittest.mock import patch

from core.computer_web_protocol import validate_public_content, validate_web_packet, validate_browser_action, browser_tools
from core.computer_web_service import ComputerWebContext
from core.desktop_tool_model import DesktopToolProtocolError

URL = "https://docs.github.com/"


def content_packet(*, generation=1, now=None, deadline=None, text="合成可见段落鲸🐳", title="公开指南"):
    now = int(time.time() * 1000) if now is None else now
    expiry = min(deadline or now + 30000, now + 12000)
    normalized = {"title": title, "blocks": [{"kind": "p", "text": text}], "coverage": "visible-main-blocks", "truncated": False}
    encoded = json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    body = {**normalized, "url": URL, "generation": generation, "capturedAtMs": now, "expiresAtMs": expiry,
        "sha256": hashlib.sha256(encoded).hexdigest(), "source": "host-local-document", "untrustedContent": True,
        "goalVerified": False, "modelUpload": False}
    return {"ok": True, "tool": "web_read_public_content", "generation": generation, "url": URL,
        "snapshotRef": None, "expiresAtMs": expiry, "elements": [], "publicContent": body,
        "hostReceipt": {"version": 1, "source": "electron-main", "ref": "c" * 48, "tool": "web_read_public_content",
            "kind": "public_content_read", "generation": generation, "capturedAtMs": now, "expiresAtMs": expiry}}


class PublicContentTests(unittest.TestCase):
    def validate(self, value):
        return validate_web_packet(value, origin=URL.rstrip("/"), deadline=40000, now_ms=1001, allow_public_content=True)

    def context(self):
        value = content_packet(now=1000)
        value.pop("publicContent"); value["tool"] = "web_navigate"; value["hostReceipt"]["tool"] = "web_navigate"
        value["hostReceipt"]["kind"] = "document_loaded"
        return ComputerWebContext(value, session_id="a" * 48, origin=URL.rstrip("/"), deadline=40000,
            revision="a" * 64, public_content=True)

    def test_explicit_flag_exact_empty_tool_shape_and_default_catalog(self):
        names = lambda flag: {r["function"]["name"] for r in browser_tools(allow_public_content=flag)}
        self.assertNotIn("web_read_public_content", names(False)); self.assertIn("web_read_public_content", names(True))
        for flag in [False, 1, "true", None]:
            with self.subTest(flag=flag), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action("web_read_public_content", {}, approved_urls=[URL], allow_public_content=flag)
        for fields in [{"selector": "p"}, {"script": "x"}, {"url": URL}, {"risk": "safe"}]:
            with self.subTest(fields=fields), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action("web_read_public_content", fields, approved_urls=[URL], allow_public_content=True)
        self.assertEqual(validate_browser_action("web_read_public_content", {}, approved_urls=[URL], allow_public_content=True), {})

    def test_no_grant_packet_cannot_smuggle_content_or_success(self):
        value = content_packet(now=1000)
        with self.assertRaises(DesktopToolProtocolError):
            validate_web_packet(value, origin=URL.rstrip("/"), deadline=40000, now_ms=1001)
        copy_value = self.validate(value); copy_value["publicContent"]["blocks"].clear()
        self.assertEqual(len(value["publicContent"]["blocks"]), 1)
        wrong = copy.deepcopy(value); wrong["tool"] = "web_observe"
        with self.assertRaises(DesktopToolProtocolError): self.validate(wrong)

    def test_hash_flags_binding_fields_and_receipt_expiry_are_independently_checked(self):
        for field, raw in [("sha256", "a" * 64), ("url", URL + "other"), ("generation", True),
                ("source", "model"), ("untrustedContent", False), ("goalVerified", True), ("modelUpload", True),
                ("coverage", "full-document"), ("truncated", True), ("rawDOM", "html"),
                ("capturedAtMs", 1002), ("expiresAtMs", 1001), ("expiresAtMs", 16001)]:
            value = content_packet(now=1000); value["publicContent"][field] = raw
            with self.subTest(field=field, raw=raw), self.assertRaises(DesktopToolProtocolError): self.validate(value)
        for field, raw in [("kind", "goal_verified"), ("capturedAtMs", 999), ("expiresAtMs", 12000)]:
            value = content_packet(now=1000); value["hostReceipt"][field] = raw
            with self.subTest(field=field), self.assertRaises(DesktopToolProtocolError): self.validate(value)

    def test_sensitive_bidi_control_and_utf16_per_block_limits(self):
        for text in ["email@example.org", "银行卡", "password", "api-key", "1234567", "x\u202ey", "x\x00y", "🐳" * 251, "\ud800"]:
            with self.subTest(text=repr(text)), self.assertRaises((DesktopToolProtocolError, UnicodeError)):
                self.validate(content_packet(now=1000, text=text))
        good = content_packet(now=1000, text="🐳" * 250)
        chars, size = validate_public_content(good["publicContent"], url=URL, generation=1, deadline=40000, now_ms=1001)
        self.assertEqual(chars, 504); self.assertGreater(size, 1000)

    def test_no_silent_truncation_or_total_overflow(self):
        for blocks in [[{"kind": "p", "text": "a"}] * 25, [{"kind": "p", "text": "a" * 500}] * 8,
                [{"kind": "input", "text": "value"}], [{"kind": "p", "text": "a", "value": "secret"}]]:
            value = content_packet(now=1000); value["publicContent"]["blocks"] = blocks
            with self.subTest(blocks=len(blocks)), self.assertRaises(DesktopToolProtocolError): self.validate(value)

    @patch("core.computer_web_service.time.time", return_value=1.001)
    def test_original_context_denies_duplicate_document_and_more_than_two_reads(self, _clock):
        ctx = self.context()
        for generation in [1, 2]:
            ctx.packet["generation"] = generation
            self.assertTrue(ctx.can_read())
            value = content_packet(now=1000, generation=generation)
            ctx.accept("web_read_public_content", value, generation)
            self.assertFalse(ctx.can_read())
            with self.assertRaises(DesktopToolProtocolError): ctx.accept("web_read_public_content", value, generation)
        ctx.packet["generation"] = 3
        self.assertFalse(ctx.can_read())
        with self.assertRaises(DesktopToolProtocolError): ctx.accept("web_read_public_content", content_packet(now=1000, generation=3), 3)

    @patch("core.computer_web_service.time.time", return_value=1.001)
    def test_total_byte_and_char_budget_cannot_be_reset_by_navigation(self, _clock):
        for field, value in [("public_chars", 8000), ("public_bytes", 24000)]:
            ctx = self.context(); setattr(ctx, field, value)
            with self.subTest(field=field), self.assertRaises(DesktopToolProtocolError):
                ctx.accept("web_read_public_content", content_packet(now=1000), 1)
            self.assertNotIn("publicContent", ctx.packet)

    @patch("core.computer_web_service.time.time", return_value=1.001)
    def test_source_selection_only_indices_current_approved_packet_no_model_prose(self, _clock):
        ctx = self.context(); ctx.accept("web_read_public_content", content_packet(now=1000), 1)
        selection = {"sourceRef": "c" * 48, "blockIndices": [0]}
        self.assertEqual(ctx.answer_selection(json.dumps({"answerSelection": selection})), selection)
        self.assertIsNone(ctx.answer_selection("Model claims everything succeeded"))
        for changed in [{**selection, "sourceRef": "a" * 48}, {**selection, "text": "invented"},
                {**selection, "url": URL}, {**selection, "blockIndices": []}, {**selection, "blockIndices": [True]},
                {**selection, "blockIndices": [0, 0]}, {**selection, "blockIndices": [-1]}, {**selection, "blockIndices": [1]}]:
            with self.subTest(changed=changed), self.assertRaises(DesktopToolProtocolError):
                ctx.answer_selection(json.dumps({"answerSelection": changed}))
        for value in ['{', '{"answerSelection":{},"answerSelection":{}}', '{"answerSelection":{"sourceRef":"x","sourceRef":"x","blockIndices":[0]}}',
                json.dumps({"answerSelection": selection, "summary": "invented"}), '{' + ' ' * 513 + '}']:
            with self.subTest(value=value), self.assertRaises(DesktopToolProtocolError): ctx.answer_selection(value)

    @patch("core.computer_web_service.time.time", return_value=1.001)
    def test_source_selection_refuses_replaced_expired_or_cancelled_context(self, clock):
        text = json.dumps({"answerSelection": {"sourceRef": "c" * 48, "blockIndices": [0]}})
        for condition in ["no-content", "unapproved", "expired", "closed", "other-tool"]:
            clock.return_value = 1.001; ctx = self.context()
            if condition != "no-content": ctx.accept("web_read_public_content", content_packet(now=1000), 1)
            if condition == "unapproved": ctx.public_content = False
            if condition == "expired": clock.return_value = 13
            if condition == "closed": ctx.cancel_run("a" * 48)
            if condition == "other-tool": ctx.packet["tool"] = "web_observe"
            with self.subTest(condition=condition), self.assertRaises(DesktopToolProtocolError): ctx.answer_selection(text)

    @patch("core.computer_web_service.time.time", return_value=1.001)
    def test_compaction_removes_old_generation_navigation_and_expired_or_cancelled_plaintext(self, clock):
        ctx = self.context(); value = content_packet(now=1000)
        ctx.accept("web_read_public_content", value, 1)
        rows = [{"role": "tool", "content": json.dumps(value, ensure_ascii=False)}]
        ctx.compact(rows); self.assertIn("publicContent", json.loads(rows[0]["content"]))
        ctx.packet = {**ctx.packet, "generation": 2}
        ctx.compact(rows); self.assertNotIn("publicContent", json.loads(rows[0]["content"]))
        ctx.packet = copy.deepcopy(value); rows[0]["content"] = json.dumps(value)
        clock.return_value = 13
        ctx.compact(rows); self.assertNotIn("publicContent", ctx.packet)
        self.assertNotIn("publicContent", json.loads(rows[0]["content"]))
        ctx.packet = copy.deepcopy(value); clock.return_value = 1.001
        self.assertEqual(ctx.cancel_run("a" * 48), 1); self.assertNotIn("publicContent", ctx.packet); self.assertFalse(ctx.can_read())


if __name__ == "__main__": unittest.main()
