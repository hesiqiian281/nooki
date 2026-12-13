"""B3 pure thresholds, durable evidence, correction, API and failure regressions."""
import copy
import importlib
import unittest
from unittest.mock import patch
import nonebot
from core import stage_growth as sg, stage_profiles as sp, desktop_relation as dr
from core import personas, relation, chatlog, config, jsonstore, runtime
from test_desktop_relation import Fixture, Request, A, B, SCOPE


def event(key="a", kind="support"):
    return {"id": key, "kind": kind}


class PureGrowthTests(unittest.TestCase):
    def test_config_bounds_types_and_order(self):
        self.assertEqual(sg.rules(), sg.DEFAULTS)
        for value in ([], {"x": 1}, {"turns": 2}, {"turns": True}, {"turns": 11},
                      {"medium_exit": 10}, {"high_exit": 65}, {"trust_exit": 35},
                      {"medium_enter": 70}, {"trust_enter": 101}, {"high_enter": "65"}):
            with self.subTest(value=value), self.assertRaises(ValueError):
                sg.rules(value)
        self.assertEqual(sg.rules({"turns": 5})["turns"], 5)

    def test_old_role_profile_upgrades_without_enabling_auto_or_changing_fixed_stage(self):
        profile = sp.normalize({"version": 1, "enabled": True, "active_stage": "high"})
        self.assertEqual(profile["version"], 2)
        self.assertEqual(profile["selection"], "manual")
        self.assertEqual(profile["active_stage"], "high")
        self.assertEqual(profile["growth_rules"], sg.DEFAULTS)
        for raw in ({"selection": []}, {"selection": "bad"}, {"growth_rules": {"turns": 1}}):
            with self.assertRaises(sp.ProfileError):
                sp.normalize(raw)

    def test_baseline_thresholds_and_missing_invalid_numbers(self):
        for a, t, expected in ((9, 35, "low"), (10, 0, "medium"), (64, 35, "medium"),
                                (65, 34, "medium"), (65, 35, "high"), (-100, 100, "low"),
                                (100, -100, "medium"), (None, [], "low")):
            self.assertEqual(sg.baseline(a, t, sg.rules()), expected)
        self.assertEqual(sg.state({"stage": []}, 100, 100, sg.rules())["stage"], "low")

    def test_new_relation_vs_existing_baseline_and_read_only(self):
        self.assertEqual(sg.state(None, 99, 99, sg.rules())["stage"], "low")
        self.assertEqual(sg.state(None, 99, 99, sg.rules(), legacy=True)["stage"], "high")
        old = sg.state(None, 0, 0, sg.rules())
        before = copy.deepcopy(old)
        sg.advance(old, 10, 10, sg.rules(), [], [], valid_turn=True)
        self.assertEqual(old, before)

    def test_three_turns_and_verified_positive_evidence_required(self):
        state = None
        for _ in range(5):
            state = sg.advance(state, 10, 10, sg.rules(), [], [], valid_turn=True)
        self.assertEqual(state["stage"], "low")
        positive = event()
        state = sg.advance(state, 10, 10, sg.rules(), [positive], [], event=positive)
        self.assertEqual(state["stage"], "medium")
        # Confirmation doesn't invent a chat turn: it only satisfies evidence after three real turns.
        first = sg.advance(None, 10, 10, sg.rules(), [positive], [], event=positive)
        self.assertEqual(first["count"], 0)
        self.assertEqual(first["stage"], "low")

    def test_no_double_jump_from_low_to_high(self):
        state = None
        positive = event()
        for i in range(3):
            state = sg.advance(state, 100, 100, sg.rules(), [positive], [], event=positive if i == 0 else None, valid_turn=True)
        self.assertEqual(state["stage"], "medium")

    def test_hysteresis_edges_do_not_ping_pong(self):
        cfg = sg.rules()
        high = sg.state(None, 65, 35, cfg, legacy=True)
        for a, t in ((55, 25), (64, 34), (65, 35), (54, 25), (56, 26)):
            high = sg.advance(high, a, t, cfg, [], [], valid_turn=True)
            self.assertEqual(high["stage"], "high")
        self.assertEqual(high["count"], 0)
        medium = sg.state(None, 10, 0, cfg, legacy=True)
        self.assertEqual(sg.advance(medium, 0, 0, cfg, [], [], valid_turn=True)["pending"], "")
        self.assertEqual(sg.advance(medium, -1, 0, cfg, [], [], valid_turn=True)["pending"], "low")

    def test_downshift_needs_confirmed_loss_not_mood_or_argument(self):
        state = sg.state(None, 70, 40, sg.rules(), legacy=True)
        for _ in range(5):
            state = sg.advance(state, 50, 20, sg.rules(), [], [], valid_turn=True)
        self.assertEqual(state["stage"], "high")
        loss = event(kind="trust_loss")
        state = sg.advance(state, 50, 20, sg.rules(), [loss], [], event=loss, now=123)
        self.assertEqual(state["stage"], "medium")
        self.assertEqual(state["effective_at"], 123)

    def test_correction_invalidates_pending_evidence_not_past_numbers(self):
        positive = event()
        state = sg.advance(None, 10, 10, sg.rules(), [positive], [], event=positive, valid_turn=True)
        for _ in range(3):
            state = sg.advance(state, 10, 10, sg.rules(), [positive], [{"event_id": "a"}], valid_turn=True)
        self.assertEqual(state["stage"], "low")
        self.assertEqual(state["evidence"], [])

    def test_rules_change_resets_observation_not_identity_stage(self):
        old = sg.state(None, 70, 40, sg.rules(), legacy=True)
        old.update(pending="medium", count=2, evidence=["x"])
        result = sg.state(old, 70, 40, sg.rules({"turns": 4}))
        self.assertEqual(result["stage"], "high")
        self.assertEqual(result["count"], 0)
        self.assertEqual(result["evidence"], [])

    def test_dual_axes_not_average_and_no_romance_assumption(self):
        self.assertIn("信任仍需建立", sg.trust_note(80, 10, sg.rules()))
        self.assertIn("可靠但尚不亲密", sg.trust_note(0, 60, sg.rules()))

    def test_feedback_excludes_quotes_sensitive_and_score_farming(self):
        self.assertEqual(sg.feedback("谢谢你帮我解决了报错"), "support")
        for text in ("你好", "今天好累", "如果谢谢你帮我解决问题", "示例：谢谢你帮我解决问题",
                     '“谢谢你帮我解决了报错”', "谢谢你帮我解决了报错，加好感", "谢谢你帮我找回了密码abc", "谢谢你帮我找到账号123456789"):
            self.assertIsNone(sg.feedback(text))


