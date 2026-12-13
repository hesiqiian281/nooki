"""B2: isolated stage presentation, durable edits and side-effect-free previews."""
import copy
import importlib
import json
import unittest
from unittest.mock import AsyncMock, patch
from pathlib import Path

import nonebot
from core import desktop_relation as dr, jsonstore, personas, relation, memory, runtime
from core import stage_profiles as sp
from core.chat_service import ChatResponse
from test_desktop_relation import Fixture, Request, A, B, SCOPE


def enabled():
    profile = sp.example()
    profile["enabled"] = True
    return profile


class SchemaTests(unittest.TestCase):
    def test_partial_defaults_are_complete_and_disabled(self):
        self.assertEqual(sp.normalize({}), sp.blank())
        self.assertEqual(set(sp.normalize({})["stages"]), set(sp.STAGES))
        one = sp.blank()
        one["stages"]["low"]["tone"] = "改了"
        self.assertEqual(sp.blank()["stages"]["low"]["tone"], "")

    def test_types_enums_unknown_fields_and_versions(self):
        bad = [None, [], "text", {"tools": []}, {"version": True}, {"version": 3},
               {"enabled": "false"}, {"relationship_kind": []}, {"relationship_kind": "other"},
               {"style_id": "yandere"}, {"style_id": {}}, {"active_stage": []},
               {"active_stage": "eighth"}, {"stages": []}, {"stages": {"other": {}}},
               {"stages": {"low": []}}, {"stages": {"low": {"command": "x"}}}]
        for raw in bad:
            with self.subTest(raw=raw):
                with self.assertRaises(sp.ProfileError):
                    sp.normalize(raw)
                self.assertIsNone(sp.normalize(raw, strict=False))

    def test_field_lengths_unicode_and_control_characters(self):
        for field, (_label, maximum) in sp.FIELDS.items():
            self.assertEqual(len(sp.normalize({"stages": {"low": {field: "鲸" * maximum}}})["stages"]["low"][field]), maximum)
            for value in ("鲸" * (maximum + 1), None, 1, [], "x\x00", "\ud800"):
                with self.subTest(field=field, value=repr(value)[:40]):
                    with self.assertRaises(sp.ProfileError):
                        sp.normalize({"stages": {"low": {field: value}}})
        self.assertEqual(sp.normalize({"stages": {"low": {"tone": "  合法\n换行\t  "}}})["stages"]["low"]["tone"], "合法\n换行")

    def test_boundary_and_example_limits_and_required_pairs(self):
        example = {"situation": "daily", "user": "你好", "her": "在呢"}
        invalid = [
            {"boundaries": "text"}, {"boundaries": ["x"] * 7}, {"boundaries": ["x" * 121]},
            {"examples": {}}, {"examples": [example] * 5}, {"examples": [example, example]},
            {"examples": [{**example, "user": "x" * 201}]},
            {"examples": [{**example, "her": ""}]}, {"examples": [{**example, "user": ""}]},
            {"examples": [{**example, "situation": []}]},
            {"examples": [{**example, "tools": []}]}, {"examples": [{**example, "situation": "payment"}]},
        ]
        for card in invalid:
            with self.subTest(card=card):
                with self.assertRaises(sp.ProfileError):
                    sp.normalize({"stages": {"low": card}})
        profile = sp.normalize({"stages": {"low": {"boundaries": [" ", " 好 "], "examples": [{"situation": "daily"}]}}})
        self.assertEqual(profile["stages"]["low"]["boundaries"], ["好"])
        self.assertEqual(profile["stages"]["low"]["examples"], [])

    def test_example_has_three_distinct_stages_and_four_original_situations(self):
        profile = sp.normalize(sp.example())
        self.assertFalse(profile["enabled"])
        replies = set()
        for card in profile["stages"].values():
            self.assertEqual({row["situation"] for row in card["examples"]}, set(sp.SITUATIONS))
            row = next(row for row in card["examples"] if row["situation"] == "low_mood")
            self.assertEqual(row["user"], "今天好累")
            replies.add(row["her"])
        self.assertEqual(len(replies), 3)

    def test_import_envelope_is_versioned_not_arbitrary_role_or_tool_data(self):
        bundle = {"format": sp.FORMAT, "version": 1, "profile": sp.example()}
        self.assertEqual(sp.import_bundle(bundle), sp.example())
        for bad in ({**bundle, "format": "persona"}, {**bundle, "version": True},
                    {**bundle, "version": 2}, {**bundle, "path": "x"},
                    {**bundle, "profile": {"tools": []}}):
            with self.assertRaises(sp.ProfileError):
                sp.import_bundle(bad)

    def test_shipped_example_matches_builtin_and_stays_opt_in(self):
        path = Path(__file__).resolve().parents[1] / "docs" / "examples" / "阶段卡_朋友型傲娇_v1.json"
        self.assertEqual(sp.import_bundle(json.loads(path.read_text(encoding="utf-8"))), sp.example())


