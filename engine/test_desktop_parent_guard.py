import threading
import unittest
from core.desktop_parent_guard import start_parent_guard, watch_parent


class Handle:
    def __init__(self, outcomes):
        self.outcomes = iter(outcomes)
        self.closed = False

    def wait(self, _):
        return next(self.outcomes)

    def close(self):
        self.closed = True


class ParentGuardTests(unittest.TestCase):
    def test_signalled_original_parent_only_terminates_own_backend(self):
        handle, events, exits = Handle([258, 0]), [], []
        watch_parent(handle, threading.Event(), exits.append, events.append)
        self.assertEqual(exits, [0])
        self.assertEqual(events, ["desktop_parent_exited"])
        self.assertTrue(handle.closed)

    def test_wait_failure_or_explicit_shutdown_does_not_kill(self):
        for cancelled in [False, True]:
            handle, events, exits = Handle([0xffffffff]), [], []
            stopped = threading.Event()
            if cancelled:
                stopped.set()
            watch_parent(handle, stopped, exits.append, events.append)
            self.assertEqual(exits, [])
            self.assertTrue(handle.closed)

    def test_unrelated_or_inherited_pid_never_arms_guard(self):
        for env in [{}, {"DESKTOP_APP_MODE": "1", "DESKTOP_PARENT_PID": "not-a-pid"},
                    {"DESKTOP_APP_MODE": "1", "DESKTOP_PARENT_PID": "8"}]:
            start_parent_guard(env, platform="nt", parent_pid=7,
                               open_parent=lambda _: self.fail("must not open an unrelated parent"))()

    def test_valid_parent_handle_is_held_and_closed_once(self):
        handle, exits, events = Handle([0]), [], []
        stop = start_parent_guard({"DESKTOP_APP_MODE": "1", "DESKTOP_PARENT_PID": "7"},
                                  platform="nt", parent_pid=7, open_parent=lambda _: handle,
                                  terminate=exits.append, report=events.append)
        stop()
        self.assertEqual(exits, [0])
        self.assertTrue(handle.closed)
