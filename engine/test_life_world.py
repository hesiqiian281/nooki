"""P0 tests for core.life_world & core.life_world_objects (V2.2 Event Sourcing + Utility AI)."""
from __future__ import annotations

import asyncio
import contextlib
import math
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class LifeWorldTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import feed, life, life_world, life_world_objects, personas, surf

        self.lw = life_world
        self.lwo = life_world_objects
        self.surf = surf
        self.life = life

        self._orig_db = life_world.DB_PATH
        self._orig_surf = surf.FILE
        self._orig_life = life.FILE
        self._orig_personas = personas.FILE
        self._orig_feed = feed.FILE

        life_world.DB_PATH = self.data_dir / "life_world.db"
        surf.FILE = self.data_dir / "surf.json"
        life.FILE = self.data_dir / "life.json"
        personas.FILE = self.data_dir / "personas.json"
        feed.FILE = self.data_dir / "feed.json"
        surf.reload()
        life.reset_runtime_cache()
        feed.reload()

    def tearDown(self) -> None:
        self.lw.shutdown_subscribers()
        from core import feed, personas

        self.lw.DB_PATH = self._orig_db
        self.surf.FILE = self._orig_surf
        self.life.FILE = self._orig_life
        personas.FILE = self._orig_personas
        feed.FILE = self._orig_feed
        self.surf.reload()
        self.life.reset_runtime_cache()
        feed.reload()
        self._tmp.cleanup()

    def test_sqlite_schema_immutability_and_cursor_separation(self) -> None:
        res = self.lw.append_event("p_11112222", "tick", {"reason": "init"}, ts=1000.0)
        self.assertGreater(res["id"], 0)
        self.lw.service.advance_cursor("brain_chat:p_11112222", res["id"], ts=1001.0)
        self.assertEqual(self.lw.service.get_cursor("brain_chat:p_11112222"), res["id"])

        with contextlib.closing(sqlite3.connect(str(self.lw.DB_PATH))) as conn:
            ev_cols = [r[1] for r in conn.execute("PRAGMA table_info(events)").fetchall()]
            snap_cols = [r[1] for r in conn.execute("PRAGMA table_info(state_snapshot)").fetchall()]
            cur_cols = [r[1] for r in conn.execute("PRAGMA table_info(consumer_cursors)").fetchall()]

        self.assertEqual(ev_cols, ["id", "ts", "actor_id", "event_type", "payload_json", "artifact_ref"])
        self.assertNotIn("consumed_by_brain", ev_cols)
        self.assertEqual(snap_cols, ["actor_id", "last_event_id", "state_json", "updated_ts"])
        self.assertEqual(cur_cols, ["consumer_name", "last_event_id", "updated_ts"])

    def test_snapshot_incremental_replay_equivalence(self) -> None:
        aid = "p_aaaabbbb"
        self.lw.append_event(aid, "tick", {}, ts=1000.0)
        self.lw.append_event(aid, "work_started", {"task_id": "t1", "title": "修复打包脚本"}, ts=1010.0)
        self.lw.append_event(aid, "work_finished", {"task_id": "t1", "title": "修复打包脚本", "step_count": 4, "status": "completed"}, ts=1200.0)
        self.lw.append_event(aid, "user_chat", {"text_len": 12}, ts=1250.0)
        self.lw.append_event(aid, "mood_signal_updated", {"emotion": "joy", "label": "开心", "valence": 0.45, "arousal": 0.6}, ts=1251.0)

        inc_state = self.lw.get_state(aid, now_ts=1260.0)
        events = self.lw.service.list_events(aid)
        full_state = self.lw.reduce_state(None, events, actor_id=aid)

        self.assertEqual(inc_state["drives"], full_state["drives"])
        self.assertEqual(inc_state["scene"], full_state["scene"])
        self.assertEqual(inc_state["location"], full_state["location"])
        self.assertEqual(inc_state["activity_log"], full_state["activity_log"])
        self.assertEqual(inc_state["mood"]["emotion"], "joy")

    def test_priority_locks_work_and_chat_active_and_task_dedup(self) -> None:
        aid = "p_ccccdddd"
        objs = self.lwo.default_registry()
        self.lw.append_event(aid, "tick", {}, ts=1000.0)
        self.lw.append_event(aid, "work_started", {"task_id": "t_9", "title": "写测试"}, ts=1020.0)
        st_work = self.lw.get_state(aid, now_ts=1030.0)
        self.assertEqual(st_work["priority_mode"], "work")
        self.assertEqual(st_work["location"], "home:desk")
        self.assertEqual(st_work["activity_state"], "working")

        ranked_work = self.lw.evaluate_utility(st_work, objs, 1030.0)
        self.assertEqual(ranked_work[0]["action_id"], "silence")
        for c in ranked_work[1:]:
            self.assertEqual(c["blocked_reason"], "work_active")
            self.assertEqual(c["score"], float("-inf"))

        # Heavy task raises fatigue above 0.62 -> shifts to sofa resting; duplicate task_id is ignored
        self.lw.append_event(aid, "work_finished", {"task_id": "t_9", "title": "写测试", "step_count": 15, "status": "completed"}, ts=1200.0)
        st_done = self.lw.get_state(aid, now_ts=1205.0)
        f_after_first = st_done["drives"]["fatigue"]
        self.assertGreaterEqual(f_after_first, 0.62)
        self.assertEqual(st_done["location"], "home:sofa")
        self.assertEqual(st_done["activity_state"], "resting")

        self.lw.append_event(aid, "work_finished", {"task_id": "t_9", "title": "写测试", "step_count": 15, "status": "completed"}, ts=1210.0)
        st_dup = self.lw.get_state(aid, now_ts=1215.0)
        self.assertEqual(st_dup["drives"]["fatigue"], f_after_first)
        self.assertEqual(len(st_dup["activity_log"]), 1)

        # User chat within 12 minutes blocks cross-scene town:cafe actions
        self.lw.append_event(aid, "user_chat", {"text_len": 10}, ts=2000.0)
        st_chat = self.lw.get_state(aid, now_ts=2100.0)
        self.assertEqual(st_chat["priority_mode"], "chat_active")
        ranked_chat = self.lw.evaluate_utility(st_chat, objs, 2100.0)
        cafe_row = next(r for r in ranked_chat if r["object_id"] == "town:cafe")
        self.assertEqual(cafe_row["blocked_reason"], "chat_active_home_only")
        self.assertEqual(cafe_row["score"], float("-inf"))

    def test_single_fatigue_axis_cooldown_and_offline_catchup(self) -> None:
        aid = "p_eeeeffff"
        objs = self.lwo.default_registry()
        self.lw.append_event(aid, "tick", {}, ts=1000.0)
        st = self.lw.get_state(aid, now_ts=1000.0)
        self.assertNotIn("energy", st["drives"])
        self.assertIn("fatigue", st["drives"])

        # Cooldown acts strictly as -inf gate
        asyncio.run(self.lw.execute_object_action(aid, "home:desk", "tidy_desk", now_ts=1050.0, registry=objs))
        st_cd = self.lw.get_state(aid, now_ts=1100.0)
        ranked_cd = self.lw.evaluate_utility(st_cd, objs, 1100.0)
        desk_row = next(r for r in ranked_cd if r["object_id"] == "home:desk")
        self.assertEqual(desk_row["blocked_reason"], "cooldown")
        self.assertEqual(desk_row["score"], float("-inf"))

        # Offline 10h catch-up adjusts drives mathematically without fabricating weather or news
        self.lw.append_event(aid, "tick", {"reason": "catchup"}, ts=1050.0 + 36000.0)
        st_late = self.lw.get_state(aid, now_ts=1050.0 + 36000.0)
        self.assertGreater(st_late["drives"]["curiosity"], st_cd["drives"]["curiosity"])
        self.assertEqual(len(st_late["activity_log"]), 1)

        ranked_late = self.lw.evaluate_utility(st_late, objs, 1050.0 + 36000.0)
        desk_late = next(r for r in ranked_late if r["object_id"] == "home:desk")
        self.assertEqual(desk_late["blocked_reason"], "")
        self.assertTrue(math.isfinite(desk_late["score"]))

    def test_cafe_surf_object_and_window_weather_object(self) -> None:
        aid = "p_12341234"
        rss_payload = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Pixel Agents Release Notes</title>
            <link>https://example.com/pixel-agents</link>
            <description>Lightweight HTML5 canvas pixel office update.</description>
            <pubDate>Sun, 06 Dec 2026 10:00:00 +0800</pubDate>
          </item>
        </channel></rss>"""

        async def fake_fetch(url: str):
            return 200, "application/rss+xml", rss_payload

        asyncio.run(self.surf.refresh_feed(scope=f"desktop:local-user:persona:{aid}", persona_id=aid, fetcher=fake_fetch))
        objs = self.lwo.default_registry()

        cafe_res = asyncio.run(self.lw.execute_object_action(aid, "town:cafe", "browse_hot_topics", now_ts=2000.0, registry=objs, allow_llm=False))
        self.assertTrue(cafe_res["ok"])
        self.assertEqual(cafe_res["artifact_ref"], "https://example.com/pixel-agents")
        self.assertEqual(cafe_res["state"]["scene"], "town")
        self.assertEqual(cafe_res["state"]["location"], "town:cafe")

        async def fake_weather_ok(url: str):
            return {"current": {"temperature_2m": 14.2, "weather_code": 61}}

        w_res = asyncio.run(self.lw.execute_object_action(aid, "home:window", "observe_weather", now_ts=3000.0, registry=objs, http_get=fake_weather_ok))
        self.assertTrue(w_res["ok"])
        self.assertTrue(w_res["state"]["weather"]["is_rain"])
        self.assertEqual(w_res["state"]["weather"]["temp_c"], 14.2)

        async def fake_weather_fail(url: str):
            raise TimeoutError("network timeout")

        w_err = asyncio.run(self.lw.execute_object_action(aid, "home:window", "observe_weather", now_ts=4000.0, registry=objs, http_get=fake_weather_fail))
        self.assertTrue(w_err["ok"])
        self.assertIn("窗", w_err["summary"])
        self.assertNotIn("Traceback", w_err["summary"])

    def test_l2_brain_context_and_cursor_advancement(self) -> None:
        aid = "p_55556666"
        objs = self.lwo.default_registry()

        async def fake_weather(url: str):
            return {"current": {"temperature_2m": 21.0, "weather_code": 0}}

        asyncio.run(self.lw.execute_object_action(aid, "home:window", "observe_weather", now_ts=5000.0, registry=objs, http_get=fake_weather))
        block1, cursor1 = self.lw.build_brain_l2_context(aid, now_ts=5010.0)
        self.assertIn("未向对方提过的真实经历增量", block1)
        self.assertIn("晴朗", block1)
        self.assertGreater(cursor1, 0)

        self.lw.mark_brain_consumed(aid, cursor1, ts=5020.0)
        block2, _ = self.lw.build_brain_l2_context(aid, now_ts=5030.0)
        self.assertNotIn("未向对方提过的真实经历增量", block2)
        self.assertIn("禁止编造", block2)

    def test_sqlite_connection_reuse_snapshot_cache_and_path_swap(self) -> None:
        aid = "p_pool0001"
        self.lw.close_connections()
        base_connects = self.lw.service._connect_count
        base_inits = self.lw.service._schema_init_count

        self.lw.append_event(aid, "tick", {"reason": "init"}, ts=1000.0)
        for offset in range(1, 8):
            st = self.lw.get_state(aid, now_ts=1000.0 + offset)
            self.assertEqual(st["actor_id"], aid)
        self.lw.service.list_events(aid)

        stats = self.lw.get_storage_stats(aid)
        self.assertEqual(stats["connect_count"], base_connects + 1)
        self.assertEqual(stats["schema_init_count"], base_inits + 1)
        self.assertEqual(stats["event_count"], 1)

        # Hot-swapping DB_PATH closes old connection and opens new DB cleanly
        alt_db = self.data_dir / "life_world_alt.db"
        self.lw.DB_PATH = alt_db
        alt_stats = self.lw.get_storage_stats(aid)
        self.assertEqual(alt_stats["event_count"], 0)
        self.assertEqual(alt_stats["connect_count"], base_connects + 2)

    def test_silent_tick_avoids_db_bloat_and_persists_at_checkpoint(self) -> None:
        aid = "p_tick0002"
        # First tick seeds initial last_tick_ts
        r0 = asyncio.run(self.lw.run_life_tick(aid, now_ts=10000.0, registry={}, allow_llm=False))
        self.assertTrue(r0["ok"])
        self.assertFalse(r0["acted"])
        self.assertTrue(r0["persisted_tick"])
        self.assertEqual(self.lw.get_storage_stats(aid)["tick_count"], 1)

        # Repeated silent ticks within 30 min must NOT insert into events table
        r1 = asyncio.run(self.lw.run_life_tick(aid, now_ts=10300.0, registry={}, allow_llm=False))
        r2 = asyncio.run(self.lw.run_life_tick(aid, now_ts=10900.0, registry={}, allow_llm=False))
        self.assertFalse(r1["persisted_tick"])
        self.assertFalse(r2["persisted_tick"])
        self.assertGreater(r2["state"]["drives"]["curiosity"], r0["state"]["drives"]["curiosity"])
        self.assertEqual(self.lw.get_storage_stats(aid)["tick_count"], 1)

        # Crossing 30 min checkpoint persists 1 tick cleanly
        r3 = asyncio.run(self.lw.run_life_tick(aid, now_ts=11900.0, registry={}, allow_llm=False))
        self.assertTrue(r3["persisted_tick"])
        self.assertEqual(self.lw.get_storage_stats(aid)["tick_count"], 2)

    def test_compact_redundant_ticks_respects_cursors_and_preserves_narrative(self) -> None:
        aid = "p_comp0003"
        e1 = self.lw.append_event(aid, "life_action_done", {"summary": "泡了杯热茶", "location": "home:desk"}, ts=1000.0)
        for i in range(6):
            self.lw.append_event(aid, "tick", {"reason": "heartbeat"}, ts=1100.0 + i * 60.0)
        e2 = self.lw.append_event(aid, "life_action_done", {"summary": "去窗边看云", "location": "home:window"}, ts=2000.0)

        # Cursor still at e1 -> cannot delete ticks after e1!
        self.lw.service.advance_cursor(f"brain_chat:{aid}", e1["id"], ts=1010.0)
        c_blocked = self.lw.compact_redundant_ticks(aid, keep_recent=1)
        self.assertEqual(c_blocked["deleted"], 0)

        # Advance cursor past e2 -> middle 4 of 6 consecutive ticks safely compacted, endpoints + narrative intact
        self.lw.service.advance_cursor(f"brain_chat:{aid}", e2["id"], ts=2010.0)
        c_done = self.lw.compact_redundant_ticks(aid, keep_recent=1)
        self.assertEqual(c_done["deleted"], 4)
        remaining = self.lw.service.list_events(aid)
        self.assertEqual([ev["event_type"] for ev in remaining], ["life_action_done", "tick", "tick", "life_action_done"])

    def test_maybe_auto_consolidate_triggers_only_across_calendar_days(self) -> None:
        aid = "p_auto0004"
        day1_ts = 1796520000.0  # 2026-12-06 UTC / Asia/Shanghai
        same_day_ts = day1_ts + 3600.0
        next_day_ts = day1_ts + 90000.0

        self.lw.append_event(
            aid,
            "life_action_done",
            {"object_id": "town:cafe", "action_id": "browse_hot_topics", "location": "town:cafe", "summary": "在街角咖啡馆刷到了新消息"},
            ts=day1_ts,
        )

        # Same day: do not auto-consolidate yet
        r_same = asyncio.run(self.lw.maybe_auto_consolidate(aid, now_ts=same_day_ts, allow_llm=False))
        self.assertFalse(r_same["consolidated"])
        self.assertEqual(r_same["reason"], "same_day_only")

        # Next day: auto-consolidate previous day into L1 daily_memories without LLM
        r_next = asyncio.run(self.lw.maybe_auto_consolidate(aid, now_ts=next_day_ts, allow_llm=False))
        self.assertTrue(r_next["ok"])
        self.assertTrue(r_next["consolidated"])
        self.assertEqual(len(r_next["state"]["daily_memories"]), 1)
        self.assertIn("咖啡馆", self.lw.build_brain_l1_context(aid, now_ts=next_day_ts + 60.0))

        # Running again is a clean no-op
        r_again = asyncio.run(self.lw.maybe_auto_consolidate(aid, now_ts=next_day_ts + 120.0, allow_llm=False))
        self.assertFalse(r_again["consolidated"])
        self.assertEqual(r_again["reason"], "no_new_events")

    def test_phase1_soft_utility_schedule_weather_fatigue_and_novelty_magnet(self) -> None:
        from core import life_world_sandbox as lws
        from core import life_world_theater as lwt

        base_ts = 1798000000.0
        clear_state = {
            "scene": "home",
            "activity_state": "idle",
            "fatigue": 20.0,
            "weather": {"condition": "clear", "is_rain": False, "is_snow": False, "timezone": "Asia/Shanghai"},
            "sandbox": {"structures": []},
        }

        # 1. Across 60 time buckets, home landmark dominates while cross-visit & outdoor whims naturally appear
        scenes_seen: list[str] = []
        home_hits = 0
        for b in range(60):
            pick = lwt.compute_soft_utility_choice("claude", clear_state, base_ts, bucket_override=1000 + b)
            scenes_seen.append(pick["scene"])
            if pick["scene"] == "library":
                home_hits += 1
        self.assertGreaterEqual(home_hits, 20, "home landmark should hold ~55% share")
        self.assertGreater(len(set(scenes_seen)), 2, "cross-shop & outdoor whims must appear naturally")

        # 2. Bad weather (heavy rain) suppresses outdoor choices strongly (0.05x/0.15x)
        rain_state = {
            **clear_state,
            "weather": {"condition": "rain", "is_rain": True, "intensity": "heavy", "is_snow": False, "timezone": "Asia/Shanghai"},
        }
        outdoor_in_rain = 0
        for b in range(60):
            pick = lwt.compute_soft_utility_choice("grok", rain_state, base_ts, bucket_override=2000 + b)
            if pick["scene"] in ("town", "west_peninsula", "sandbox"):
                outdoor_in_rain += 1
        self.assertLessEqual(outdoor_in_rain, 4, "heavy rain should drive residents almost exclusively indoors")

        # 3. High fatigue boosts cozy home landmark weight
        tired_state = {**clear_state, "fatigue": 85.0}
        tired_home = sum(
            1 for b in range(60)
            if lwt.compute_soft_utility_choice("qwen", tired_state, base_ts, bucket_override=3000 + b)["scene"] == "teashop"
        )
        fresh_home = sum(
            1 for b in range(60)
            if lwt.compute_soft_utility_choice("qwen", clear_state, base_ts, bucket_override=3000 + b)["scene"] == "teashop"
        )
        self.assertGreaterEqual(tired_home, fresh_home)

        # 4. Sandbox place_structure records placed_at & triggers 24h Novelty Magnet (and expires after >24h!)
        sb_res = lws.compute_sandbox_op(
            lws.default_sandbox_state("blank_meadow"),
            "place_structure",
            {"blueprint": "onsen_pavilion", "name": "星夜露天温泉", "tx": 20, "ty": 18},
            now_ts=base_ts,
        )
        self.assertTrue(sb_res["ok"])
        placed = sb_res["sandbox"]["structures"][-1]
        self.assertAlmostEqual(float(placed["placed_at"]), base_ts, places=1)

        nov_state = {**clear_state, "sandbox": sb_res["sandbox"]}
        nov_hits = sum(
            1 for b in range(60)
            if lwt.compute_soft_utility_choice("grok", nov_state, base_ts + 3600.0, bucket_override=4000 + b).get("novelty_target")
        )
        self.assertGreaterEqual(nov_hits, 10, "new <24h sandbox structure must attract novelty curiosity")

        expired_hits = sum(
            1 for b in range(60)
            if lwt.compute_soft_utility_choice("grok", nov_state, base_ts + 90000.0, bucket_override=4000 + b).get("novelty_target")
        )
        self.assertEqual(expired_hits, 0, "novelty magnet must expire after 24 hours")

    def test_phase2_duo_chat_safe_context_hook_and_interject_continuation(self) -> None:
        from core import life_world_theater as lwt

        aid = "p_thp2001"
        t0 = 1798100000.0

        # 1. Safe Context Hook stays <=40 chars and contains zero private titles
        hook_kind, hook_text = lwt.build_safe_context_hook(
            {"weather": {"label": "小雪", "is_snow": True, "timezone": "Asia/Shanghai"}},
            t0,
            seed="test_hook",
        )
        self.assertTrue(hook_kind in ("weather", "surf", "town_change", "desktop"))
        self.assertGreater(len(hook_text), 2)
        self.assertLessEqual(len(hook_text), 40)

        # 2. duo_chat keeps exact 2 participants in their real scene (teashop, NOT hardcoded town!)
        duo_res = asyncio.run(
            self.lw.trigger_theater(
                aid,
                trigger_kind="auto",
                location="teashop:booths",
                participants=["qwen", "grok"],
                mode="duo_chat",
                force=True,
                now_ts=t0,
                allow_llm=False,
            )
        )
        self.assertTrue(duo_res["ok"] and duo_res["triggered"])
        th = duo_res["theater"]
        self.assertEqual(th["scene"], "teashop")
        self.assertEqual(th["participants"], ["qwen", "grok"])
        self.assertTrue(3 <= len(th["beats"]) <= 5)

        # 3. Mid-stream interject continuation halts old script, writes Append-Only theater_interject_reply, updates bonds & replays identically
        cont_res = asyncio.run(
            self.lw.interject_theater_continue(
                aid,
                scene_id=th["scene_id"],
                user_line="我也想喝全糖去冰珍珠奶茶！",
                played_beats=th["beats"][:1],
                location="teashop:booths",
                participants=["qwen", "grok"],
                now_ts=t0 + 15.0,
                allow_llm=False,
            )
        )
        self.assertTrue(cont_res["ok"])
        rep_th = cont_res["theater"]
        self.assertTrue(rep_th["active"] and rep_th["interject_reply"])
        self.assertEqual(rep_th["scene"], "teashop")
        self.assertEqual(rep_th["user_line"], "我也想喝全糖去冰珍珠奶茶！")
        self.assertTrue(2 <= len(rep_th["beats"]) <= 3)

        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["active_theater"]["scene_id"], rep_th["scene_id"])
        self.assertTrue(any("全糖去冰" in m for m in replayed["neighbor_bonds"]["qwen"]["memories"]))

    def test_phase3_desktop_reaction_signals_privacy_and_sanitization(self):
        from unittest.mock import patch
        from core import system_monitor as sm

        # 1. Private/chat window must NEVER leak process name, raw title, or fullscreen state
        fake_private = {
            "category": "private",
            "process": "wechat.exe",
            "title": "Top Secret Chat",
            "label": "",
            "is_gaming": False,
            "hwnd": 12345,
        }
        with patch.object(sm, "probe_foreground_activity", return_value=fake_private), \
             patch.object(sm, "_is_win32_window_fullscreen", return_value=True), \
             patch.object(sm, "_is_win32_d3d_fullscreen", return_value=False):
            sig = sm.probe_desktop_reaction_signals()
        self.assertTrue(sig["ok"])
        self.assertEqual(sig["category"], "private")
        self.assertEqual(sig["process"], "")
        self.assertEqual(sig["game_name"], "")
        self.assertFalse(sig["is_window_fullscreen"])
        self.assertNotIn("title", sig)

        # 2. _GAME_RULES game extracts clean game_name without brackets/prefix
        fake_game = {
            "category": "game",
            "process": "yuanshen.exe",
            "label": "正在玩《原神》",
            "is_gaming": True,
            "hwnd": 22222,
        }
        with patch.object(sm, "probe_foreground_activity", return_value=fake_game), \
             patch.object(sm, "_is_win32_window_fullscreen", return_value=True), \
             patch.object(sm, "_is_win32_d3d_fullscreen", return_value=True):
            sig_g = sm.probe_desktop_reaction_signals()
        self.assertTrue(sig_g["is_gaming"])
        self.assertEqual(sig_g["game_name"], "原神")
        self.assertTrue(sig_g["is_window_fullscreen"])

        # 3. Video player vs browser flags
        fake_vlc = {
            "category": "media",
            "process": "PotPlayerMini64.exe",
            "label": "在看视频或听音乐",
            "is_gaming": False,
            "hwnd": 33333,
        }
        with patch.object(sm, "probe_foreground_activity", return_value=fake_vlc), \
             patch.object(sm, "_is_win32_window_fullscreen", return_value=True), \
             patch.object(sm, "_is_win32_d3d_fullscreen", return_value=False):
            sig_v = sm.probe_desktop_reaction_signals()
        self.assertTrue(sig_v["is_video_player"])
        self.assertFalse(sig_v["is_browser"])
        self.assertTrue(sig_v["is_window_fullscreen"])


if __name__ == "__main__":
    unittest.main()