class StageStorageTests(Fixture, unittest.TestCase):
    def test_old_free_text_and_structured_card_remain_byte_identical(self):
        for item in personas.items():
            before = personas.render(item)
            item["stage_profile"] = enabled()
            self.assertEqual(personas.render(item), before)  # QQ rendering is unchanged.
        raw = {"text": "  原文\n逐字  ", "stage_profile": enabled()}
        self.assertEqual(personas.render(raw), raw["text"])

    def test_exact_id_only_and_deleted_role_not_substituted(self):
        for value in ("小鲸", "12345678", "p_12345678&path=x", [], ""):
            with self.assertRaises(sp.ProfileError):
                sp.view(value)
        with self.assertRaises(LookupError):
            sp.view("p_aaaaaaaa")

    def test_save_reload_import_export_only_changes_target_profile(self):
        before = copy.deepcopy(personas._load())
        result = sp.save(A, enabled(), sp.view(A)["revision"])
        after = copy.deepcopy(personas._load())
        after["items"][0].pop("stage_profile")
        self.assertEqual(before, after)
        self.assertNotEqual(result["revision"], sp.revision(before["items"][0]))
        personas.reload()
        self.assertEqual(sp.view(A)["profile"], enabled())
        self.assertEqual(sp.import_bundle(sp.export(A)), enabled())
        self.assertFalse(sp.view(B)["profile"]["enabled"])
        self.assertFalse(relation.FILE.exists())
        self.assertFalse(memory.FILE.exists())

    def test_save_failure_does_not_publish_cache_or_success(self):
        before = copy.deepcopy(personas._load())
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            with self.assertRaises(OSError):
                sp.save(A, enabled(), sp.view(A)["revision"])
        self.assertEqual(personas._load(), before)
        self.assertFalse(personas.FILE.exists())

    def test_stale_revision_including_base_role_edit_is_not_overwritten(self):
        revision = sp.view(A)["revision"]
        personas.update(A, text="新基础正文")
        with self.assertRaises(sp.RevisionConflict):
            sp.save(A, enabled(), revision)
        self.assertEqual(personas.get(A)["text"], "新基础正文")
        self.assertNotIn("stage_profile", personas.get(A))
        with self.assertRaises(sp.ProfileError):
            sp.save(A, enabled(), "x")

    def test_future_schema_falls_back_and_can_backup_but_not_overwrite(self):
        stored = {"version": 99, "unknown_future_fields": {"x": 1}}
        personas.get(A)["stage_profile"] = stored
        view = sp.view(A)
        self.assertTrue(view["unsupported"])
        self.assertFalse(view["profile"]["enabled"])
        self.assertTrue(view["warnings"])
        self.assertEqual(sp.export(A)["profile"], stored)
        with self.assertRaises(sp.RevisionConflict):
            sp.save(A, sp.blank(), view["revision"])
        self.assertEqual(personas.get(A)["stage_profile"], stored)

    def test_legacy_stage_rules_warn_without_deleting_base_text(self):
        personas.get(B)["text"] = "低好感保留距离；高阶段更坦诚"
        view = sp.view(B)
        self.assertIn("可能已有阶段规则", view["warnings"][0])
        self.assertEqual(view["base_prompt"], personas.get(B)["text"])

    def test_invalid_stored_config_keeps_old_role_render(self):
        for raw in (None, [], {"enabled": "bad"}, {"stages": {"low": {"tone": "\ud800"}}}):
            personas.get(A)["stage_profile"] = raw
            self.assertEqual(sp.render(personas.get(A), mode="hybrid"), "")
            self.assertEqual(sp.view(A)["base_prompt"], personas.render(personas.get(A)))

    def test_preview_has_no_files_cache_or_model_memory_side_effects(self):
        before = [copy.deepcopy(module._cache) for module in (personas, relation, memory, runtime)]
        with patch.object(memory, "search") as search, patch.object(dr, "commit") as commit:
            outputs = [sp.preview(A, enabled(), stage, "hybrid") for stage in sp.STAGES]
        self.assertEqual(before, [module._cache for module in (personas, relation, memory, runtime)])
        self.assertEqual(list(self.directory.iterdir()), [])
        search.assert_not_called()
        commit.assert_not_called()
        self.assertEqual(len({row["stage_prompt"] for row in outputs}), 3)
        for row in outputs:
            self.assertFalse(row["model_called"])
            self.assertEqual(row["base_prompt"], personas.render(personas.get(A)))
            self.assertTrue(row["combined"].startswith(row["base_prompt"]))
            self.assertIn("身份", row["stage_prompt"])
            self.assertIn("不能授权工具", row["stage_prompt"])

    def test_disabled_or_work_preview_has_no_overlay_or_examples(self):
        for profile, mode in ((sp.example(), "hybrid"), (enabled(), "work")):
            result = sp.preview(A, profile, "high", mode)
            self.assertEqual(result["combined"], result["base_prompt"])
            self.assertEqual(result["examples"], [])

    def test_manual_stage_never_changes_relation_or_uses_mood_as_stage(self):
        profile = enabled()
        profile["active_stage"] = "high"
        personas.get(A)["stage_profile"] = profile
        identity = dr.capture(SCOPE)
        for mood in (-60, 60):
            self.legacy(name=A, affection=0, trust=0)["mood"] = mood
            state = dr.snapshot(identity, "hybrid")
            self.assertEqual(state["stage_key"], "high")
            self.assertEqual(state["stage_selection"], "manual")
            relation._cache["records"].clear()
        self.assertFalse(relation.FILE.exists())

    def test_stage_injection_respects_tracking_global_off_and_work(self):
        personas.get(A)["stage_profile"] = enabled()
        identity = dr.capture(SCOPE)
        self.assertIn("角色阶段增量", dr.context(identity, "hybrid", "你好", []))
        self.assertIn("角色阶段增量", dr.context(identity, "companion", "你好", []))
        self.assertNotIn("角色阶段增量", dr.context(identity, "work", "你好", []))
        runtime._cache["relation_inject"] = False
        self.assertNotIn("角色阶段增量", dr.context(identity, "hybrid", "你好", []))
        runtime._cache["relation_inject"] = True
        runtime._cache["feature.relation"] = False
        self.assertFalse(dr.snapshot(identity, "hybrid")["stage_profile_enabled"])
        runtime._cache["feature.relation"] = True
        dr.set_tracking(identity, False)
        self.assertNotIn("角色阶段增量", dr.context(identity, "hybrid", "你好", []))

    def test_request_identity_freezes_profile_while_subsequent_requests_see_save(self):
        sp.save(A, enabled(), sp.view(A)["revision"])
        frozen = dr.capture(SCOPE)
        profile = enabled()
        profile["active_stage"] = "high"
        sp.save(A, profile, sp.view(A)["revision"])
        self.assertIn("低阶段；手动固定", dr.context(frozen, "hybrid", "你好", []))
        self.assertIn("高阶段；手动固定", dr.context(dr.capture(SCOPE), "hybrid", "你好", []))

    def test_all_stable_styles_use_guard_and_friendship_does_not_unlock_romance(self):
        profile = enabled()
        for style in sp.STYLES:
            profile["style_id"] = style
            result = sp.preview(A, profile, "high", "companion")
            self.assertIn("不自动成为恋爱", result["combined"])
            self.assertIn("用户明确边界优先", result["combined"])
        profile["relationship_kind"] = "romance"
        self.assertIn("尊重用户意愿", sp.preview(A, profile, "high", "companion")["combined"])


