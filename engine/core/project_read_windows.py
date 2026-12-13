"""PR2: default-off Windows reader over FIXED OWNED fixtures, not user roots.

Single-component relative FILE_OPEN, retained ancestors, metadata-only preflight,
strict supported attributes, then an identity-matched read handle. No write,
delete, execute, elevation, network, main, model, or production issuer. This is
not a proof for arbitrary filters/adversarial changes, and never claims one.
"""
import ctypes
from ctypes import wintypes as w
from dataclasses import dataclass
import hashlib
import os
import re
import threading
import time
import unicodedata
import weakref
from types import MappingProxyType

from . import project_read_owned_fixture as fixtures

LIMITS = MappingProxyType({'files': 128, 'nodes': 256, 'depth': 8, 'fileBytes': 65536, 'captureBytes': 262144,
          'physicalBytes': 524288, 'chunkBytes': 16384, 'metadataCalls': 4096, 'enumCalls': 32,
          'enumVisits': 512, 'openAttempts': 512})
_READERS = weakref.WeakSet()
_ALLOWED_ATTRIBUTES = 0x1 | 0x10 | 0x20 | 0x80  # readonly/directory/archive/normal ONLY
_FILE_OPEN = 1
_FILE_OPEN_REPARSE_POINT = 0x00200000
_FILE_OPEN_NO_RECALL = 0x00400000
_CODES = frozenset(('path_denied', 'object_unsupported', 'platform_unsupported', 'open_denied', 'metadata_unavailable',
    'identity_changed', 'volume_unsupported', 'enumeration_failed', 'enumeration_invalid', 'read_count_unknown',
    'close_unknown', 'clock_invalid', 'expired', 'cancelled', 'parent_denied', 'metadata_limit', 'open_limit',
    'open_uncertain', 'volume_changed', 'fixture_invalid', 'file_limit', 'capture_limit', 'enumeration_limit',
    'node_limit', 'enumeration_changed', 'read_limit', 'short_read', 'baseline_conflict', 'encoding_denied',
    'content_withheld', 'request_replayed'))


class ReadError(ValueError):
    """Only fixed error codes cross the component boundary."""


class OpenUncertain(Exception):
    def __init__(self, handle):
        self.handle = handle


class _Unicode(ctypes.Structure):
    _fields_ = [('length', w.USHORT), ('maximum', w.USHORT), ('buffer', w.LPWSTR)]


class _Attributes(ctypes.Structure):
    _fields_ = [('length', w.ULONG), ('root', w.HANDLE), ('name', ctypes.POINTER(_Unicode)),
                ('flags', w.ULONG), ('security', w.LPVOID), ('quality', w.LPVOID)]


class _Io(ctypes.Structure):
    _fields_ = [('status', ctypes.c_void_p), ('information', ctypes.c_size_t)]


class _Basic(ctypes.Structure):
    _fields_ = [('creation', ctypes.c_longlong), ('access', ctypes.c_longlong), ('write', ctypes.c_longlong),
                ('change', ctypes.c_longlong), ('attributes', w.DWORD)]


class _Standard(ctypes.Structure):
    _fields_ = [('allocation', ctypes.c_longlong), ('end', ctypes.c_longlong), ('links', w.DWORD),
                ('delete_pending', ctypes.c_ubyte), ('directory', ctypes.c_ubyte)]


class _Tag(ctypes.Structure):
    _fields_ = [('attributes', w.DWORD), ('tag', w.DWORD)]


class _Id(ctypes.Structure):
    _fields_ = [('volume', ctypes.c_ulonglong), ('file', ctypes.c_ubyte * 16)]


