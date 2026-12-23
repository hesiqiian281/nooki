"""Computer Butler system_monitor tests: debounced streaks, whitelist, mute, cooldowns."""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class SystemMonitorTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import runtime, system_monitor
        self.sm = system_monitor
        self.runtime = runtime
        self._orig_rt = runtime.FILE
        runtime.FILE = self.data_dir / "runtime.json"
        runtime._cache = None
        system_monitor.reset_state()

    def tearDown(self) -> None:
        self.sm.reset_state()
        self.runtime.FILE = self._orig_rt
        self.runtime._cache = None
        self._tmp.cleanup()

    @staticmethod
    def _metrics(*, mem=40.0, cpu=20.0, disk_free=80.0, battery=None, top_mem=None, top_cpu=None):
        return {
            "available": True,
            "ts": 1000.0,
            "cpu_pct": cpu,
            "mem_pct": mem,
            "mem_used_gb": 12.0,
            "mem_total_gb": 32.0,
            "disks": [{"mount": "C:", "free_gb": disk_free, "total_gb": 200.0, "pct_used": 60.0, "free_pct": 40.0}],
            "battery": battery,
            "top_mem": top_mem or [{"name": "chrome.exe", "pid": 1, "mem_mb": 4096.0}],
            "top_cpu": top_cpu or [{"name": "ffmpeg.exe", "pid": 2, "cpu_pct": 92.0}],
        }

    def test_memory_streak_debounce_and_cooldown(self) -> None:
        # 5 spikes < 6 streak -> must NOT alert
        for i in range(5):
            self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(mem=94.0), now_ts=1000.0 + i * 20))
        # Normal sample resets streak
        self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(mem=50.0), now_ts=1120.0))
        # 6 consecutive samples -> triggers memory alert with top process
        hit = None
        for i in range(6):
            hit = self.sm.evaluate_tick(metrics=self._metrics(mem=95.0), now_ts=2000.0 + i * 20)
        self.assertIsNotNone(hit)
        self.assertEqual(hit["category"], "memory")
        self.assertEqual(hit["top_process"], "chrome.exe")
        # Subsequent tick within 45 min cooldown -> suppressed
        self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(mem=95.0), now_ts=2200.0))

    def test_cpu_whitelist_and_mute(self) -> None:
        self.sm.save_settings(add_whitelist="ffmpeg.exe")
        for i in range(10):
            res = self.sm.evaluate_tick(
                metrics=self._metrics(cpu=96.0, top_cpu=[{"name": "ffmpeg.exe", "pid": 2, "cpu_pct": 95.0}]),
                now_ts=3000.0 + i * 20,
            )
            self.assertIsNone(res)

        # Mute suppresses disk / battery alerts too
        self.sm.save_settings(mute_minutes=120)
        self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(disk_free=3.0), now_ts=4000.0))
        self.sm.save_settings(unmute=True)
        disk_hit = self.sm.evaluate_tick(metrics=self._metrics(disk_free=3.0), now_ts=4000.0)
        self.assertEqual(disk_hit["category"], "disk")

    def test_battery_alert_resets_when_plugged(self) -> None:
        hit = self.sm.evaluate_tick(
            metrics=self._metrics(battery={"percent": 12.0, "plugged": False}),
            now_ts=5000.0,
        )
        self.assertEqual(hit["category"], "battery")
        # Within cooldown while unplugged -> None
        self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(battery={"percent": 11.0, "plugged": False}), now_ts=5100.0))
        # Plugged in resets cooldown; unplugging later triggers again immediately
        self.assertIsNone(self.sm.evaluate_tick(metrics=self._metrics(battery={"percent": 12.0, "plugged": True}), now_ts=5200.0))
        hit2 = self.sm.evaluate_tick(
            metrics=self._metrics(battery={"percent": 10.0, "plugged": False}),
            now_ts=5300.0,
        )
        self.assertEqual(hit2["category"], "battery")

    async def test_force_test_report_formats_persona_message(self) -> None:
        async def fake_model(messages, *, model=""):
            return "帮主人瞄了一眼：内存 40%、CPU 20%，一切顺畅。"

        res = await self.sm.check_and_report(
            metrics=self._metrics(mem=40.0, cpu=20.0),
            force_test=True,
            model_call=fake_model,
        )
        self.assertTrue(res["ok"])
        self.assertEqual(res["action"], "alert")
        self.assertEqual(res["category"], "health_check")
        self.assertIn("内存 40%", res["text"])

    def test_browser_activity_distinguishes_dev_work_study_privacy_and_nooki(self) -> None:
        # Local dev / project preview in browser should be classified as dev with clean title
        dev_info = self.sm.classify_foreground_activity(
            "msedge.exe",
            "栖隅本地预览 localhost:5173 和另外 3 个页面 - 个人 - Microsoft Edge",
        )
        self.assertEqual(dev_info["category"], "dev")
        self.assertIn("调试项目", dev_info["label"])
        self.assertIn("栖隅本地预览", dev_info["label"])
        self.assertNotIn("Microsoft Edge", dev_info["label"])
        self.assertNotIn("个人", dev_info["label"])

        # AI workbench & study docs
        ai_info = self.sm.classify_foreground_activity("chrome.exe", "Gemini - Google Chrome")
        self.assertEqual(ai_info["category"], "work")
        self.assertIn("AI 工具", ai_info["label"])

        doc_info = self.sm.classify_foreground_activity("chrome.exe", "Fetch API - MDN Web Docs - Google Chrome")
        self.assertEqual(doc_info["category"], "study")
        self.assertIn("查资料或写文档", doc_info["label"])

        # Custom project page with clean title instead of generic "浏览网页"
        proj_info = self.sm.classify_foreground_activity("chrome.exe", "(2) 毕业设计管理系统 - Google Chrome")
        self.assertEqual(proj_info["category"], "browser")
        self.assertIn("毕业设计管理系统", proj_info["label"])
        self.assertNotIn("(2)", proj_info["label"])

        # Privacy redaction stays strict
        for secret_title in (
            "支付宝收银台 - Google Chrome",
            "无痕模式 - Google Chrome",
            "收件箱 - QQ邮箱 - Microsoft Edge",
            "账户登录验证 - Chrome",
        ):
            priv = self.sm.classify_foreground_activity("chrome.exe", secret_title)
            self.assertEqual(priv["category"], "private")
            self.assertEqual(priv["label"], "")

        # Nooki window recognized & remembers previous external activity
        nooki = self.sm.classify_foreground_activity("electron.exe", "栖隅 · Nooki")
        self.assertEqual(nooki["category"], "companion")
        self.assertIn("栖隅", nooki["label"])

        self.sm._remember_external_activity(dev_info, now_ts=1000.0)
        self.assertIn("调试项目", self.sm._recent_external_label(1120.0))
        self.assertEqual(self.sm._recent_external_label(1500.0), "")

    async def test_free_text_persona_voice_flows_into_monitor_proactive_and_diary(self) -> None:
        from unittest.mock import patch
        from core import companion_proactive, diary, personas

        whale = {
            "id": "p_whale123",
            "name": "鲸鱼娘",
            "text": "你是鲸鱼娘，自称本鲸，叫对方主人，嘴硬心软。\n\n## 说话示例\n主人：在干嘛\n鲸鱼娘：躺着，怎么了",
        }
        seen_sys: list[str] = []

        async def capture_model(messages, *, model=""):
            seen_sys.append(messages[0]["content"])
            return "本鲸替主人瞄了一眼，内存 40%、CPU 20%，稳得很。"

        with patch.object(personas, "get", return_value=whale):
            await self.sm.check_and_report(
                "p_whale123",
                metrics=self._metrics(mem=40.0, cpu=20.0),
                force_test=True,
                model_call=capture_model,
            )
            await companion_proactive.maybe_speak(
                "p_whale123",
                trigger="manual_test",
                model_call=capture_model,
            )
            diary_sys = diary._system_for_material({"persona": "p_whale123"})

        self.assertEqual(len(seen_sys), 2)
        for sys_txt in (*seen_sys, diary_sys):
            self.assertIn("鲸鱼娘", sys_txt)
            self.assertIn("本鲸", sys_txt)

    def test_four_layer_native_win32_game_detection_and_exclusions(self) -> None:
        # Layer 1: Unity / Unreal window class catches arbitrary Steam co-op & new games without whitelist
        unity_game = self.sm.classify_foreground_activity(
            "MyCoopRacer.exe",
            "Underground Garage (64-bit, DX11)",
            window_class="UnityWndClass",
        )
        self.assertTrue(unity_game["is_gaming"])
        self.assertEqual(unity_game["category"], "game")
        self.assertEqual(unity_game["label"], "正在玩《Underground Garage》")

        ue_game = self.sm.classify_foreground_activity(
            "YiRen-Win64-Shipping.exe",
            "异人之下 - DirectX 12",
            window_class="UnrealWindow",
        )
        self.assertTrue(ue_game["is_gaming"])
        self.assertEqual(ue_game["label"], "正在玩《异人之下》")

        # Layer 2: Steam install path fallback when window title is generic ("Game")
        steam_path_game = self.sm.classify_foreground_activity(
            "Game.exe",
            "Game",
            exe_path=r"D:\SteamLibrary\steamapps\common\Drive_Beyond_Horizons\Binaries\Game.exe",
        )
        self.assertTrue(steam_path_game["is_gaming"])
        self.assertEqual(steam_path_game["label"], "正在玩《Drive Beyond Horizons》")

        # Layer 3: D3D fullscreen catches unknown custom-engine games
        dx_game = self.sm.classify_foreground_activity(
            "CustomIndie.exe",
            "星际漂流记",
            is_d3d_fullscreen=True,
        )
        self.assertTrue(dx_game["is_gaming"])
        self.assertEqual(dx_game["label"], "正在玩《星际漂流记》")

        # Layer 4: Android emulators extract game name cleanly
        emu = self.sm.classify_foreground_activity("MuMuPlayer.exe", "异人之下 - MuMu模拟器12")
        self.assertTrue(emu["is_gaming"])
        self.assertEqual(emu["label"], "在用模拟器玩《异人之下》")

        # Exclusions: media players, Steam utilities (Wallpaper Engine), Unity Editor, and PPT must NOT trigger gaming
        for proc, title, kwargs in (
            ("PotPlayerMini64.exe", "电影.mkv - PotPlayer", {"is_d3d_fullscreen": True}),
            ("POWERPNT.EXE", "期末答辩.pptx - PowerPoint", {"is_d3d_fullscreen": True}),
            ("wallpaper64.exe", "Wallpaper Engine", {"exe_path": r"C:\Steam\steamapps\common\wallpaper_engine\wallpaper64.exe", "is_d3d_fullscreen": True}),
            ("Unity.exe", "MyProject - Unity 2022.3", {"window_class": "UnityWndClass"}),
            ("blender.exe", "Scene.blend", {"exe_path": r"C:\Steam\steamapps\common\Blender\blender.exe"}),
        ):
            res = self.sm.classify_foreground_activity(proc, title, **kwargs)
            self.assertFalse(res["is_gaming"], f"{proc} should not be flagged as gaming: {res}")

        # Privacy redaction still wins over everything
        priv = self.sm.classify_foreground_activity(
            "CustomGame.exe",
            "账号登录验证",
            window_class="UnityWndClass",
            is_d3d_fullscreen=True,
        )
        self.assertEqual(priv["category"], "private")
        self.assertFalse(priv["is_gaming"])

    def test_steam_manifest_local_cache_and_peek_target_guards(self) -> None:
        import json
        from unittest.mock import patch

        steamapps = self.data_dir / "SteamLibrary" / "steamapps"
        game_dir = steamapps / "common" / "Underground_Garage"
        game_dir.mkdir(parents=True, exist_ok=True)
        (steamapps / "appmanifest_1452250.acf").write_text(
            '"AppState"\n{\n\t"appid"\t\t"1452250"\n\t"name"\t\t"Underground Garage"\n\t"installdir"\t\t"Underground_Garage"\n}\n',
            encoding="utf-8",
        )
        cache_file = self.data_dir / "steam_game_cache.json"
        cache_file.write_text(
            json.dumps({
                "1452250": {
                    "name_zh": "地下车库模拟",
                    "tags": ["模拟", "竞速", "多人"],
                    "ts": 1700000000,
                },
            }, ensure_ascii=False),
            encoding="utf-8",
        )
        orig_cache = self.sm.STEAM_CACHE_FILE
        try:
            self.sm.STEAM_CACHE_FILE = cache_file
            self.sm._STEAM_META_CACHE = None
            self.sm._STEAM_MANIFEST_INDEX.clear()
            info = self.sm.classify_foreground_activity(
                "Game.exe",
                "Game",
                exe_path=str(game_dir / "Game.exe"),
            )
            self.assertTrue(info["is_gaming"])
            self.assertEqual(info["steam_appid"], "1452250")
            self.assertIn("地下车库模拟", info["label"])
            self.assertIn("多人", info["label"])
        finally:
            self.sm.STEAM_CACHE_FILE = orig_cache
            self.sm._STEAM_META_CACHE = None
            self.sm._STEAM_MANIFEST_INDEX.clear()

        # get_peek_target remembers non-private external game when user switches to Nooki,
        # and strictly blocks when require_gaming=True on non-game / WeChat windows
        fake_game = {
            "label": "正在玩《地下车库模拟》",
            "category": "game",
            "is_gaming": True,
            "process": "Game.exe",
            "title": "地下车库模拟",
            "hwnd": 12345,
            "pid": 999,
        }
        self.sm._remember_external_activity(fake_game, now_ts=1000.0)
        with patch.object(
            self.sm,
            "probe_foreground_activity",
            return_value={"label": "正在看栖隅", "category": "companion", "is_gaming": False, "process": "electron.exe", "hwnd": 1},
        ):
            mention_res = self.sm.get_peek_target(require_gaming=False, now_ts=1030.0)
            self.assertTrue(mention_res["eligible"])
            self.assertEqual(mention_res["target"]["hwnd"], 12345)

            watch_res = self.sm.get_peek_target(require_gaming=True, now_ts=1030.0)
            self.assertFalse(watch_res["eligible"])

        # Settings round-trip preserves the 3 new peek/watch controls
        saved = self.sm.save_settings(
            screen_peek_on_mention=False,
            screen_peek_hotkey="Ctrl+Alt+G",
            game_watch_enabled=True,
        )
        self.assertFalse(saved["screen_peek_on_mention"])
        self.assertEqual(saved["screen_peek_hotkey"], "Ctrl+Alt+G")
        self.assertTrue(saved["game_watch_enabled"])


if __name__ == "__main__":
    unittest.main()
