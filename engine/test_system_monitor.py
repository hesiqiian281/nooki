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


if __name__ == "__main__":
    unittest.main()
