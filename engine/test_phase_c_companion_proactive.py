"""Phase C tests: Inner Monologue impulse gate, focus/quiet suppression,
soft feedback cooldown adaptation, and late-night daily cap.
"""
from __future__ import annotations

import sys
import tempfile
import unittest
import unittest.mock
from datetime import datetime
from pathlib import Path

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class PhaseCCompanionProactiveTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import companion_proactive, life, runtime
        self.cp = companion_proactive
        self.life = life
        self.runtime = runtime
        self._orig = {
            "cp": companion_proactive.STATE_FILE,
            "life": life.FILE,
            "runtime": runtime.FILE,
        }
        companion_proactive.STATE_FILE = self.data_dir / "companion_proactive.json"
        life.FILE = self.data_dir / "life.json"
        runtime.FILE = self.data_dir / "runtime.json"
        runtime._cache = None

    def tearDown(self) -> None:
        self.cp.STATE_FILE = self._orig["cp"]
        self.life.FILE = self._orig["life"]
        self.runtime.FILE = self._orig["runtime"]
        self.runtime._cache = None
        self._tmp.cleanup()

    def test_focus_lock_and_quiet_hours_suppression(self) -> None:
        pid = "p_dddddddd"
        daytime = datetime(2026, 11, 30, 14, 30)
        night_quiet = datetime(2026, 11, 30, 3, 15)

        self.assertEqual(
            self.cp.evaluate_impulse(pid, trigger="idle_return", focus_active=True, dt=daytime, now_ts=daytime.timestamp())["action"],
            "suppress",
        )
        self.assertEqual(
            self.cp.evaluate_impulse(pid, trigger="idle_return", locked=True, dt=daytime, now_ts=daytime.timestamp())["action"],
            "suppress",
        )
        self.assertEqual(
            self.cp.evaluate_impulse(pid, trigger="idle_return", dt=night_quiet, now_ts=night_quiet.timestamp())["action"],
            "suppress",
        )
        # Disabling feature suppresses all non-manual triggers
        self.cp.save_settings(enabled=False)
        self.assertEqual(
            self.cp.evaluate_impulse(pid, trigger="idle_return", dt=daytime, now_ts=daytime.timestamp())["reason"],
            "disabled",
        )
        # Manual test still works even when auto disabled
        self.assertEqual(
            self.cp.evaluate_impulse(pid, trigger="manual_test", dt=daytime, now_ts=daytime.timestamp())["action"],
            "speak",
        )

    async def test_soft_feedback_cooldown_and_late_night_single_cap(self) -> None:
        pid = "p_eeeeeeee"
        self.cp.save_settings(enabled=True, focus_mute=True, cooldown_min=30)
        t0 = datetime(2026, 11, 30, 15, 0)

        async def fake_model(messages, *, model=""):
            return "回来啦，刚把桌边收拾好等你。"

        first = await self.cp.maybe_speak(
            pid, trigger="idle_return", dt=t0, now_ts=t0.timestamp(), model_call=fake_model,
        )
        self.assertEqual(first["action"], "speak")
        self.assertIn("回来啦", first["text"])

        # Within cooldown -> held quietly
        hold = self.cp.evaluate_impulse(
            pid, trigger="idle_return", dt=t0, now_ts=t0.timestamp() + 600,
        )
        self.assertEqual(hold["action"], "hold")
        self.assertEqual(hold["reason"], "cooldown")

        # Two consecutive ignores stretch cooldown significantly
        fb1 = self.cp.record_feedback(pid, thought_id=first["thought_id"], outcome="ignored")
        fb2 = self.cp.record_feedback(pid, thought_id="th_2", outcome="ignored")
        self.assertEqual(fb1["consecutive_ignores"], 1)
        self.assertEqual(fb2["consecutive_ignores"], 2)
        self.assertGreater(fb2["next_cooldown_min"], 60.0)

        # Engaging resets consecutive ignores back to 0 and restores base cooldown
        fb3 = self.cp.record_feedback(pid, thought_id=first["thought_id"], outcome="engaged")
        self.assertEqual(fb3["consecutive_ignores"], 0)
        self.assertEqual(fb3["next_cooldown_min"], 30.0)

        # Late night allowed once per date
        late = datetime(2026, 11, 30, 23, 45)
        n1 = await self.cp.maybe_speak(
            pid, trigger="late_night", dt=late, now_ts=late.timestamp(), model_call=fake_model,
        )
        self.assertEqual(n1["action"], "speak")
        n2 = self.cp.evaluate_impulse(
            pid, trigger="late_night", dt=late, now_ts=late.timestamp() + 7200,
        )
        self.assertEqual(n2["action"], "suppress")
        self.assertEqual(n2["reason"], "late_night_already_sent")

    async def test_quiet_checkin_and_recent_chat_spacing(self) -> None:
        pid = "p_ffffffff"
        self.cp.save_settings(enabled=True, focus_mute=True, cooldown_min=30)
        t0 = datetime(2026, 12, 1, 15, 0)

        # User just chatted -> recent_chat holds non-manual proactive speech
        self.cp.record_user_chat(pid, now_ts=t0.timestamp())
        held = self.cp.evaluate_impulse(
            pid, trigger="quiet_checkin", dt=t0, now_ts=t0.timestamp() + 120,
        )
        self.assertEqual(held["action"], "hold")
        self.assertEqual(held["reason"], "recent_chat")

        # After spacing elapses -> quiet_checkin passes cleanly
        seen_prompts: list[str] = []

        async def fake_model(messages, *, model=""):
            seen_prompts.append(messages[1]["content"])
            return "忙了一阵子啦，现在在弄什么呢？"

        later = datetime(2026, 12, 1, 15, 25)
        res = await self.cp.maybe_speak(
            pid,
            trigger="quiet_checkin",
            scope="desktop:local-user:persona:p_ffffffff",
            dt=later,
            now_ts=later.timestamp(),
            model_call=fake_model,
        )
        self.assertEqual(res["action"], "speak")
        self.assertEqual(res["trigger"], "quiet_checkin")
        self.assertIn("忙了一阵子啦", res["text"])
        self.assertEqual(len(seen_prompts), 1)

    async def test_persona_aware_pacing_jitter_and_no_daily_hard_cap(self) -> None:
        import random
        from core import personas
        pid = "p_99999999"
        self.cp.save_settings(enabled=True, focus_mute=True, cooldown_min=30)

        async def fake_model(messages, *, model=""):
            return "顺手来跟你打个招呼呀。"

        # Auto style adapts to persona traits (lively vs quiet)
        with unittest.mock.patch.object(
            personas,
            "get",
            side_effect=lambda x: {"id": x, "text": "性格非常活泼元气又爱撒娇"} if x == pid else None,
        ):
            st_lively = self.cp.status(pid)
            self.assertLess(st_lively["pace_factor"], 1.0)
        with unittest.mock.patch.object(
            personas,
            "get",
            side_effect=lambda x: {"id": x, "text": "性格高冷慢热、安静寡言"} if x == pid else None,
        ):
            st_quiet = self.cp.status(pid)
            self.assertGreater(st_quiet["pace_factor"], 1.0)

        # Explicit style override works per persona
        self.cp.save_settings(persona_id=pid, style="lively")
        self.assertEqual(self.cp.status(pid)["style"], "lively")
        self.assertLess(self.cp.status(pid)["effective_cooldown_min"], 30.0)

        # Random jitter + ambient spontaneity + NO daily hard cap across 8 organic cycles
        class _HighRand(random.Random):
            def random(self):
                return 0.99

            def uniform(self, a, b):
                return (a + b) / 2.0

        class _LowRand(random.Random):
            def random(self):
                return 0.01

            def uniform(self, a, b):
                return 1.25

        t0 = datetime(2026, 12, 2, 10, 0).timestamp()
        first = await self.cp.maybe_speak(pid, trigger="quiet_checkin", now_ts=t0, model_call=fake_model, rng=_LowRand())
        self.assertEqual(first["action"], "speak")

        # High random roll on subsequent quiet_checkin defers gently instead of mechanical firing
        t1 = t0 + 40 * 60
        deferred = await self.cp.maybe_speak(pid, trigger="quiet_checkin", now_ts=t1, model_call=fake_model, rng=_HighRand())
        self.assertEqual(deferred["action"], "hold")
        self.assertEqual(deferred["reason"], "spontaneous_defer")

        # Immediately after deferral, next probe is still held by deferred next_speak_after
        blocked = self.cp.evaluate_impulse(pid, trigger="idle_return", now_ts=t1 + 60)
        self.assertEqual(blocked["reason"], "cooldown")

        # Multiple organic speaks in one day are NOT blocked by a hard daily cap
        pid_day = "p_88888888"
        self.cp.save_settings(persona_id=pid_day, style="lively")
        spoke_count = 0
        cur_ts = datetime(2026, 12, 3, 9, 0).timestamp()
        for i in range(8):
            r = await self.cp.maybe_speak(pid_day, trigger="idle_return", now_ts=cur_ts, model_call=fake_model, rng=_LowRand())
            self.assertEqual(r["action"], "speak", f"blocked unexpectedly at iteration {i}: {r}")
            spoke_count += 1
            cur_ts += 90 * 60
        self.assertEqual(spoke_count, 8)


if __name__ == "__main__":
    unittest.main()