class _Dir(ctypes.Structure):
    _fields_ = [('next', w.DWORD), ('index', w.DWORD), ('creation', ctypes.c_longlong),
                ('access', ctypes.c_longlong), ('write', ctypes.c_longlong), ('change', ctypes.c_longlong),
                ('end', ctypes.c_longlong), ('allocation', ctypes.c_longlong), ('attributes', w.DWORD),
                ('name_length', w.DWORD), ('ea_size', w.DWORD), ('short_length', ctypes.c_ubyte),
                ('short_name', w.WCHAR * 12), ('file_id', ctypes.c_longlong), ('name', w.WCHAR * 1)]


@dataclass(frozen=True)
class Metadata:
    volume: int
    file_id: bytes
    attributes: int
    tag: int
    directory: bool
    links: int
    size: int
    write: int
    change: int
    delete_pending: bool = False

    def key(self):
        return self.volume, self.file_id

    def version(self):
        return self.key(), self.attributes, self.tag, self.links, self.size, self.write, self.change


def supported(info, *, directory, ancestor=False):
    if (type(info) is not Metadata or type(info.attributes) is not int or info.attributes < 0
            or info.attributes & ~(_ALLOWED_ATTRIBUTES | (0x6 if ancestor and directory else 0)) or info.tag != 0 or info.delete_pending
            or info.directory is not directory or bool(info.attributes & 0x10) is not directory
            or type(info.file_id) is not bytes or len(info.file_id) != 16 or not any(info.file_id)
            or type(info.volume) is not int or info.volume < 0 or type(info.links) is not int or info.links < 1
            or not directory and info.links != 1 or type(info.size) is not int or info.size < 0):
        raise ReadError('object_unsupported')
    return info


def relative_parts(value):
    if type(value) is not str or len(value) > 2048 or '\\' in value or value.startswith('/'):
        raise ReadError('path_denied')
    parts = value.split('/')
    if not 1 <= len(parts) <= LIMITS['depth']:
        raise ReadError('path_denied')
    for p in parts:
        if (not p or p in ('.', '..') or len(p) > 120 or p[-1] in '. ' or unicodedata.normalize('NFC', p) != p
                or any(ord(c) < 32 or ord(c) == 127 or c in '<>:"|?*' or 0xd800 <= ord(c) <= 0xdfff for c in p)
                or re.fullmatch(r'(?i:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?', p)
                or re.fullmatch(r'(?i:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.codex|credentials|secrets)', p)):
            raise ReadError('path_denied')
    if not parts[-1].endswith(('.txt', '.md', '.py', '.js', '.json')):
        raise ReadError('path_denied')
    return parts


