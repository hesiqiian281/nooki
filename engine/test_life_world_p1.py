"""P1 tests for DeclarativeSmartObject, DeskReader, Shelf, MemoDraft, Daily Consolidation, and Read-Only MCP."""
from __future__ import annotations

import asyncio
import contextlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class LifeWorldP1Tests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import life_world, life_world_mcp, life_world_objects, life_world_plugins

        self.lw = life_world
        self.lwo = life_world_objects
        self.lwp = life_world_plugins
        self.lwm = life_world_mcp

        self._orig_db = life_world.DB_PATH
        self._orig_desk = life_world_objects.HER_DESK_DIR
        self._orig_plugins = life_world_plugins.PLUGINS_DIR
        self._orig_mcp = life_world_mcp.MCP_CONFIG_FILE

        life_world.DB_PATH = self.data_dir / "life_world.db"
        life_world_objects.HER_DESK_DIR = self.data_dir / "her_desk"
        life_world_plugins.PLUGINS_DIR = self.data_dir / "life_plugins"
        life_world_mcp.MCP_CONFIG_FILE = self.data_dir / "life_world_mcp.json"

    def tearDown(self) -> None:
        self.lw.shutdown_subscribers()
        asyncio.run(self.lwm.shutdown_all())
        self.lw.DB_PATH = self._orig_db
        self.lwo.HER_DESK_DIR = self._orig_desk
        self.lwp.PLUGINS_DIR = self._orig_plugins
        self.lwm.MCP_CONFIG_FILE = self._orig_mcp
        self._tmp.cleanup()

    def test_declarative_mod_validation_rejects_energy_and_isolates_bad_mods(self) -> None:
        bad_spec = {
            "schema_version": 1,
            "id": "bad_cat",
            "name": "测试猫",
            "location": "home:balcony",
            "affordances": [{"id": "feed", "label": "喂食", "energy_cost": 5, "cooldown_min": 60}],
        }
        ok, errs, _ = self.lwp.validate_object_spec(bad_spec)
        self.assertFalse(ok)
        self.assertTrue(any("energy_cost" in e for e in errs))

        good_dir = self.lwp.PLUGINS_DIR / "balcony_orange_cat"
        good_dir.mkdir(parents=True, exist_ok=True)
        (good_dir / "object.json").write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "id": "balcony_orange_cat",
                    "name": "阳台橘猫",
                    "location": "home:balcony",
                    "sprite_tag": "pet_cat",
                    "palette_preset": "orange_tabby",
                    "vars": {"hunger": 40, "affinity": 10},
                    "affordances": [
                        {
                            "id": "feed_fish",
                            "label": "喂小鱼干",
                            "satisfies": {"curiosity": 0.4},
                            "fatigue_delta": 0.04,
                            "cooldown_min": 120,
                            "effects": {"hunger": "+35", "affinity": "+3"},
                        }
                    ],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )

        broken_dir = self.lwp.PLUGINS_DIR / "broken_mod"
        broken_dir.mkdir(parents=True, exist_ok=True)
        (broken_dir / "object.json").write_text("{not valid json", encoding="utf-8")

        catalog = self.lwo.registry_catalog()
        ids = {o["object_id"] for o in catalog["objects"]}
        self.assertIn("balcony_orange_cat", ids)
        self.assertEqual(len(catalog["plugin_errors"]), 1)

        res = asyncio.run(self.lw.execute_object_action("p_mod1111", "balcony_orange_cat", "feed_fish", now_ts=1000.0))
        self.assertTrue(res["ok"])
        vars_after = res["state"]["object_vars"]["balcony_orange_cat"]
        self.assertEqual(vars_after["hunger"], 75)
        self.assertEqual(vars_after["affinity"], 13)

    def test_desk_reader_shelf_boomerang_and_memo_draft(self) -> None:
        desk_dir = self.lwo.HER_DESK_DIR
        desk_dir.mkdir(parents=True, exist_ok=True)
        (desk_dir / "novel.md").write_text("# 第一章 启程\n" + ("这是测试小说正文内容。" * 220), encoding="utf-8")

        aid = "p_read2222"
        r1 = asyncio.run(self.lw.execute_object_action(aid, "home:desk_reader", "read_local_doc", now_ts=2000.0))
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["artifact_ref"], "her_desk://novel.md")
        arc = r1["state"]["ongoing_arcs"]["desk_read:novel.md"]
        self.assertEqual(arc["status"], "active")
        self.assertEqual(arc["offset"], 1600)
        self.assertEqual(arc["chapter"], "第一章 启程")

        r2 = asyncio.run(self.lw.execute_object_action(aid, "home:desk_reader", "read_local_doc", now_ts=5000.0))
        self.assertEqual(r2["state"]["ongoing_arcs"]["desk_read:novel.md"]["status"], "completed")
        self.assertEqual(r2["state"]["ongoing_arcs"]["desk_read:novel.md"]["progress_pct"], 100)

        # Shelf collectible boomerang
        self.lw.add_shelf_item(aid, "旧车票", note="去年秋游留下的纪念", source="chat", artifact_ref="https://example.com/ticket", ts=5100.0)
        s_res = asyncio.run(self.lw.execute_object_action(aid, "home:shelf", "browse_shelf", now_ts=5200.0))
        self.assertTrue(s_res["ok"])
        self.assertIn("旧车票", s_res["summary"])
        self.assertEqual(s_res["state"]["shelf_items"][0]["last_recalled_ts"], 5200.0)

        # Unsent memo draft
        d_res = asyncio.run(self.lw.execute_object_action(aid, "home:wall", "jot_unsent_draft", now_ts=5300.0))
        self.assertTrue(d_res["ok"])
        self.assertEqual(len(d_res["state"]["unsent_drafts"]), 1)

    def test_daily_consolidation_uses_independent_cursor_and_feeds_l1(self) -> None:
        aid = "p_cons3333"
        self.lw.append_event(
            aid,
            "life_action_done",
            {"object_id": "home:window", "action_id": "observe_weather", "location": "home:window", "summary": "早上看到外面下起了小雨"},
            ts=6000.0,
        )

        async def fake_model(messages):
            return "今天早上看着窗外下了小雨，一直在小屋里安静待着。"

        c_res = asyncio.run(self.lw.run_daily_consolidation(aid, day="2026-12-06", now_ts=6500.0, model_call=fake_model))
        self.assertTrue(c_res["ok"])
        self.assertTrue(c_res["consolidated"])
        self.assertEqual(len(c_res["state"]["daily_memories"]), 1)

        l1_block = self.lw.build_brain_l1_context(aid, now_ts=6600.0)
        self.assertIn("L1 稳定记忆", l1_block)
        self.assertIn("小雨", l1_block)

        # Running consolidation again without new events is a clean no-op
        c_res2 = asyncio.run(self.lw.run_daily_consolidation(aid, day="2026-12-06", now_ts=6700.0, model_call=fake_model))
        self.assertFalse(c_res2["consolidated"])
        self.assertEqual(c_res2["reason"], "no_new_events")

        with contextlib.closing(sqlite3.connect(str(self.lw.DB_PATH))) as conn:
            ev_cols = [r[1] for r in conn.execute("PRAGMA table_info(events)").fetchall()]
            self.assertNotIn("consumed_by_brain", ev_cols)

    def test_mcp_readonly_allowlist_remote_http_and_stdio_reap(self) -> None:
        self.lwm.save_servers(
            [
                {
                    "id": "bangumi_ro",
                    "name": "Bangumi 日历",
                    "transport": "http",
                    "url": "https://mcp.example.com/rpc",
                    "allowed_tools": ["get_today_anime", "delete_all"],  # delete_all stripped on save
                }
            ]
        )

        async def fake_post(url, body, headers):
            return {"jsonrpc": "2.0", "id": body["id"], "result": {"content": [{"type": "text", "text": "今日新番：葬送的芙莉莲"}], "artifact_ref": "https://bgm.tv/"}}

        ok_res = asyncio.run(self.lwm.call_tool("bangumi_ro", "get_today_anime", {}, http_post=fake_post))
        self.assertTrue(ok_res["ok"])
        self.assertIn("芙莉莲", ok_res["text"])

        blocked_res = asyncio.run(self.lwm.call_tool("bangumi_ro", "write_file", {}, http_post=fake_post))
        self.assertFalse(blocked_res["ok"])
        self.assertIn("只读", blocked_res["human_note"])

        async def fail_post(url, body, headers):
            raise TimeoutError("timed out")

        err_res = asyncio.run(self.lwm.call_tool("bangumi_ro", "get_today_anime", {}, http_post=fail_post))
        self.assertFalse(err_res["ok"])
        self.assertIn("卡", err_res["human_note"])

        # Stdio idle reaper after 60s
        class DummyProc:
            returncode = None
            terminated = False

            def terminate(self):
                self.terminated = True
                self.returncode = 0

        dummy = DummyProc()
        self.lwm._STDIO_POOL._pool["local_dummy"] = {"proc": dummy, "last_used_ts": 1000.0, "ttl": 60.0}
        self.assertEqual(self.lwm.reap_idle(now_ts=1030.0), 0)
        self.assertFalse(dummy.terminated)
        self.assertEqual(self.lwm.reap_idle(now_ts=1065.0), 1)
        self.assertTrue(dummy.terminated)


if __name__ == "__main__":
    unittest.main()
