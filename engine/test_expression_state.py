"""Regression tests for shared desktop text / TTS / pet emotion state."""

import unittest
from unittest.mock import patch
from types import SimpleNamespace

from core import expression_state


class ExpressionStateTests(unittest.TestCase):
    def test_mood_mapping_does_not_use_affection_or_force_happiness(self):
        self.assertEqual(expression_state.emotion_for(-31, 55, "companion"), "angry")
        self.assertEqual(expression_state.emotion_for(-31, 54, "hybrid"), "sad")
        self.assertEqual(expression_state.emotion_for(35, 20, "hybrid"), "joy")
        self.assertEqual(expression_state.emotion_for(0, 20, "hybrid"), "neutral")
        self.assertEqual(expression_state.emotion_for(-90, 90, "work"), "calm")

    def test_same_scope_and_persona_are_read_for_presentation(self):
        scope = "private:test"
        with (
            patch.object(expression_state.runtime, "get_setting", return_value=True),
            patch.object(expression_state.relation, "is_off", return_value=False),
            patch.object(expression_state.personas, "for_scope", return_value={"name": "小鲸"}) as persona,
            patch.object(expression_state.relation, "effective_mood", return_value={
                "mood": -40, "arousal": 20,
            }) as mood,
        ):
            self.assertEqual(expression_state.for_scope(scope, "hybrid", text="你好"), "sad")
        persona.assert_called_once_with(scope, text="你好")
        mood.assert_called_once_with(scope, "小鲸", "local-user")

    def test_work_or_disabled_relation_never_reads_mood(self):
        with patch.object(expression_state.relation, "effective_mood") as mood:
            self.assertEqual(expression_state.for_scope("desktop:test", "work"), "calm")
            with patch.object(expression_state.runtime, "get_setting", return_value=False):
                self.assertEqual(expression_state.for_scope("desktop:test", "hybrid"), "neutral")
            with (
                patch.object(expression_state.runtime, "get_setting", return_value=True),
                patch.object(expression_state.relation, "is_off", return_value=True),
            ):
                self.assertEqual(expression_state.for_scope("desktop:test", "hybrid"), "neutral")
        mood.assert_not_called()

    def test_hint_is_soft_and_neutral_is_silent(self):
        self.assertEqual(expression_state.text_hint("neutral"), "")
        self.assertEqual(expression_state.text_hint("calm"), "")
        self.assertNotIn("必须", expression_state.text_hint("joy"))
        self.assertIn("不能攻击人", expression_state.text_hint("angry"))

    def test_current_user_distress_overrides_high_mood_and_model_happy_marker(self):
        for text in ("我很难过", "我最近很焦虑", "我今天想哭", "我失恋了"):
            self.assertEqual(expression_state.presentation_emotion("joy", "hybrid", text, "[表情: happy]"), "sad")

    def test_work_remains_calm_and_does_not_accept_model_anger(self):
        self.assertEqual(expression_state.presentation_emotion("joy", "work", "我很难过", "[表情: 生气]"), "calm")

    def test_white_list_does_not_allow_paths_parameters_or_code(self):
        for marker in ("C:/a.exp3.json", "{eye:1}", "exec()", "魔爪"):
            self.assertEqual(expression_state.presentation_emotion("neutral", "companion", "", f"[表情: {marker}]"), "neutral")

    def test_quoted_middle_marker_and_mismatched_brackets_are_not_suggestions(self):
        for content in ("示例 [表情: happy] 不表示实际心情", "[表情: happy>"):
            self.assertEqual(expression_state.presentation_emotion("sad", "hybrid", "", content), "sad")
        self.assertEqual(expression_state.presentation_emotion("neutral", "hybrid", "", "好。[表情: happy]<好感变化:+1>"), "joy")

    def test_known_suggestions_have_consistent_emotion_and_face(self):
        identity = SimpleNamespace(scope="desktop:local-user:persona:p_12345678", persona_id="p_12345678")
        state = {"mode": "hybrid", "stage_key": "high", "injected": True, "mood": 0, "arousal": 20}
        for marker, emotion, face in (("开心", "joy", "playful"), ("sad", "sad", "sad"), ("生气", "angry", "angry")):
            result = expression_state.desktop_state(identity, state, "request-1", content=f"好。[表情: {marker}]", now=1)
            self.assertEqual((result["emotion"], result["expression"]), (emotion, face))
            self.assertEqual(result["persona_id"], identity.persona_id)
            self.assertEqual(result["stage"], "high")
            self.assertEqual((result["issued_at"], result["expires_at"]), (1000, 61000))

    def test_fallback_does_not_execute_model_expression_and_has_short_ttl(self):
        identity = SimpleNamespace(scope="desktop:local-user", persona_id="p_12345678")
        result = expression_state.desktop_state(identity, {"mode": "work", "injected": False}, "request-1",
            content="[表情: happy]", valid_reply=False, now=1)
        self.assertEqual((result["phase"], result["activity"], result["expression"], result["emotion"]),
                         ("fallback", "error", "error", "calm"))
        self.assertEqual(result["expires_at"], 7000)
