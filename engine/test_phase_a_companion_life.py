"""Phase A tests: dynamic 6-slot life schedule, Valence-Arousal ESM,
reactive Agent/chat updates, companion_context, and Console layout guards.
"""
from __future__ import annotations

import sys
import tempfile
import unittest
from datetime import date, datetime, timedelta
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class PhaseACompanionLifeTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import companion_context, diary, life
        self.life = life
        self.diary = diary
        self.companion = companion_context
        self._orig_life_file = life.FILE
        self._orig_diary_file = diary.FILE
        life.FILE = self.data_dir / "life.json"
        diary.FILE = self.data_dir / "diary.json"
        diary.reload()

    def tearDown(self) -> None:
        self.life.FILE = self._orig_life_file
        self.diary.FILE = self._orig_diary_file
        self.diary.reload()
        self._tmp.cleanup()

    def test_six_slot_schedule_progression_and_manual_override(self) -> None:
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 7, 30)), "dawn")
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 10, 0)), "morning")
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 12, 30)), "noon")
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 15, 0)), "afternoon")
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 20, 0)), "evening")
        self.assertEqual(self.life.current_slot(datetime(2026, 11, 30, 23, 30)), "night")

        dt_noon = datetime(2026, 11, 30, 12, 30)
        seeded = self.life.seed_default_schedule("p_11111111", day="2026-11-30", dt=dt_noon)
        # Progressive timeline: at 12:30 only dawn/morning/noon are revealed (no evening/night spoilers!)
        self.assertEqual([x["slot"] for x in seeded["schedule"]], ["dawn", "morning", "noon"])
        self.assertEqual(self.life.upcoming_slot_labels(dt_noon), ["下午", "傍晚", "深夜"])

        noon_text = self.life.effective_now(seeded, dt_noon)
        dt_eve = datetime(2026, 11, 30, 19, 30)
        seeded_eve = self.life.seed_default_schedule("p_11111111", day="2026-11-30", dt=dt_eve)
        self.assertEqual([x["slot"] for x in seeded_eve["schedule"]], ["dawn", "morning", "noon", "afternoon", "evening"])
        eve_text = self.life.effective_now(seeded_eve, dt_eve)
        self.assertTrue(noon_text)
        self.assertNotEqual(noon_text, eve_text)

        # Manual override wins over automatic schedule slot
        edited = self.life.update("2026-11-30", now="正在手工调色板", source="console", persona="p_11111111")
        self.assertEqual(self.life.effective_now(edited, dt_eve), "正在手工调色板")

    def test_valence_arousal_homeostasis_decay_and_floor(self) -> None:
        t0 = datetime(2026, 11, 30, 9, 0)
        t6 = datetime(2026, 11, 30, 15, 0)  # 6 hours = 1 half-life
        high = {"valence": 0.95, "arousal": 0.95, "updated_at": t0.isoformat(timespec="seconds")}
        decayed = self.life.decay_mood_state(high, t6)
        self.assertLess(decayed["valence"], 0.95)
        self.assertGreater(decayed["valence"], self.life.MOOD_BASELINE_VALENCE)
        self.assertAlmostEqual(
            decayed["valence"],
            self.life.MOOD_BASELINE_VALENCE + (0.95 - self.life.MOOD_BASELINE_VALENCE) * 0.5,
            places=2,
        )
        # Floor protects against permanent extreme negative lock
        extreme = self.life.decay_mood_state({"valence": -9.0, "arousal": 0.2, "updated_at": t0.isoformat()}, t0)
        self.assertGreaterEqual(extreme["valence"], self.life.MOOD_VALENCE_FLOOR)

    def test_reactive_agent_milestone_and_chat_pulse(self) -> None:
        dt = datetime(2026, 11, 30, 15, 20)
        self.life.seed_default_schedule("p_22222222", day="2026-11-30", dt=dt)
        after = self.life.record_agent_milestone(
            "p_22222222",
            title="鹈鹕骑车互动页面",
            status="completed",
            day="2026-11-30",
            dt=dt,
        )
        self.assertIn("鹈鹕骑车互动页面", after["now"])
        afternoon_slot = next(x for x in after["schedule"] if x["slot"] == "afternoon")
        self.assertEqual(afternoon_slot["status"], "replanned")
        self.assertEqual(afternoon_slot["source"], "agent")
        self.assertGreater(after["mood_state"]["valence"], self.life.MOOD_BASELINE_VALENCE)

        # Chat turn nudges mood gently without spamming events
        ev_count = len(after["events"])
        after_chat = self.life.record_chat_turn(
            "p_22222222",
            user_text="辛苦啦",
            assistant_emotion="joy",
            day="2026-11-30",
            dt=dt + timedelta(minutes=5),
        )
        self.assertEqual(len(after_chat["events"]), ev_count)
        self.assertGreater(after_chat["mood_state"]["valence"], after["mood_state"]["valence"])

    def test_companion_context_mode_budget_and_yesterday_diary(self) -> None:
        pid = "p_33333333"
        scope = "desktop:local-user:persona:" + pid
        yesterday = date.today() - timedelta(days=1)
        self.diary.add(scope, "昨天和主人一起把 Agent 抽屉调通了，很有成就感。", mood="开心", persona=pid, day=yesterday)

        # Pure work mode stays quiet unless user asks about her day
        self.assertEqual(
            self.companion.build_prompt_block(pid, mode="work", ask="帮我改个脚本", scope=scope),
            "",
        )
        asked = self.companion.build_prompt_block(pid, mode="work", ask="你今天在干嘛", scope=scope)
        self.assertIn("【她今天的状态】", asked)
        self.assertIn("昨天日记片段", asked)
        self.assertIn("Agent 抽屉", asked)

        hybrid = self.companion.build_prompt_block(pid, mode="hybrid", ask="你好呀", scope=scope)
        self.assertIn("【她今天的状态】", hybrid)
        self.assertLessEqual(len(hybrid), 260)

        dt_today_13 = datetime.combine(date.today(), datetime.min.time()).replace(hour=13, minute=0)
        state = self.companion.desktop_state(pid, scope=scope, dt=dt_today_13)
        self.assertEqual([x["slot"] for x in state["schedule"]], ["dawn", "morning", "noon"])
        self.assertEqual(state["upcoming_slots"], ["下午", "傍晚", "深夜"])
        self.assertIn("slot_label", state)
        self.assertIn("mood_label", state)
        self.assertIn("Agent 抽屉", state["yesterday_diary"])

    def test_webadmin_narrow_layout_and_qq_extension_group_present(self) -> None:
        html = (ENGINE_DIR / "webadmin" / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("@media (max-width:860px)", html)
        self.assertNotIn(".navgroup:hover {\n  color: var(--paint-fff);", html)
        self.assertIn("@media (max-width:520px)", html)
        self.assertIn("@media (max-width:900px) and (min-width:521px)", html)
        self.assertIn("QQ 端扩展", html)
        self.assertIn("desktop-embed", html)
        self.assertIn("uiConfirm(", html)
        self.assertNotIn("!confirm(", html)
        self.assertNotIn("!window.confirm(", html)

    def test_cancelled_or_zero_step_agent_does_not_pollute_life_and_delete_event_works(self) -> None:
        dt = datetime(2026, 12, 2, 13, 50)
        pid = "p_44444444"
        seeded = self.life.seed_default_schedule(pid, day="2026-12-02", dt=dt)
        before_now = seeded["now"]

        # Cancelled run leaves life completely untouched
        self.life.record_agent_milestone(
            pid,
            title="你怎么知道只有空气？万一呢",
            status="cancelled",
            step_count=1,
            day="2026-12-02",
            dt=dt,
        )
        # Failed with 0 executed steps leaves life completely untouched
        self.life.record_agent_milestone(
            pid,
            title="你怎么知道只有空气？万一呢",
            status="failed",
            step_count=0,
            day="2026-12-02",
            dt=dt,
        )
        cur = self.life.get("2026-12-02", persona=pid)
        self.assertEqual(cur["events"], [])
        self.assertEqual(cur["now"], before_now)

        # Failed after executing real steps logs event without overwriting current personal routine
        self.life.record_agent_milestone(
            pid,
            title="排查网关",
            status="failed",
            step_count=3,
            day="2026-12-02",
            dt=dt,
        )
        cur = self.life.get("2026-12-02", persona=pid)
        self.assertEqual(len(cur["events"]), 1)
        self.assertEqual(cur["now"], before_now)

        # delete_event deletes by index
        after_del = self.life.delete_event(0, day="2026-12-02", persona=pid)
        self.assertEqual(after_del["events"], [])

    def test_life_cmd_slot_reason_tag_idempotency(self) -> None:
        from plugins import life_cmd
        self.assertEqual(life_cmd._reason_slot_tag("上午更新"), "morning")
        self.assertEqual(life_cmd._reason_slot_tag("时段推进:afternoon"), "slot:afternoon")
        pid = "p_55555555"
        marked = self.life.mark_generated("2026-12-02", slot="slot:afternoon", persona=pid)
        self.assertIn("slot:afternoon", marked["generated_slots"])


if __name__ == "__main__":
    unittest.main()
