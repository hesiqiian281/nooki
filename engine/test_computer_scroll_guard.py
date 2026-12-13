import unittest

from core.computer_scroll_guard import (MAX_CONSECUTIVE_SCROLLS, SCROLL_BUDGET_EXHAUSTED,
                                        ComputerScrollGuard)


SCROLL_ARGS = {"x": 500, "y": 500, "direction": "down", "notches": 3}


class ScrollGuardTests(unittest.TestCase):
    def test_two_scrolls_in_a_row_still_run_and_the_third_is_refused(self):
        guard = ComputerScrollGuard()
        for _ in range(MAX_CONSECUTIVE_SCROLLS):
            self.assertIsNone(guard.before_input('computer_scroll', SCROLL_ARGS))
            guard.after_tool('computer_scroll', True)
        self.assertEqual(guard.before_input('computer_scroll', SCROLL_ARGS), SCROLL_BUDGET_EXHAUSTED)

    def test_a_refused_scroll_keeps_refusing_until_something_else_runs(self):
        guard = ComputerScrollGuard()
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', True)
        for _ in range(3):
            self.assertEqual(guard.before_input('computer_scroll', SCROLL_ARGS), SCROLL_BUDGET_EXHAUSTED)

    def test_only_an_action_that_advances_the_goal_clears_the_streak(self):
        guard = ComputerScrollGuard()
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_click', True)
        self.assertIsNone(guard.before_input('computer_scroll', SCROLL_ARGS))

    def test_a_successful_observation_never_clears_the_streak(self):
        # 看一眼只证明「拿到了新帧」，不证明目标推进；否则 scroll, look, scroll, look
        # 永远滚不完，守卫形同虚设。
        from core.desktop_tool_broker import COMPUTER_OBSERVATION_TOOLS
        for name in sorted(COMPUTER_OBSERVATION_TOOLS):
            with self.subTest(tool=name):
                guard = ComputerScrollGuard()
                for _ in range(MAX_CONSECUTIVE_SCROLLS):
                    guard.after_tool('computer_scroll', True)
                    guard.after_tool(name, True)
                self.assertEqual(guard.before_input('computer_scroll', SCROLL_ARGS),
                                 SCROLL_BUDGET_EXHAUSTED)

    def test_a_scroll_that_did_not_reach_the_window_does_not_count(self):
        guard = ComputerScrollGuard()
        for _ in range(5):
            guard.after_tool('computer_scroll', False)
        self.assertIsNone(guard.before_input('computer_scroll', SCROLL_ARGS))

    def test_a_failed_scroll_neither_counts_nor_clears_the_streak(self):
        guard = ComputerScrollGuard()
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', False)
        self.assertEqual(guard.before_input('computer_scroll', SCROLL_ARGS), SCROLL_BUDGET_EXHAUSTED)

    def test_other_tools_are_never_refused_here(self):
        guard = ComputerScrollGuard()
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', True)
        for name in ('computer_click', 'computer_type_text', 'computer_hotkey', 'computer_drag',
                     'computer_inspect_ui'):
            self.assertIsNone(guard.before_input(name, {}))

    def test_reset_starts_counting_again(self):
        guard = ComputerScrollGuard()
        guard.after_tool('computer_scroll', True)
        guard.after_tool('computer_scroll', True)
        guard.reset()
        self.assertEqual(guard.streak, 0)
        self.assertIsNone(guard.before_input('computer_scroll', SCROLL_ARGS))
        guard.after_tool('computer_scroll', True)
        self.assertIsNone(guard.before_input('computer_scroll', SCROLL_ARGS))


if __name__ == '__main__':
    unittest.main()
