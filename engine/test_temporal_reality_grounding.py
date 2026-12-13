"""Tests for temporal boundary injection, reality grounding, clock empty-schedule safety,
life_cmd same-day filtering, and companion_proactive recency gating.
"""
from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class TemporalRealityGroundingTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def test_clock_empty_schedule_does_not_claim_free_or_no_class(self) -> None:
        from core import clock, schedule

        empty_store = self.data_dir / "proactive_empty.json"
        empty_store.write_text("{}", encoding="utf-8")
        with patch.object(clock, "SCHEDULE_FILE", empty_store):
            schedule.reload()
            self.assertEqual(clock.schedule_text("u_none"), "")
            ctx = clock.context("u_none")
            self.assertIn("【时间】", ctx)
            self.assertNotIn("没有课", ctx)
            self.assertNotIn("现在空闲", ctx)

        configured_store = self.data_dir / "proactive_cfg.json"
        configured_store.write_text(
            json.dumps({
                "schedules": {
                    "u_busy": {
                        "windows": [{"days": [4], "start": 480, "end": 600, "note": "高数"}]
                    }
                }
            }),
            encoding="utf-8",
        )
        with patch.object(clock, "SCHEDULE_FILE", configured_store):
            schedule.reload()
            sched_txt = clock.schedule_text("u_busy", when=datetime(2026, 12, 4, 8, 30))
            self.assertIn("高数", sched_txt)
            self.assertIn("现在在忙", sched_txt)

    def test_chatlog_build_desktop_history_messages_cross_day_and_gap(self) -> None:
        from core import chatlog

        t_prev = datetime(2026, 12, 3, 22, 45, 0).timestamp()
        t_morning = datetime(2026, 12, 4, 8, 32, 0).timestamp()
        t_reply = datetime(2026, 12, 4, 8, 33, 0).timestamp()

        rows_with_morning = [
            {"role": "assistant", "content": "风扇响得像拖拉机", "ts": t_prev, "kind": "reply"},
            {"role": "assistant", "content": "大清早还吹热风", "ts": t_morning, "kind": "proactive"},
        ]
        msgs, tail_gap = chatlog.build_desktop_history_messages(
            "desktop:local-user:persona:p1", rows_with_morning, now=t_reply
        )
        self.assertIn("（昨天 22:45）", msgs[0]["content"])
        self.assertIn("时间分隔", msgs[1]["content"])
        self.assertIn("已跨天", msgs[1]["content"])
        self.assertIn("9 小时 47 分钟", msgs[1]["content"])
        self.assertEqual(tail_gap, "")

        rows_only_yesterday = [
            {"role": "assistant", "content": "风扇响得像拖拉机", "ts": t_prev, "kind": "reply"},
        ]
        msgs2, tail_gap2 = chatlog.build_desktop_history_messages(
            "desktop:local-user:persona:p1", rows_only_yesterday, now=t_morning
        )
        self.assertEqual(len(msgs2), 1)
        self.assertIn("时间分隔", tail_gap2)
        self.assertIn("已跨天", tail_gap2)
        self.assertIn("9 小时 47 分钟", tail_gap2)

        t_same_1 = datetime(2026, 12, 4, 8, 20, 0).timestamp()
        t_same_2 = datetime(2026, 12, 4, 8, 25, 0).timestamp()
        msgs3, tail_gap3 = chatlog.build_desktop_history_messages(
            "desktop:local-user:persona:p1",
            [
                {"role": "user", "content": "早", "ts": t_same_1, "kind": "text"},
                {"role": "assistant", "content": "早呀", "ts": t_same_2, "kind": "reply"},
            ],
            now=t_morning,
        )
        self.assertNotIn("时间分隔", msgs3[1]["content"])
        self.assertEqual(tail_gap3, "")

    def test_system_monitor_brief_reality_snapshot(self) -> None:
        from core import system_monitor

        system_monitor.clear_reality_cache()
        fake_psutil = SimpleNamespace(
            boot_time=lambda: 1000.0,
            cpu_percent=lambda interval=None: 12.5,
            virtual_memory=lambda: SimpleNamespace(percent=46.0),
            sensors_battery=lambda: SimpleNamespace(percent=82.0, power_plugged=True),
        )
        with patch.object(system_monitor, "psutil", fake_psutil):
            snap = system_monitor.brief_reality_snapshot(now_ts=1300.0)
        self.assertIn("【此刻电脑客观实况】", snap)
        self.assertIn("已开机约 5 分钟", snap)
        self.assertIn("CPU 12.5%", snap)
        self.assertIn("内存 46.0%", snap)
        self.assertIn("负载平稳", snap)
        self.assertIn("电量 82%", snap)
        self.assertIn("严禁凭空编造", snap)

    def test_life_cmd_excludes_yesterday_chat_from_today_prompt(self) -> None:
        from core import chatlog, companion_context, config, deepseek, life, system_monitor
        from plugins import life_cmd

        captured: list[dict] = []

        async def fake_chat_text(messages, **_kw):
            captured.append(json.loads(messages[1]["content"]))
            return json.dumps({
                "now": "晨间刚开机，安静待命",
                "schedule": [{"slot": "dawn", "plan": "刚醒来伸个懒腰，陪在桌面边上"}],
            }, ensure_ascii=False)

        t_yest = datetime(2026, 12, 3, 22, 45, 0).timestamp()
        t_today = datetime(2026, 12, 4, 8, 35, 0).timestamp()
        orig_life_file = life.FILE
        try:
            life.FILE = self.data_dir / "life.json"
            with patch.object(life, "_today", return_value="2026-12-04"), \
                 patch.object(life_cmd, "_persona_times", return_value=("09:00", "20:30")), \
                 patch.object(life_cmd, "datetime") as mock_dt, \
                 patch.object(config, "API_KEY", "k-test"), \
                 patch.object(companion_context, "yesterday_diary_hint", return_value=""), \
                 patch.object(system_monitor, "brief_reality_snapshot", return_value="【此刻电脑客观实况】已开机约 3 分钟"), \
                 patch.object(chatlog, "recent", return_value=[
                     {"role": "assistant", "content": "昨晚机箱热风暖透了", "ts": t_yest},
                     {"role": "user", "content": "今天早八上课", "ts": t_today},
                 ]), \
                 patch.object(deepseek, "chat_text", side_effect=fake_chat_text):
                mock_dt.now.return_value = datetime(2026, 12, 4, 8, 36, 0)
                mock_dt.fromtimestamp = datetime.fromtimestamp
                asyncio.run(life_cmd._generate_today_locked("上午更新", persona="p1"))
        finally:
            life.FILE = orig_life_file

        self.assertEqual(len(captured), 1)
        today_chats = "\n".join(captured[0]["今天和用户最近的双边对话"])
        self.assertIn("今天早八上课", today_chats)
        self.assertNotIn("昨晚机箱热风", today_chats)
        self.assertIn("已开机约 3 分钟", captured[0]["此刻电脑实况"])

    def test_proactive_message_gates_stale_yesterday_context(self) -> None:
        from core import chatlog, companion_proactive, life, system_monitor

        captured_prompts: list[list[dict]] = []

        async def fake_model(messages, **_kw):
            captured_prompts.append(messages)
            return "早安，新的一天开始啦，上课顺利。"

        orig_state = companion_proactive.STATE_FILE
        orig_life = life.FILE
        try:
            companion_proactive.STATE_FILE = self.data_dir / "proactive.json"
            life.FILE = self.data_dir / "life.json"
            t_yest = datetime(2026, 12, 3, 22, 45, 0).timestamp()
            t_now = datetime(2026, 12, 4, 8, 32, 0).timestamp()
            with patch.object(chatlog, "recent", return_value=[
                {"role": "assistant", "content": "昨晚风扇呼呼转", "ts": t_yest},
            ]), patch.object(system_monitor, "brief_reality_snapshot", return_value="【此刻电脑客观实况】已开机约 2 分钟"):
                res = asyncio.run(companion_proactive.maybe_speak(
                    "p1",
                    trigger="manual_test",
                    scope="desktop:local-user:persona:p1",
                    now_ts=t_now,
                    dt=datetime(2026, 12, 4, 8, 32, 0),
                    model_call=fake_model,
                ))
            self.assertEqual(res["action"], "speak")
            user_prompt = captured_prompts[0][1]["content"]
            self.assertIn("2026-12-04 08:32", user_prompt)
            self.assertIn("已跨天", user_prompt)
            self.assertNotIn("昨晚风扇呼呼转", user_prompt)
            self.assertNotIn("最近刚聊过的内容", user_prompt)

            t_recent = datetime(2026, 12, 4, 8, 22, 0).timestamp()
            with patch.object(chatlog, "recent", return_value=[
                {"role": "assistant", "content": "昨晚风扇呼呼转", "ts": t_yest},
                {"role": "user", "content": "刚打开课件准备听课", "ts": t_recent},
            ]), patch.object(system_monitor, "brief_reality_snapshot", return_value="【此刻电脑客观实况】已开机约 12 分钟"):
                res2 = asyncio.run(companion_proactive.maybe_speak(
                    "p1",
                    trigger="manual_test",
                    scope="desktop:local-user:persona:p1",
                    now_ts=t_now + 3600,
                    dt=datetime(2026, 12, 4, 9, 32, 0),
                    model_call=fake_model,
                ))
            self.assertEqual(res2["action"], "speak")
            user_prompt2 = captured_prompts[1][1]["content"]
            self.assertIn("最近刚聊过的内容", user_prompt2)
            self.assertIn("刚打开课件准备听课", user_prompt2)
            self.assertNotIn("昨晚风扇呼呼转", user_prompt2)
        finally:
            companion_proactive.STATE_FILE = orig_state
            life.FILE = orig_life

    def test_reminder_reply_bypasses_memory_guard_claim(self):
        from core import desktop_memory, desktop_reminders, reminders

        orig_file = reminders.FILE
        try:
            reminders.FILE = self.data_dir / "reminders.json"
            reminders.reload()
            raw = (
                "记下了，每天22:55准时喊你。\n"
                '<desktop_reminder>{"action":"create","when":"每天 22:55","text":"关灯睡觉"}</desktop_reminder>'
            )
            with patch.object(reminders, "enabled", return_value=True):
                cleaned, receipt = desktop_reminders.extract_and_apply(
                    "desktop:local-user:persona:p1",
                    raw,
                )
            self.assertTrue(receipt and receipt.get("ok"))
            self.assertNotIn("<desktop_reminder", cleaned)
            self.assertIn("记下了", cleaned)
            # Without the desktop_app reminder bypass, guard_claim would rewrite "记下了" into a disclaimer
            self.assertIn("本轮没有执行长期记忆保存", desktop_memory.guard_claim(cleaned))

            desktop_app_src = (ENGINE_DIR / "plugins" / "desktop_app.py").read_text(encoding="utf-8")
            self.assertIn('if not memory_command and not (reminder_receipt and reminder_receipt.get("ok")):', desktop_app_src)
        finally:
            reminders.FILE = orig_file
            reminders.reload()


if __name__ == "__main__":
    unittest.main()