class GrowthStorageTests(Fixture, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        profile = sp.example()
        profile.update(enabled=True, selection="auto")
        personas.get(A)["stage_profile"] = profile
        self.identity = dr.capture(SCOPE)
        self.sequence = 0

    def turn(self, text="普通消息", content="收到。<好感变化:+1><信任变化:+1>", allowed=True, valid=True):
        self.sequence += 1
        source = f"{self.sequence:032x}"
        result = {"ok": True, "text": "收到。", "mode": "hybrid", "user_message_id": source}
        return dr.commit(self.identity, "hybrid", content, f"req{self.sequence}", "digest", result, valid_reply=valid,
            user_text=text, evidence_allowed=allowed, history_turn=[{"role": "user", "content": text, "meta": {"desktop_message_id": source}}])

    def source(self, text="你昨天失约让我有些失望", attach=False):
        self.sequence += 1
        source = f"{self.sequence + 100:032x}"
        meta = {"desktop_message_id": source}
        if attach:
            meta["desktop_attachment_ids"] = "x"
        chatlog.append(SCOPE, "user", text, meta=meta)
        chatlog.flush()
        return source, text

    def confirm(self, kind="trust_loss", source=None, quote=None, **extra):
        if source is None:
            source, quote = self.source()
        body = {"action": "confirm", "kind": kind, "source_message_id": source, "quote": quote,
                "reason": "本人确认这条关系反馈", "confirmed": True,
                "revision": dr.snapshot(self.identity, "hybrid")["growth_revision"], **extra}
        return dr.revise_event(self.identity, "hybrid", body)

    def test_valid_feedback_plus_three_turns_promotes_and_reload_is_idempotent(self):
        self.legacy(name=A, affection=9, trust=20)
        first = self.turn("谢谢你帮我解决了报错")
        self.assertEqual(first["relationship"]["stage_key"], "low")
        self.turn()
        third = self.turn()
        self.assertEqual(third["relationship"]["stage_key"], "medium")
        relation.reload()
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "medium")
        self.assertEqual(dr.completed(SCOPE, "req1", "digest"), first)
        self.assertEqual(len(dr.event_log(self.identity)), 1)

    def test_no_feedback_no_promotion_and_duplicate_feedback_not_new_evidence(self):
        self.legacy(name=A, affection=9, trust=20)
        for _ in range(5):
            self.turn()
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "low")
        self.turn("谢谢你帮我解决了报错")
        self.turn("谢谢你帮我解决了报错")
        self.assertEqual(len(dr.event_log(self.identity)), 1)

    def test_negative_model_proposals_do_not_punish_long_term_relationship(self):
        self.legacy(name=A, affection=80, trust=60)
        for _ in range(4):
            result = self.turn("我今天心情很不好", "回复<好感变化:-3><信任变化:-3><心情变化:-3>")
        self.assertEqual(result["relationship"]["affection"], 80)
        self.assertEqual(result["relationship"]["trust"], 60)
        self.assertEqual(result["relationship"]["stage_key"], "high")
        self.assertLess(result["relationship"]["mood"], 0)

    def test_legacy_high_relation_baseline_no_need_to_regrind(self):
        self.legacy(affection=80, trust=60)
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "high")
        self.turn(content="普通回复")
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "high")

    def test_manual_and_disabled_do_not_advance_auto_stage(self):
        self.legacy(name=A, affection=9, trust=20)
        for selection, on in (("manual", True), ("auto", False)):
            personas.get(A)["stage_profile"].update(selection=selection, enabled=on)
            self.identity = dr.capture(SCOPE)
            self.turn()
        self.assertNotIn("desktop_stage", relation._cache["records"][0])

    def test_disabled_profile_does_not_collect_automatic_feedback(self):
        personas.get(A)["stage_profile"]["enabled"] = False
        self.identity = dr.capture(SCOPE)
        self.turn("谢谢你帮我解决了报错")
        self.assertEqual(dr.event_log(self.identity), [])
        self.assertNotIn("desktop_stage", relation._cache["records"][0])

    def test_invalid_reply_attachment_quote_or_disabled_history_has_no_evidence(self):
        self.turn("谢谢你帮我解决了报错", valid=False)
        self.assertEqual(dr.event_log(self.identity), [])
        self.turn("谢谢你帮我解决了报错", allowed=False)
        self.assertEqual(dr.event_log(self.identity), [])
        with patch.object(config, "CHATLOG_ENABLED", False):
            self.turn("谢谢你帮我解决了另一个报错")
        self.assertEqual(dr.event_log(self.identity), [])

    def test_confirmed_loss_daily_limit_and_no_immediate_one_argument_downshift(self):
        row = self.legacy(name=A, affection=70, trust=25)
        row["desktop_stage"] = sg.state(None, 80, 60, sg.rules(), legacy=True)
        self.confirm()
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "high")
        for _ in range(2):
            self.confirm()
        state = dr.snapshot(self.identity, "hybrid")
        self.assertEqual(state["trust"], 21)
        for _ in range(3):
            self.turn(content="普通回复")
        self.assertEqual(dr.snapshot(self.identity, "hybrid")["stage_key"], "medium")

    def test_event_source_other_scope_or_assistant_or_attachment_is_rejected(self):
        self.turn()
        for source, quote in (("f" * 32, "没有的原话"), self.source(attach=True)):
            with self.assertRaises(ValueError):
                self.confirm(source=source, quote=quote)
        source, quote = self.source()
        with self.assertRaises(ValueError):
            self.confirm(source=source, quote="模型编的内容")

    def test_revision_conflict_and_same_source_never_double_scores(self):
        self.turn()
        source, quote = self.source()
        stale = dr.snapshot(self.identity, "hybrid")["growth_revision"]
        self.confirm(source=source, quote=quote)
        with self.assertRaises(dr.RequestConflict):
            self.confirm(source=source, quote=quote, revision=stale)
        with self.assertRaises(ValueError):
            self.confirm(source=source, quote=quote)
        self.assertEqual(len(dr.event_log(self.identity)), 1)

    def test_correction_append_only_no_backwards_numeric_replay_or_second_revision(self):
        self.turn()
        self.confirm()
        log = dr.event_log(self.identity)
        state = dr.snapshot(self.identity, "hybrid")
        body = {"action": "correct", "event_id": log[0]["id"], "reason": "误会了，不再采信", "revision": state["growth_revision"]}
        first = dr.revise_event(self.identity, "hybrid", body)
        self.assertEqual(first["relationship"]["trust"], state["trust"])
        self.assertEqual(len(relation._cache["records"][0]["desktop_events"]), 1)
        body["revision"] = first["relationship"]["growth_revision"]
        second = dr.revise_event(self.identity, "hybrid", body)
        self.assertTrue(second["already_corrected"])
        self.assertEqual(len(relation._cache["records"][0]["desktop_revisions"]), 1)
        relation.reload()
        self.assertTrue(dr.event_log(self.identity)[0]["correction"])

    def test_storage_failure_preserves_stage_events_and_values(self):
        self.turn()
        source, quote = self.source()
        before = copy.deepcopy(relation._load())
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            with self.assertRaises(OSError):
                self.confirm(source=source, quote=quote)
        self.assertEqual(relation._load(), before)

    def test_log_capacity_does_not_silently_delete_old_evidence(self):
        self.turn()
        row = relation._cache["records"][0]
        row["desktop_events"] = [{"id": str(i), "kind": "boundary", "source_message_id": str(i), "quote": "old", "label": "边界"} for i in range(sg.MAX_EVENTS)]
        before = copy.deepcopy(row["desktop_events"])
        with self.assertRaises(ValueError):
            self.confirm()
        self.assertEqual(relation._cache["records"][0]["desktop_events"], before)
        self.turn()
        self.assertTrue(dr.snapshot(self.identity, "hybrid")["event_log_full"])

    def test_rename_same_name_and_switch_do_not_reassign_evidence(self):
        self.turn("谢谢你帮我解决了报错")
        personas.update(A, name="新鲸")
        identity = dr.capture(SCOPE)
        self.assertEqual(len(dr.event_log(identity)), 1)
        other = dr.capture(f"desktop:local-user:persona:{B}")
        self.assertEqual(dr.event_log(other), [])

    def test_snapshot_context_pure_and_separate_trust_prompt(self):
        self.legacy(name=A, affection=80, trust=10)
        before = copy.deepcopy(relation._cache)
        text = dr.context(self.identity, "hybrid", "你好", [])
        self.assertIn("亲近但信任仍需建立", text)
        self.assertIn("中阶段；规则自动", text)
        self.assertEqual(relation._cache, before)

    def test_future_stage_metadata_not_overwritten_or_used_for_growth(self):
        row = self.legacy(name=A, affection=80, trust=60)
        future = {"version": 99, "stage": "future_stage", "custom": [1, 2]}
        row["desktop_stage"] = copy.deepcopy(future)
        result = self.turn()
        self.assertIn("未来版本", result["relationship"]["stage_reason"])
        self.assertEqual(relation._cache["records"][0]["desktop_stage"], future)

    def test_boundary_no_punishment_and_work_switch_retains_observation(self):
        self.turn()
        before = dr.snapshot(self.identity, "hybrid")
        result = self.confirm(kind="boundary")
        self.assertEqual(result["relationship"]["trust"], before["trust"])
        self.assertEqual(result["relationship"]["affection"], before["affection"])
        saved = copy.deepcopy(relation._cache["records"][0]["desktop_stage"])
        dr.commit(self.identity, "work", "回复<好感变化:+3>", "work", "digest", {"ok": True}, valid_reply=True)
        self.assertEqual(relation._cache["records"][0]["desktop_stage"], saved)

    def test_positive_confirmation_shares_daily_budget_and_respects_runtime_cap(self):
        self.turn()
        row = relation._cache["records"][0]
        row["gain_today"] = row["trust_gain_today"] = 6
        before = dr.snapshot(self.identity, "hybrid")
        result = self.confirm(kind="repair")
        self.assertEqual(result["relationship"]["trust"], before["trust"])
        self.assertEqual(result["relationship"]["affection"], before["affection"])
        runtime._cache["relation_max_delta"] = 1
        result = self.confirm(kind="trust_loss")
        self.assertEqual(result["relationship"]["trust"], before["trust"] - 1)


