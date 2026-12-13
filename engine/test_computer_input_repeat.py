import unittest

from core.computer_click_progress import ComputerClickProgress
from core.computer_input_repeat import ComputerInputRepeat


class ComputerInputRepeatTests(unittest.TestCase):
    def assertHint(self, value):
        # The second identical step still runs: it only hands a method switch back to the model.
        self.assertIsInstance(value, str)
        self.assertNotEqual(value, 'no_progress')
        self.assertIn('第 2 次', value)
        self.assertIn('换方法', value)
        self.assertIn('computer_inspect_ui', value)
        self.assertIn('norm_x/norm_y', value)
        self.assertIn('target_text', value)
        self.assertIn('不要再用同一坐标', value)

    def test_second_identical_attempt_hands_back_a_switch_method_hint_naming_inspect_ui_and_target_text(self):
        repeat = ComputerInputRepeat('frame-a')
        args = {'x': 400, 'y': 300}
        self.assertIsNone(repeat.before_input(0, 'computer_double_click', args))
        self.assertHint(repeat.before_input(0, 'computer_double_click', args))

    def test_click_is_not_a_step_of_this_guard_and_never_reaches_its_books(self):
        # The agent routes every computer_click to ComputerClickProgress before this branch, so a
        # tally kept here would be a second book for one click that never executes. This guard
        # answers None for a click and records nothing, however often the same one arrives.
        repeat = ComputerInputRepeat('frame-a')
        args = {'x': 500, 'y': 400}
        for _ in range(5):
            self.assertIsNone(repeat.before_input(0, 'computer_click', args))
        self.assertEqual(repeat.counts, {})
        self.assertEqual(repeat.intent_counts, {})

    def test_click_progress_is_the_only_click_counter_and_still_stops_the_third_identical_click(self):
        # The same three identical clicks, counted by the guard that owns them: unchanged at three.
        repeat = ComputerInputRepeat('frame-a')
        progress = ComputerClickProgress('frame-a')
        args = {'x': 500, 'y': 400}
        for _ in range(2):
            self.assertIsNone(repeat.before_input(0, 'computer_click', args))
            self.assertIsNone(progress.before_click(0, 500, 400))
            progress.observe('frame-a', clicked=True)
        self.assertIsNone(repeat.before_input(0, 'computer_click', args))
        self.assertEqual(progress.before_click(0, 500, 400), 'no_progress')
        self.assertEqual(repeat.counts, {})

    def test_same_input_stops_on_the_third_repeat_while_frames_never_change(self):
        repeat = ComputerInputRepeat('frame-a')
        args = {'text': '测试A123：你好，鲸鱼娘。'}
        self.assertIsNone(repeat.before_input(0, 'computer_type_text', args))
        self.assertHint(repeat.before_input(0, 'computer_type_text', args))
        self.assertEqual(repeat.before_input(0, 'computer_type_text', args), 'no_progress')

    def test_one_query_typed_into_one_box_at_three_points_is_one_step(self):
        # The 2026-10-19 shape: the same 6-character query written at x=129, then 152, then 151.
        repeat = ComputerInputRepeat('frame-a')
        first = {'x': 129, 'y': 71, 'text': '文件传输助手', 'target_role': 'search'}
        second = {'x': 152, 'y': 89, 'text': '文件传输助手', 'target_role': 'search'}
        third = {'x': 151, 'y': 73, 'text': '文件传输助手', 'target_role': 'search'}
        self.assertIsNone(repeat.before_input(0, 'computer_type_text', first))
        self.assertHint(repeat.before_input(0, 'computer_type_text', second))
        self.assertEqual(repeat.before_input(0, 'computer_type_text', third), 'no_progress')

    def test_a_changed_frame_does_not_forget_typed_text_because_typing_repaints_the_field(self):
        # Every one of those three frames had changed: typing itself repaints the field and
        # the list. Treating that as progress is why the old guard never fired on a real run.
        repeat = ComputerInputRepeat('frame-a')
        self.assertIsNone(repeat.before_input(0, 'computer_type_text',
                                              {'x': 129, 'y': 71, 'text': '文件传输助手', 'target_role': 'search'}))
        repeat.observe('frame-b')
        self.assertHint(repeat.before_input(0, 'computer_type_text',
                                            {'x': 152, 'y': 89, 'text': '文件传输助手', 'target_role': 'search'}))
        repeat.observe('frame-c')
        self.assertEqual(repeat.before_input(0, 'computer_type_text',
                                             {'x': 151, 'y': 73, 'text': '文件传输助手', 'target_role': 'search'}),
                         'no_progress')

    def test_the_same_key_combo_counts_as_one_step_whatever_the_case_and_point(self):
        repeat = ComputerInputRepeat('frame-a')
        self.assertIsNone(repeat.before_input(0, 'computer_hotkey', {'x': 100, 'y': 200, 'combo': 'enter'}))
        repeat.observe('frame-b')
        self.assertHint(repeat.before_input(0, 'computer_hotkey', {'x': 300, 'y': 400, 'combo': 'ENTER'}))
        repeat.observe('frame-c')
        self.assertEqual(repeat.before_input(0, 'computer_hotkey', {'x': 500, 'y': 600, 'combo': 'Enter'}),
                         'no_progress')

    def test_the_same_text_written_into_another_field_role_is_a_different_step(self):
        repeat = ComputerInputRepeat('frame-a')
        self.assertIsNone(repeat.before_input(0, 'computer_type_text',
                                              {'x': 1, 'y': 2, 'text': '你好', 'target_role': 'search'}))
        self.assertIsNone(repeat.before_input(0, 'computer_type_text',
                                              {'x': 3, 'y': 4, 'text': '你好', 'target_role': 'editor'}))

    def test_a_changed_frame_forgets_earlier_counts_so_real_progress_is_never_called_stuck(self):
        # Exact-call inputs stay on the exact call: a new frame means the page moved.
        repeat = ComputerInputRepeat('frame-a')
        args = {'x': 500, 'y': 400}
        repeat.before_input(0, 'computer_double_click', args)
        self.assertHint(repeat.before_input(0, 'computer_double_click', args))
        repeat.observe('frame-b')
        self.assertIsNone(repeat.before_input(0, 'computer_double_click', args))
        self.assertHint(repeat.before_input(0, 'computer_double_click', args))
        self.assertEqual(repeat.before_input(0, 'computer_double_click', args), 'no_progress')

    def test_two_double_clicks_at_different_points_are_not_repeats(self):
        repeat = ComputerInputRepeat('frame-a')
        self.assertIsNone(repeat.before_input(0, 'computer_double_click', {'x': 500, 'y': 400}))
        self.assertIsNone(repeat.before_input(0, 'computer_double_click', {'x': 620, 'y': 380}))

    def test_reset_starts_counting_again_for_double_clicks_and_for_typed_text(self):
        repeat = ComputerInputRepeat('frame-a')
        args = {'text': '文件传输助手'}
        repeat.before_input(0, 'computer_type_text', args)
        self.assertHint(repeat.before_input(0, 'computer_type_text', args))
        repeat.reset()
        self.assertIsNone(repeat.before_input(0, 'computer_type_text', args))
        click = {'x': 500, 'y': 400}
        for _ in range(2):
            repeat.before_input(0, 'computer_double_click', click)
        repeat.reset()
        self.assertIsNone(repeat.before_input(0, 'computer_double_click', click))

    def test_counts_are_per_generation_and_per_step_meaning(self):
        repeat = ComputerInputRepeat(None)
        first = {'text': 'a'}
        self.assertIsNone(repeat.before_input(0, 'computer_type_text', first))
        self.assertHint(repeat.before_input(0, 'computer_type_text', first))
        self.assertIsNone(repeat.before_input(1, 'computer_type_text', first))  # Another generation counts separately.
        self.assertIsNone(repeat.before_input(1, 'computer_type_text', {'text': 'b'}))  # Different text is another step.
        self.assertEqual(repeat.before_input(0, 'computer_type_text', first), 'no_progress')

    def test_observation_that_did_not_change_keeps_the_count(self):
        repeat = ComputerInputRepeat('frame-a')
        args = {'text': 'x'}
        repeat.before_input(0, 'computer_type_text', args)
        repeat.observe('frame-a')
        self.assertHint(repeat.before_input(0, 'computer_type_text', args))
        repeat.observe('frame-a')
        self.assertEqual(repeat.before_input(0, 'computer_type_text', args), 'no_progress')


if __name__ == '__main__':
    unittest.main()
