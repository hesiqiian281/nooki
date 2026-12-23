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

    async def test_agent_running_blocks_lull_and_injects_real_progress_and_narration_cooldown(self) -> None:
        from core import agent_dispatch

        pid = "p_77777777"
        self.cp.save_settings(enabled=True, focus_mute=True, cooldown_min=30)
        t0 = datetime(2026, 12, 22, 15, 48)
        activity = {
            "running": True,
            "phase": "running",
            "projectTitle": "12-虚拟局域网配置",
            "prompt": "按连线方案把 21 台设备连好",
            "stepCount": 135,
            "elapsedMin": 20,
            "awaitingApproval": False,
        }

        # Defense-in-depth: gentle_lull and idle_return are suppressed while Agent runs
        for trig in ("gentle_lull", "idle_return"):
            suppressed = self.cp.evaluate_impulse(
                pid, trigger=trig, agent_activity=activity, dt=t0, now_ts=t0.timestamp(),
            )
            self.assertEqual(suppressed["action"], "suppress")
            self.assertEqual(suppressed["reason"], "agent_running_lull_suppressed")

        # quiet_checkin while Agent runs passes with real Agent progress & anti-hallucination rule
        captured: list[tuple[str, str]] = []

        async def fake_model(messages, *, model=""):
            captured.append((messages[0]["content"], messages[1]["content"]))
            return "后台那二十来条线还在跑着呢，先喝口水慢慢等它连完。"

        spoken = await self.cp.maybe_speak(
            pid,
            trigger="quiet_checkin",
            agent_activity=activity,
            dt=t0,
            now_ts=t0.timestamp(),
            model_call=fake_model,
        )
        self.assertEqual(spoken["action"], "speak")
        self.assertEqual(len(captured), 1)
        sys_text, user_text = captured[0]
        self.assertIn("严禁假设任务已经做完", sys_text)
        self.assertIn("看你刚停下手", sys_text)
        self.assertIn("第 135 步", user_text)
        self.assertIn("约 20 分钟", user_text)
        self.assertIn("12-虚拟局域网配置", user_text)

        # Fallback bubble when model fails while awaiting approval reminds user cleanly
        async def boom_model(messages, *, model=""):
            raise RuntimeError("owned fallback")

        approval_activity = {**activity, "awaitingApproval": True, "approvalSummary": "执行保存脚本"}
        fb = await self.cp.maybe_speak(
            pid,
            trigger="manual_test",
            agent_activity=approval_activity,
            dt=t0,
            now_ts=t0.timestamp(),
            model_call=boom_model,
        )
        self.assertEqual(fb["action"], "speak")
        self.assertIn("确认", fb["text"])

        # record_assistant_spoke pushes cooldown forward without incrementing consecutive_ignores
        pid_nar = "p_66666666"
        self.cp.record_assistant_spoke(pid_nar, now_ts=t0.timestamp())
        st = self.cp.status(pid_nar)
        self.assertEqual(st["consecutive_ignores"], 0)
        held = self.cp.evaluate_impulse(pid_nar, trigger="quiet_checkin", dt=t0, now_ts=t0.timestamp() + 300)
        self.assertEqual(held["action"], "hold")
        self.assertEqual(held["reason"], "cooldown")

        # Normal foreground chat inventory also includes running stepCount & elapsedMin
        inv = agent_dispatch.build_sessions_context([{
            "id": "proj_1234",
            "title": "12-虚拟局域网配置",
            "cwd": "E:/work",
            "isCurrent": True,
            "isRunning": True,
            "runningPrompt": "按连线方案连好拓扑",
            "runningStepCount": 135,
            "runningElapsedMin": 20,
            "awaitingApproval": False,
            "taskCount": 2,
        }])
        self.assertIn("第 135 步", inv)
        self.assertIn("已运行约 20 分钟", inv)
        self.assertIn("尚未完成", inv)


if __name__ == "__main__":
    unittest.main()
