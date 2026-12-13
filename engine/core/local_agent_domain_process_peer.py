"""Default-off Windows peer source for a trusted host's ALREADY OWNED Popen.

No spawn, PID lookup, process enumeration, pipe reads, kill, discovery or DB.
Registration transfers original-process-handle cleanup authority, after actual
exit AND host-closed original stdio. CPython Handle ABI is checked explicitly.
"""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
import os
import subprocess
import threading
import weakref

_BOUND, _BIND_LOCK = weakref.WeakSet(), threading.Lock()
_OWNERS, _OWNER_LOCK = set(), threading.Lock()
MAX_PEERS = 64


class ProcessPeerError(ValueError):
    pass


class _Native:
    def __init__(self):
        if os.name != "nt":
            raise ProcessPeerError("peer_platform_unsupported")
        kernel = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
        self.current = kernel.GetCurrentProcess
        self.current.argtypes, self.current.restype = [], wintypes.HANDLE
        self.duplicate = kernel.DuplicateHandle
        self.duplicate.argtypes = [wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE,
            ctypes.POINTER(wintypes.HANDLE), wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.duplicate.restype = wintypes.BOOL
        self.pid = kernel.GetProcessId
        self.pid.argtypes, self.pid.restype = [wintypes.HANDLE], wintypes.DWORD
        self.times = kernel.GetProcessTimes
        self.times.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
        self.times.restype = wintypes.BOOL
        self.wait = kernel.WaitForSingleObject
        self.wait.argtypes, self.wait.restype = [wintypes.HANDLE, wintypes.DWORD], wintypes.DWORD
        self.close = kernel.CloseHandle
        self.close.argtypes, self.close.restype = [wintypes.HANDLE], wintypes.BOOL

    def capture(self, original):
        handle = wintypes.HANDLE()
        current = self.current()
        if not self.duplicate(current, int(original), current, ctypes.byref(handle), 0, False, 2) or not handle.value:
            raise ProcessPeerError("peer_capture_failed")
        return handle.value

    def identity(self, handle):
        creation, exit_time, kernel_time, user_time = (wintypes.FILETIME() for _ in range(4))
        pid = self.pid(handle)
        if not pid or not self.times(handle, ctypes.byref(creation), ctypes.byref(exit_time),
                                     ctypes.byref(kernel_time), ctypes.byref(user_time)):
            raise ProcessPeerError("peer_identity_failed")
        stamp = creation.dwLowDateTime | creation.dwHighDateTime << 32
        if not stamp:
            raise ProcessPeerError("peer_identity_failed")
        return pid, stamp

    def alive(self, handle):
        result = self.wait(handle, 0)
        if result not in (0, 258):
            raise ProcessPeerError("peer_wait_failed")
        return result == 258

    def release(self, handle):
        if not self.close(handle):
            raise ProcessPeerError("peer_close_failed")


def create_process_peer_source(*, enabled=False, is_current=None):
    if type(enabled) is not bool:
        raise ProcessPeerError("enablement_invalid")
    if not enabled:
        return None
    if not callable(is_current):
        raise ProcessPeerError("peer_ports_invalid")
    return _Source(is_current)


class _Source:
    def __init__(self, is_current):
        self._native, self._current = _Native(), is_current
        self._lock, self._inside, self._rows = threading.RLock(), False, {}

    def __repr__(self):
        return "<private owned process peer source>"

    @contextmanager
    def _transaction(self):
        with self._lock:
            if self._inside:
                raise ProcessPeerError("peer_reentrant")
            self._inside = True
            try:
                yield
            finally:
                self._inside = False

    def _selected(self, process):
        try:
            return self._current(process) is True
        except Exception:
            return False

    def register(self, process, boot):
        with self._transaction():
            if len(self._rows) >= MAX_PEERS:
                raise ProcessPeerError("peer_capacity")
            if (type(process) is not subprocess.Popen or type(boot) is not object or not self._selected(process)
                    or type(process.pid) is not int or process.pid <= 0):
                raise ProcessPeerError("peer_registration_denied")
            original = getattr(process, "_handle", None)
            handle_type = getattr(subprocess, "Handle", None)
            streams = (process.stdin, process.stdout, process.stderr)
            if (handle_type is None or type(original) is not handle_type or original.closed
                    or any(stream is None or stream.closed for stream in streams)
                    or process.poll() is not None):
                raise ProcessPeerError("peer_registration_denied")
            with _BIND_LOCK:
                if process in _BOUND:
                    raise ProcessPeerError("peer_already_bound")
                _BOUND.add(process)
            subject = object()
            row = dict(process=process, boot=boot, instance=object(), original=original, streams=streams,
                handle=None, nativeAttempted=False, nativeClosed=False, originalAttempted=False,
                originalClosed=False, registered=False, closed=False, stop="", identity=None)
            with _OWNER_LOCK:
                if self not in _OWNERS and len(_OWNERS) >= MAX_PEERS:
                    raise ProcessPeerError("peer_owner_capacity")
                _OWNERS.add(self)  # uncertain handles survive caller GC/disposal
            self._rows[subject] = row  # retain ownership before any native capture
            try:
                row["handle"] = self._native.capture(original)
                row["identity"] = self._native.identity(row["handle"])
                if (row["identity"][0] != process.pid or not self._native.alive(row["handle"])
                        or process.poll() is not None or not self._selected(process)):
                    raise ValueError()
                row["registered"] = True
            except Exception:
                row["stop"] = "peer_capture_failed"
                self._release_duplicate(row)
                self._release_owner_if_clean()
                raise ProcessPeerError("peer_capture_failed") from None
            return subject

    def _row(self, subject):
        if type(subject) is not object or subject not in self._rows or not self._rows[subject]["registered"]:
            raise ProcessPeerError("peer_subject_denied")
        return self._rows[subject]

    def _identity(self, row):
        process = row["process"]
        if (process.pid != row["identity"][0] or process._handle is not row["original"]
                or row["original"].closed
                or any(a is not b for a, b in zip((process.stdin, process.stdout, process.stderr), row["streams"]))
                or self._native.identity(row["handle"]) != row["identity"]):
            raise ProcessPeerError("peer_identity_changed")

    def lookup(self, subject):
        with self._transaction():
            row = self._row(subject)
            if row["closed"]:
                return self._view(subject, row, False)
            if row["stop"]:
                raise ProcessPeerError(row["stop"])
            try:
                self._identity(row)
                alive = self._native.alive(row["handle"])
                if alive and not self._selected(row["process"]):
                    raise ProcessPeerError("peer_source_changed")
                return self._view(subject, row, alive)
            except Exception:
                row["stop"] = "peer_source_changed"
                raise ProcessPeerError("peer_source_changed") from None

    def _view(self, subject, row, alive):
        return dict(subject=subject, boot=row["boot"], process=row["instance"], alive=alive, closed=row["closed"])

    def _release_duplicate(self, row):
        if row["handle"] is None:
            return True
        if row["nativeAttempted"]:
            return row["nativeClosed"]
        row["nativeAttempted"] = True
        try:
            if self._native.release(row["handle"]) is not None:
                raise ProcessPeerError("peer_close_failed")
            row["nativeClosed"] = True
            return True
        except Exception:
            row["stop"] = "peer_cleanup_uncertain"
            return False

    def _release_owner_if_clean(self):
        if all(r["closed"] if r["registered"] else r["handle"] is None or r["nativeClosed"]
               for r in self._rows.values()):
            with _OWNER_LOCK:
                _OWNERS.discard(self)

    def close_exited(self, subject):
        """Host cleanup only: no pipe closing, waiting, killing or deadline reset."""
        with self._transaction():
            row = self._row(subject)
            if row["closed"]:
                return True
            if row["originalAttempted"] or row["nativeAttempted"]:
                return False  # never retry any uncertain numeric handle
            try:
                self._identity(row)
                if self._native.alive(row["handle"]) or any(not s.closed for s in row["streams"]):
                    return False
                if row["process"].poll() is None:
                    return False
                row["originalAttempted"] = True
                result = row["original"].Close()
                if result is not None or row["original"].closed is not True:
                    raise ProcessPeerError("peer_close_failed")
                row["originalClosed"] = True
                if not self._release_duplicate(row):
                    return False
                row["closed"] = True
                self._release_owner_if_clean()
                return True
            except Exception:
                row["stop"] = "peer_cleanup_uncertain"
                return False

    def snapshot(self):
        with self._transaction():
            return dict(scope="owned_popen_windows_handle_candidate", registered=sum(r["registered"] for r in self._rows.values()),
                ownedHandles=sum(r["handle"] is not None and not r["nativeClosed"] for r in self._rows.values()),
                ownedHandlesScope="duplicated_process_handles_only",
                originalHandlesPending=sum(r["registered"] and not r["originalClosed"] for r in self._rows.values()),
                cleanupPending=any(not r["closed"] if r["registered"] else r["handle"] is not None and not r["nativeClosed"]
                    for r in self._rows.values()), failed=any(bool(r["stop"]) for r in self._rows.values()),
                productionDiscoveryImplemented=False, globalHardLimitGuaranteed=False)
