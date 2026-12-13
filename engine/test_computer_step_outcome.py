"""工具结果的三值结论：主机说「可能已经发出去了」，引擎就该让模型先重看再决定。"""
import pathlib
import unittest

from core.computer_assist_agent import STEP_OUTCOMES, UNCERTAIN_STEP_NOTE, step_outcome_of

SOURCE = pathlib.Path(__file__).resolve().parent / "core" / "computer_assist_agent.py"


class StepOutcomeTests(unittest.TestCase):
    def test_only_the_three_words_get_through(self):
        self.assertEqual(STEP_OUTCOMES, ("done", "not_started", "uncertain"))
        for value in STEP_OUTCOMES:
            self.assertEqual(step_outcome_of({"outcome": value}), value)

    def test_unknown_or_hostile_values_are_ignored_instead_of_guessed(self):
        for payload in (None, {}, {"outcome": "ok"}, {"outcome": ""}, {"outcome": None},
                        {"outcome": ["uncertain"]}, "uncertain", 7):
            self.assertEqual(step_outcome_of(payload), "", payload)

    def test_the_uncertain_note_asks_for_a_fresh_look_instead_of_a_retry(self):
        self.assertIn("computer_inspect_ui", UNCERTAIN_STEP_NOTE)
        self.assertIn("别重试同一动作", UNCERTAIN_STEP_NOTE)

    def test_the_loop_attaches_the_note_and_keeps_the_other_two_notes(self):
        source = SOURCE.read_text(encoding="utf-8")
        self.assertIn('uncertain_note = UNCERTAIN_STEP_NOTE if step_outcome_of(result) == "uncertain" else None',
                      source)
        self.assertIn('(repeat_hint, uncertain_note)', source)
        self.assertIn('tool_note = "\\n".join(part for part in', source)

    def test_a_done_or_not_started_step_gets_no_warning_note(self):
        source = SOURCE.read_text(encoding="utf-8")
        self.assertNotIn('step_outcome_of(result) in (', source)
        self.assertEqual(step_outcome_of({"outcome": "done"}), "done")
        self.assertEqual(step_outcome_of({"outcome": "not_started"}), "not_started")