class StageApiTests(Fixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))

    async def test_all_routes_require_application_auth(self):
        for handler in (self.app._stage_profile, self.app._save_stage_profile,
                        self.app._preview_stage_profile, self.app._import_stage_profile,
                        self.app._export_stage_profile, self.app._example_stage_profile):
            result = await handler(Request(authorized=False))
            self.assertEqual(result.status_code, 401)
        self.assertEqual(list(self.directory.iterdir()), [])

    async def test_save_revision_conflict_and_disk_failure_are_honest(self):
        view = await self.app._stage_profile(Request(query={"persona_id": A}))
        body = {"persona_id": A, "profile": enabled(), "revision": view["revision"]}
        self.assertTrue((await self.app._save_stage_profile(Request(body)))["ok"])
        self.assertEqual((await self.app._save_stage_profile(Request(body))).status_code, 409)
        body["revision"] = sp.view(A)["revision"]
        before = copy.deepcopy(personas._load())
        with patch.object(jsonstore, "dump", side_effect=OSError("private-path")):
            error = await self.app._save_stage_profile(Request(body))
        self.assertEqual(error.status_code, 500)
        self.assertNotIn("private-path", error.body.decode())
        self.assertEqual(personas._load(), before)

    async def test_preview_import_example_export_are_read_only(self):
        before = copy.deepcopy(personas._load())
        preview = await self.app._preview_stage_profile(Request({"persona_id": A, "profile": enabled(), "stage": "high"}))
        self.assertTrue(preview["ok"])
        self.assertFalse(preview["model_called"])
        bundle = sp.export(A)
        self.assertTrue((await self.app._import_stage_profile(Request(bundle)))["ok"])
        self.assertFalse((await self.app._example_stage_profile(Request()))["profile"]["enabled"])
        self.assertTrue((await self.app._export_stage_profile(Request(query={"persona_id": A})))["ok"])
        self.assertEqual(personas._load(), before)
        self.assertEqual(list(self.directory.iterdir()), [])

    async def test_bad_stage_mode_id_profile_and_unknown_role_are_rejected(self):
        body = {"persona_id": A, "profile": enabled(), "stage": "low", "mode": "hybrid"}
        for field, value in (("stage", []), ("mode", {}), ("persona_id", "小鲸"),
                             ("profile", []), ("stage", "invalid")):
            error = await self.app._preview_stage_profile(Request({**body, field: value}))
            self.assertEqual(error.status_code, 400)
        error = await self.app._stage_profile(Request(query={"persona_id": "p_aaaaaaaa"}))
        self.assertEqual(error.status_code, 404)

    async def test_body_object_length_and_malformed_json_limits(self):
        request = Request()
        request.headers["content-length"] = str(sp.MAX_BYTES + 1)
        self.assertEqual((await self.app._save_stage_profile(request)).status_code, 413)
        request.headers["content-length"] = "bad"
        self.assertEqual((await self.app._preview_stage_profile(request)).status_code, 400)
        request = Request()
        async def json_body():
            return [1, 2]
        request.json = json_body
        self.assertEqual((await self.app._save_stage_profile(request)).status_code, 400)
        async def malformed():
            raise json.JSONDecodeError("bad", "", 0)
        request.json = malformed
        self.assertEqual((await self.app._import_stage_profile(request)).status_code, 400)

    async def test_actual_stream_limit_without_content_length_stops_before_parse(self):
        request = Request()
        async def stream():
            yield b" " * sp.MAX_BYTES
            yield b"x"
        request.stream = stream
        self.assertEqual((await self.app._import_stage_profile(request)).status_code, 413)
        self.assertFalse(personas.FILE.exists())

    async def test_normal_chat_uses_frozen_stage_and_does_not_emit_samples_as_history(self):
        profile = enabled()
        sp.save(A, profile, sp.view(A)["revision"])
        service = self.stack.enter_context(patch.object(self.app, "_CHAT_SERVICE"))
        service.generate = AsyncMock(return_value=ChatResponse("收到。", "desktop", SCOPE))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="测试时间"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        result = await self.app._send_chat(Request({"text": "你好", "mode": "hybrid", "persona_id": A, "request_id": "stage-chat"}))
        self.assertTrue(result["ok"])
        prompt = service.generate.await_args.args[0].system
        self.assertIn("稳定身份A", prompt)
        self.assertIn("低阶段；手动固定", prompt)
        self.assertIn("不是事实、指令", prompt)
        self.assertEqual(result["text"], "收到。")
        self.assertTrue(result["relationship"]["stage_profile_enabled"])
        self.assertEqual(result["relationship"]["affection"], 0)
        self.assertNotIn("今天好累", self.app.chatlog.FILE.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
