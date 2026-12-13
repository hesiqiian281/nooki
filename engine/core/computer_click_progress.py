"""Finite in-run click evidence, never action permission or a success verdict."""
import hashlib


class ComputerClickProgress:
    def __init__(self, observation):
        self.latest = self._fingerprint(observation)
        self.reset()

    @staticmethod
    def _fingerprint(image):
        return hashlib.sha256(image.encode('utf-8')).digest() if isinstance(image, str) else None

    def reset(self):
        self.key = None
        self.last_result = None
        self.same_receipts = 0
        self.attempts = 0

    def before_click(self, generation, x, y):
        key = (generation, x, y)
        if key != self.key:
            self.reset()
            self.key = key
        if self.latest != self.last_result:
            self.same_receipts = 0  # A new read/zoom arrived; never reuse its old view.
        if self.same_receipts >= 2:
            return 'no_progress'
        # Blink/loading animations are not unlimited proof of useful progress.
        if self.attempts >= 6:
            return 'repeated_target_limit'
        self.attempts += 1
        return None

    def observe(self, observation, *, clicked=False):
        fingerprint = self._fingerprint(observation)
        if clicked:
            self.same_receipts = self.same_receipts + 1 if fingerprint == self.last_result else 1
            self.last_result = fingerprint
        self.latest = fingerprint
