"""Synthetic search packets only: no Bing/provider/browser/input calls."""
import hashlib
import json
import unittest
from unittest.mock import patch
from urllib.parse import quote_plus
from core.computer_web_protocol import validate_web_packet, browser_tools, validate_browser_action
from core.computer_web_service import ComputerWebContext
from core.desktop_tool_model import DesktopToolProtocolError

QUERY = "公开文档 鲸🐳"
URL = "https://www.bing.com/search?q=" + quote_plus(QUERY)


def packet(now=1000):
    normalized = {"query": QUERY, "title": "合成搜索", "results": [{"rank": 1, "title": "公开指南",
        "url": "https://docs.github.com/", "snippet": "合成摘要鲸🐳"}], "coverage": "visible-bing-organic-results", "truncated": False}
    encoded = json.dumps(normalized, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    body = {**normalized, "url": URL, "generation": 1, "capturedAtMs": now, "expiresAtMs": now + 12000,
        "sha256": hashlib.sha256(encoded).hexdigest(), "source": "host-local-bing-document", "untrustedContent": True,
        "goalVerified": False, "modelUpload": False, "externalNavigation": False}
    return {"ok": True, "tool": "web_read_search_results", "generation": 1, "url": URL, "snapshotRef": None,
        "expiresAtMs": now + 12000, "elements": [], "searchResults": body,
        "hostReceipt": {"version": 1, "source": "electron-main", "ref": "c" * 48, "tool": "web_read_search_results",
            "kind": "search_results_read", "generation": 1, "capturedAtMs": now, "expiresAtMs": now + 12000}}


class SearchResultsTests(unittest.TestCase):
    def validate(self, value):
        return validate_web_packet(value, origin="https://www.bing.com", deadline=40000, now_ms=1001,
            allow_search_results=True, search_url=URL)

    def context(self):
        initial = packet(); initial.pop("searchResults"); initial["tool"] = "web_navigate"
        initial["hostReceipt"].update(tool="web_navigate", kind="document_loaded", ref="a" * 48)
        return ComputerWebContext(initial, session_id="a" * 48, origin="https://www.bing.com", deadline=40000,
            revision="a" * 64, search_results=True)

    def test_independent_grant_not_in_legacy_catalog_or_actions(self):
        for public in [False, True]:
            self.assertNotIn("web_read_search_results", {v["function"]["name"] for v in browser_tools(allow_public_content=public)})
            with self.assertRaises(DesktopToolProtocolError):
                validate_browser_action("web_read_search_results", {}, approved_urls=[URL], allow_public_content=public)
        tools = {v["function"]["name"] for v in browser_tools(search_mode=True, allow_search_results=True)}
        self.assertEqual(tools, {"web_navigate", "web_ask_user", "web_read_search_results"})
        for name, args in [("web_follow", {"snapshotRef": "e" * 48, "ref": 1}), ("web_observe", {}), ("web_read_public_content", {}),
                ("web_read_search_results", {"selector": "p"}), ("web_navigate", {"url": "https://docs.github.com/"})]:
            with self.subTest(name=name), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action(name, args, approved_urls=[URL], search_mode=True, allow_search_results=True)

    def test_unicode_hash_copy_and_explicit_packet_permission(self):
        value = packet(); self.assertEqual(self.validate(value)["searchResults"]["query"], QUERY)
        clone = self.validate(value); clone["searchResults"]["results"][0]["title"] = "changed"
        self.assertNotEqual(value["searchResults"]["results"][0]["title"], "changed")
        for kwargs in [{}, {"allow_public_content": True}]:
            with self.assertRaises(DesktopToolProtocolError):
                validate_web_packet(value, origin="https://www.bing.com", deadline=40000, now_ms=1001, **kwargs)

    def test_query_binding_flags_hash_time_and_extra_fields(self):
        for field, change in [("query", "other"), ("source", "model"), ("generation", True), ("modelUpload", True),
                ("externalNavigation", True), ("goalVerified", True), ("untrustedContent", False), ("sha256", "a" * 64),
                ("capturedAtMs", 1002), ("expiresAtMs", 1001), ("expiresAtMs", 17000), ("rawDOM", "html"),
                ("title", "password"), ("coverage", "full-search"), ("truncated", True), ("results", [])]:
            value = packet(); value["searchResults"][field] = change
            with self.subTest(field=field), self.assertRaises(DesktopToolProtocolError): self.validate(value)
        value = packet(); value["hostReceipt"]["expiresAtMs"] -= 1
        with self.assertRaises(DesktopToolProtocolError): self.validate(value)

    def test_candidate_urls_are_not_navigation_and_reject_tracking_private_actions(self):
        for url in ["https://www.bing.com/ck/a", "https://127.0.0.1/", "http://docs.github.com/", "https://a.local/",
                "https://docs.github.com/login", "https://user@docs.github.com/", "https://docs.github.com/?q=x", "https://docs.github.com/a/../b"]:
            value = packet(); value["searchResults"]["results"][0]["url"] = url
            with self.subTest(url=url), self.assertRaises(DesktopToolProtocolError): self.validate(value)

    def test_context_selection_budget_and_expiration_cleanup(self):
        with patch("core.computer_web_service.time.time", return_value=1.001):
            context = self.context(); context.accept("web_read_search_results", packet(), 1)
            selection = {"sourceRef": "c" * 48, "resultIndices": [0]}
            self.assertEqual(context.search_selection(json.dumps({"searchSelection": selection})), selection)
            self.assertFalse(context.can_read())  # no duplicate read in same document
            with self.assertRaises(DesktopToolProtocolError): context.accept("web_read_search_results", packet(), 1)
            for raw in [{"searchSelection": {**selection, "resultIndices": [0, 0]}}, {"searchSelection": {**selection, "resultIndices": [True]}},
                    {"searchSelection": {**selection, "sourceRef": "d" * 48}}, {"searchSelection": {**selection, "text": "invented"}},
                    {"answerSelection": {"sourceRef": "c" * 48, "blockIndices": [0]}}]:
                with self.assertRaises(DesktopToolProtocolError): context.search_selection(json.dumps(raw))
            with self.assertRaises(DesktopToolProtocolError): context.search_selection('{"searchSelection":{},"searchSelection":{}}')
            transcript = [{"role": "tool", "content": json.dumps(packet())}]
        with patch("core.computer_web_service.time.time", return_value=13.001):
            context.compact(transcript)
            self.assertNotIn("searchResults", context.packet); self.assertNotIn("searchResults", json.loads(transcript[0]["content"]))
            with self.assertRaises(DesktopToolProtocolError): context.search_selection(json.dumps({"searchSelection": selection}))

    def test_cancel_clears_results_and_invalid_flags_never_start(self):
        with patch("core.computer_web_service.time.time", return_value=1.001):
            context = self.context(); context.accept("web_read_search_results", packet(), 1); context.cancel_run("a" * 48)
            self.assertNotIn("searchResults", context.packet); self.assertFalse(context.can_read())
            for flag in [1, "true", None]:
                with self.assertRaises(DesktopToolProtocolError):
                    ComputerWebContext(packet(), session_id="a" * 48, origin="https://www.bing.com", deadline=40000, revision="a" * 64, search_results=flag)


if __name__ == "__main__": unittest.main()
