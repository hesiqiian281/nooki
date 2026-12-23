"""Tests for idle Python memory trimming and desktop-only QQ plugin skipping."""
from __future__ import annotations

import ast
import sqlite3
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

import sys

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))

from core.life_world_store import LifeWorldService  # noqa: E402
from core.memory_trim import trim_engine_memory  # noqa: E402


class MemoryTrimTests(unittest.TestCase):
    def test_trim_engine_memory_returns_ok_and_shrinks_active_sqlite(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            db_path = Path(td) / "life_world.db"
            svc = LifeWorldService(
                db_path_getter=lambda: db_path,
                reduce_fn=lambda state, event: state,
                default_state_fn=lambda pid: {"persona_id": pid},
                priority_mode_fn=lambda state, now: "idle",
                norm_actor_fn=lambda x: str(x or ""),
            )
            try:
                # Initially no connection open -> shrink returns False safely.
                self.assertFalse(svc.shrink_memory())
                svc._conn = sqlite3.connect(str(db_path))
                self.assertTrue(svc.shrink_memory())

                fake_lw = types.SimpleNamespace(_store=svc)
                with mock.patch.dict(sys.modules, {"core.life_world": fake_lw}):
                    res = trim_engine_memory(trim_working_set=False)
                self.assertTrue(res["ok"])
                self.assertGreaterEqual(res["sqlite_shrunk"], 1)
                self.assertFalse(res["win_trimmed"])
            finally:
                svc.close_connections()

    def test_bot_qq_only_plugins_never_overlap_desktop_core_plugins(self) -> None:
        bot_src = (ENGINE_DIR / "bot.py").read_text(encoding="utf-8")
        tree = ast.parse(bot_src)
        qq_only = None
        for node in tree.body:
            if isinstance(node, ast.Assign):
                for tgt in node.targets:
                    if isinstance(tgt, ast.Name) and tgt.id == "_QQ_ONLY_PLUGINS":
                        qq_only = ast.literal_eval(node.value.args[0])
        self.assertIsNotNone(qq_only, "_QQ_ONLY_PLUGINS must be defined in engine/bot.py")
        must_keep = {
            "console",
            "desktop_app",
            "desktop_life_routes",
            "desktop_screen_routes",
            "deepseek_chat",
            "life_cmd",
            "memory_cmd",
            "proactive",
            "promise_cmd",
            "relation_cmd",
            "reminder_cmd",
            "sticker_cmd",
            "voice_cmd",
            "web_search_cmd",
            "self_view",
            "persona_cmd",
            "diary_cmd",
            "feed_cmd",
            "housekeep",
        }
        self.assertEqual(set(qq_only) & must_keep, set())
        self.assertGreaterEqual(len(qq_only), 20)

    def test_memory_trim_route_registered_and_auth_guarded(self) -> None:
        src = (ENGINE_DIR / "plugins" / "desktop_screen_routes.py").read_text(encoding="utf-8")
        self.assertIn('"/app/api/system/memory-trim"', src)
        idx = src.index("async def _system_memory_trim(")
        self.assertIn("if not h._authorized(request):", src[idx : idx + 350])


if __name__ == "__main__":
    unittest.main()
