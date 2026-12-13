"""DRAFT: private, default-off NTFS audit handles; not approved for production.

Capture the host-selected existing directory BEFORE approval; later creation is
relative to that retained handle, never a second pathname lookup. The owner must
revoke on data migration and run synchronous native IO outside its event loop.
"""
import ctypes
from ctypes import wintypes
import os
import re
import threading
import weakref

_ROOTS = weakref.WeakSet()
_CAPACITY = 8192
_REPARSE = 0x400
_DIRECTORY = 0x10
_SPECIAL = _REPARSE | 0x200 | 0x800 | 0x4000  # sparse, compressed, encrypted
_OWNED = {}
_OWNERSHIP_LOCK = threading.Lock()
_MAX_HANDLES = 64


class AuditError(ValueError):
    """Fixed content-free errors only; no paths or OS error messages."""


class _OpenUncertain(Exception):
    def __init__(self, handle):
        self.handle = handle


class _Lease:
    def __init__(self, native):
        self.native = native
        self.handle = None
        self.close_started = self.close_failed = self.closed = False


def cleanup_state():
    """Aggregate owner-process state; no handles, paths or cleanup reset API."""
    if not _OWNERSHIP_LOCK.acquire(blocking=False):
        return {"ownedHandles": None, "cleanupPending": True, "closeFailed": True, "busy": True}
    try:
        return {"ownedHandles": len(_OWNED), "cleanupPending": bool(_OWNED),
                "closeFailed": any(row.close_failed for row in _OWNED.values()), "busy": False}
    finally:
        _OWNERSHIP_LOCK.release()


def _close_owned(lease):
    if not _OWNERSHIP_LOCK.acquire(blocking=False):
        return False
    try:
        if lease.closed:
            return True
        if lease.close_started:
            return False  # an error is not proof a numeric handle is still ours
        lease.close_started = True
        try:
            result = lease.native.close(lease.handle)
            if result is not None and result is not True:
                raise AuditError("audit_close_failed")
        except Exception:
            lease.close_failed = True
            return False
        lease.closed = True
        _OWNED.pop(lease, None)
        return True
    finally:
        _OWNERSHIP_LOCK.release()


def _open_owned(native, name, *, root=None, directory=False):
    lease = _Lease(native)
    if not _OWNERSHIP_LOCK.acquire(blocking=False):
        raise AuditError("audit_busy")
    try:
        if len(_OWNED) >= _MAX_HANDLES or any(row.close_failed for row in _OWNED.values()):
            raise AuditError("audit_owner_unavailable")
        _OWNED[lease] = lease  # reserve ownership before acquiring an OS resource
    finally:
        _OWNERSHIP_LOCK.release()
    try:
        lease.handle = native.open(name, root=root, directory=directory)
        return lease
    except Exception as error:
        if isinstance(error, _OpenUncertain):
            lease.handle = error.handle
            _close_owned(lease)
        else:
            with _OWNERSHIP_LOCK:
                _OWNED.pop(lease, None)
        raise AuditError("audit_open_denied") from None


class _Unicode(ctypes.Structure):
    _fields_ = [("length", wintypes.USHORT), ("maximum", wintypes.USHORT), ("buffer", wintypes.LPWSTR)]


class _Attributes(ctypes.Structure):
    _fields_ = [("length", wintypes.ULONG), ("root", wintypes.HANDLE),
                ("name", ctypes.POINTER(_Unicode)), ("flags", wintypes.ULONG),
                ("security", wintypes.LPVOID), ("quality", wintypes.LPVOID)]


class _IoStatus(ctypes.Structure):
    _fields_ = [("status", ctypes.c_void_p), ("information", ctypes.c_size_t)]


class _Information(ctypes.Structure):
    _fields_ = [("attributes", wintypes.DWORD), ("creation", wintypes.FILETIME),
                ("access", wintypes.FILETIME), ("write", wintypes.FILETIME), ("volume", wintypes.DWORD),
                ("size_high", wintypes.DWORD), ("size_low", wintypes.DWORD), ("links", wintypes.DWORD),
                ("index_high", wintypes.DWORD), ("index_low", wintypes.DWORD)]


class _Standard(ctypes.Structure):
    _fields_ = [("allocation", ctypes.c_longlong), ("end", ctypes.c_longlong),
                ("links", wintypes.DWORD), ("delete_pending", ctypes.c_ubyte), ("directory", ctypes.c_ubyte)]


def _host_path(value):
    if type(value) is not str or len(value) > 4096 or not re.match(r"^[A-Za-z]:\\", value):
        raise AuditError("audit_path_invalid")
    parts = value[3:].split("\\")
    if not parts or len(parts) > 64:
        raise AuditError("audit_path_invalid")
    for part in parts:
        if (not part or part in (".", "..") or part[-1] in " ." or len(part) > 255
                or any(ord(c) < 32 or c in '<>:"/|?*' for c in part)
                or re.fullmatch(r"(?i:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])(?:\..*)?", part)):
            raise AuditError("audit_path_invalid")
    return value