class _Native:
    def __init__(self):
        if os.name != 'nt':
            raise ReadError('platform_unsupported')
        self.last_status = None
        k = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
        n = ctypes.WinDLL('ntdll', winmode=0x800)
        self.create = n.NtCreateFile
        self.create.argtypes = [ctypes.POINTER(w.HANDLE), w.DWORD, ctypes.POINTER(_Attributes), ctypes.POINTER(_Io),
                                ctypes.POINTER(ctypes.c_longlong), w.ULONG, w.ULONG, w.ULONG, w.ULONG, w.LPVOID, w.ULONG]
        self.create.restype = ctypes.c_long
        self.info = k.GetFileInformationByHandleEx
        self.info.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD]
        self.info.restype = w.BOOL
        self.kind = k.GetFileType
        self.kind.argtypes = [w.HANDLE]
        self.kind.restype = w.DWORD
        self.final = k.GetFinalPathNameByHandleW
        self.final.argtypes = [w.HANDLE, w.LPWSTR, w.DWORD, w.DWORD]
        self.final.restype = w.DWORD
        self.volume = k.GetVolumeInformationByHandleW
        self.volume.argtypes = [w.HANDLE, w.LPWSTR, w.DWORD, ctypes.POINTER(w.DWORD), ctypes.POINTER(w.DWORD),
                                ctypes.POINTER(w.DWORD), w.LPWSTR, w.DWORD]
        self.volume.restype = w.BOOL
        self.drive = k.GetDriveTypeW
        self.drive.argtypes = [w.LPCWSTR]
        self.drive.restype = w.UINT
        self.read_file = k.ReadFile
        self.read_file.argtypes = [w.HANDLE, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID]
        self.read_file.restype = w.BOOL
        self.close_file = k.CloseHandle
        self.close_file.argtypes = [w.HANDLE]
        self.close_file.restype = w.BOOL

    def open(self, name, *, root=None, directory=False, body=False, enumerate_dir=False):
        # After the initial drive root, exactly ONE name relative to a retained
        # parent. No backup privilege, create, execute, delete or write access.
        if root is not None and (not name or any(c in name for c in '\\/:')):
            raise ReadError('path_denied')
        text = ctypes.create_unicode_buffer(name)
        length = len(name.encode('utf-16-le'))
        value = _Unicode(length, length + 2, ctypes.cast(text, w.LPWSTR))
        attrs = _Attributes(ctypes.sizeof(_Attributes), root, ctypes.pointer(value), 0x40, None, None)
        handle, io = w.HANDLE(), _Io()
        # Metadata acquisition is type-neutral, attributes+synchronize ONLY.
        # In particular FILE_TRAVERSE would mean EXECUTE on an unexpected file.
        # GetFileInformationByHandleEx supplies bounded directory metadata only
        # after supported() has verified that this held object is a directory.
        access = 0x80 | 0x100000 | (0x1 if body or enumerate_dir else 0)
        # Request restrictive sharing. Metadata-only sharing is NOT a universal
        # rename lock (the owned replacement probe demonstrates that); retained
        # object identity/version must still match before body use.
        share = 3 if directory else 1
        # FILE_DIRECTORY_FILE + NO_RECALL is INVALID_PARAMETER on the measured
        # host. Keep BOTH protective flags; query type through the metadata
        # handle before using it. Never retry by dropping NO_RECALL/no-follow.
        options = 0x20 | _FILE_OPEN_REPARSE_POINT | _FILE_OPEN_NO_RECALL | (0x40 if body else 0)
        status = self.create(ctypes.byref(handle), access, ctypes.byref(attrs), ctypes.byref(io),
                             None, 0, share, _FILE_OPEN, options, None, 0)
        self.last_status = status & 0xffffffff
        if status != 0 or io.information != 1 or not handle.value:
            if handle.value:
                raise OpenUncertain(handle)
            raise ReadError('open_denied')
        return handle

    def metadata(self, handle):
        basic, standard, tag, file_id = _Basic(), _Standard(), _Tag(), _Id()
        if self.kind(handle) != 1:
            raise ReadError('object_unsupported')
        for cls, target in [(0, basic), (1, standard), (9, tag), (18, file_id)]:
            if not self.info(handle, cls, ctypes.byref(target), ctypes.sizeof(target)):
                raise ReadError('metadata_unavailable')
        if basic.attributes != tag.attributes:
            raise ReadError('identity_changed')
        return Metadata(file_id.volume, bytes(file_id.file), tag.attributes, tag.tag, bool(standard.directory),
                        standard.links, standard.end, basic.write, basic.change, bool(standard.delete_pending))

    def local_ntfs(self, handle):
        name, fs = ctypes.create_unicode_buffer(4096), ctypes.create_unicode_buffer(32)
        serial, length, flags = w.DWORD(), w.DWORD(), w.DWORD()
        size = self.final(handle, name, len(name), 1)
        match = re.match(r'^\\\\\?\\Volume\{[0-9a-fA-F-]{36}\}\\', name.value)
        if (not 0 < size < len(name) or not match or self.drive(match[0]) != 3
                or not self.volume(handle, None, 0, ctypes.byref(serial), ctypes.byref(length), ctypes.byref(flags), fs, len(fs))
                or fs.value != 'NTFS'):
            raise ReadError('volume_unsupported')

    def enumerate(self, handle, *, restart):
        buffer = ctypes.create_string_buffer(8192)
        if not self.info(handle, 11 if restart else 10, buffer, len(buffer)):
            if ctypes.get_last_error() == 18:  # ERROR_NO_MORE_FILES
                return None
            raise ReadError('enumeration_failed')
        return _parse_directory(buffer.raw)

    def read(self, handle, count):
        buffer, actual = ctypes.create_string_buffer(count), w.DWORD()
        if not self.read_file(handle, buffer, count, ctypes.byref(actual), None):
            raise ReadError('read_count_unknown')
        if actual.value > count:
            raise ReadError('read_count_unknown')
        return buffer.raw[:actual.value]

    def close(self, handle):
        if not self.close_file(handle):
            raise ReadError('close_unknown')


