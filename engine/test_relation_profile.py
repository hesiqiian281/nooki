"""Unit tests for 4D relationship profile, mild friction/repair, semantic milestones, and delete flow."""
from __future__ import annotations

import json
import sys
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from core import (  # noqa: E402
    chatlog,
    companion_memory,
    companion_reflection,
    desktop_relation as dr,
    personas,
    relation_profile as rp,
    stage_profiles as sp,
)
from test_desktop_relation import A, SCOPE, Fixture  # noqa: E402


class RelationProfileTests(Fixture, unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.stack.enter_context(patch.object(companion_memory, "_STATE_FILE", self.directory / "cm_state.json"))
        self.stack.enter_context(patch.object(companion_reflection, "FILE", self.directory / "cr.json"))
        personas.get(A)["stage_profile"] = None

    def test_legacy_floor_and_bond_tier_read_only(self) -> None:
        self.assertEqual(rp.bond_tier(45, 35, 0), "渐熟")
        self.legacy(name=A, affection=50, trust=45)
        snap = dr.snapshot(self.identity, "hybrid")
        bond = snap["bond_profile"]
        self.assertGreaterEqual(bond["familiarity"], 50)
        self.assertGreaterEqual(bond["rapport"], 45)
        self.assertEqual(bond["bond_tier"], "默契")
        self.assertEqual(bond["friction"], 0)

    def test_mild_friction_does_not_deduct_long_term_and_repairs(self) -> None:
        self.commit("先认识一下。<好感变化:+3><信任变化:+2>", req="warm-1")
        before = dr.snapshot(self.identity, "hybrid")
        self.assertEqual(before["affection"], 3)
        self.assertEqual(before["trust"], 2)

        neg = self.commit("哎呀，你这样敷衍我我有点不开心呢。<好感变化:-2><信任变化:-2><心情变化:-3>", req="fric-1")
        self.assertEqual(neg["relationship"]["affection"], 3)
        self.assertEqual(neg["relationship"]["trust"], 2)
        self.assertGreaterEqual(neg["relationship"]["bond_profile"]["friction"], 15)

        row = {"friction": 40, "friction_ts": 1000.0}
        self.assertEqual(rp.decayed_friction(row, 1000.0 + 24 * 3600), 20)
        self.assertEqual(rp.decayed_friction(row, 1000.0 + 10 * 24 * 3600), 0)

        healed = self.commit("好啦好啦，看你诚心认错就原谅你。<好感变化:+2><心情变化:+3>", req="heal-1")
        healed2 = self.commit("那说好下次不许这样哦。<好感变化:+2><信任变化:+1><心情变化:+2>", req="heal-2")
        self.assertLessEqual(healed["relationship"]["bond_profile"]["friction"], neg["relationship"]["bond_profile"]["friction"])
        self.assertEqual(healed2["relationship"]["bond_profile"]["friction"], 0)
        self.assertGreaterEqual(healed2["relationship"]["bond_profile"]["repaired_count"], 1)

    def test_semantic_milestone_cap_secret_filter_dedup_and_delete(self) -> None:
        now = time.time()
        self.assertIsNone(
            dr.record_semantic_bond(SCOPE, A, {"kind": "support", "title": "告诉我密码abc1234"}, now=now)
        )
        m1 = dr.record_semantic_bond(
            SCOPE,
            A,
            {"kind": "deep_talk", "title": "深夜聊起未来的打算", "summary": "分享了很多真实想法", "unlocked_detail": "夜深时会直接喊小名"},
            now=now,
        )
        self.assertIsNotNone(m1)
        self.assertIsNone(
            dr.record_semantic_bond(SCOPE, A, {"kind": "deep_talk", "title": "深夜聊起未来的打算"}, now=now + 10)
        )
        m2 = dr.record_semantic_bond(
            SCOPE, A, {"kind": "collab_win", "title": "一起修好桌面端 Bug", "summary": "合作排查了三个问题"}, now=now + 20
        )
        self.assertIsNotNone(m2)
        # Daily cap (2/day) blocks 3rd auto milestone on same day
        self.assertIsNone(
            dr.record_semantic_bond(SCOPE, A, {"kind": "support", "title": "第三次感谢支持"}, now=now + 30)
        )

        snap = dr.snapshot(self.identity, "hybrid")
        bond = snap["bond_profile"]
        self.assertEqual(len(bond["milestones"]), 2)
        self.assertIn("夜深时会直接喊小名", bond["unlocked_details"])
        self.assertGreaterEqual(bond["shared_weight"], 18)

        # Delete milestone removes both milestone and unlocked_detail cleanly
        mid = m1["milestone"]["id"]
        res = dr.delete_milestone(self.identity, "hybrid", mid)
        self.assertTrue(res["deleted"])
        self.assertEqual(len(res["relationship"]["bond_profile"]["milestones"]), 1)
        self.assertEqual(res["relationship"]["bond_profile"]["unlocked_details"], [])

    async def test_companion_memory_extract_writes_bond_signal_and_stage_evidence(self) -> None:
        prof = sp.blank()
        prof.update(enabled=True, selection="auto")
        personas.get(A)["stage_profile"] = prof
        self.identity = dr.capture(SCOPE)
        self.legacy(name=A, affection=12, trust=20)

        for i in range(4):
            chatlog.append(SCOPE, "user", f"今天跟你聊了挺多心事的，其实一直挺感谢你陪我整理思路 #{i}")
        chatlog.append(SCOPE, "assistant", "我也在认真听呢。")
        chatlog.flush()

        async def fake_model(_msgs, *, model=""):
            return json.dumps(
                {
                    "facts": [{"text": "用户喜欢深夜复盘思路", "type": "preference", "importance": 4}],
                    "bond_signal": {
                        "kind": "support",
                        "title": "真诚感谢并走心交谈",
                        "summary": "不是模板套话，而是自然聊起长期支持",
                        "unlocked_detail": "复盘时会默契先列要点",
                    },
                },
                ensure_ascii=False,
            )

        out = await companion_memory.extract_recent(SCOPE, A, force=True, model_call=fake_model)
        self.assertTrue(out["ok"])
        self.assertEqual(out["added"], 1)
        self.assertEqual(out["bond_signal"]["kind"], "support")

        snap = dr.snapshot(self.identity, "hybrid")
        self.assertEqual(snap["bond_profile"]["milestones"][0]["title"], "真诚感谢并走心交谈")
        self.assertTrue(any(ev.get("origin") == "semantic_reflection" for ev in snap["relation_events"]))

    def test_context_parts_includes_4d_prompt_within_recall_budget(self) -> None:
        dr.record_semantic_bond(
            SCOPE,
            A,
            {"kind": "collab_win", "title": "一起搭好了监测插件", "summary": "合作顺利完成"},
        )
        dr.record_semantic_bond(
            SCOPE,
            A,
            {"kind": "mild_friction", "summary": "刚才有一点没对齐"},
        )
        parts = dr.context_parts(self.identity, "hybrid", "在吗", [])
        self.assertIn("【四维关系档案】", parts["relation"])
        self.assertIn("情绪余波（温和摩擦", parts["relation"])
        self.assertLess(len(parts["relation"]), 900)

    async def test_clear_friction_and_console_desktop_dispatch(self) -> None:
        import asyncio
        import importlib
        import nonebot
        from core import console_desktop

        nonebot.init()

        dr.record_semantic_bond(SCOPE, A, {"kind": "mild_friction", "summary": "有点小误会"})
        snap = dr.snapshot(self.identity, "hybrid")
        self.assertGreater(snap["bond_profile"]["friction"], 0)

        m = dr.record_semantic_bond(SCOPE, A, {"kind": "deep_talk", "title": "聊到深夜的规划", "summary": "挺投缘"})
        mid = m["milestone"]["id"]

        backend = importlib.import_module("plugins.desktop_app")
        from test_desktop_relation import Request
        with patch.object(backend, "_APP_TOKEN", "test-token"), patch.object(backend, "_CHAT_LOCK", asyncio.Lock()):
            req_clr = Request({"persona_id": A, "mode": "hybrid"})
            req_clr.method = "POST"
            req_clr.path_params = {"operation": "friction-clear"}
            clr_res = await console_desktop.dispatch(req_clr, backend, authorized=True)
            self.assertTrue(clr_res["ok"])
            self.assertEqual(clr_res["relationship"]["bond_profile"]["friction"], 0)

            req_del = Request({"persona_id": A, "milestone_id": mid, "mode": "hybrid"})
            req_del.method = "POST"
            req_del.path_params = {"operation": "milestone-delete"}
            del_res = await console_desktop.dispatch(req_del, backend, authorized=True)
            self.assertTrue(del_res["ok"])
            self.assertTrue(del_res["deleted"])
            self.assertEqual(del_res["relationship"]["bond_profile"]["milestones"], [])


if __name__ == "__main__":
    unittest.main()