class _Native:
    _capacity = _CAPACITY  # old v2 remains fixed; new fixed profiles subclass these primitives
    _file_access = 0x40000000 | 0x80 | 0x00100000
    def __init__(self):
        if os.name != "nt":
            raise AuditError("audit_platform_unsupported")
        kernel = ctypes.WinDLL("kernel32", use_last_error=True, winmode=0x800)
        nt = ctypes.WinDLL("ntdll", winmode=0x800)
        self.create = nt.NtCreateFile
        self.create.argtypes = [ctypes.POINTER(wintypes.HANDLE), wintypes.DWORD, ctypes.POINTER(_Attributes),
                                ctypes.POINTER(_IoStatus), ctypes.POINTER(ctypes.c_longlong), wintypes.ULONG,
                                wintypes.ULONG, wintypes.ULONG, wintypes.ULONG, wintypes.LPVOID, wintypes.ULONG]
        self.create.restype = ctypes.c_long
        self.information = kernel.GetFileInformationByHandle
        self.information.argtypes = [wintypes.HANDLE, ctypes.POINTER(_Information)]
        self.information.restype = wintypes.BOOL
        self.standard = kernel.GetFileInformationByHandleEx
        self.standard.argtypes = [wintypes.HANDLE, ctypes.c_int, wintypes.LPVOID, wintypes.DWORD]
        self.standard.restype = wintypes.BOOL
        self.final_name = kernel.GetFinalPathNameByHandleW
        self.final_name.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
        self.final_name.restype = wintypes.DWORD
        self.volume = kernel.GetVolumeInformationByHandleW
        self.volume.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, ctypes.POINTER(wintypes.DWORD),
                               ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(wintypes.DWORD), wintypes.LPWSTR, wintypes.DWORD]
        self.volume.restype = wintypes.BOOL
        self.file_type = kernel.GetFileType
        self.file_type.argtypes = [wintypes.HANDLE]
        self.file_type.restype = wintypes.DWORD
        self.write_file = kernel.WriteFile
        self.write_file.argtypes = [wintypes.HANDLE, wintypes.LPCVOID, wintypes.DWORD,
                                   ctypes.POINTER(wintypes.DWORD), wintypes.LPVOID]
        self.write_file.restype = wintypes.BOOL
        self.flush_file = kernel.FlushFileBuffers
        self.flush_file.argtypes = [wintypes.HANDLE]
        self.flush_file.restype = wintypes.BOOL
        self.close_handle = kernel.CloseHandle
        self.close_handle.argtypes = [wintypes.HANDLE]
        self.close_handle.restype = wintypes.BOOL

    def open(self, name, *, root=None, directory=False):
        text = ctypes.create_unicode_buffer(name)
        length = len(name.encode("utf-16-le"))
        value = _Unicode(length, length + 2, ctypes.cast(text, wintypes.LPWSTR))
        attrs = _Attributes(ctypes.sizeof(_Attributes), root, ctypes.pointer(value), 0x40 | 0x1000, None, None)
        handle, io = wintypes.HANDLE(), _IoStatus()
        allocation = ctypes.c_longlong(self._capacity)
        # OBJ_DONT_REPARSE rejects ANY reparse in the initial absolute lookup.
        # Child names are one generated basename; FILE_CREATE never opens old data.
        status = self.create(ctypes.byref(handle),
                             (0x20 | 0x80 | 0x00100000) if directory else self._file_access,
                             ctypes.byref(attrs), ctypes.byref(io), None if directory else ctypes.byref(allocation),
                             0 if directory else 0x80, 7 if directory else 0,
                             1 if directory else 2, 0x20 | (0x1 if directory else 0x40), None, 0)
        if status != 0 or not handle.value or io.information != (1 if directory else 2):
            if status >= 0 and handle.value:
                raise _OpenUncertain(handle)
            raise AuditError("audit_open_denied")
        return handle

    def identity(self, handle, *, directory):
        value = _Information()
        if (not self.information(handle, ctypes.byref(value)) or self.file_type(handle) != 1
                or bool(value.attributes & _DIRECTORY) != directory or value.attributes & _SPECIAL
                or not (value.index_high or value.index_low)):
            raise AuditError("audit_identity_denied")
        return value.volume, value.index_high, value.index_low, value.links

    def local_ntfs(self, handle):
        name, filesystem = ctypes.create_unicode_buffer(4096), ctypes.create_unicode_buffer(32)
        serial, length, flags = wintypes.DWORD(), wintypes.DWORD(), wintypes.DWORD()
        size = self.final_name(handle, name, len(name), 1)  # volume GUID, no UNC/device aliases
        if (not 0 < size < len(name) or not re.match(r"^\\\\\?\\Volume\{[0-9a-fA-F-]{36}\}\\", name.value)
                or not self.volume(handle, None, 0, ctypes.byref(serial), ctypes.byref(length), ctypes.byref(flags), filesystem, len(filesystem))
                or filesystem.value != "NTFS"):
            raise AuditError("audit_volume_unsupported")

    def reserved(self, handle):
        value = _Standard()
        if (not self.standard(handle, 1, ctypes.byref(value), ctypes.sizeof(value))
                or value.allocation < self._capacity or value.end != 0 or value.links != 1 or value.delete_pending or value.directory):
            raise AuditError("audit_allocation_denied")

    def write(self, handle, data):
        count = wintypes.DWORD()
        if not self.write_file(handle, data, len(data), ctypes.byref(count), None):
            raise AuditError("audit_write_failed")
        return count.value

    def flush(self, handle):
        if not self.flush_file(handle):
            raise AuditError("audit_sync_failed")

    def close(self, handle):
        if not self.close_handle(handle):
            raise AuditError("audit_close_failed")


