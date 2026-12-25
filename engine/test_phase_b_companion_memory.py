"""Phase B tests: Mem0/Zep-style async atomic memory, temporal validity,
utility-model tiering, Reflection ("她眼中的你"), and Agent-aware Desktop Diary.
"""
from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class PhaseBCompanionMemoryTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import (
            chatlog, companion_memory, companion_reflection,
            diary, life, memory, runtime,
        )
        self.chatlog = chatlog
        self.cm = companion_memory
        self.cr = companion_reflection
        self.diary = diary
        self.life = life
        self.memory = memory
        self.runtime = runtime

        self._orig = {
            "memory": memory.FILE,
            "diary": diary.FILE,
            "life": life.FILE,
            "cm_state": companion_memory._STATE_FILE,
            "cr_file": companion_reflection.FILE,
            "runtime": runtime.FILE,
            "chatlog_file": chatlog.FILE,
        }
        memory.FILE = self.data_dir / "memory.json"
        memory._cache = None
        memory._RECALL_STATE.clear()
        diary.FILE = self.data_dir / "diary.json"
        diary.reload()
        life.FILE = self.data_dir / "life.json"
        companion_memory._STATE_FILE = self.data_dir / "companion_memory_state.json"
        companion_reflection.FILE = self.data_dir / "companion_reflection.json"
        runtime.FILE = self.data_dir / "runtime.json"
        runtime._cache = None
        chatlog.FILE = self.data_dir / "chatlog.json"
        chatlog._cache = None

    def tearDown(self) -> None:
        self.memory.FILE = self._orig["memory"]
        self.memory._cache = None
        self.memory._RECALL_STATE.clear()
        self.diary.FILE = self._orig["diary"]
        self.diary.reload()
        self.life.FILE = self._orig["life"]
        self.cm._STATE_FILE = self._orig["cm_state"]
        self.cr.FILE = self._orig["cr_file"]
        self.runtime.FILE = self._orig["runtime"]
        self.runtime._cache = None
        self.chatlog.FILE = self._orig["chatlog_file"]
        self.chatlog._cache = None
        self._tmp.cleanup()

    def test_noise_and_secret_rejection_plus_temporal_supersede(self) -> None:
        scope = "desktop:local-user:persona:p_aaaaaaaa"
        pid = "p_aaaaaaaa"
        r1 = self.cm.apply_extracted_facts(scope, pid, [
            {"text": "用户目前主力使用 GPT 写代码", "type": "preference", "importance": 4},
            {"text": "哈哈哈", "type": "fact", "importance": 1},
            {"text": "用户的 API key 是 sk-1234567890abcdef", "type": "fact", "importance": 5},
        ])
        self.assertEqual(len(r1["added"]), 1)
        self.assertEqual(r1["skipped"], 2)
        old_id = r1["added"][0]["id"]

        # Update fact with supersedes: old row becomes active=False with superseded_by
        r2 = self.cm.apply_extracted_facts(scope, pid, [
            {
                "text": "用户现在改用 Gemini 作为主力助手",
                "type": "preference",
                "importance": 5,
                "supersedes": "用户目前主力使用 GPT 写代码",
            },
        ])
        self.assertEqual(len(r2["added"]), 1)
        self.assertIn(old_id, r2["superseded"])
        new_id = r2["added"][0]["id"]

        facts = self.memory._load()["facts"]
        old_row = next(x for x in facts if x["id"] == old_id)
        new_row = next(x for x in facts if x["id"] == new_id)
        self.assertFalse(old_row["active"])
        self.assertEqual(old_row["superseded_by"], new_id)
        self.assertTrue(new_row["active"])

        # Ranked facts should only return active rows and rank Gemini high for query
        ranked = self.cm.ranked_facts(pid, scope, query="Gemini", limit=5)
        self.assertEqual(len(ranked), 1)
        self.assertEqual(ranked[0]["id"], new_id)

    async def test_async_extract_uses_utility_model_and_triggers_reflection(self) -> None:
        scope = "desktop:local-user:persona:p_bbbbbbbb"
        pid = "p_bbbbbbbb"
        self.cm.save_settings(auto_memory=True, utility_model_name="deepseek-fast-mini")
        self.assertEqual(self.cm.utility_model(), "deepseek-fast-mini")

        for line in (
            "我平时喜欢简洁直接的沟通风格，不要太多客套话。",
            "我正在把鲸鱼娘工作台打造成本地 AI 电脑管家。",
            "晚上一般十一点半之后才准备睡觉。",
            "刚用内置 Agent 做好了一个鹈鹕骑自行车动画。",
        ):
            self.chatlog.append(scope, "user", line)
            self.chatlog.append(scope, "assistant", "收到啦，听起来很顺手。")

        seen_models = []

        async def fake_model(messages, *, model=""):
            seen_models.append(model)
            sys_txt = messages[0]["content"]
            if "后台记忆整理器" in sys_txt:
                return json.dumps({
                    "facts": [
                        {"text": "用户偏好简洁直接、少客套的沟通风格", "type": "preference", "importance": 5},
                        {"text": "用户正在开发鲸鱼娘本地 AI 电脑管家", "type": "event", "importance": 5},
                        {"text": "用户通常晚上十一点半后休息", "type": "fact", "importance": 3},
                    ]
                }, ensure_ascii=False)
            return json.dumps({
                "summary": "感觉你做事很干脆，说话喜欢直奔重点，最近一直在认真打磨鲸鱼娘工作台。",
                "traits": ["沟通简洁直接", "热衷打磨本地 AI 工具", "夜猫子作息"],
            }, ensure_ascii=False)

        res = await self.cm.extract_recent(scope, pid, force=False, model_call=fake_model)
        self.assertTrue(res["ok"])
        self.assertFalse(res["skipped"])
        self.assertEqual(res["added"], 3)
        self.assertEqual(seen_models, ["deepseek-fast-mini", "deepseek-fast-mini"])

        # Reflection auto-triggered after >= 3 new facts
        card = self.cr.get_reflection(pid, scope)
        self.assertEqual(card["source"], "model")
        self.assertIn("鲸鱼娘工作台", card["summary"])
        self.assertIn("沟通简洁直接", card["traits"])

        # Running extract again with no new messages should skip
        res2 = await self.cm.extract_recent(scope, pid, force=False, model_call=fake_model)
        self.assertTrue(res2["skipped"])

    async def test_desktop_diary_merges_agent_milestones_without_chat(self) -> None:
        scope = "desktop:local-user:persona:p_cccccccc"
        pid = "p_cccccccc"
        self.life.record_agent_milestone(
            pid,
            title="修复控制台窄屏适配",
            status="completed",
        )

        async def fake_diary_model(messages, *, model=""):
            self.assertIn("修复控制台窄屏适配", messages[1]["content"])
            return "今天虽然没闲聊几句，但一起用 Agent 把控制台窄屏适配修顺了，看着干净好多，心情挺轻快的。"

        res = await self.cr.compose_desktop_diary(pid, scope, model_call=fake_diary_model)
        self.assertTrue(res["ok"])
        diaries = self.cr.recent_diaries(scope, pid, limit=5)
        self.assertEqual(len(diaries), 1)
        self.assertIn("控制台窄屏适配", diaries[0]["text"])

    def test_memory_page_has_phase_b_reflection_and_diary_controls(self) -> None:
        html = (ENGINE_DIR.parent / "ui" / "index.html").read_text(encoding="utf-8")
        for element_id in (
            "companion-reflection-card",
            "companion-extract-now",
            "companion-reflect-now",
            "companion-auto-memory",
            "companion-utility-model",
            "companion-settings-save",
            "companion-diary-card",
            "companion-write-diary",
            "memory-qq-user",
            "memory-quick-filters",
            "memory-qf-recent7",
            "memory-qf-l2",
        ):
            self.assertIn(element_id, html)

    async def test_phase4_8turn_arc_progression_milestone_and_l1_consolidation(self) -> None:
        from datetime import datetime
        scope = "desktop:local-user:persona:p_dddddddd"
        pid = "p_dddddddd"
        base_ts = datetime(2026, 12, 10, 14, 0, 0).timestamp()

        # Simulate 7 progressive updates on the same project arc: ONLY 1 active L2_arc must survive each turn!
        stages = [
            "用户启动了 Nooki v0.3.0 改造项目",
            "用户的 Nooki v0.3.0 改造卡在像素碰撞箱对齐",
            "用户修好了 Nooki v0.3.0 四个房间的碰撞箱",
            "用户完成了 Nooki v0.3.0 Phase 1 居民自由漫游",
            "用户完成了 Nooki v0.3.0 Phase 2 自发二人茶话会",
            "用户正在调试 Nooki v0.3.0 Phase 3 全屏白噪音淡出",
            "用户完成了 Nooki v0.3.0 Phase 3 跨屏微联动",
        ]
        for idx, line in enumerate(stages):
            self.cm.apply_extracted_facts(
                scope,
                pid,
                [{
                    "text": line,
                    "type": "event",
                    "tier": "L2_arc",
                    "arc_key": "arc:nooki",
                    "status": "active",
                    "importance": 4,
                }],
                now=base_ts + idx * 3600,
            )
            active_arcs = [
                r for r in self.memory._load()["facts"]
                if r.get("active", True) and r.get("tier") == "L2_arc" and r.get("arc_key") == "arc:nooki"
            ]
            self.assertEqual(len(active_arcs), 1, f"turn {idx + 1} must retain strictly 1 active L2_arc")
            self.assertEqual(active_arcs[0]["text"], line)

        # Turn 8: Arc resolves -> old active L2 superseded, condensed into 1 L3_milestone!
        res8 = self.cm.apply_extracted_facts(
            scope,
            pid,
            [{
                "text": "Nooki v0.3.0 全部四个阶段顺利完结并上线了",
                "type": "event",
                "tier": "L2_arc",
                "arc_key": "arc:nooki",
                "status": "resolved",
                "importance": 5,
            }],
            now=base_ts + 8 * 3600,
        )
        self.assertEqual(len(res8["milestones"]), 1)
        active_l2 = [
            r for r in self.memory._load()["facts"]
            if r.get("active", True) and r.get("tier") == "L2_arc" and r.get("arc_key") == "arc:nooki"
        ]
        active_l3 = [
            r for r in self.memory._load()["facts"]
            if r.get("active", True) and r.get("tier") == "L3_milestone" and r.get("arc_key") == "arc:nooki"
        ]
        self.assertEqual(len(active_l2), 0)
        self.assertEqual(len(active_l3), 1)

        # L2 idle > 14 days automatically pauses
        self.cm.apply_extracted_facts(
            scope,
            pid,
            [{"text": "用户最近在备考数据库期中考试", "type": "task", "tier": "L2_arc", "arc_key": "arc:db_exam"}],
            now=base_ts,
        )
        maint = self.cm.maintain_memory_tiers(scope, pid, now=base_ts + 16 * 86400)
        self.assertEqual(len(maint["paused"]), 1)

        # L1 consolidation merges overlapping fragments & sets superseded_by
        self.cm.apply_extracted_facts(
            scope,
            pid,
            [
                {"text": "用户晚上写代码喜欢喝无糖冰美式咖啡", "type": "preference", "tier": "L1_core", "importance": 4},
                {"text": "用户写代码时偏爱加冰无糖美式咖啡提神", "type": "preference", "tier": "L1_core", "importance": 4},
            ],
            now=base_ts,
        )
        cons = await self.cm.consolidate_l1_core(scope, pid, force=True, now=base_ts + 100)
        self.assertFalse(cons["skipped"])
        self.assertGreaterEqual(cons["merged_groups"], 1)
        self.assertGreaterEqual(cons["superseded"], 2)

    async def test_phase4_follow_up_hook_capture_single_consume_and_48h_expiry(self) -> None:
        from datetime import datetime
        from core import companion_proactive as cp

        orig_pro = cp.STATE_FILE
        cp.STATE_FILE = self.data_dir / "companion_proactive.json"
        try:
            pid = "p_eeeeeeee"
            day1 = datetime(2026, 12, 24, 20, 0, 0)
            created = self.cm.capture_turn_follow_ups(pid, "明天下午要开会，好紧张", now_ts=day1.timestamp(), dt=day1)
            self.assertEqual(len(created), 1)
            self.assertEqual(created[0]["due_date"], "2026-12-25")
            self.assertFalse(created[0]["asked"])

            # Day 2: due today -> companion_proactive consumes it ONCE and retires it!
            day2 = datetime(2026, 12, 25, 15, 0, 0)
            cp.save_settings(enabled=True, focus_mute=False, cooldown_min=5, quiet_hours="")
            res = await cp.maybe_speak(
                pid,
                trigger="idle_return",
                focus_active=False,
                locked=False,
                now_ts=day2.timestamp(),
                dt=day2,
            )
            self.assertEqual(res["action"], "speak")
            self.assertEqual(res["trigger"], "follow_up")
            self.assertIn("开会", res["text"])
            self.assertTrue(res["follow_up_hook"]["asked"])
            # Second peek must be None (consumed strictly once!)
            self.assertIsNone(self.cm.peek_due_follow_up(pid, now_ts=day2.timestamp() + 60, dt=day2))

            # Hook > 48h past due automatically expires and never resurfaces
            h_old = self.cm.add_follow_up_hook(pid, "提交实验报告", "2026-12-26", now_ts=day2.timestamp(), dt=day2)
            self.assertIsNotNone(h_old)
            day_late = datetime(2026, 12, 29, 10, 0, 0)
            self.assertIsNone(self.cm.peek_due_follow_up(pid, now_ts=day_late.timestamp(), dt=day_late))
            self.assertEqual(self.cm.list_follow_up_hooks(pid, now_ts=day_late.timestamp(), dt=day_late), [])
        finally:
            cp.STATE_FILE = orig_pro

    def test_phase4_sensory_0token_preferences_and_recall_tiers(self) -> None:
        from datetime import datetime
        from core import desktop_recall as recall

        scope = "desktop:local-user:persona:p_ffffffff"
        pid = "p_ffffffff"
        t0 = datetime(2026, 12, 20, 21, 0, 0).timestamp()

        # 0-Token game hours >= 5h -> auto L2_arc
        g1 = self.cm.record_sensory_signal(scope, pid, kind="game_session", label="黑神话：悟空", minutes=180, now_ts=t0)
        self.assertFalse(g1["promoted"])
        g2 = self.cm.record_sensory_signal(scope, pid, kind="game_session", label="黑神话：悟空", minutes=130, now_ts=t0 + 7200)
        self.assertTrue(g2["promoted"])

        # 0-Token evening music across 3 distinct evenings -> auto L1_core
        for d in range(3):
            dt_ev = datetime(2026, 12, 20 + d, 21, 30, 0)
            m = self.cm.record_sensory_signal(scope, pid, kind="evening_music", label="周杰伦", now_ts=dt_ev.timestamp(), dt=dt_ev)
            self.assertEqual(m["promoted"], d == 2)

        # Verify L3 milestone stays 0-Token on casual low-overlap query, and stale >45d L1 adds gentle hint
        self.cm.apply_extracted_facts(
            scope,
            pid,
            [
                {"text": "一起通宵修完数据库迁移大功告成", "type": "event", "tier": "L3_milestone", "status": "resolved", "importance": 5},
                {"text": "用户以前偏爱喝抹茶拿铁", "type": "preference", "tier": "L1_core", "importance": 3},
            ],
            now=t0 - 60 * 86400,
        )

        class _FakeId:
            persona_id = pid
            memory_keys = {pid}

        _FakeId.scope = scope
        sel_casual = recall.select(_FakeId, "抹茶拿铁今天好喝吗", now=t0, exclude_dynamic_l2=True)
        self.assertIn("时间较久，如提及可用自然确认口吻", sel_casual["related"])
        self.assertNotIn("数据库迁移", sel_casual["related"])
        self.assertNotIn("黑神话", sel_casual["related"])

        # Dynamic L2 context carries active L2_arc onto dynamic user tail (Prefix Cache safe!)
        dyn_l2 = recall.build_dynamic_l2_context(_FakeId, "今晚玩什么游戏", now=t0 + 8000)
        self.assertIn("黑神话：悟空", dyn_l2)

        # Nostalgia cue unlocks L3 milestone on demand!
        sel_mem = recall.select(_FakeId, "还记得以前一起修数据库迁移那次里程碑吗", now=t0)
        self.assertIn("数据库迁移", sel_mem["related"])


if __name__ == "__main__":
    unittest.main()
