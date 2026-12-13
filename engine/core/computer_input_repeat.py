"""Finite in-run evidence that repeated identical input is not advancing the task.

The model cannot see whether a field kept the text it wrote, so a search box that
silently drops the value makes it replay the same step forever. This counter only
reports that fact; it never grants permission and never declares success.
"""
import hashlib
import json

# The only stop reason this counter may produce, and it is unchanged by the hint below.
NO_PROGRESS = 'no_progress'

# The second identical attempt still runs; it only carries this sentence back to the
# model, which is the last moment a different method can still save the run.
REPEAT_HINT = (
    '同一目标已第 2 次没有变化：换方法——先用 computer_inspect_ui 重新取控件，'
    '再用它返回的 norm_x/norm_y 点，或用 computer_click 的 target_text 按名字点；'
    '不要再用同一坐标。'
)

# Typing and key presses are counted by intent, not by bytes. The 2026-10-19 run wrote one
# 6-character query into the same search box three times (x=129, then 152, then 151), and
# the byte-level key never matched once. Every other tool keeps the exact-call key.
_INTENT_TOOLS = frozenset(('computer_type_text', 'computer_hotkey'))

# computer_click is not a step this counter owns. The agent routes every click to
# ComputerClickProgress (engine/core/computer_click_progress.py) before this branch runs, so a
# tally kept here would be a second book for one click and would never execute. One click, one
# counter: this guard answers only for the non-click inputs.
_CLICK_TOOLS = frozenset(('computer_click',))


class ComputerInputRepeat:
    def __init__(self, observation):
        self.latest = self._fingerprint(observation)
        self.changed = False
        self.counts = {}         # (generation, name, arguments): scrolls, drags, double clicks
        self.intent_counts = {}  # (generation, name, meaning): text + field role, or key combo

    @staticmethod
    def _fingerprint(image):
        return hashlib.sha256(image.encode('utf-8')).digest() if isinstance(image, str) else None

    @staticmethod
    def _intent_key(generation, name, arguments):
        """The step a person would call "the same one", with the point dropped."""
        arguments = arguments if isinstance(arguments, dict) else {}
        if name == 'computer_type_text':
            text = arguments.get('text')
            text = text if isinstance(text, str) else json.dumps(
                text, sort_keys=True, ensure_ascii=False, default=str)
            role = arguments.get('target_role')
            return (generation, name, text, role if isinstance(role, str) else '')
        combo = arguments.get('combo')
        return (generation, name, combo.upper() if isinstance(combo, str) else '')

    def before_input(self, generation, name, arguments):
        """None: a new step. REPEAT_HINT: second identical step, still allowed and not a stop.
        NO_PROGRESS: third identical step — same text/field or same key combo, whatever the
        coordinates; exact call for every other non-click input.

        A click never gets here: computer_click returns None and is not counted at all, because
        ComputerClickProgress owns every click and two counters for one click is not a guard.
        """
        if name in _CLICK_TOOLS:
            return None
        # A changed frame is real progress for a scroll or a drag: the page moved.
        # It is NOT progress for typed text or a key press. Typing itself repaints the field
        # and the window, so clearing those counts on a new frame means this guard can never
        # fire — the 2026-10-19 run typed the same query into the same box three times and
        # every one of those frames had changed. Only the exact-call map is cleared here.
        if self.changed:
            self.counts.clear()
            self.changed = False
        if name in _INTENT_TOOLS:
            counts, key = self.intent_counts, self._intent_key(generation, name, arguments)
        else:
            counts, key = self.counts, (
                generation, name, json.dumps(arguments, sort_keys=True, ensure_ascii=False, default=str))
        count = counts.get(key, 0) + 1
        counts[key] = count
        if count >= 3:
            return NO_PROGRESS
        return REPEAT_HINT if count == 2 else None

    def reset(self):
        """Start counting again after the host bought the model one different method.

        Called before any input is sent. It never re-authorises an input the host already
        refused and never replays one.
        """
        self.counts.clear()
        self.intent_counts.clear()
        self.changed = False

    def observe(self, observation):
        fingerprint = self._fingerprint(observation)
        if fingerprint != self.latest:
            self.changed = True
        self.latest = fingerprint
