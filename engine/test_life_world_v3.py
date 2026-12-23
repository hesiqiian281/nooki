"""V3 tests: foreground game/app awareness, deterministic shop/bag/shelf economy, and declarative Mod creation."""
from __future__ import annotations

import asyncio
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class LifeWorldV3Tests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import companion_proactive, life_world, life_world_plugins, runtime, system_monitor

        self.lw = life_world
        self.lwp = life_world_plugins
        self.sm = system_monitor
        self.cp = companion_proactive
        self.rt = runtime

        self._orig_db = life_world.DB_PATH
        self._orig_plugins = life_world_plugins.PLUGINS_DIR
        self._orig_cp = companion_proactive.STATE_FILE
        life_world.DB_PATH = self.data_dir / "life_world.db"
        life_world_plugins.PLUGINS_DIR = self.data_dir / "life_plugins"
        companion_proactive.STATE_FILE = self.data_dir / "proactive.json"
        system_monitor.clear_reality_cache()

    def tearDown(self) -> None:
        self.lw.shutdown_subscribers()
        self.lw.DB_PATH = self._orig_db
        self.lwp.PLUGINS_DIR = self._orig_plugins
        self.cp.STATE_FILE = self._orig_cp
        self.sm.clear_reality_cache()
        self._tmp.cleanup()

    def test_foreground_activity_classifier_and_privacy_redaction(self) -> None:
        df = self.sm.classify_foreground_activity("DeltaForceClient-Win64-Shipping.exe", "Delta Force")
        self.assertEqual(df["label"], "正在玩《三角洲行动》")
        self.assertTrue(df["is_gaming"])

        code = self.sm.classify_foreground_activity("Code.exe", "life_world.py - Visual Studio Code")
        self.assertEqual(code["label"], "在用开发工具写代码")
        self.assertFalse(code["is_gaming"])

        wx = self.sm.classify_foreground_activity("WeChat.exe", "张三的私密聊天")
        self.assertEqual(wx["label"], "在看聊天软件")
        self.assertNotIn("张三", wx["label"])

        bank = self.sm.classify_foreground_activity("chrome.exe", "个人网银登录 - 支付宝")
        self.assertEqual(bank["category"], "private")
        self.assertEqual(bank["label"], "")

        bili = self.sm.classify_foreground_activity("msedge.exe", "星露谷物语实况 - 哔哩哔哩")
        self.assertEqual(bili["label"], "在看 B 站")

    def test_proactive_suppresses_quiet_checkin_while_gaming(self) -> None:
        with mock.patch.object(
            self.sm,
            "probe_foreground_activity",
            return_value={"label": "正在玩《三角洲行动》", "category": "game", "is_gaming": True, "process": "DeltaForceClient.exe"},
        ):
            res = asyncio.run(
                self.cp.maybe_speak(
                    persona_id="p_11112222",
                    trigger="quiet_checkin",
                    now_ts=1796550000.0,
                )
            )
            self.assertTrue(res["ok"])
            self.assertEqual(res["action"], "skip")
            self.assertEqual(res["reason"], "gaming_focus_mute")

    def test_deterministic_shop_buy_and_gift_to_shelf(self) -> None:
        aid = "p_88889999"
        catalog = self.lw.get_shop_catalog()
        self.assertGreaterEqual(len(catalog), 8)

        buy_res = self.lw.buy_shop_item(aid, "plush_whale", ts=1000.0)
        self.assertTrue(buy_res["ok"])
        st1 = buy_res["state"]
        self.assertEqual(st1["coins"], 120 - 35)
        self.assertEqual(len(st1["inventory"]), 1)
        inv_id = st1["inventory"][0]["inv_id"]

        gift_res = self.lw.gift_inventory_item(aid, inv_id, note="摆在书架C位！", ts=1010.0)
        self.assertTrue(gift_res["ok"])
        st2 = gift_res["state"]
        self.assertEqual(len(st2["inventory"]), 0)
        self.assertEqual(len(st2["shelf_items"]), 1)
        self.assertEqual(st2["shelf_items"][0]["icon"], "whale")
        self.assertEqual(st2["shelf_items"][0]["note"], "摆在书架C位！")

        # Deterministic full replay equivalence
        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["coins"], st2["coins"])
        self.assertEqual(replayed["inventory"], st2["inventory"])
        self.assertEqual(replayed["shelf_items"], st2["shelf_items"])

    def test_create_declarative_mod_writes_and_loads_safely(self) -> None:
        bad_ok, bad_errs, _ = self.lwp.create_declarative_mod(
            {
                "schema_version": 1,
                "id": "bad_energy_mod",
                "name": "错误Mod",
                "location": "home:sofa",
                "affordances": [{"id": "a1", "label": "测试", "energy_cost": 10}],
            },
            plugins_dir=self.data_dir / "life_plugins",
        )
        self.assertFalse(bad_ok)
        self.assertTrue(any("energy_cost" in e for e in bad_errs))

        ok, errs, norm = self.lwp.create_declarative_mod(
            {
                "schema_version": 1,
                "id": "orange_cat",
                "name": "客厅橘猫",
                "location": "home:sofa",
                "sprite_tag": "pet_cat",
                "palette_preset": "orange_tabby",
                "affordances": [{"id": "pet", "label": "撸橘猫", "fatigue_delta": -0.1, "cooldown_min": 30}],
            },
            plugins_dir=self.data_dir / "life_plugins",
        )
        self.assertTrue(ok, errs)
        self.assertEqual(norm["id"], "orange_cat")
        loaded, load_errs = self.lwp.load_declarative_objects(self.data_dir / "life_plugins")
        self.assertEqual(load_errs, [])
        self.assertIn("orange_cat", loaded)

    def test_weather_city_location_geocoding_and_vpn_mismatch_guard(self) -> None:
        from core import life_world_objects as lwo

        orig_loc = self.rt.get(lwo._RT_WEATHER_LOCATION, None)
        try:
            saved = lwo.save_weather_location(
                {"city": "东京", "admin": "东京都", "country": "日本", "lat": 35.6762, "lon": 139.6503, "timezone": "Asia/Tokyo"}
            )
            self.assertEqual(saved["city"], "东京")
            self.assertEqual(saved["timezone"], "Asia/Tokyo")

            captured_urls: list[str] = []

            async def fake_weather(url: str):
                captured_urls.append(url)
                return {"current": {"temperature_2m": 12.4, "weather_code": 71}}

            snap = asyncio.run(lwo.WindowWeatherObject().perceive({}, http_get=fake_weather))
            self.assertTrue(snap["ok"])
            self.assertIn("35.6762", captured_urls[0])
            self.assertIn("Asia%2FTokyo", captured_urls[0])
            self.assertEqual(snap["weather"]["city"], "东京")
            self.assertTrue(snap["weather"]["is_snow"])

            async def fake_geo(url: str):
                return {
                    "results": [
                        {"name": "成都市", "admin1": "四川省", "country": "中国", "latitude": 30.657, "longitude": 104.066, "timezone": "Asia/Shanghai"}
                    ]
                }

            cities = asyncio.run(lwo.search_weather_cities("成都", http_get=fake_geo))
            self.assertEqual(len(cities), 1)
            self.assertEqual(cities[0]["city"], "成都市")

            async def fake_ip_vpn(url: str):
                return {
                    "success": True,
                    "city": "Los Angeles",
                    "region": "California",
                    "country": "United States",
                    "latitude": 34.05,
                    "longitude": -118.24,
                    "timezone": {"id": "America/Los_Angeles"},
                }

            det = asyncio.run(lwo.auto_detect_weather_location(system_tz="Asia/Tokyo", http_get=fake_ip_vpn))
            self.assertTrue(det["ok"])
            self.assertTrue(det["mismatch"])
            self.assertIn("代理", det["warning"])
        finally:
            self.rt.put(lwo._RT_WEATHER_LOCATION, orig_loc)

    def test_phase1_starter_templates_and_four_archetypes_deterministic_replay(self) -> None:
        pdir = self.data_dir / "life_plugins"
        tpls = self.lwp.list_starter_templates(plugins_dir=pdir)
        self.assertEqual(len(tpls), 4)
        self.assertTrue(all(not t["installed"] for t in tpls))

        # 1. Install all 4 official starter templates
        for tpl_id in ("east_berry_farm", "riverside_fishing", "north_crystal_mine", "south_cloud_ranch"):
            ok, errs, norm = self.lwp.install_starter_template(tpl_id, plugins_dir=pdir)
            self.assertTrue(ok, f"{tpl_id} failed: {errs}")
            self.assertEqual(norm["schema_version"], 2)

        tpls_after = self.lwp.list_starter_templates(plugins_dir=pdir)
        self.assertTrue(all(t["installed"] for t in tpls_after))

        # 2. Archetype 1: plot_grid (plant -> water -> water -> harvest + coins + bag + replay!)
        aid = "p_phase101"
        r1 = asyncio.run(self.lw.execute_object_action(aid, "east_berry_farm", "plant_water"))
        self.assertTrue(r1["ok"])
        self.assertEqual(r1["state"]["object_vars"]["east_berry_farm"]["stages"], "222111")
        r2 = asyncio.run(self.lw.execute_object_action(aid, "east_berry_farm", "plant_water"))
        self.assertEqual(r2["state"]["object_vars"]["east_berry_farm"]["stages"], "333222")
        coins_before = r2["state"]["coins"]
        r3 = asyncio.run(self.lw.execute_object_action(aid, "east_berry_farm", "harvest"))
        self.assertTrue(r3["ok"])
        self.assertGreater(r3["state"]["coins"], coins_before)
        self.assertEqual(r3["state"]["object_vars"]["east_berry_farm"]["stages"], "000222")
        self.assertGreaterEqual(len(r3["state"]["inventory"]), 1)

        # 3. Archetype 2: timed_gather (riverside_fishing & north_crystal_mine)
        r_fish = asyncio.run(self.lw.execute_object_action(aid, "riverside_fishing", "cast_line"))
        self.assertTrue(r_fish["ok"])
        self.assertIn("钓鱼", r_fish["summary"])

        # 4. Archetype 3: companion_pet (feed_pet -> collect_produce)
        r_feed = asyncio.run(self.lw.execute_object_action(aid, "south_cloud_ranch", "feed_pet"))
        self.assertTrue(r_feed["ok"])
        self.assertGreater(r_feed["state"]["object_vars"]["south_cloud_ranch"]["affinity"], 20)
        coins_pre_wool = r_feed["state"]["coins"]
        r_wool = asyncio.run(self.lw.execute_object_action(aid, "south_cloud_ranch", "collect_produce"))
        self.assertTrue(r_wool["ok"])
        self.assertEqual(r_wool["state"]["coins"], coins_pre_wool + 24)

        # 5. Archetype 4: shop_stall (custom gacha stall on plot:market_stall_1 with cost_coins!)
        ok_stall, errs_stall, _ = self.lwp.create_declarative_mod(
            {
                "schema_version": 2,
                "id": "retro_gacha",
                "name": "复古扭蛋摊",
                "location": "plot:market_stall_1",
                "archetype": "shop_stall",
                "sprite_tag": "gacha_machine",
                "palette_preset": "sakura_pink",
                "gameplay": {
                    "verb": "扭蛋",
                    "cost_coins": 15,
                    "loot_table": [
                        {"id": "mini_whale", "title": "迷你蓝鲸挂件", "weight": 100, "coins": 0, "icon": "whale", "to_bag": True},
                    ],
                },
                "affordances": [{"id": "draw", "label": "扭一次蛋", "fatigue_delta": -0.05, "cooldown_min": 5}],
            },
            plugins_dir=pdir,
        )
        self.assertTrue(ok_stall, errs_stall)
        coins_pre_gacha = r_wool["state"]["coins"]
        bag_pre_gacha = len(r_wool["state"]["inventory"])
        r_gacha = asyncio.run(self.lw.execute_object_action(aid, "retro_gacha", "draw"))
        self.assertTrue(r_gacha["ok"])
        self.assertEqual(r_gacha["state"]["coins"], coins_pre_gacha - 15)
        self.assertEqual(len(r_gacha["state"]["inventory"]), bag_pre_gacha + 1)

        # 6. Full deterministic replay equivalence across all 4 archetypes!
        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["coins"], r_gacha["state"]["coins"])
        self.assertEqual(replayed["inventory"], r_gacha["state"]["inventory"])
        self.assertEqual(replayed["object_vars"], r_gacha["state"]["object_vars"])

    def test_chat_choreography_workstation_greenhouse_bottles_and_polaroids(self) -> None:
        orig_pol = self.lw.POLAROIDS_DIR
        self.lw.POLAROIDS_DIR = self.data_dir / "life_polaroids"
        try:
            aid = "p_phase202"
            # 1. Chat-to-world live choreography: delivering hot barley tea to user's workstation!
            ev = self.lw.on_chat_reply_choreography(
                aid,
                "可以你帮我放电脑那里吧，我还在改配置",
                "热大麦茶放你手边了，自己小心点别抬手给碰翻了，本鲸可不负责擦键盘。",
                ts=2000.0,
            )
            self.assertIsNotNone(ev)
            st1 = ev["state"]
            self.assertEqual(st1["location"], "home:player_desk")
            self.assertEqual(len(st1["player_desk_items"]), 1)
            self.assertEqual(st1["player_desk_items"][0]["label"], "热大麦茶")
            self.assertIn("热大麦茶", st1["choreography"]["emote"])

            prop_id = st1["player_desk_items"][0]["prop_id"]
            cons = self.lw.consume_player_desk_item(aid, prop_id, ts=2020.0)
            self.assertTrue(cons["ok"])
            self.assertEqual(len(cons["state"]["player_desk_items"]), 0)
            self.assertEqual(cons["state"]["coins"], 125)

            # 2. Focus Greenhouse: start -> complete -> permanent flower + 30 coins
            f_start = self.lw.start_focus_session(aid, title="收尾配置", duration_min=25, ts=2100.0)
            self.assertTrue(f_start["ok"])
            self.assertTrue(f_start["state"]["focus_session"]["active"])
            f_done = self.lw.complete_focus_session(aid, ts=2200.0)
            self.assertTrue(f_done["ok"])
            self.assertFalse(f_done["state"]["focus_session"]["active"])
            self.assertEqual(len(f_done["state"]["greenhouse_flowers"]), 1)
            self.assertEqual(f_done["state"]["coins"], 155)

            # 3. Drift Bottles Pier: throw time capsule -> pick washes it back -> pick traveler letter
            b_th = self.lw.throw_drift_bottle(aid, "希望明天代码一遍过！", delay_hours=0.0, ts=2300.0)
            self.assertTrue(b_th["ok"])
            b_p1 = self.lw.pick_drift_bottle(aid, ts=2310.0)
            self.assertTrue(b_p1["ok"])
            self.assertEqual(b_p1["bottle"]["kind"], "time_capsule")
            self.assertIn("代码一遍过", b_p1["bottle"]["text"])
            b_p2 = self.lw.pick_drift_bottle(aid, ts=2320.0)
            self.assertTrue(b_p2["ok"])
            self.assertEqual(len(b_p2["state"]["drift_bottles"]["collected"]), 2)
            self.assertEqual(b_p2["state"]["coins"], 171)

            # 4. Pixel Polaroids: rejects garbage, saves real PNG & reads data URL cleanly
            bad_pol = self.lw.save_polaroid_snapshot(aid, "data:image/jpeg;base64,abc", caption="bad", ts=2400.0)
            self.assertFalse(bad_pol["ok"])
            import base64
            import io
            from PIL import Image

            buf = io.BytesIO()
            Image.new("RGBA", (32, 32), (91, 181, 207, 255)).save(buf, format="PNG")
            valid_url = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
            good_pol = self.lw.save_polaroid_snapshot(aid, valid_url, caption="晚间改配置·热大麦茶", scene="home", ts=2410.0)
            self.assertTrue(good_pol["ok"], good_pol)
            pid = good_pol["photo_id"]
            self.assertEqual(self.lw.read_polaroid_data_url(pid), valid_url)
            self.assertEqual(len(good_pol["state"]["polaroids"]), 1)

            # 5. Deterministic full replay equivalence for ALL Phase 2 events!
            events = self.lw.service.list_events(aid)
            replayed = self.lw.reduce_state(None, events, actor_id=aid)
            self.assertEqual(replayed["coins"], good_pol["state"]["coins"])
            self.assertEqual(replayed["greenhouse_flowers"], good_pol["state"]["greenhouse_flowers"])
            self.assertEqual(replayed["drift_bottles"], good_pol["state"]["drift_bottles"])
            self.assertEqual(replayed["polaroids"], good_pol["state"]["polaroids"])
        finally:
            self.lw.POLAROIDS_DIR = orig_pol

    def test_stage_a_dual_actor_independence_invite_and_dynamic_plots(self) -> None:
        aid = "p_stage_a_301"
        pdir = self.data_dir / "life_plugins"

        # 1. Dynamic arbitrary plot:<slug> + visual_preset validation works cleanly!
        onsen_spec = {
            "schema_version": 2,
            "id": "open_air_onsen",
            "name": "溪谷露天温泉",
            "location": "plot:my_hot_spring",
            "visual_preset": "pond",
            "size": "medium",
            "archetype": "shop_stall",
            "sprite_tag": "tea_cart",
            "palette_preset": "sea_teal",
            "gameplay": {
                "verb": "泡一泡山谷温泉",
                "cost_coins": 0,
                "loot_table": [
                    {"id": "onsen_egg", "title": "温泉溏心蛋", "weight": 100, "coins": 12, "icon": "cake"},
                ],
            },
            "affordances": [{"id": "soak", "label": "泡温泉", "fatigue_delta": -0.2, "cooldown_min": 10}],
        }
        ok_v, errs_v, norm_v = self.lwp.validate_object_spec(onsen_spec)
        self.assertTrue(ok_v, errs_v)
        self.assertEqual(norm_v["visual_preset"], "pond")
        ok_c, errs_c, created = self.lwp.create_declarative_mod(onsen_spec, plugins_dir=pdir)
        self.assertTrue(ok_c, errs_c)
        self.assertEqual(created["scene"], "sandbox")
        self.assertEqual(created["visual_preset"], "pond")

        # Install berry farm starter template too (now routed cleanly into East Valley Sandbox!)
        ok_f, errs_f, farm_norm = self.lwp.install_starter_template("east_berry_farm", plugins_dir=pdir)
        self.assertTrue(ok_f, errs_f)
        self.assertEqual(farm_norm["scene"], "sandbox")

        # 2. Establish companion's baseline state
        st0 = self.lw.get_state(aid)
        orig_scene = st0["scene"]
        orig_loc = st0["location"]
        orig_fatigue = st0["drives"]["fatigue"]
        orig_bubble = st0["bubble"]
        orig_coins = st0["coins"]

        # 3. Player farms, soaks at custom dynamic plot & picks drift bottle:
        #    MUST NEVER teleport, tire, or overwrite companion's scene/location/bubble!
        r_farm = asyncio.run(
            self.lw.execute_object_action(aid, "east_berry_farm", "plant_water", performed_by="player")
        )
        self.assertTrue(r_farm["ok"], r_farm)
        self.assertEqual(r_farm["performed_by"], "player")
        self.assertEqual(r_farm["state"]["scene"], orig_scene)
        self.assertEqual(r_farm["state"]["location"], orig_loc)
        self.assertEqual(r_farm["state"]["drives"]["fatigue"], orig_fatigue)
        self.assertEqual(r_farm["state"]["bubble"], orig_bubble)
        self.assertEqual(r_farm["state"]["object_vars"]["east_berry_farm"]["stages"], "222111")

        r_onsen = asyncio.run(
            self.lw.execute_object_action(aid, "open_air_onsen", "soak", performed_by="player")
        )
        self.assertTrue(r_onsen["ok"], r_onsen)
        self.assertEqual(r_onsen["state"]["scene"], orig_scene)
        self.assertEqual(r_onsen["state"]["location"], orig_loc)
        self.assertEqual(r_onsen["state"]["coins"], orig_coins + 12)

        b_pick = self.lw.pick_drift_bottle(aid, ts=3100.0)
        self.assertTrue(b_pick["ok"])
        self.assertEqual(b_pick["state"]["scene"], orig_scene)
        self.assertEqual(b_pick["state"]["location"], orig_loc)
        self.assertEqual(b_pick["state"]["coins"], orig_coins + 20)

        # 4. L2 brain context clearly distinguishes player's deeds as third-person observer facts!
        l2_ctx, _max_id = self.lw.build_brain_l2_context(aid)
        self.assertIn("主人刚刚在小镇的动态", l2_ctx)
        self.assertIn("温泉溏心蛋", l2_ctx)

        # 5. Explicit invite DOES move companion to any of the 4 worlds (e.g. sandbox / west_peninsula)!
        inv = self.lw.invite_companion_to(aid, "sandbox", "plot:my_hot_spring", label="溪谷露天温泉", ts=3200.0)
        self.assertTrue(inv["ok"], inv)
        self.assertEqual(inv["state"]["scene"], "sandbox")
        self.assertEqual(inv["state"]["location"], "plot:my_hot_spring")
        self.assertIn("溪谷露天温泉", inv["state"]["bubble"])

        # 6. Full deterministic replay equivalence across player actions + invite!
        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["scene"], "sandbox")
        self.assertEqual(replayed["location"], "plot:my_hot_spring")
        self.assertEqual(replayed["coins"], inv["state"]["coins"])
        self.assertEqual(replayed["object_vars"], inv["state"]["object_vars"])

    def test_stage1_world_expansion_sandbox_build_ops_and_replay(self) -> None:
        aid = "p_stage1_sb_401"
        st0 = self.lw.get_state(aid)
        orig_scene = st0["scene"]
        orig_loc = st0["location"]
        self.assertEqual(st0["sandbox"]["preset"], "wild_valley")

        # 1. Protected West Entrance Archway guard rejects blocking structures!
        bad_entry = self.lw.apply_sandbox_op(
            aid,
            "place_structure",
            {"blueprint": "cottage", "tx": 4, "ty": 15},
            ts=4001.0,
        )
        self.assertFalse(bad_entry["ok"])

        # 2. Agent-friendly semantic placement ("auto"), connect_path (BFS), and surround_fence!
        r_auto = self.lw.apply_sandbox_op(
            aid,
            "place_structure",
            {"sid": "st_onsen_auto", "blueprint": "onsen_pavilion", "name": "山谷温泉亭", "tx": "auto", "zone": "east"},
            ts=4005.0,
        )
        self.assertTrue(r_auto["ok"], r_auto)
        placed = next(s for s in r_auto["state"]["sandbox"]["structures"] if s["sid"] == "st_onsen_auto")
        self.assertGreaterEqual(placed["tx"], 4)

        # Overlap rejection against newly placed structure!
        bad_overlap = self.lw.apply_sandbox_op(
            aid,
            "place_structure",
            {"blueprint": "windmill", "tx": placed["tx"], "ty": placed["ty"]},
            ts=4006.0,
        )
        self.assertFalse(bad_overlap["ok"])

        # Auto-connect path from entrance -> st_onsen_auto & surround with wood fence!
        r_path = self.lw.apply_sandbox_op(
            aid,
            "connect_path",
            {"from": "entrance", "to": "st_onsen_auto", "style": "cobble"},
            ts=4010.0,
        )
        self.assertTrue(r_path["ok"], r_path)
        self.assertTrue(any(v == "cobble" for v in r_path["state"]["sandbox"]["tiles"].values()))

        r_fence = self.lw.apply_sandbox_op(
            aid,
            "surround_fence",
            {"target": "st_onsen_auto", "style": "wood"},
            ts=4015.0,
        )
        self.assertTrue(r_fence["ok"], r_fence)
        self.assertTrue(len(r_fence["state"]["sandbox"]["fences"]) >= 12)

        # 3. Brush painting, moving a Mod, and switching presets!
        r_paint = self.lw.apply_sandbox_op(
            aid,
            "paint_tiles",
            {"cells": [[12, 12], [13, 12], [14, 12]], "tile": "wood"},
            ts=4020.0,
        )
        self.assertTrue(r_paint["ok"])
        self.assertEqual(r_paint["state"]["sandbox"]["tiles"]["12,12"], "wood")

        r_mod = self.lw.apply_sandbox_op(
            aid,
            "move_mod",
            {"mod_id": "east_berry_farm", "tx": 15, "ty": 19, "w": 6, "h": 5},
            ts=4025.0,
        )
        self.assertTrue(r_mod["ok"], r_mod)
        self.assertEqual(r_mod["state"]["sandbox"]["mod_placements"]["east_berry_farm"]["tx"], 15)

        # Verify true 4-way S->E->N->W rotation (with w/h swap) for BOTH buildings & directional props!
        r_rot_bldg = self.lw.apply_sandbox_op(aid, "rotate_structure", {"sid": "st_onsen_auto"}, ts=4026.0)
        self.assertTrue(r_rot_bldg["ok"], r_rot_bldg)
        onsen_e = next(s for s in r_rot_bldg["state"]["sandbox"]["structures"] if s["sid"] == "st_onsen_auto")
        self.assertEqual(onsen_e.get("rot"), 90)
        r_pergola = self.lw.apply_sandbox_op(
            aid,
            "place_structure",
            {"sid": "st_pergola_rot", "blueprint": "rose_pergola", "tx": 44, "ty": 20, "rot": 90},
            ts=4026.5,
        )
        self.assertTrue(r_pergola["ok"], r_pergola)
        p_row = next(s for s in r_pergola["state"]["sandbox"]["structures"] if s["sid"] == "st_pergola_rot")
        self.assertEqual((p_row["w"], p_row["h"], p_row.get("rot")), (2, 3, 90))
        r_bench = self.lw.apply_sandbox_op(
            aid,
            "place_structure",
            {"sid": "st_bench_rot", "blueprint": "prop_bench", "tx": 40, "ty": 20, "rot": 90},
            ts=4027.0,
        )
        self.assertTrue(r_bench["ok"], r_bench)
        b_row = next(s for s in r_bench["state"]["sandbox"]["structures"] if s["sid"] == "st_bench_rot")
        self.assertEqual((b_row["w"], b_row["h"], b_row.get("rot")), (1, 2, 90))
        r_bench_rot = self.lw.apply_sandbox_op(aid, "rotate_structure", {"sid": "st_bench_rot"}, ts=4028.0)
        self.assertTrue(r_bench_rot["ok"], r_bench_rot)
        b_row2 = next(s for s in r_bench_rot["state"]["sandbox"]["structures"] if s["sid"] == "st_bench_rot")
        self.assertEqual((b_row2["w"], b_row2["h"], b_row2.get("rot")), (2, 1, 180))

        # Dual-actor independence: none of the player's sandbox building moved Whale Maid!
        self.assertEqual(r_mod["state"]["scene"], orig_scene)
        self.assertEqual(r_mod["state"]["location"], orig_loc)

        # 4. Multi-scene invite to West Lighthouse Peninsula!
        inv_west = self.lw.invite_companion_to(aid, "west_peninsula", "west:stargaze_deck", label="观星木露台", ts=4030.0)
        self.assertTrue(inv_west["ok"], inv_west)
        self.assertEqual(inv_west["state"]["scene"], "west_peninsula")
        self.assertEqual(inv_west["state"]["location"], "west:stargaze_deck")

        # 5. Preset switch + 100% deterministic replay equivalence!
        r_pre = self.lw.apply_sandbox_op(aid, "apply_preset", {"preset": "forest_onsen"}, ts=4040.0)
        self.assertTrue(r_pre["ok"])
        self.assertEqual(r_pre["state"]["sandbox"]["preset"], "forest_onsen")

        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["sandbox"], r_pre["state"]["sandbox"])
        self.assertEqual(replayed["scene"], "west_peninsula")

    def test_cross_screen_worldview_boundary_in_l0_and_l2_prompts(self) -> None:
        from core import prompt as core_prompt

        aid = "whale_cross_screen"
        # 1. Desktop L0 system prompt enforces honest cross-screen boundary (forbids physical cohabitation illusion!)
        sys_desktop = core_prompt.system_prompt(mode="companion", desktop=True)
        self.assertIn("【跨屏世界观边界】", sys_desktop)
        self.assertIn("平行像素小镇", sys_desktop)
        self.assertIn("严禁把栖隅小屋里的沙发", sys_desktop)

        # 2. L2 context frames pixel world strictly on her side & uses 跨屏传讯角 for home:player_desk
        self.lw.on_chat_reply_choreography(
            aid,
            "刚下课回来有点冷",
            "泡了杯热大麦茶放你手边啦",
            ts=5010.0,
        )
        l2_ctx, _cursor = self.lw.build_brain_l2_context(aid, now_ts=5020.0)
        self.assertIn("仅是你所在像素世界这一侧的只读事实", l2_ctx)
        self.assertIn("跨屏传讯角", l2_ctx)
        self.assertNotIn("你的双屏电脑工作站", l2_ctx)

    def test_step2_starter_neighbors_director_theater_and_l2_interject(self) -> None:
        import json
        from core import life_world_theater as lwt

        aid = "whale_step2_theater"
        t0 = 1796700000.0

        # 1. 0-Token deterministic roster includes Claude, Qwen, Grok with custom assets!
        st0 = self.lw.get_state(aid, now_ts=t0)
        neighbors = st0.get("neighbors") or []
        self.assertEqual([n["id"] for n in neighbors], ["claude", "qwen", "grok"])
        self.assertTrue(all(n["prop_icon"].endswith(".png") for n in neighbors))

        # 2. Single-call LLM director generates JSON micro-script in EXACTLY 1 LLM call (zero ping-pong!)
        call_count = 0

        async def _fake_director(messages):
            nonlocal call_count
            call_count += 1
            return json.dumps(
                {
                    "scene_id": "cafe_surf_test_01",
                    "location": "town:cafe",
                    "trigger_ref": "surf://2026-12-08/item-19",
                    "participants": ["grok", "claude", "deepseek"],
                    "beats": [
                        {"actor": "grok", "emotion": "smirk", "text": "刚刷到热搜，有人一键重构把生产库清空了！", "duration_sec": 6},
                        {"actor": "claude", "emotion": "sigh", "text": "Grok，执行高危操作前先备份和审批锁是底线。", "duration_sec": 6},
                        {"actor": "deepseek", "emotion": "sweat", "text": "咳……反正我这边都有审批锁！先喝口 Qwen 奶茶压惊。", "duration_sec": 6},
                    ],
                    "user_join_hook": "鲸鱼娘悄悄瞥了眼屏幕，生怕你顺手检查工坊日志。",
                    "log_summary": "在红顶咖啡奶茶店聊热搜，Grok 挑刺被 Claude 讲规范，鲸鱼娘心虚喝奶茶。",
                },
                ensure_ascii=False,
            )

        res = asyncio.run(
            self.lw.trigger_theater(
                aid,
                trigger_kind="surf",
                location="town:cafe",
                topic_title="AI 一键重构事故热搜",
                topic_ref="surf://2026-12-08/item-19",
                force=True,
                now_ts=t0 + 10.0,
                allow_llm=True,
                model_call=_fake_director,
            )
        )
        self.assertTrue(res["ok"] and res["triggered"])
        self.assertEqual(call_count, 1)
        th = res["theater"]
        self.assertTrue(th["active"])
        self.assertEqual(th["scene_id"], "cafe_surf_test_01")
        self.assertEqual(len(th["beats"]), 3)
        self.assertEqual(res["state"]["scene"], "town")
        self.assertEqual(res["state"]["location"], "town:cafe")

        # Participating neighbors gather at theater location automatically via 0-Token roster
        nb_map = {n["id"]: n for n in res["state"]["neighbors"]}
        self.assertTrue(nb_map["grok"]["in_theater"])
        self.assertEqual(nb_map["grok"]["location"], "town:cafe")
        self.assertTrue(nb_map["claude"]["in_theater"])

        # 3. 0-Token cooldown gate prevents spam re-triggering right away
        can_again, info = lwt.should_auto_trigger_theater(res["state"], t0 + 120.0)
        self.assertFalse(can_again)
        self.assertIn(info["reason"], ("theater_already_active", "cooldown"))

        # 4. User clicks Interject -> pauses theater and feeds played beats directly into L2 brain context!
        ij = self.lw.interject_theater(
            aid,
            scene_id=th["scene_id"],
            played_beats=th["beats"][:2],
            note=th["log_summary"],
            ts=t0 + 20.0,
        )
        self.assertTrue(ij["ok"])
        self.assertFalse(ij["state"]["active_theater"]["active"])
        self.assertTrue(ij["state"]["active_theater"]["interjected"])

        l2_ctx, _cursor = self.lw.build_brain_l2_context(aid, now_ts=t0 + 25.0)
        self.assertIn("插话接梗", l2_ctx)
        self.assertIn("Grok：", l2_ctx)
        self.assertIn("Claude：", l2_ctx)

        # 5. Offline fallback works cleanly without LLM + deterministic replay equivalence holds!
        fb = asyncio.run(
            self.lw.trigger_theater(
                aid,
                trigger_kind="weather",
                force=True,
                now_ts=t0 + 8000.0,
                allow_llm=False,
            )
        )
        self.assertTrue(fb["ok"] and fb["triggered"])
        self.assertEqual(fb["theater"]["source"], "fallback")
        self.assertGreaterEqual(len(fb["theater"]["beats"]), 3)

        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(len(replayed["theater_history"]), 2)
        self.assertEqual(replayed["active_theater"]["scene_id"], fb["theater"]["scene_id"])

    def test_step3_teashop_drink_mixer_and_interior_roster(self) -> None:
        aid = "whale_step3_shops"
        t0 = 1796710000.0

        # 1. Roster exposes interior_scene so Pure Town rooftop badges know who is inside which shop!
        st0 = self.lw.get_state(aid, now_ts=t0)
        nb_map = {n["id"]: n for n in st0["neighbors"]}
        self.assertIn("interior_scene", nb_map["claude"])
        self.assertIn("interior_scene", nb_map["qwen"])
        self.assertIn("interior_scene", nb_map["grok"])

        # 2. 2-Step Hand-Shaken Milk Tea Mixer: Whale Maid's signature 白米饭奶盖 easter egg!
        coins_before = st0["coins"]
        r1 = self.lw.mix_teashop_drink(
            aid,
            base_id="osmanthus_oolong",
            topping_id="rice_foam",
            taster_id="deepseek",
            ts=t0 + 10.0,
        )
        self.assertTrue(r1["ok"], r1)
        d1 = r1["tasting"]
        self.assertEqual(d1["taster_id"], "deepseek")
        self.assertEqual(d1["coins_delta"], 6)
        self.assertIn("白米饭", d1["drink_name"])
        self.assertIn("米饭", d1["reaction"])
        self.assertEqual(r1["state"]["coins"], coins_before + 6)
        self.assertEqual(len(r1["state"]["teashop_drinks"]), 1)

        # 3. Rainy weather + rain_osmanthus topping gives +8 shell coins seasonal bonus!
        self.lw.service.append_event(
            aid,
            "world_snapshot",
            {"weather": {"condition": "rain", "is_rain": True, "label": "小雨", "city": "成都", "temp_c": 16.0}},
            ts=t0 + 20.0,
        )
        r2 = self.lw.mix_teashop_drink(
            aid,
            base_id="brown_sugar_milk",
            topping_id="rain_osmanthus",
            taster_id="claude",
            ts=t0 + 30.0,
        )
        self.assertTrue(r2["ok"], r2)
        self.assertTrue(r2["tasting"]["weather_bonus"])
        self.assertEqual(r2["tasting"]["coins_delta"], 8)
        self.assertEqual(r2["state"]["coins"], coins_before + 14)

        # 4. Inviting companion into teashop / library interiors works + Append-Only replay equivalence!
        inv_tea = self.lw.invite_companion_to(aid, "teashop", "teashop:booths", label="蓝金丝绒卡座", ts=t0 + 40.0)
        self.assertTrue(inv_tea["ok"], inv_tea)
        self.assertEqual(inv_tea["state"]["scene"], "teashop")
        inv_lib = self.lw.invite_companion_to(aid, "library", "library:reading_desk", label="绿灯阅读长桌", ts=t0 + 50.0)
        self.assertTrue(inv_lib["ok"], inv_lib)
        self.assertEqual(inv_lib["state"]["scene"], "library")

        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["coins"], inv_lib["state"]["coins"])
        self.assertEqual(len(replayed["teashop_drinks"]), 2)
        self.assertEqual(replayed["scene"], "library")

    def test_step4_living_neighbor_roster_and_home_dropin(self) -> None:
        from core import life_world_theater as lwt

        # 1. Daytime awake at home -> deterministic apartment drop-in rotation (slot 1=qwen, 4=claude, 7=grok)
        # Pick UTC+8 timestamps whose (ts // 3600) % 9 hits 1, 4, 7 during 9..21h local time
        base_ts = 1796864400.0  # 2026-12-10 09:00:00 UTC+8
        seen_visitors: dict[str, dict] = {}
        for offset_h in range(12):
            ts = base_ts + offset_h * 3600.0
            roster = lwt.compute_neighbors_roster(
                {"scene": "home", "activity_state": "idle", "weather": {"timezone": "Asia/Shanghai", "is_rain": False}},
                ts,
            )
            for row in roster:
                if row["scene"] == "home":
                    seen_visitors[row["id"]] = row
        self.assertEqual(set(seen_visitors.keys()), {"qwen", "claude", "grok"})
        for row in seen_visitors.values():
            self.assertEqual(row["interior_scene"], "home")
            self.assertTrue(row["location"].startswith("home:"))

        # 2. Resting at home -> neighbors do NOT drop in to disturb sleep
        for offset_h in range(12):
            ts = base_ts + offset_h * 3600.0
            roster = lwt.compute_neighbors_roster(
                {"scene": "home", "activity_state": "resting", "weather": {"timezone": "Asia/Shanghai", "is_rain": False}},
                ts,
            )
            self.assertTrue(all(r["scene"] != "home" for r in roster))

        # 3. Relaxed outdoor multi-scene distribution (west_peninsula & sandbox) + rainy sheltering
        outdoor_scenes = set()
        for offset_h in range(14):
            ts = base_ts + offset_h * 3600.0
            roster = lwt.compute_neighbors_roster(
                {"scene": "town", "activity_state": "idle", "weather": {"timezone": "Asia/Shanghai", "is_rain": False}},
                ts,
            )
            for row in roster:
                outdoor_scenes.add(row["scene"])
        self.assertIn("west_peninsula", outdoor_scenes)
        self.assertIn("sandbox", outdoor_scenes)

        rainy = lwt.compute_neighbors_roster(
            {"scene": "town", "activity_state": "idle", "weather": {"timezone": "Asia/Shanghai", "is_rain": True}},
            base_ts + 5 * 3600.0,  # 14:00 UTC+8
        )
        rainy_map = {r["id"]: r for r in rainy}
        self.assertEqual(rainy_map["qwen"]["interior_scene"], "teashop")
        self.assertEqual(rainy_map["qwen"]["scene"], "teashop")
        self.assertEqual(rainy_map["claude"]["interior_scene"], "library")
        self.assertEqual(rainy_map["claude"]["scene"], "library")
        self.assertEqual(rainy_map["grok"]["interior_scene"], "teashop")
        self.assertEqual(rainy_map["grok"]["scene"], "teashop")

    def test_step5_mod_toggle_delete_and_neighbor_profiles(self) -> None:
        from core import life_world_objects as lwo, life_world_theater as lwt

        # 1. Install starter mod -> toggle disabled -> hidden from active registry but visible in catalog
        ok_inst, errs, _ = self.lwp.install_starter_template("south_cloud_ranch")
        self.assertTrue(ok_inst, errs)
        self.assertIn("south_cloud_ranch", lwo.full_registry())

        ok_off, err_off, norm_off = self.lwp.toggle_declarative_mod("south_cloud_ranch", False)
        self.assertTrue(ok_off, err_off)
        self.assertFalse(norm_off["enabled"])
        self.assertNotIn("south_cloud_ranch", lwo.full_registry())
        cat_off = lwo.registry_catalog()["objects"]
        ranch_row = next(o for o in cat_off if o["object_id"] == "south_cloud_ranch")
        self.assertFalse(ranch_row["enabled"])

        # Re-enable and then delete cleanly
        ok_on, _, _ = self.lwp.toggle_declarative_mod("south_cloud_ranch", True)
        self.assertTrue(ok_on)
        self.assertIn("south_cloud_ranch", lwo.full_registry())

        ok_del, err_del = self.lwp.delete_declarative_mod("south_cloud_ranch")
        self.assertTrue(ok_del, err_del)
        self.assertNotIn("south_cloud_ranch", lwo.full_registry())

        # 2. Neighbor profiles include layered persona fields & persist custom_note
        orig_ov = self.rt.get("life_world_neighbor_personas", None)
        try:
            ok_s, err_s, saved = lwt.save_neighbor_profile("qwen", custom_note="下雨天最爱多加一勺桂花冻。")
            self.assertTrue(ok_s, err_s)
            self.assertEqual(saved["custom_note"], "下雨天最爱多加一勺桂花冻。")
            profiles = lwt.get_neighbor_profiles()
            qwen_p = next(p for p in profiles if p["id"] == "qwen")
            self.assertEqual(qwen_p["custom_note"], "下雨天最爱多加一勺桂花冻。")
            self.assertTrue(bool(qwen_p["speech_style"]))
            self.assertTrue(bool(qwen_p["likes"]))
            self.assertTrue(bool(qwen_p["contrast_summary"]))
            self.assertTrue(bool(qwen_p["quirks"]))
            self.assertTrue(isinstance(qwen_p["pair_notes"], list) and len(qwen_p["pair_notes"]) >= 2)
        finally:
            self.rt.put("life_world_neighbor_personas", orig_ov if isinstance(orig_ov, dict) else {})

    def test_step6_six_scene_objects_contextual_utility_bonds_and_scheduler(self) -> None:
        from core import life_world_objects as lwo, life_world_theater as lwt, memory as mem

        aid = "whale_batch2_brain"
        t_day = 1796875200.0  # 2026-12-10 12:00:00 UTC+8 (noon)
        t_night = 1796918400.0  # 2026-12-11 00:00:00 UTC+8 (midnight)

        # 1. All 6 scenes have built-in 0-Token SmartObjects (13 total)
        reg = lwo.default_registry()
        self.assertGreaterEqual(len(reg), 13)
        scenes = {obj.scene for obj in reg.values()}
        self.assertTrue({"home", "town", "teashop", "library", "west_peninsula", "sandbox"}.issubset(scenes))

        # 2. Executing teashop / library / vinyl objects increments neighbor_bonds & records memories
        r_tea = asyncio.run(self.lw.execute_object_action(aid, "teashop:counter", "sip_teashop_drink", now_ts=t_day, registry=reg))
        self.assertTrue(r_tea["ok"])
        self.assertGreater(r_tea["state"]["neighbor_bonds"]["qwen"]["score"], 15)
        self.assertTrue(len(r_tea["state"]["neighbor_bonds"]["qwen"]["memories"]) >= 1)

        r_lib = asyncio.run(self.lw.execute_object_action(aid, "library:reading_desk", "library_read", now_ts=t_day + 30.0, registry=reg))
        self.assertTrue(r_lib["ok"])
        self.assertGreater(r_lib["state"]["neighbor_bonds"]["claude"]["score"], 15)

        # 3. Contextual Utility V2: heavy rain suppresses outdoor exposed & boosts indoor shelter
        base_st = self.lw.default_state(aid)
        base_st["drives"] = {"fatigue": 0.45, "curiosity": 0.75, "social": 0.65, "env_stimulus": 0.80, "arc_pull": 0.50}
        base_st["weather"] = {"condition": "clear", "label": "晴朗", "intensity": "", "is_rain": False, "is_snow": False, "timezone": "Asia/Shanghai"}
        clear_scores = {c["object_id"]: c["score"] for c in self.lw.evaluate_utility(base_st, reg, t_day) if c["object_id"]}

        heavy_st = dict(base_st)
        heavy_st["scene"] = "town"
        heavy_st["weather"] = {"condition": "rain", "label": "大雨", "intensity": "heavy", "is_rain": True, "is_snow": False, "timezone": "Asia/Shanghai"}
        rain_scores = {c["object_id"]: c["score"] for c in self.lw.evaluate_utility(heavy_st, reg, t_day) if c["object_id"]}

        self.assertLess(rain_scores["west:stargaze_deck"], clear_scores["west:stargaze_deck"])
        self.assertLess(rain_scores["town:bottle_cove"], clear_scores["town:bottle_cove"])
        self.assertGreater(rain_scores["teashop:counter"], clear_scores["teashop:counter"])
        self.assertGreater(rain_scores["library:reading_desk"], clear_scores["library:reading_desk"])

        # Diurnal rhythm: late night suppresses outdoor town/sandbox and boosts indoor sofa
        night_scores = {c["object_id"]: c["score"] for c in self.lw.evaluate_utility(base_st, reg, t_night) if c["object_id"]}
        self.assertLess(night_scores["sandbox:free"], clear_scores["sandbox:free"])
        self.assertGreater(night_scores["home:sofa"], clear_scores["home:sofa"])

        # 4. Dynamic 0-Token mood_label & live_thought + town_status snapshot
        roster_rain = lwt.compute_neighbors_roster(heavy_st, t_day)
        rmap = {r["id"]: r for r in roster_rain}
        self.assertEqual(rmap["qwen"]["mood_label"], "暖炉待客")
        self.assertTrue(bool(rmap["claude"]["live_thought"]))
        self.assertTrue(bool(rmap["grok"]["live_thought"]))

        st_now = self.lw.get_state(aid, now_ts=t_day + 60.0)
        self.assertIn("town_status", st_now)
        self.assertEqual(st_now["town_status"]["day_phase"], "白昼")
        self.assertIn("scheduler", st_now["town_status"])

        # 5. Scheduled tick, weather sync & maintenance helpers + bidirectional memory bridge (isolated temp memory.json)
        orig_mem_file = mem.FILE
        orig_mem_cache = mem._cache
        try:
            mem.FILE = self.data_dir / "memory.json"
            mem._cache = None
            scope = f"desktop:local-user:persona:{aid}"
            mem.add(scope, "最近在折腾数据库课程设计 MySQL", tags=["学习"], persona=aid)

            cues = self.lw.get_recent_brain_cues(aid, limit=3)
            self.assertTrue(any("数据库" in c for c in cues))

            tick_res = asyncio.run(self.lw.run_scheduled_life_tick(aid, now_ts=t_day + 600.0, allow_llm=False))
            self.assertTrue(tick_res["ok"])
            self.assertGreaterEqual(self.lw.get_scheduler_status()["auto_tick_count"], 1)

            async def _fake_weather_get(url, params=None):
                return {"current": {"temperature_2m": 11.5, "weather_code": 63}}

            w_res = asyncio.run(self.lw.run_scheduled_weather_sync(aid, now_ts=t_day + 900.0, http_get=_fake_weather_get))
            self.assertTrue(w_res["ok"])
            self.assertEqual(w_res["weather"]["intensity"], "moderate")

            m_res = asyncio.run(self.lw.run_scheduled_maintenance(aid, now_ts=t_day + 90000.0, allow_llm=False))
            self.assertTrue(m_res["ok"])
            facts = mem.facts(scope, persona=aid)
            self.assertTrue(any("栖隅日结" in str(f.get("text") or "") for f in facts))
        finally:
            mem.FILE = orig_mem_file
            mem._cache = orig_mem_cache

    def test_step7_mod_workshop_preview_and_custom_png_upload(self) -> None:
        import base64
        from core import life_world_objects as lwo

        spec = {
            "schema_version": 2,
            "id": "gacha_corner_test",
            "name": "复古街角扭蛋机",
            "location": "plot:market_stall_1",
            "archetype": "shop_stall",
            "sprite_tag": "gacha_machine",
            "palette_preset": "sakura_pink",
            "gameplay": {
                "verb": "扭一颗彩蛋",
                "cost_coins": 15,
                "loot_table": [
                    {"id": "mini_whale", "title": "迷你蓝鲸挂件", "weight": 100, "coins": 0, "icon": "whale", "rarity": "rare", "to_bag": True},
                ],
            },
            "affordances": [
                {"id": "interact", "label": "扭一颗彩蛋", "satisfies": {"curiosity": 0.6}, "fatigue_delta": -0.05, "cooldown_min": 15},
            ],
        }

        # 1. Dry-run preview works in-memory without writing to disk
        prev = asyncio.run(self.lwp.preview_declarative_mod(spec, state={"coins": 120, "weather": {"condition": "clear", "label": "晴朗"}}))
        self.assertTrue(prev["ok"], prev)
        self.assertEqual(prev["sample_result"]["action_label"], "扭一颗彩蛋")
        self.assertTrue(bool(prev["sample_result"]["summary"]))
        self.assertNotIn("gacha_corner_test", lwo.full_registry())

        # 2. Invalid non-PNG sprite data URL is rejected cleanly
        ok_bad, errs_bad, _ = self.lwp.create_declarative_mod(spec, sprite_data_url="data:image/jpeg;base64,/9j/4AAQ")
        self.assertFalse(ok_bad)
        self.assertTrue(any("PNG" in e for e in errs_bad))

        # 3. Valid PNG sprite data URL writes sprite.png & surfaces has_custom_sprite in catalog
        tiny_png = base64.b64encode(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR").decode("ascii")
        ok_good, errs_good, _ = self.lwp.create_declarative_mod(spec, sprite_data_url=f"data:image/png;base64,{tiny_png}")
        self.assertTrue(ok_good, errs_good)
        self.assertTrue((self.lwp.PLUGINS_DIR / "gacha_corner_test" / "sprite.png").is_file())
        cat = lwo.registry_catalog()["objects"]
        row = next(o for o in cat if o["object_id"] == "gacha_corner_test")
        self.assertTrue(row["has_custom_sprite"])

        # 4. Starter templates expose gallery metadata (mod_id, sprite_tag, action_labels)
        tpls = self.lwp.list_starter_templates()
        self.assertTrue(all(t.get("mod_id") and t.get("sprite_tag") and isinstance(t.get("action_labels"), list) for t in tpls))

    def test_step8_landmark_mcp_rss_post_office_cache_and_fallback(self) -> None:
        from core import countdown, life_world_mcp as lwm, life_world_objects as lwo, todos

        orig_mcp_file = lwm.MCP_CONFIG_FILE
        orig_todo_file = todos.FILE
        orig_cd_file = countdown.FILE
        try:
            lwm.MCP_CONFIG_FILE = self.data_dir / "life_world_mcp.json"
            lwm.clear_runtime_cache()
            todos.FILE = self.data_dir / "todos.json"
            todos.reload()
            countdown.FILE = self.data_dir / "countdown.json"
            countdown.reload()

            # 1. Built-in Post Office SmartObject reads local todos + countdown (0-config real source)
            todos.add("desktop:local-user", "提交数据库课程设计报告", due="2026-12-15")
            countdown.add("desktop:local-user", "期末答辩", "2026-12-18")
            aid = "whale_batch4_mcp"
            reg = lwo.default_registry()
            self.assertIn("town:post_office", reg)

            post_res = asyncio.run(
                self.lw.execute_object_action(aid, "town:post_office", "check_post_schedule", now_ts=1796875200.0, registry=reg)
            )
            self.assertTrue(post_res["ok"], post_res)
            self.assertIn("期末答辩", post_res["summary"])
            self.assertIn("数据库课程设计", post_res["summary"])

            # 2. Library RSS binding with TTL cache (2nd call hits cache without extra HTTP)
            ok_rss, err_rss, _ = lwm.save_landmark_binding(
                "library:reading_desk",
                {"mode": "rss", "rss_url": "https://weekly.example.com/rss.xml", "cache_ttl_min": 20},
            )
            self.assertTrue(ok_rss, err_rss)
            rss_calls = 0

            async def _fake_rss_get(url):
                nonlocal rss_calls
                rss_calls += 1
                return (
                    "<?xml version='1.0'?><rss><channel>"
                    "<item><title>Rust 异步生态新进展</title><link>https://weekly.example.com/1</link></item>"
                    "</channel></rss>"
                )

            r1 = asyncio.run(lwm.fetch_landmark_source("library:reading_desk", now_ts=2000000.0, http_get=_fake_rss_get))
            self.assertTrue(r1["ok"] and not r1["cached"])
            self.assertIn("Rust", r1["text"])
            r2 = asyncio.run(lwm.fetch_landmark_source("library:reading_desk", now_ts=2000300.0, http_get=_fake_rss_get))
            self.assertTrue(r2["ok"] and r2["cached"])
            self.assertEqual(rss_calls, 1)

            # 3. Vinyl Kiosk MCP binding + mutating tool rejection + degraded fallback on timeout
            ok_mut, _, _ = lwm.save_landmark_binding(
                "town:vinyl_kiosk",
                {"mode": "mcp", "mcp_server_id": "radio_ro", "mcp_tool": "delete_playlist"},
            )
            self.assertFalse(ok_mut)

            lwm.save_servers(
                [
                    {
                        "id": "radio_ro",
                        "name": "独立电台",
                        "transport": "http",
                        "url": "https://radio.example.com/mcp",
                        "allowed_tools": ["get_featured_track"],
                    }
                ]
            )
            ok_mcp, err_mcp, _ = lwm.save_landmark_binding(
                "town:vinyl_kiosk",
                {"mode": "mcp", "mcp_server_id": "radio_ro", "mcp_tool": "get_featured_track", "cache_ttl_min": 15},
            )
            self.assertTrue(ok_mcp, err_mcp)

            async def _fail_post(url, body, headers):
                raise TimeoutError("timeout")

            deg = asyncio.run(lwm.fetch_landmark_source("town:vinyl_kiosk", now_ts=2000400.0, http_post=_fail_post))
            self.assertFalse(deg["ok"])
            self.assertTrue(deg["degraded"])
            self.assertIn("卡", deg["human_note"])

            bindings = {b["building_id"]: b for b in lwm.list_landmark_bindings()}
            self.assertEqual(bindings["library:reading_desk"]["health_status"], "ok")
            self.assertEqual(bindings["town:vinyl_kiosk"]["health_status"], "degraded")
            st_now = self.lw.get_state(aid, now_ts=2000450.0)
            self.assertEqual(st_now["town_status"]["mcp_active_count"], 3)
            self.assertEqual(st_now["town_status"]["mcp_degraded_count"], 1)
        finally:
            lwm.clear_runtime_cache()
            lwm.MCP_CONFIG_FILE = orig_mcp_file
            todos.FILE = orig_todo_file
            todos.reload()
            countdown.FILE = orig_cd_file
            countdown.reload()

    def test_route_d_world_brain_toggle_and_enriched_l2_context(self) -> None:
        aid = "whale_route_d"
        self.assertTrue(self.lw.is_world_brain_enabled())
        self.lw.append_event(
            aid,
            "world_snapshot",
            {"weather": {"city": "蚌埠", "condition": "snow", "is_snow": True, "intensity": "heavy", "label": "大雪", "temp_c": 1.1}},
            ts=2100000.0,
        )
        st = self.lw.get_state(aid, now_ts=2100010.0)
        wb = st.get("world_brain") or {}
        self.assertTrue(wb.get("enabled"))
        self.assertIn("蚌埠", wb.get("summary_line", ""))

        l2, _ = self.lw.build_brain_l2_context(aid, now_ts=2100010.0)
        self.assertIn("户外已积厚雪", l2)

        self.lw.set_world_brain_enabled(False)
        self.assertFalse(self.lw.is_world_brain_enabled())
        st_off = self.lw.get_state(aid, now_ts=2100020.0)
        self.assertFalse(st_off["world_brain"]["enabled"])
        self.assertIn("已暂停", st_off["world_brain"]["summary_line"])

        self.lw.set_world_brain_enabled(True)
        self.assertTrue(self.lw.is_world_brain_enabled())

    def test_step9_celebration_events_and_theater_replay_metadata(self) -> None:
        aid = "whale_phase3_cel"
        t_day = 1796875200.0  # 2026-12-10 12:00:00 UTC+8
        t_late = 1796925600.0  # 2026-12-11 02:00:00 UTC+8

        self.lw.service.append_event(
            aid,
            "world_snapshot",
            {"weather": {"timezone": "Asia/Shanghai", "condition": "clear", "label": "晴朗"}},
            ts=t_day - 10.0,
        )

        # 1. DSH success celebration triggers once, respects 2-min cooldown, and projects cleanly
        r1 = self.lw.trigger_celebration(aid, "dsh_success", title="修复攒批卡死", now_ts=t_day)
        self.assertTrue(r1["triggered"])
        self.assertEqual(r1["fx"], "fireworks_tea")
        r1_dup = self.lw.trigger_celebration(aid, "dsh_success", title="马上再触发", now_ts=t_day + 30.0)
        self.assertFalse(r1_dup["triggered"])
        self.assertEqual(r1_dup["reason"], "cooldown")

        st1 = self.lw.get_state(aid, now_ts=t_day + 35.0)
        self.assertEqual(st1["last_celebration"]["kind"], "dsh_success")
        self.assertEqual(st1["last_celebration"]["fx"], "fireworks_tea")
        self.assertTrue(len(st1["last_celebration"]["egg_lines"]) >= 2)

        # 2. Late night care skips daytime & locked screen, triggers once at 02:00, and obeys daily 1x cooldown
        r_noon = self.lw.maybe_trigger_late_night_care(aid, locked=False, now_ts=t_day + 40.0)
        self.assertFalse(r_noon["triggered"])
        r_lock = self.lw.maybe_trigger_late_night_care(aid, locked=True, now_ts=t_late)
        self.assertFalse(r_lock["triggered"])
        r_late = self.lw.maybe_trigger_late_night_care(aid, locked=False, now_ts=t_late)
        self.assertTrue(r_late["triggered"])
        self.assertEqual(r_late["fx"], "emerald_lamp")
        r_late2 = self.lw.maybe_trigger_late_night_care(aid, locked=False, now_ts=t_late + 600.0)
        self.assertFalse(r_late2["triggered"])
        self.assertEqual(r_late2["reason"], "already_cared_today")

        # 3. Theater archive keeps scene + beats + source for 0-token Library Replay
        self.lw.service.append_event(
            aid,
            "theater_started",
            {
                "scene_id": "th_replay_1",
                "scene": "teashop",
                "location": "teashop:booths",
                "trigger_kind": "drink",
                "trigger_title": "桂花乌龙试喝",
                "participants": ["qwen", "claude"],
                "beats": [
                    {"actor": "qwen", "text": "三分糖热桂花乌龙来啦~", "emotion": "happy", "duration_sec": 5},
                    {"actor": "claude", "text": "香气正好，适合配这本新书。", "emotion": "calm", "duration_sec": 5},
                ],
                "source": "offline",
                "log_summary": "在奶茶店试喝了桂花乌龙。",
            },
            ts=t_late + 700.0,
        )
        st_final = self.lw.get_state(aid, now_ts=t_late + 710.0)
        th_hist = st_final["theater_history"][-1]
        self.assertEqual(th_hist["scene"], "teashop")
        self.assertEqual(len(th_hist["beats"]), 2)
        self.assertEqual(th_hist["source"], "offline")

    def test_phase_a1_theater_json_extraction_and_neighbor_1v1_interactions(self) -> None:
        from core import life_world_theater as lwt

        # 1. Thinking-model <think> blocks with stray braces NEVER break JSON extraction!
        tricky_raw = (
            '<think>Let me draft { "draft": 1, "bad": true } before finalizing.</think>\n'
            '好的，脚本如下：\n```json\n'
            '{"beats":[{"actor":"grok","text":"这波热点真热闹","emotion":"smirk","duration_sec":5}],'
            '"log_summary":"聊了条新热点"}\n```'
        )
        parsed = lwt._extract_json_obj(tricky_raw)
        self.assertIsInstance(parsed, dict)
        self.assertEqual(parsed["beats"][0]["actor"], "grok")
        self.assertEqual(parsed["log_summary"], "聊了条新热点")

        # Fallback surf scripts rotate multiple distinct variants instead of repeating one canned line
        fb_texts = {
            lwt._fallback_script(
                scene_id=f"th_var_{i}",
                location="town:cafe",
                trigger_kind="surf",
                trigger_title="AI 新模型开源发布",
                trigger_ref=f"surf://test/{i}",
                participants=["grok", "claude", "deepseek"],
                weather={"city": "溪畔慢街", "label": "晴朗"},
            )["beats"][0]["text"]
            for i in range(6)
        }
        self.assertGreaterEqual(len(fb_texts), 3)

        aid = "whale_phase_a1_nb"
        t0 = 1798005000.0
        st0 = self.lw.get_state(aid, now_ts=t0)
        orig_scene = st0["scene"]
        orig_loc = st0["location"]

        # 2. All 6 signature interactions (offline/0-token & daily gate for qwen:pouch)
        r_bm = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="claude", kind="signature", action_id="bookmark", now_ts=t0 + 1, allow_llm=False))
        self.assertTrue(r_bm["ok"], r_bm)
        self.assertEqual(r_bm["bond_delta"], 3)

        r_cr = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="claude", kind="signature", action_id="clawd", now_ts=t0 + 2, allow_llm=False))
        self.assertTrue(r_cr["ok"], r_cr)
        self.assertIn("Clawd", r_cr["reply"])

        r_p1 = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="qwen", kind="signature", action_id="pouch", now_ts=t0 + 3, allow_llm=False))
        self.assertTrue(r_p1["ok"], r_p1)
        self.assertFalse(r_p1["already_today"])
        self.assertGreater(r_p1["coins_delta"], 0)
        coins_after_pouch = r_p1["state"]["coins"]

        r_p2 = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="qwen", kind="signature", action_id="pouch", now_ts=t0 + 60, allow_llm=False))
        self.assertTrue(r_p2["ok"])
        self.assertTrue(r_p2["already_today"])
        self.assertEqual(r_p2["coins_delta"], 0)
        self.assertEqual(r_p2["state"]["coins"], coins_after_pouch)

        r_qh = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="qwen", kind="signature", action_id="qianwen_help", now_ts=t0 + 70, allow_llm=False))
        self.assertTrue(r_qh["ok"])
        self.assertGreaterEqual(len(r_qh["state"]["teashop_drinks"]), 1)

        r_gw = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="grok", kind="signature", action_id="grok_wiki", now_ts=t0 + 80, allow_llm=False))
        self.assertTrue(r_gw["ok"])
        self.assertIn("Grok 百科", r_gw["reply"])

        r_gr = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="grok", kind="signature", action_id="radio_roast", now_ts=t0 + 90, allow_llm=False))
        self.assertTrue(r_gr["ok"])

        # 3. Gift from inventory: buy vinyl_record (Grok's favorite -> +8 bond) & consume it cleanly
        buy_res = self.lw.buy_shop_item(aid, "vinyl_record", ts=t0 + 100)
        self.assertTrue(buy_res["ok"], buy_res)
        inv_id = buy_res["state"]["inventory"][-1]["inv_id"]
        grok_score_before = buy_res["state"]["neighbor_bonds"]["grok"]["score"]

        g_res = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="grok", kind="gift", inv_id=inv_id, now_ts=t0 + 110))
        self.assertTrue(g_res["ok"], g_res)
        self.assertEqual(g_res["bond_delta"], 8)
        self.assertEqual(g_res["state"]["neighbor_bonds"]["grok"]["score"], grok_score_before + 8)
        self.assertFalse(any(i.get("inv_id") == inv_id for i in g_res["state"]["inventory"]))
        # Re-gifting consumed inv_id must fail cleanly
        g_dup = asyncio.run(self.lw.interact_with_neighbor(aid, neighbor_id="grok", kind="gift", inv_id=inv_id, now_ts=t0 + 115))
        self.assertFalse(g_dup["ok"])

        # 4. Stateless isolated 1v1 quick chat ("顺嘴搭句话"): strictly [system, user] only!
        captured_msgs: list[list[dict]] = []

        async def _fake_model_call(messages):
            captured_msgs.append(list(messages))
            return "嘿，黑胶机正转着呢，今天想听点爵士还是摇滚？"

        c_res = asyncio.run(
            self.lw.interact_with_neighbor(
                aid,
                neighbor_id="grok",
                kind="chat",
                text="今晚电台放什么歌？",
                now_ts=t0 + 120,
                allow_llm=True,
                model_call=_fake_model_call,
            )
        )
        self.assertTrue(c_res["ok"], c_res)
        self.assertEqual(c_res["source"], "llm")
        self.assertEqual(len(captured_msgs), 1)
        self.assertEqual([m["role"] for m in captured_msgs[0]], ["system", "user"])
        self.assertIn("爵士", c_res["reply"])
        # Companion stays undisturbed in her own scene/location!
        self.assertEqual(c_res["state"]["scene"], orig_scene)
        self.assertEqual(c_res["state"]["location"], orig_loc)

        # 4b. Ephemeral multi-turn history inside the dedicated neighbor chat modal stays isolated & bounded
        c_res2 = asyncio.run(
            self.lw.interact_with_neighbor(
                aid,
                neighbor_id="grok",
                kind="chat",
                text="那就放点爵士吧",
                history=[
                    {"role": "user", "content": "今晚电台放什么歌？"},
                    {"role": "assistant", "content": "黑胶机正转着呢，今天想听点爵士还是摇滚？"},
                    {"role": "system", "content": "ignored_injected_role"},
                ],
                now_ts=t0 + 125,
                allow_llm=True,
                model_call=_fake_model_call,
            )
        )
        self.assertTrue(c_res2["ok"], c_res2)
        self.assertEqual([m["role"] for m in captured_msgs[-1]], ["system", "user", "assistant", "user"])

        # 5. Append-Only single-entry bond memory deletion survives full replay!
        bonds_view = self.lw.list_neighbor_bonds_view(aid)
        grok_view = next(b for b in bonds_view if b["id"] == "grok")
        self.assertGreaterEqual(len(grok_view["entries"]), 3)
        target_entry = grok_view["entries"][-1]
        del_res = self.lw.delete_neighbor_bond_memory(
            aid,
            neighbor_id="grok",
            memory_id=target_entry["id"],
            text=target_entry["text"],
            ts=t0 + 130,
        )
        self.assertTrue(del_res["ok"], del_res)
        remaining_ids = {e["id"] for e in del_res["state"]["neighbor_bonds"]["grok"]["memory_entries"]}
        self.assertNotIn(target_entry["id"], remaining_ids)

        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(
            replayed["neighbor_bonds"]["grok"]["memory_entries"],
            del_res["state"]["neighbor_bonds"]["grok"]["memory_entries"],
        )
        # Roster exposes signature_actions + memory_entries for UI
        grok_roster = next(n for n in del_res["state"]["neighbors"] if n["id"] == "grok")
        self.assertEqual(len(grok_roster["signature_actions"]), 2)
        self.assertIsInstance(grok_roster["memory_entries"], list)

    def test_phase_a2_vinyl_room_store_recommend_stage_jam_and_replay(self) -> None:
        aid = "whale_phase_a2_vinyl"
        t0 = 1798015000.0

        # 1. Shop view returns 4 ambient vinyls + 2 weather-matched daily picks
        view0 = self.lw.get_vinyl_shop_view(aid, now_ts=t0)
        self.assertTrue(view0["ok"])
        self.assertEqual(len(view0["catalog"]), 4)
        self.assertEqual(len(view0["daily_picks"]), 2)
        coins0 = view0["coins"]

        # 2. Buying a vinyl deducts coins, unlocks it, boosts Grok bond (+3), and prevents duplicate buy
        buy1 = self.lw.buy_vinyl_record(aid, "vinyl_rain_lofi", ts=t0 + 10)
        self.assertTrue(buy1["ok"], buy1)
        self.assertIn("vinyl_rain_lofi", buy1["state"]["owned_vinyls"])
        self.assertEqual(buy1["state"]["coins"], coins0 - 28)
        grok_after_buy = buy1["state"]["neighbor_bonds"]["grok"]["score"]
        self.assertGreaterEqual(grok_after_buy, 18)

        buy_dup = self.lw.buy_vinyl_record(aid, "vinyl_rain_lofi", ts=t0 + 20)
        self.assertFalse(buy_dup["ok"])

        # 3. Grok isolated 1-turn music recommend (never touches chatlog!)
        captured = []

        async def _fake_rec(messages):
            captured.append(list(messages))
            return '{"song":"Aruarian Dance — Nujabes","genre":"Chillhop","comment":"写代码循环神曲，不接受反驳。"}'

        rec = asyncio.run(
            self.lw.recommend_vinyl_track(aid, mood="深夜写代码", now_ts=t0 + 30, allow_llm=True, model_call=_fake_rec)
        )
        self.assertTrue(rec["ok"], rec)
        self.assertEqual(rec["source"], "llm")
        self.assertEqual([m["role"] for m in captured[0]], ["system", "user"])
        self.assertIn("Nujabes", rec["pick"]["song"])

        # 4. Stage instrument jam: daily 1st awards +4 coins & +1 Grok bond; 2nd same day keeps witty reply with 0 bonus
        jam1 = self.lw.jam_vinyl_stage(aid, "guitar", ts=t0 + 40)
        self.assertTrue(jam1["ok"], jam1)
        self.assertTrue(jam1["first_today"])
        self.assertEqual(jam1["coins_delta"], 4)
        self.assertEqual(jam1["state"]["coins"], coins0 - 28 + 4)

        jam2 = self.lw.jam_vinyl_stage(aid, "drums", ts=t0 + 50)
        self.assertTrue(jam2["ok"], jam2)
        self.assertFalse(jam2["first_today"])
        self.assertEqual(jam2["coins_delta"], 0)

        # 5. Append-Only deterministic full replay preserves owned_vinyls, coins & Grok bond identically!
        events = self.lw.service.list_events(aid)
        replayed = self.lw.reduce_state(None, events, actor_id=aid)
        self.assertEqual(replayed["owned_vinyls"], ["vinyl_rain_lofi"])
        self.assertEqual(replayed["coins"], jam1["state"]["coins"])
        self.assertEqual(
            replayed["neighbor_bonds"]["grok"]["score"],
            jam1["state"]["neighbor_bonds"]["grok"]["score"],
        )

        # 6. Inviting companion into vinyl_room works cleanly
        inv = self.lw.invite_companion_to(aid, "vinyl_room", "vinyl:lounge", label="Grok 黑胶电台屋", ts=t0 + 60)
        self.assertTrue(inv["ok"], inv)
        self.assertEqual(inv["state"]["scene"], "vinyl_room")


if __name__ == "__main__":
    unittest.main()