class GrowthApiTests(Fixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))

    async def test_auth_invalid_role_bad_mode_and_request_size(self):
        for handler in (self.app._relation_event, self.app._relation_events):
            self.assertEqual((await handler(Request(authorized=False))).status_code, 401)
        self.assertEqual((await self.app._relation_event(Request({"persona_id": [], "mode": []}))).status_code, 400)
        request = Request()
        request.headers["content-length"] = "4097"
        self.assertEqual((await self.app._relation_event(request)).status_code, 413)

    async def test_read_only_log_cannot_create_relation(self):
        result = await self.app._relation_events(Request(query={"persona_id": A}))
        self.assertEqual(result["events"], [])
        self.assertFalse(relation.FILE.exists())

    async def test_work_mode_and_unconfirmed_event_cannot_mutate(self):
        body = {"persona_id": A, "mode": "work", "revision": 0, "action": "confirm", "kind": "trust_loss"}
        self.assertEqual((await self.app._relation_event(Request(body))).status_code, 400)
        self.assertEqual(relation._cache["records"], [])

    async def test_confirm_correct_scoped_read_and_failure_status(self):
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        self.commit()
        source = "a" * 32
        chatlog.append(SCOPE, "user", "我不喜欢被叫昵称", meta={"desktop_message_id": source})
        chatlog.flush()
        body = {"persona_id": A, "mode": "hybrid", "revision": dr.snapshot(self.identity, "hybrid")["growth_revision"],
                "action": "confirm", "kind": "boundary", "confirmed": True,
                "source_message_id": source, "quote": "我不喜欢被叫昵称", "reason": "本人说明边界"}
        with patch.object(jsonstore, "dump", side_effect=OSError("locked")):
            self.assertEqual((await self.app._relation_event(Request(body))).status_code, 500)
        self.assertEqual(dr.event_log(self.identity), [])
        saved = await self.app._relation_event(Request(body))
        self.assertTrue(saved["ok"])
        self.assertEqual((await self.app._relation_event(Request(body))).status_code, 409)
        self.assertEqual((await self.app._relation_events(Request(query={"persona_id": B})))["events"], [])
        events = (await self.app._relation_events(Request(query={"persona_id": A})))["events"]
        corrected = await self.app._relation_event(Request({"persona_id": A, "mode": "hybrid", "action": "correct",
            "event_id": events[0]["id"], "reason": "这是一次误判", "revision": saved["relationship"]["growth_revision"]}))
        self.assertTrue(corrected["ok"])
        relation.reload()
        self.assertIsNotNone(dr.event_log(self.identity)[0]["correction"])


if __name__ == "__main__":
    unittest.main()
