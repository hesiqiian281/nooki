"""Desktop-owned backend exits when its original parent handle is signalled.

No process enumeration or killing other processes. The held Windows handle also
prevents a reused PID from being mistaken for the original Electron parent.
"""
import os
import threading


def watch_parent(handle, stopped, terminate, report):
    try:
        while not stopped.is_set():
            outcome = handle.wait(500)
            if outcome == 0:
                try:
                    report("desktop_parent_exited")
                finally:
                    terminate(0)  # only this Python process; no task/input retries
                return
            if outcome != 258:
                report("desktop_parent_wait_failed")
                return
    finally:
        handle.close()


class _ParentHandle:
    def __init__(self, pid):
        import ctypes
        from ctypes import wintypes
        self.kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self.kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.kernel.OpenProcess.restype = wintypes.HANDLE
        self.kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        self.kernel.WaitForSingleObject.restype = wintypes.DWORD
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self.kernel.CloseHandle.restype = wintypes.BOOL
        self.handle = self.kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE only
        if not self.handle:
            raise OSError("desktop_parent_handle_unavailable")

    def wait(self, milliseconds):
        return self.kernel.WaitForSingleObject(self.handle, milliseconds)

    def close(self):
        self.kernel.CloseHandle(self.handle)


def start_parent_guard(environment=None, *, platform=None, parent_pid=None,
                       open_parent=_ParentHandle, terminate=os._exit, report=lambda event: None):
    environment = os.environ if environment is None else environment
    if (platform or os.name) != "nt" or environment.get("DESKTOP_APP_MODE") != "1":
        return lambda: None
    raw = environment.get("DESKTOP_PARENT_PID", "")
    if not raw.isascii() or not raw.isdecimal() or not 0 < int(raw) <= 0xffffffff:
        report("desktop_parent_guard_not_configured")
        return lambda: None
    expected = int(raw)
    if expected != (os.getppid() if parent_pid is None else parent_pid):
        report("desktop_parent_identity_mismatch")
        return lambda: None
    try:
        handle = open_parent(expected)
    except OSError:
        report("desktop_parent_handle_unavailable")
        return lambda: None
    stopped = threading.Event()
    thread = threading.Thread(target=watch_parent, args=(handle, stopped, terminate, report),
                              name="desktop-parent-guard", daemon=True)
    thread.start()

    def stop():
        stopped.set()
        thread.join(timeout=1)

    return stop
