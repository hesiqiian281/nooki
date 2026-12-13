import copy
import unittest

from core.computer_task_state import ComputerTaskState, PLAN_TOOL, WEB_TOOLS, plan_tool
from core.computer_web_protocol import browser_tools, browser_task_state, validate_browser_action, BROWSER_SYSTEM_CONTRACT
from core.desktop_tool_model import DesktopToolProtocolError
from core.desktop_tool_broker import _valid_request_fields

URL = "https://docs.github.com/"


def plan():
    return {"goal": "查看公开链接", "route": "browser-semantic", "planRevision": 1,
        "missingInformation": [], "nextDecision": "observe", "subgoals": [
            {"id": "read", "title": "获取文档", "tool": "web_navigate", "successCriteria": "document_loaded"},
            {"id": "see", "title": "观察链接", "tool": "web_observe", "successCriteria": "observation_available"}]}


def receipt(tool="web_navigate", kind="document_loaded", ref="a", **extra):
    return {"version": 1, "source": "electron-main", "ref": ref * 48, "tool": tool,
        "kind": kind, "generation": 1, "capturedAtMs": 1000, "expiresAtMs": 5000, **extra}


class BrowserProtocolTests(unittest.TestCase):
    def test_site_input_catalog_requires_distinct_mode_and_fresh_field_reference(self):
        names = lambda **kwargs: {row['function']['name'] for row in browser_tools(**kwargs)}
        self.assertNotIn('web_fill_site', names(site_observation=True))
        self.assertNotIn('web_fill_site', names(site_observation=True, site_input=True))
        self.assertEqual(names(site_observation=True, site_input=True, allow_fill=True), {'web_observe', 'web_fill_site', PLAN_TOOL})
        arguments = {'snapshotRef': 'a' * 48, 'ref': 1, 'text': 'Whale🐳'}
        args = {'approved_urls': [URL], 'snapshot_ref': 'a' * 48, 'site_observation': True, 'site_input': True}
        self.assertEqual(validate_browser_action('web_fill_site', arguments, **args), arguments)
        for changes in [{'ref': True}, {'text': '🐳' * 141}, {'text': '\ud800'}, {'submit': True}]:
            with self.assertRaises(DesktopToolProtocolError): validate_browser_action('web_fill_site', {**arguments, **changes}, **args)
        with self.assertRaises(DesktopToolProtocolError): validate_browser_action('web_fill_site', arguments, approved_urls=[URL])
        with self.assertRaises(ValueError): browser_tools(site_input=True)

    def test_site_field_packet_requires_explicit_metadata_grant_and_never_accepts_values(self):
        from core.computer_web_protocol import validate_web_packet
        packet = {"ok": True, "tool": "web_observe", "generation": 1, "url": URL,
            "snapshotRef": "b" * 48, "expiresAtMs": 5000,
            "elements": [{"ref": 1, "kind": "field", "name": "Contact / Name"}],
            "hostReceipt": receipt("web_observe", "observation_available")}
        args = {"origin": "https://docs.github.com", "deadline": 10000, "now_ms": 1001}
        with self.assertRaises(DesktopToolProtocolError): validate_web_packet(packet, **args)
        self.assertEqual(validate_web_packet(packet, site_fields=True, **args), packet)
        for changes in [{"value": "OLD_SECRET"}, {"identity": "private"}, {"actionAvailable": True}, {"kind": []}]:
            broken = copy.deepcopy(packet); broken["elements"][0].update(changes)
            with self.assertRaises(DesktopToolProtocolError): validate_web_packet(broken, site_fields=True, **args)
        for flag in [1, None, "true"]:
            with self.assertRaises(DesktopToolProtocolError): validate_web_packet(packet, site_fields=flag, **args)
        with self.assertRaises(DesktopToolProtocolError): validate_web_packet(packet, site_fields=True, form_draft=True, **args)

    def test_site_observation_catalog_only_plan_and_observe(self):
        names = {row['function']['name'] for row in browser_tools(site_observation=True)}
        self.assertEqual(names, {PLAN_TOOL, 'web_observe'})
        self.assertEqual(validate_browser_action('web_observe', {}, approved_urls=[URL], site_observation=True), {})
        for name, args in [('web_navigate', {'url': URL}), ('web_follow', {'snapshotRef': 'a' * 48, 'ref': 1}),
                ('web_read_public_content', {}), ('web_fill_draft', {}), ('web_ask_user', {})]:
            with self.subTest(name=name), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action(name, args, approved_urls=[URL], site_observation=True)
        for mode in [{'allow_follow': True}, {'form_draft': True}, {'allow_public_content': True}, {'search_mode': True}]:
            with self.assertRaises(ValueError): browser_tools(site_observation=True, **mode)

    def test_local_draft_catalog_requires_dedicated_mode_and_fresh_reference(self):
        names = lambda **kwargs: {row["function"]["name"] for row in browser_tools(**kwargs)}
        self.assertNotIn("web_fill_draft", names())
        self.assertNotIn("web_fill_draft", names(form_draft=True))
        self.assertEqual(names(form_draft=True, allow_fill=True), {PLAN_TOOL, "web_observe_draft", "web_fill_draft", "web_ask_user"})
        args = {"snapshotRef": "a" * 48, "ref": 1, "text": "草稿🐳\n第二行"}
        self.assertEqual(validate_browser_action("web_fill_draft", args, approved_urls=[URL], snapshot_ref="a" * 48, form_draft=True), args)
        for changes in [{"text": "🐳" * 141}, {"text": "x\r\ny"}, {"text": "\ud800"}, {"ref": True}, {"submit": True}]:
            with self.assertRaises(DesktopToolProtocolError):
                validate_browser_action("web_fill_draft", {**args, **changes}, approved_urls=[URL], snapshot_ref="a" * 48, form_draft=True)
        with self.assertRaises(DesktopToolProtocolError):
            validate_browser_action("web_fill_draft", args, approved_urls=[URL], snapshot_ref="a" * 48)

    def test_dynamic_catalog_never_exposes_windows_or_field_input(self):
        names = lambda value: {row["function"]["name"] for row in value}
        self.assertEqual(names(browser_tools()), {"web_navigate", "web_observe", "web_ask_user", PLAN_TOOL})
        legacy = set(WEB_TOOLS) - {"web_read_search_results", "web_observe_draft", "web_fill_draft", "web_fill_site", "web_prepare_site_submit"}
        self.assertNotIn('web_fill_site', names(browser_tools(allow_follow=True)))
        self.assertEqual(names(browser_tools(allow_follow=True)), (legacy - {"web_read_public_content"}) | {PLAN_TOOL})
        self.assertEqual(names(browser_tools(allow_follow=True, allow_public_content=True)), legacy | {PLAN_TOOL})
        self.assertNotIn("web_read_search_results", names(browser_tools(allow_follow=True, allow_public_content=True)))
        with self.assertRaises(ValueError): browser_tools(allow_follow=1)
        with self.assertRaises(ValueError): browser_tools(allow_public_content=1)
        tools = browser_tools(); tools[0]["function"]["parameters"].clear()
        self.assertTrue(browser_tools()[0]["function"]["parameters"])
        for row in browser_tools(allow_follow=True):
            self.assertFalse(row["function"]["parameters"]["additionalProperties"])

    def test_bounded_plan_schema_is_browser_specific(self):
        schema = browser_tools()[-1]["function"]["parameters"]["properties"]
        self.assertEqual(schema["route"]["enum"], ["browser-semantic"])
        self.assertNotIn("input_delivered", schema["subgoals"]["items"]["properties"]["successCriteria"]["enum"])
        self.assertEqual(schema["planRevision"]["maximum"], 3)
        with self.assertRaises(ValueError): plan_tool({"computer_click"}, route="browser-semantic")

    def test_navigation_exact_host_catalog_not_any_origin_or_model_url(self):
        value = {"url": URL}; accepted = validate_browser_action("web_navigate", value, approved_urls=[URL])
        accepted.clear(); self.assertEqual(value, {"url": URL})
        for bad in ["https://docs.github.com/other", "http://docs.github.com/", "https://else.org/", "file:///x"]:
            with self.subTest(url=bad), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action("web_navigate", {"url": bad}, approved_urls=[URL])

    def test_no_selectors_script_coordinates_fields_or_follow_stale_ref(self):
        bad = [("web_observe", {"selector": "*"}), ("web_navigate", {"url": URL, "risk": "safe"}),
            ("evaluate", {"script": "1"}), ("computer_click", {"x": 5, "y": 5}),
            ("web_follow", {"snapshotRef": "b" * 48, "ref": 1}),
            ("web_follow", {"snapshotRef": "a" * 48, "ref": True}),
            ("web_follow", {"snapshotRef": "a" * 48, "ref": 61})]
        for name, arguments in bad:
            with self.subTest(name=name, arguments=arguments), self.assertRaises(DesktopToolProtocolError):
                validate_browser_action(name, arguments, approved_urls=[URL], snapshot_ref="a" * 48)
        self.assertEqual(validate_browser_action("web_follow", {"snapshotRef": "a" * 48, "ref": 60},
            approved_urls=[URL], snapshot_ref="a" * 48)["ref"], 60)

    def test_generic_broker_still_refuses_browser_tools(self):
        for name, arguments in [("web_navigate", {"url": URL}), ("web_observe", {}),
                ("web_follow", {"snapshotRef": "a" * 48, "ref": 1}), ("web_read_public_content", {}), ("web_read_search_results", {})]:
            self.assertFalse(_valid_request_fields("a" * 48, "step-1", name, arguments))

    def test_browser_state_reuses_immutable_r2_plan_without_input_tools(self):
        state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
        bad = copy.deepcopy(plan()); bad["planRevision"] = 2; bad["subgoals"][0]["title"] = "改变目标"
        with self.assertRaises(DesktopToolProtocolError): state.update(bad)
        with self.assertRaises(ValueError): ComputerTaskState("x", {"computer_click"}, route="browser-semantic")
        for key, value in [("route", "native-app"), ("goal", "另外目标")]:
            changed = copy.deepcopy(plan()); changed[key] = value
            with self.assertRaises(DesktopToolProtocolError): browser_task_state("查看公开链接").update(changed)

    def test_document_receipt_is_partial_never_verified_goal(self):
        state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
        state.record("web_navigate", {"hostReceipt": receipt()}, 1)
        result = state.finish("网页任务已全部成功")
        self.assertEqual(result["outcome"], "partial"); self.assertFalse(result["goalVerified"])
        self.assertEqual(result["subgoals"][0]["status"], "document_loaded")
        result["facts"].clear(); self.assertEqual(len(state.facts), 1)

    def test_no_receipt_or_model_goal_input_claim_is_rejected(self):
        for value in [{"ok": True}, {"hostReceipt": receipt(kind="goal_verified")},
                {"hostReceipt": receipt(kind="input_delivered")}, {"hostReceipt": receipt(source="model")}]:
            state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
            with self.subTest(value=value), self.assertRaises(DesktopToolProtocolError): state.record("web_navigate", value, 1)

    def test_stale_foreign_generation_expired_or_replayed_receipts_stop(self):
        for fields in [{"generation": 0}, {"expiresAtMs": 2000}, {"tool": "web_follow"}, {"version": True}]:
            state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
            with self.subTest(fields=fields), self.assertRaises(DesktopToolProtocolError):
                state.record("web_navigate", {"hostReceipt": receipt(**fields)}, 1)
        state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
        state.record("web_navigate", {"hostReceipt": receipt()}, 1)
        with self.assertRaises(DesktopToolProtocolError): state.record("web_navigate", {"hostReceipt": receipt()}, 1)

    def test_identical_semantic_observation_stops_after_three(self):
        state = browser_task_state("查看公开链接", now_ms=lambda: 2000); state.update(plan())
        for char, expected in [("a", True), ("b", True), ("c", False)]:
            self.assertEqual(state.record("web_observe", {"elements": [{"ref": 1, "name": "guide"}],
                "hostReceipt": receipt("web_observe", "observation_available", char)}, 1), expected)
        self.assertTrue(state.record("web_observe", {"elements": [{"ref": 1, "name": "other"}],
            "hostReceipt": receipt("web_observe", "observation_available", "d")}, 1))

    def test_native_plan_and_receipts_cannot_masquerade_as_browser(self):
        state = ComputerTaskState("查看公开链接", WEB_TOOLS, now_ms=lambda: 2000)
        with self.assertRaises(DesktopToolProtocolError): state.update(plan())
        browser = browser_task_state("查看公开链接", now_ms=lambda: 2000); browser.update(plan())
        with self.assertRaises(DesktopToolProtocolError): browser.record("computer_click", {"hostReceipt": receipt()}, 1)
        self.assertIn("没有输入", BROWSER_SYSTEM_CONTRACT)


if __name__ == "__main__":
    unittest.main()
