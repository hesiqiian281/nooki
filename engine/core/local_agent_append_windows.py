"""Default-off OWNED NTFS append candidate, never imported by production.

Create-new relative to a retained directory; no reopen, migration or cold
recovery. Continuity is private BOOT MEMORY, not durable anti-rollback proof.
The host-supplied owner hook is trusted input, not Windows authentication.
Known blocker: share NONE does not prevent a late hardlink. Identity checks
detect it, but an alias created between check/write can observe written bytes.
This module MUST NOT be used as a production secure store or global authority.
"""
import ctypes
from ctypes import wintypes
import hashlib
import re
import threading
import time

from . import local_agent_audit_windows as abi
from .local_agent_append_ledger import open_append_ledger, MAX_BYTES, MAX_FRAME, ZERO

_CLAIMS = {}  # strong, bounded boot tombstones; never release on close/failure
_CLAIM_LOCK = threading.Lock()
_MAX_CLAIMS = 64


class WindowsAppendError(ValueError):
    pass


class _Native(abi._Native):
    """Reuse ABI/identity queries only; audit write/ownership policy is not used."""
    def __init__(self):
        super().__init__()
        kernel = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
        self.seek_file = kernel.SetFilePointerEx
        self.seek_file.argtypes = [wintypes.HANDLE, ctypes.c_longlong, ctypes.POINTER(ctypes.c_longlong), wintypes.DWORD]
        self.seek_file.restype = wintypes.BOOL
        self.read_file = kernel.ReadFile
        self.read_file.argtypes = [wintypes.HANDLE, wintypes.LPVOID, wintypes.DWORD,
                                  ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        self.read_file.restype = wintypes.BOOL

    def open(self, name, *, root=None, directory=False):
        text = ctypes.create_unicode_buffer(name)
        length = len(name.encode("utf-16-le"))
        value = abi._Unicode(length, length+2, ctypes.cast(text, wintypes.LPWSTR))
        attrs = abi._Attributes(ctypes.sizeof(abi._Attributes), root, ctypes.pointer(value), 0x1040, None, None)
        handle, io = wintypes.HANDLE(), abi._IoStatus()
        # Directory: DELETE + traverse + attributes + synchronize, no delete share.
        # File: read/write, share NONE, FILE_CREATE, synchronous non-directory.
        status = self.create(ctypes.byref(handle), 0x1100a0 if directory else 0xc0100080,
            ctypes.byref(attrs), ctypes.byref(io), None, 0 if directory else 0x80,
            3 if directory else 0, 1 if directory else 2, 0x20 | (1 if directory else 0x40), None, 0)
        if status != 0 or not handle.value or io.information != (1 if directory else 2):
            if handle.value:
                raise abi._OpenUncertain(handle)
            raise WindowsAppendError("windows_open_denied")
        return handle

    def size(self, handle):
        value = abi._Standard()
        if (not self.standard(handle, 1, ctypes.byref(value), ctypes.sizeof(value))
                or not 0 <= value.end <= MAX_BYTES or value.links != 1 or value.directory or value.delete_pending):
            raise WindowsAppendError("windows_file_denied")
        return value.end

    def seek(self, handle, offset):
        actual = ctypes.c_longlong()
        if not self.seek_file(handle, offset, ctypes.byref(actual), 0) or actual.value != offset:
            raise WindowsAppendError("windows_seek_failed")

    def read(self, handle):
        size = self.size(handle)
        self.seek(handle, 0)
        buffer, count = ctypes.create_string_buffer(size+1), wintypes.DWORD()
        if (not self.read_file(handle, buffer, size+1, ctypes.byref(count), None)
                or count.value != size or self.size(handle) != size):
            raise WindowsAppendError("windows_read_failed")
        return buffer.raw[:size]


def open_owned_windows_ledger(*, enabled=False, host_path=None, file_id=None,
                              binding=None, owner=None, boot=None, owner_current=None):
    """Trusted host-only factory. No strings/JSON can mint owner/boot objects.

    host_path must be an already-owned existing directory. It is captured ONCE;
    ancestor pathname continuity/ACL ownership is NOT inferred from this API.
    A new opaque owner does not establish global canonical-domain uniqueness.
    """
    if type(enabled) is not bool:
        raise WindowsAppendError("enablement_invalid")
    if not enabled:
        return None
    try:
        path = abi._host_path(host_path)
        if (type(file_id) is not str or not re.fullmatch(r"[a-f0-9]{48}", file_id)
                or type(owner) is not object or type(boot) is not object or not callable(owner_current)
                or type(binding) is not dict or type(binding.get("domainId")) is not str
                or not re.fullmatch(r"[a-f0-9]{48}", binding["domainId"])):
            raise ValueError()
    except Exception:
        raise WindowsAppendError("windows_arguments_invalid") from None
    key = (owner, binding["domainId"])
    with _CLAIM_LOCK:
        if key in _CLAIMS or len(_CLAIMS) >= _MAX_CLAIMS:
            raise WindowsAppendError("windows_claim_denied")
        session = _Session(binding, owner, boot, owner_current)
        _CLAIMS[key] = session  # failure is a tombstone too
    try:
        session._start(path, file_id)
        return session
    except Exception:
        session._failed = True
        session.close()
        raise WindowsAppendError("windows_open_unproven") from None


class _Session:
    def __init__(self, binding, owner, boot, current):
        self._binding, self._owner, self._boot, self._current = dict(binding), owner, boot, current
        self._thread, self._checking = threading.get_ident(), False
        self._native, self._handles, self._identities = None, [], []
        self._failed = self._close_started = self._closed = False
        self._store, self._anchor = object(), object()
        self._data, self._seq, self._digest, self._pending = b"", 0, ZERO, None
        self._flushed, self._view, self._ledger, self._generations = False, None, None, 0

    def __repr__(self):
        return "<private owned Windows append session>"

    def _acquire(self, name, **kwargs):
        lease = dict(handle=None, attempted=False, closed=False)
        self._handles.append(lease)  # reserve ownership BEFORE acquisition
        try:
            lease["handle"] = self._native.open(name, **kwargs)
        except abi._OpenUncertain as error:
            lease["handle"] = error.handle
            raise WindowsAppendError("windows_open_uncertain") from None
        return lease["handle"]

    def _start(self, path, file_id):
        self._check_owner()
        self._native = _Native()
        root = self._acquire("\\??\\"+path, directory=True)
        root_id = self._native.identity(root, directory=True)
        self._native.local_ntfs(root)
        self._identities.append((root, True, root_id))
        self._file = self._acquire(file_id+".ledger", root=root)
        identity = self._native.identity(self._file, directory=False)
        if identity[0] != root_id[0] or identity[3] != 1 or self._native.size(self._file) != 0:
            raise WindowsAppendError("windows_file_denied")
        self._identities.append((self._file, False, identity))
        self._new_view("create")

    def _check_owner(self):
        if (threading.get_ident() != self._thread or self._checking or self._failed or self._close_started):
            raise WindowsAppendError("windows_source_unavailable")
        self._checking = True
        try:
            if self._current(self._owner, self._boot) is not True or self._failed or self._close_started:
                raise ValueError()
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_owner_unproven") from None
        finally:
            self._checking = False

    def _check(self, view):
        try:
            if view is not self._view:
                raise ValueError()
            self._check_owner()
            for handle, directory, identity in self._identities:
                if self._native.identity(handle, directory=directory) != identity:
                    raise ValueError()
            return True
        except Exception:
            # Old view rejection must not revoke its live successor.
            if view is self._view:
                self._failed = True
            raise WindowsAppendError("windows_source_unavailable") from None

    def _read(self, view):
        self._check(view)
        try:
            data = self._native.read(self._file)
            expected = self._data if self._pending is None else self._data+self._pending
            if type(data) is not bytes or data != expected:
                raise ValueError()
            return data
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_read_unproven") from None

    def _append(self, view, offset, frame):
        self._read(view)
        try:
            if (self._pending is not None or type(offset) is not int or offset != len(self._data)
                    or type(frame) is not bytes or not 36 < len(frame) <= MAX_FRAME+36
                    or offset+len(frame) > MAX_BYTES):
                raise ValueError()
            self._pending, self._flushed = frame, False  # uncertain write cannot be replayed
            self._native.seek(self._file, offset)
            count = self._native.write(self._file, frame)
            if type(count) is not int or count != len(frame):
                raise ValueError()
            return count
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_append_uncertain") from None

    def _flush(self, view):
        self._read(view)
        try:
            if self._pending is None or self._flushed:
                raise ValueError()
            if self._native.flush(self._file) is not None:
                raise ValueError()
            self._flushed = True
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_flush_uncertain") from None

    def _advance(self, view, proof, old_seq, old_digest, seq, digest):
        self._read(view)
        try:
            if (proof is not view or not self._flushed or self._pending is None
                    or type(old_seq) is not int or type(seq) is not int
                    or (old_seq, old_digest) != (self._seq, self._digest) or seq != old_seq+1
                    or digest != self._pending[-32:].hex()
                    or hashlib.sha256(self._pending[4:-32]).digest() != self._pending[-32:]):
                raise ValueError()
            self._data += self._pending
            self._seq, self._digest, self._pending, self._flushed = seq, digest, None, False
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_progress_unproven") from None

    def _identity(self, view):
        self._check(view)
        return dict(store=self._store, anchor=self._anchor, owner=self._owner, boot=self._boot,
                    domainId=self._binding["domainId"], epoch=self._binding["epoch"], active=True, closed=False)

    def _continuity(self, view, proof, mode):
        if proof is not view:
            return None
        value = self._identity(view)
        value.pop("active"); value.pop("closed")
        return value | dict(proof=view, mode=mode, sequence=self._seq, digest=self._digest)

    def _close_view(self, view):
        if view is not self._view or not self.close():
            raise WindowsAppendError("windows_cleanup_pending")

    def _new_view(self, mode):
        view = self._view = object()
        self._generations += 1
        self._ledger = open_append_ledger(enabled=True, mode=mode, binding=self._binding, proof=view,
            identity_lookup=lambda:self._identity(view), policy_lookup=lambda:dict(self._binding),
            continuity_lookup=lambda proof:self._continuity(view, proof, mode), read_bytes=lambda:self._read(view),
            append_at=lambda offset, frame:self._append(view, offset, frame), flush=lambda:self._flush(view),
            advance_progress=lambda *args:self._advance(view, *args), close_port=lambda:self._close_view(view),
            closed_lookup=lambda:self._closed, clock_ms=lambda:time.monotonic_ns()//1_000_000)

    def ledger(self):
        self._read(self._view)
        return self._ledger

    def recover(self, previous):
        """Same original handle + boot progress ONLY. No reopen/force/reset path."""
        try:
            self._read(self._view)
            if (previous is not self._ledger or self._pending is not None or self._generations >= 16
                    or previous.snapshot()["reason"] or previous.snapshot()["closed"]):
                raise ValueError()
            self._new_view("recover")
            return self._ledger
        except Exception:
            self._failed = True
            raise WindowsAppendError("windows_recovery_unproven") from None

    def close(self):
        if threading.get_ident() != self._thread or self._checking:
            return False
        if self._close_started:
            return self._closed
        self._close_started = True
        for lease in reversed(self._handles):
            if lease["handle"] is None:
                lease["closed"] = True
                continue
            lease["attempted"] = True
            try:
                if self._native.close(lease["handle"]) is not None:
                    raise ValueError()
                lease["closed"] = True
            except Exception:
                self._failed = True
        self._closed = all(row["closed"] for row in self._handles)
        return self._closed

    def snapshot(self):
        return dict(scope="offline_owned_windows_append", sequence=self._seq,
            failed=self._failed, closed=self._closed, generations=self._generations,
            ownedHandles=sum(not row["closed"] and row["handle"] is not None for row in self._handles),
            cleanupPending=self._close_started and not self._closed,
            durableContinuity=False, coldRecovery=False, productionReady=False,
            productionPathVerified=False, globalHardLimitGuaranteed=False)


def cleanup_state():
    with _CLAIM_LOCK:
        states = [session.snapshot() for session in _CLAIMS.values()]
    return dict(claims=len(states), ownedHandles=sum(s["ownedHandles"] for s in states),
                cleanupPending=any(s["cleanupPending"] for s in states), productionReady=False)
