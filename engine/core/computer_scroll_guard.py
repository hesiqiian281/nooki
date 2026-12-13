"""A host-side cap on blind scrolling: the third scroll in a row never runs.

The model cannot see the whole list, so it guesses a direction, scrolls, looks, and guesses
again. Run 9235d1a3c435 (2026-10-20) spent 17 tool calls on work that needed about six: it
scrolled down, scrolled up, typed into a search box the prompt already forbids, pressed ESC
and scrolled again. This counter only says "that scroll was not worth a step"; it never
sends input, never refunds a step by itself and never declares success.
"""

from .desktop_tool_broker import COMPUTER_OBSERVATION_TOOLS

# The only stop reason this counter may produce. The host maps it to a zero-input refusal,
# so the step it would have cost stays in the run's budget.
SCROLL_BUDGET_EXHAUSTED = 'scroll_budget_exhausted'

# One scroll is still allowed to confirm where the list sits; from the third in a row the
# model is repeating the same guess, and the host stops paying a full model round trip for it.
MAX_CONSECUTIVE_SCROLLS = 2


class ComputerScrollGuard:
    def __init__(self):
        self.streak = 0

    def before_input(self, tool_name, arguments):
        """None: this action may run. SCROLL_BUDGET_EXHAUSTED: refuse it before any input."""
        if tool_name != 'computer_scroll':
            return None
        return SCROLL_BUDGET_EXHAUSTED if self.streak >= MAX_CONSECUTIVE_SCROLLS else None

    def after_tool(self, tool_name, progressed):
        """Count only what really ran: a refused or refunded action changes nothing here.

        progressed is the same "this call actually reached the window" flag the input-repeat
        counter already uses; a paused, denied or refunded step must not
        extend the streak, and a scroll that failed must not clear it either.

        Only an action that advances the goal clears it. A successful observation proves a
        new frame arrived and nothing more, so it leaves the streak alone: otherwise
        scroll, look, scroll, look, scroll never trips the cap it is meant to trip.
        """
        if not progressed:
            return
        if tool_name == 'computer_scroll':
            self.streak += 1
        elif tool_name in COMPUTER_OBSERVATION_TOOLS:
            return
        else:
            self.streak = 0

    def reset(self):
        """Start counting again: a replaced session, or a test that starts from zero."""
        self.streak = 0
