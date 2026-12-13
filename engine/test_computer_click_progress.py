import unittest
from core.computer_click_progress import ComputerClickProgress


class ClickProgressTests(unittest.TestCase):
    def test_unchanged_results_stop_before_third_click(self):
        progress = ComputerClickProgress('initial')
        for _ in range(2):
            self.assertIsNone(progress.before_click(0, 500, 400))
            progress.observe('same-after', clicked=True)
        self.assertEqual(progress.before_click(0, 500, 400), 'no_progress')

    def test_changed_results_allow_more_than_two_clicks_but_not_unlimited_animation(self):
        progress = ComputerClickProgress('initial')
        for index in range(6):
            self.assertIsNone(progress.before_click(0, 500, 400))
            progress.observe(f'frame-{index}', clicked=True)
        self.assertEqual(progress.before_click(0, 500, 400), 'repeated_target_limit')

    def test_new_read_or_zoom_invalidates_stale_stall_evidence_not_total_limit(self):
        progress = ComputerClickProgress('initial')
        for _ in range(2):
            progress.before_click(0, 500, 400); progress.observe('same', clicked=True)
        progress.observe('zoomed-view')
        self.assertIsNone(progress.before_click(0, 500, 400))
        self.assertEqual(progress.attempts, 3)

    def test_generation_other_target_and_other_input_reset_old_clicks(self):
        for change in ('generation', 'point', 'input'):
            progress = ComputerClickProgress('initial')
            for _ in range(2):
                progress.before_click(0, 500, 400); progress.observe('same', clicked=True)
            if change == 'input': progress.reset()
            self.assertIsNone(progress.before_click(1 if change == 'generation' else 0,
                                                    501 if change == 'point' else 500, 400))
            self.assertEqual(progress.attempts, 1)

    def test_does_not_keep_screenshots_and_does_not_claim_goal_success(self):
        progress = ComputerClickProgress('private-synthetic-image')
        progress.before_click(0, 500, 400); progress.observe('different-private-image', clicked=True)
        self.assertNotIn('private', repr(vars(progress)))
        self.assertFalse(hasattr(progress, 'goalVerified'))