def _parse_directory(raw):
    entries, offset = [], 0
    head = _Dir.name.offset
    while True:
        if offset + ctypes.sizeof(_Dir) > len(raw):
            raise ReadError('enumeration_invalid')
        item = _Dir.from_buffer_copy(raw[offset:offset + ctypes.sizeof(_Dir)])
        end = offset + head + item.name_length
        if not 0 < item.name_length <= 240 or item.name_length % 2 or end > len(raw):
            raise ReadError('enumeration_invalid')
        try:
            name = raw[offset + head:end].decode('utf-16-le', errors='strict')
        except UnicodeError:
            raise ReadError('enumeration_invalid') from None
        if name not in ('.', '..'):
            entries.append((name, item.attributes))
        if not item.next:
            return entries
        if item.next % 8 or item.next < head + item.name_length or offset + item.next >= len(raw):
            raise ReadError('enumeration_invalid')
        offset += item.next


class _Lease:
    def __init__(self):
        self.handle = None
        self.metadata = None
        self.directory = False
        self.close_attempted = False
        self.closed = False
        self.close_unknown = False
        self.ancestor = False
        self.parent = self.name = None


class _Reader:
    def __init__(self, *, fixture, expires_at_ms, cancelled, guard, clock, native, physical_read_limit):
        self._fixture = fixture
        self._expires = expires_at_ms
        self._cancelled, self._parent_guard, self._clock = cancelled, guard, clock
        self._native = native
        self._read_limit = physical_read_limit
        self._last = -1
        self._leases, self._dirs, self._entries = [], {}, {}
        self._busy = threading.Lock()
        self._reason = None
        self._closed = False
        self._attempted = False
        self._prepare_attempted = self._prepared = False
        self._meta = self._enum = self._opens = self._reads = self._bytes = self._upper = self._peak = 0
        self._unknown = False
        self._nodes = self._capture_bytes = 0
        self._visited_nodes, self._enum_visits = set(), 0
        self._root = self._catalog = None

    def __repr__(self):
        return '<private PR2 owned Windows reader>'

    def _live(self):
        if self._reason:
            raise ReadError(self._reason)
        now = self._clock()
        if type(now) is not int or now < self._last:
            raise ReadError('clock_invalid')
        self._last = now
        if now >= self._expires:
            raise ReadError('expired')
        if self._cancelled.is_set():
            raise ReadError('cancelled')
        if self._parent_guard() is not True:
            raise ReadError('parent_denied')
        after = self._clock()
        if type(after) is not int or after < now:
            raise ReadError('clock_invalid')
        self._last = after
        if after >= self._expires:
            raise ReadError('expired')
        if self._cancelled.is_set():
            raise ReadError('cancelled')

    def _info(self, lease):
        self._live()
        if self._meta >= LIMITS['metadataCalls']:
            raise ReadError('metadata_limit')
        self._meta += 1
        info = supported(self._native.metadata(lease.handle), directory=lease.directory, ancestor=lease.ancestor)
        self._live()
        if lease.metadata is not None and (info.key() != lease.metadata.key()
            or not lease.ancestor and info.version() != lease.metadata.version()):
            raise ReadError('identity_changed')
        return info

    def _acquire(self, name, *, root=None, directory=False, body=False, enumerate_dir=False, ancestor=False):
        self._live()
        if self._opens >= LIMITS['openAttempts']:
            raise ReadError('open_limit')
        lease = _Lease()
        lease.directory = directory
        lease.ancestor = ancestor
        lease.parent, lease.name = root, name
        self._leases.append(lease)  # ownership reservation before OS acquisition
        self._opens += 1
        try:
            lease.handle = self._native.open(name, root=root.handle if root else None, directory=directory,
                                              body=body, enumerate_dir=enumerate_dir)
        except OpenUncertain as error:
            lease.handle = error.handle
            raise ReadError('open_uncertain') from None
        self._peak = max(self._peak, sum(l.handle is not None and not l.closed for l in self._leases))
        lease.metadata = self._info(lease)
        self._native.local_ntfs(lease.handle)
        if root and lease.metadata.volume != root.metadata.volume:
            raise ReadError('volume_changed')
        self._live()
        return lease

    def _close_one(self, lease):
        if lease.handle is None or lease.closed or lease.close_attempted:
            return
        lease.close_attempted = True  # NEVER retry a possibly reused numeric handle
        try:
            if self._native.close(lease.handle) is not None:
                raise ReadError('close_unknown')
            lease.closed = True
        except Exception:
            lease.close_unknown = True

    def _cleanup(self):
        for lease in reversed(self._leases):
            self._close_one(lease)
        self._closed = all(l.handle is None or l.closed for l in self._leases)

    def _capture_roots(self):
        self._root, self._catalog = fixtures._claim(self._fixture)
        # Only the issuer's fixed path. No host_path argument or arbitrary roots.
        raw = str(self._root)
        if not re.match(r'^[A-Za-z]:\\', raw) or any(p in ('.', '..', '') for p in raw[3:].split('\\')):
            raise ReadError('fixture_invalid')
        parent = self._acquire('\\??\\' + raw[:3], directory=True, ancestor=True)
        names = raw[3:].split('\\')
        for index, name in enumerate(names):
            final = index == len(names) - 1
            parent = self._acquire(name, root=parent, directory=True, ancestor=not final)
        self._dirs[''] = parent
        self._enumerate_one('', parent)
        for relative in self._catalog:
            if len(self._entries) >= LIMITS['files']:
                raise ReadError('file_limit')
            parts = relative_parts(relative)
            parent = self._dirs['']
            for i, name in enumerate(parts[:-1]):
                key = '/'.join(parts[:i + 1])
                if key not in self._dirs:
                    self._dirs[key] = self._acquire(name, root=parent, directory=True)
                    self._enumerate_one(key, self._dirs[key])
                parent = self._dirs[key]
            leaf = self._acquire(parts[-1], root=parent)
            if leaf.metadata.size != self._catalog[relative][0] or leaf.metadata.size > LIMITS['fileBytes']:
                raise ReadError('file_limit')
            self._entries[relative] = leaf
        if len(self._entries) > LIMITS['files']:
            raise ReadError('file_limit')
        if sum(l.metadata.size for l in self._entries.values()) > LIMITS['captureBytes']:
            raise ReadError('capture_limit')

    def _enumerate_one(self, relative, lease):
        self._info(lease)
        # Listing access is separate from metadata acquisition. Open relative to
        # the still-held parent, compare the SAME directory object and version
        # before querying any entries. Never enumerate workspace ancestors.
        query = self._acquire(lease.name, root=lease.parent, directory=True, enumerate_dir=True)
        if query.metadata.version() != lease.metadata.version():
            raise ReadError('identity_changed')
        expected = set()
        prefix = relative + '/' if relative else ''
        for p in self._catalog:
            if p.startswith(prefix):
                expected.add(p[len(prefix):].split('/')[0])
        seen, first = set(), True
        while True:
            self._info(lease)
            self._info(query)
            if self._enum >= LIMITS['enumCalls']:
                raise ReadError('enumeration_limit')
            self._enum += 1
            rows = self._native.enumerate(query.handle, restart=first)
            first = False
            self._live()
            if rows is None:
                break
            for name, attrs in rows:
                self._enum_visits += 1
                if self._enum_visits > LIMITS['enumVisits']:
                    raise ReadError('node_limit')
                if type(name) is not str or name not in expected or name in seen or attrs & ~_ALLOWED_ATTRIBUTES:
                    raise ReadError('enumeration_changed')
                self._visited_nodes.add((relative, name))
                self._nodes = len(self._visited_nodes)
                if self._nodes > LIMITS['nodes']:
                    raise ReadError('node_limit')
                seen.add(name)
        if seen != expected:
            raise ReadError('enumeration_changed')
        self._close_one(query)
        if not query.closed:
            raise ReadError('close_unknown')

    def _read_entry(self, relative, metadata):
        self._info(metadata)
        parts = relative_parts(relative)
        parent = self._dirs['/'.join(parts[:-1])]
        self._info(parent)
        body = self._acquire(parts[-1], root=parent, body=True)
        if body.metadata.version() != metadata.metadata.version():
            raise ReadError('identity_changed')
        blocks, wanted = [], metadata.metadata.size
        while wanted:
            self._info(metadata)
            self._info(body)
            count = min(wanted, LIMITS['chunkBytes'])
            if self._upper + count > self._read_limit:
                raise ReadError('read_limit')
            self._live()
            self._upper += count
            self._reads += 1
            try:
                block = self._native.read(body.handle, count)
            except Exception:
                self._unknown = True
                raise ReadError('read_count_unknown') from None
            if type(block) is not bytes or len(block) > count:
                self._unknown = True
                raise ReadError('read_count_unknown')
            self._bytes += len(block)
            self._live()
            if not block:
                raise ReadError('short_read')
            wanted -= len(block)
            blocks.append(block)
        self._info(metadata)
        self._info(body)
        data = b''.join(blocks)
        if hashlib.sha256(data).hexdigest() != self._catalog[relative][1]:
            raise ReadError('baseline_conflict')
        try:
            text = data.decode('utf-8', errors='strict')
        except UnicodeError:
            raise ReadError('encoding_denied') from None
        if '\0' in text:
            raise ReadError('encoding_denied')
        if 'FIXTURE_SECRET:' in text:
            raise ReadError('content_withheld')
        self._capture_bytes += len(data)
        self._close_one(body)
        if not body.closed:
            raise ReadError('close_unknown')
        return {'relative': relative, 'bytes': data, 'sha256': self._catalog[relative][1],
                'identity': (body.metadata.volume, body.metadata.file_id.hex())}

    def capture(self):
        if self not in _READERS:
            raise ReadError('reader_invalid')
        if not self._busy.acquire(blocking=False):
            return {'ok': False, 'code': 'busy', 'files': None}
        result = None
        try:
            if self._attempted or self._closed:
                raise ReadError('request_replayed')
            self._attempted = True
            self._live()
            if not self._prepared:
                self._capture_roots()
            result = [self._read_entry(p, lease) for p, lease in self._entries.items()]
            for relative, lease in self._dirs.items():
                self._info(lease)
                self._enumerate_one(relative, lease)
            self._live()
        except Exception as error:
            self._reason = str(error) if type(error) is ReadError and str(error) in _CODES else 'source_unavailable'
        finally:
            self._cleanup()
            self._busy.release()
        if not self._closed:
            self._reason = self._reason or 'close_unknown'
        return {'ok': self._reason is None and self._closed, 'code': self._reason or 'owned_capture',
                'files': result if self._reason is None and self._closed else None}

    def prepare(self):
        """PR3 metadata-only phase; body capture still requires a later host grant."""
        if self not in _READERS:
            raise ReadError('reader_invalid')
        if not self._busy.acquire(blocking=False):
            return {'ok': False, 'code': 'busy', 'identity': None}
        try:
            if self._prepare_attempted or self._attempted or self._closed:
                raise ReadError('request_replayed')
            self._prepare_attempted = True
            self._live()
            self._capture_roots()
            self._prepared = True
            return {'ok': True, 'code': 'owned_metadata', 'identity': self._identity_receipt()}
        except Exception as error:
            self._reason = str(error) if type(error) is ReadError and str(error) in _CODES else 'source_unavailable'
            self._cleanup()
            return {'ok': False, 'code': self._reason, 'identity': None}
        finally:
            self._busy.release()

    def _identity_receipt(self):
        root = self._dirs[''].metadata
        versions = [(name, lease.metadata.version()) for name, lease in sorted(self._dirs.items())]
        versions.extend((name, lease.metadata.version()) for name, lease in sorted(self._entries.items()))
        return {'volumeId': str(root.volume), 'fileId': root.file_id.hex(),
                'generation': hashlib.sha256(repr(versions).encode()).hexdigest()}

    def verify_prepared(self):
        if self not in _READERS:
            raise ReadError('reader_invalid')
        if not self._busy.acquire(blocking=False):
            return None
        try:
            if not self._prepared or self._attempted or self._closed:
                return None
            for lease in [*self._dirs.values(), *self._entries.values()]:
                self._info(lease)
            return self._identity_receipt()
        except Exception as error:
            self._reason = str(error) if type(error) is ReadError and str(error) in _CODES else 'source_unavailable'
            self._cleanup()
            return None
        finally:
            self._busy.release()

    def close(self):
        if self not in _READERS:
            raise ReadError('reader_invalid')
        self._cancelled.set()
        if not self._busy.acquire(blocking=False):
            return False  # actual native IO is still owned; do not race CloseHandle
        try:
            self._cleanup()
            return self._closed
        finally:
            self._busy.release()

    def status(self):
        if self not in _READERS:
            raise ReadError('reader_invalid')
        return {'attempted': self._attempted, 'reason': self._reason, 'busy': self._busy.locked(),
                'cleanup': 'pending' if self._busy.locked() else 'complete' if self._closed else
                           'unknown' if any(l.close_unknown for l in self._leases) else 'held',
                'ownedHandles': sum(l.handle is not None and not l.closed for l in self._leases),
                'peakHandles': self._peak, 'openAttempts': self._opens, 'metadataCalls': self._meta,
                'enumCalls': self._enum, 'visitedNodes': self._nodes, 'enumVisits': self._enum_visits, 'readCalls': self._reads,
                'readBytes': self._bytes, 'readBytesUnknown': self._unknown, 'physicalReadUpperBound': self._upper,
                'capturedBytes': self._capture_bytes, 'productionReady': False, 'applicationParentLedgerBound': False,
                'arbitraryUserRootsSupported': False}


def create_owned_windows_reader_for_test(*, enabled=False, fixture=None, expires_at_ms=None,
                                        cancelled=None, parent_guard=None, clock=None, physical_read_limit=524288):
    if type(enabled) is not bool:
        raise ReadError('enablement_invalid')
    if not enabled:
        return None
    if (type(fixture) is not fixtures.OwnedFixture or fixture not in fixtures._FIXTURES
            or type(expires_at_ms) is not int or expires_at_ms < 1 or type(cancelled) is not threading.Event
            or not callable(parent_guard) or clock is not None and not callable(clock)
            or type(physical_read_limit) is not int or not 1 <= physical_read_limit <= LIMITS['physicalBytes']):
        raise ReadError('arguments_invalid')
    reader = _Reader(fixture=fixture, expires_at_ms=expires_at_ms, cancelled=cancelled, guard=parent_guard,
                     clock=clock or (lambda: time.time_ns() // 1000000), native=_Native(), physical_read_limit=physical_read_limit)
    _READERS.add(reader)
    return reader
