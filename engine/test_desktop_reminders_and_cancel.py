"""Unit tests for #1 chat agent cancel action and #2 desktop reminders (flexible parsing + due polling)."""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from core import agent_dispatch, chatlog, config, desktop_reminders, jsonstore, personas, reminders, runtime  # noqa: E402

A = "p_12345678"
SCOPE = f"desktop:local-user:persona:{A}"


class AgentCancelDispatchTests(unittest.TestCase):
    def test_cancel_action_with_empty_prompt_and_session_validation(self) -> None:
        raw = '好，这就帮你先停下来。<agent_task>{"action":"cancel","sessionId":"proj_1","confidence":"high","prompt":""}</agent_task>'
        cleaned, task = agent_dispatch.extract_agent_task(raw, valid_session_ids={"proj_1", "proj_2"})
        self.assertEqual(cleaned, "好，这就帮你先停下来。")
        self.assertIsNotNone(task)
        self.assertEqual(task["action"], "cancel")
        self.assertEqual(task["sessionId"], "proj_1")

        # Empty prose falls back to _DEFAULT_CANCEL_REPLY; unknown sessionId is stripped instead of clarified.
        raw_only_tag = '<agent_task>{"action":"cancel","sessionId":"bogus","confidence":"low","prompt":""}</agent_task>'
        cleaned2, task2 = agent_dispatch.extract_agent_task(raw_only_tag, valid_session_ids={"proj_1"})
        self.assertEqual(cleaned2, agent_dispatch._DEFAULT_CANCEL_REPLY)
        self.assertEqual(task2["action"], "cancel")
        self.assertEqual(task2["sessionId"], "")


class DesktopReminderTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self._tmp.name)
        self._orig = {
            "rem_file": reminders.FILE,
            "rem_cache": reminders._cache,
            "chat_file": chatlog.FILE,
            "chat_cache": chatlog._cache,
            "rt_file": runtime.FILE,
            "rt_cache": runtime._cache,
            "p_file": personas.FILE,
            "p_cache": personas._cache,
            "shared": os.environ.get("WHALE_SHARED_SETTINGS"),
        }
        reminders.FILE = self.dir / "reminders.json"
        reminders._cache = None
        chatlog.FILE = self.dir / "chatlog.json"
        chatlog._cache = None
        runtime.FILE = self.dir / "runtime.json"
        runtime._cache = {"feature.reminder": True}
        personas.FILE = self.dir / "personas.json"
        personas._cache = {"current": A, "bindings": {SCOPE: A}, "items": [{"id": A, "name": "鲸鱼娘"}]}
        os.environ.pop("WHALE_SHARED_SETTINGS", None)

    def tearDown(self) -> None:
        reminders.FILE = self._orig["rem_file"]
        reminders._cache = self._orig["rem_cache"]
        chatlog.FILE = self._orig["chat_file"]
        chatlog._cache = self._orig["chat_cache"]
        runtime.FILE = self._orig["rt_file"]
        runtime._cache = self._orig["rt_cache"]
        personas.FILE = self._orig["p_file"]
        personas._cache = self._orig["p_cache"]
        if self._orig["shared"] is not None:
            os.environ["WHALE_SHARED_SETTINGS"] = self._orig["shared"]
        self._tmp.cleanup()

    def test_flexible_when_parsing_daily_weekly_relative_and_night_cue(self) -> None:
        now = datetime(2026, 12, 2, 22, 44, 0)
        self.assertEqual(
            desktop_reminders.parse_when_flexible("以后10点55", text_hint="去关灯", now=now),
            {"kind": "daily", "time": "22:55"},
        )
        self.assertEqual(
            desktop_reminders.parse_when_flexible("每天 22:55", now=now),
            {"kind": "daily", "time": "22:55"},
        )
        self.assertEqual(
            desktop_reminders.parse_when_flexible("每周三 15:00", now=now),
            {"kind": "weekly", "days": [2], "time": "15:00"},
        )
        self.assertEqual(
            desktop_reminders.parse_when_flexible("明天 08:30", text_hint="上早课", now=now),
            {"kind": "once", "at": "2026-12-03T08:30"},
        )
        rel = desktop_reminders.parse_when_flexible("半小时后", now=now)
        self.assertEqual(rel, {"kind": "once", "at": "2026-12-02T23:14"})

    def test_extract_create_list_remove_and_code_fence_ignore(self) -> None:
        now = datetime(2026, 12, 2, 22, 44, 0)
        fenced = '这是格式示例：\n```xml\n<desktop_reminder>{"action":"create","when":"每天 22:55","text":"关灯"}</desktop_reminder>\n```'
        c_fenced, r_fenced = desktop_reminders.extract_and_apply(SCOPE, fenced, now=now)
        self.assertEqual(c_fenced, fenced)
        self.assertIsNone(r_fenced)

        ok_reply = '好的，交给我啦！<desktop_reminder>{"action":"create","when":"以后10点55","text":"去关灯"}</desktop_reminder>'
        cleaned, receipt = desktop_reminders.extract_and_apply(SCOPE, ok_reply, now=now)
        self.assertTrue(receipt["ok"])
        self.assertEqual(receipt["kind"], "daily")
        self.assertIn("已登记本机提醒", cleaned)
        self.assertEqual(len(reminders.items(SCOPE)), 1)

        listed_text, listed_rc = desktop_reminders.extract_and_apply(SCOPE, '<desktop_reminder>{"action":"list"}</desktop_reminder>', now=now)
        self.assertEqual(listed_rc["count"], 1)
        self.assertIn("去关灯", listed_text)

        bad_text, bad_rc = desktop_reminders.extract_and_apply(SCOPE, '好啊<desktop_reminder>{"action":"create","when":"过一阵子","text":"喝水"}</desktop_reminder>', now=now)
        self.assertFalse(bad_rc["ok"])
        self.assertIn("未登记提醒", bad_text)

        rm_text, rm_rc = desktop_reminders.extract_and_apply(SCOPE, '<desktop_reminder>{"action":"remove","keyword":"关灯"}</desktop_reminder>', now=now)
        self.assertEqual(rm_rc["removed"], 1)
        self.assertIn("已取消 1 条提醒", rm_text)

    def test_poll_due_desktop_fires_once_per_occurrence_and_writes_chatlog(self) -> None:
        now = datetime(2026, 12, 2, 22, 50, 0)
        with jsonstore.lock_for(reminders.FILE):
            reminders.add(SCOPE, "去关灯", {"kind": "daily", "time": "22:55"})
        self.assertEqual(desktop_reminders.poll_due_desktop(now=now), [])

        due_now = now + timedelta(minutes=6)
        with patch.object(config, "CHATLOG_ENABLED", True):
            fired = desktop_reminders.poll_due_desktop(now=due_now)
            self.assertEqual(len(fired), 1)
            self.assertEqual(fired[0]["persona_id"], A)
            self.assertIn("去关灯", fired[0]["text"])
            # Same occurrence must not double-fire
            self.assertEqual(desktop_reminders.poll_due_desktop(now=due_now + timedelta(seconds=20)), [])
            rows = chatlog.recent(SCOPE, limit=10, for_model=False, include_meta=True)
            self.assertTrue(any((r.get("meta") or {}).get("desktop_reminder_id") == fired[0]["reminder_id"] for r in rows))


if __name__ == "__main__":
    unittest.main()