def capture_root(*, enabled=False, host_path=None):
    if type(enabled) is not bool:
        raise AuditError("audit_enablement_invalid")
    if not enabled:
        return None
    path = _host_path(host_path)
    native, lease = None, None
    try:
        native = _Native()
        lease = _open_owned(native, "\\??\\" + path, directory=True)
        identity = native.identity(lease.handle, directory=True)
        native.local_ntfs(lease.handle)
        root = _Root(native, lease, identity)
        _ROOTS.add(root)
        return root
    except Exception:
        if lease is not None:
            _close_owned(lease)
        raise AuditError("audit_root_unavailable") from None


class _Root:
    def __init__(self, native, lease, identity):
        self._native, self._lease, self._identity = native, lease, identity
        self._lock = threading.Lock()
        self._attempted = self._child = self._closed = self._failed = False

    def __repr__(self):
        return "<private audit root>"

    def create_file(self, run_id):
        if type(self) is not _Root or self not in _ROOTS:
            raise AuditError("audit_root_invalid")
        if type(run_id) is not str or not re.fullmatch(r"[a-f0-9]{48}", run_id):
            raise AuditError("audit_run_invalid")
        if not self._lock.acquire(blocking=False):
            raise AuditError("audit_busy")
        lease = None
        try:
            if self._attempted or self._closed or self._failed or cleanup_state()['closeFailed']:
                raise AuditError("audit_unavailable")
            self._attempted = True  # one attempt, even a name collision cannot authorize retry
            if self._native.identity(self._lease.handle, directory=True) != self._identity:
                raise AuditError("audit_identity_denied")
            lease = _open_owned(self._native, run_id + ".jsonl", root=self._lease.handle)
            self._child = lease
            identity = self._native.identity(lease.handle, directory=False)
            if identity[0] != self._identity[0] or identity[3] != 1:
                raise AuditError("audit_identity_denied")
            self._native.reserved(lease.handle)
            return _File(self, lease, identity)
        except Exception:
            self._failed = True
            if lease is not None and _close_owned(lease):
                self._child = False
            raise AuditError("audit_file_unavailable") from None
        finally:
            self._lock.release()

    def close(self):
        if not self._lock.acquire(blocking=False):
            return False
        try:
            if self._child:
                return False
            if not self._closed:
                self._closed = _close_owned(self._lease)
                if not self._closed:
                    self._failed = True
            return self._closed and not self._failed
        finally:
            self._lock.release()

    def status(self):
        return {"closed": self._closed, "failed": self._failed, "attempted": self._attempted,
                "fileOpen": bool(self._child), "busy": self._lock.locked()}


class _File:
    def __init__(self, root, lease, identity):
        self._root, self._lease, self._identity = root, lease, identity
        self._failed = self._closed = False
        self._bytes = self._records = 0

    def __repr__(self):
        return "<private audit file>"

    def commit(self, data):
        root = self._root
        if not root._lock.acquire(blocking=False):
            raise AuditError("audit_busy")
        try:
            if (self._failed or self._closed or root._failed or root._closed or cleanup_state()['closeFailed'] or type(data) is not bytes
                    or not 1 <= len(data) <= 512 or not data.endswith(b"\n") or b"\n" in data[:-1]
                    or self._records >= 12 or self._bytes + len(data) > _CAPACITY):
                raise AuditError("audit_write_denied")
            if root._native.identity(self._lease.handle, directory=False) != self._identity:
                raise AuditError("audit_identity_denied")
            offset = 0
            while offset < len(data):
                count = root._native.write(self._lease.handle, data[offset:])
                if type(count) is not int or not 1 <= count <= len(data) - offset:
                    raise AuditError("audit_write_failed")
                offset += count
            root._native.flush(self._lease.handle)
            self._bytes += len(data)
            self._records += 1
            return True
        except Exception:
            self._failed = root._failed = True
            raise AuditError("audit_unavailable") from None
        finally:
            root._lock.release()

    def close(self):
        root = self._root
        if not root._lock.acquire(blocking=False):
            return False
        try:
            if not self._closed:
                self._closed = _close_owned(self._lease)
                if self._closed:
                    root._child = False
                else:
                    self._failed = root._failed = True
            return self._closed and not self._failed
        finally:
            root._lock.release()

    def status(self):
        return {"closed": self._closed, "failed": self._failed, "committedBytes": self._bytes,
                "records": self._records, "busy": self._root._lock.locked()}
