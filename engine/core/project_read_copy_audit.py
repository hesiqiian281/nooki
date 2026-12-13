"""R2-B fixed read-only audit profile; default off, no source or model access.

Own newly created audit files only. Crash/power-loss and hostile same-user rollback
are not established by synchronous flush/readback. Old text v2 is unchanged.
"""
import ctypes
from ctypes import wintypes as w
import hashlib
import json
import re
import threading
import weakref

from . import local_agent_audit_windows as abi

CAPACITY, MAX_RECORDS, MAX_LINE = 94208, 92, 1024
_STORES = weakref.WeakSet()
_ID = re.compile(r'[a-f0-9]{48}')
_HASH = re.compile(r'[a-f0-9]{64}')


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'), allow_nan=False).encode('utf-8')


def exact(value, keys):
    return type(value) is dict and value.keys() == set(keys)


def fail():
    raise abi.AuditError('copy_audit_failed')


def initial_view_expiry(end, now):
    """New view protocol only: tolerate 1ms rounding, shorten own effective end.

    Never enforce more than the original absolute deadline or 60000ms from now.
    Old metadata/body protocols keep their original strict admission rule.
    """
    if (type(end) is not int or type(now) is not int or not 0 <= now < end <= 9007199254740991
            or end-now > 60001):
        fail()
    return min(end, now+60000)


def validate_record(raw, previous, pending):
    keys = ['version', 'runId', 'sequence', 'stage', 'operation', 'actionsUsed', 'expiresAtMs', 'scopeDigest', 'io']
    io_keys = ['readBytes', 'physicalReadUpperBound', 'readCalls', 'openAttempts', 'readBytesUnknown']
    if (not exact(raw, keys) or raw['version'] != 'local-copy-parent-audit-v1' or type(raw['runId']) is not str or not _ID.fullmatch(raw['runId'])
            or type(raw['sequence']) is not int or not 1 <= raw['sequence'] <= MAX_RECORDS
            or type(raw['actionsUsed']) is not int or not 0 <= raw['actionsUsed'] <= 30
            or type(raw['expiresAtMs']) is not int or not 1 <= raw['expiresAtMs'] <= 9007199254740991
            or not (raw['scopeDigest'] is None or type(raw['scopeDigest']) is str and _HASH.fullmatch(raw['scopeDigest']))
            or not exact(raw['io'], io_keys) or type(raw['io']['readBytesUnknown']) is not bool
            or any(type(raw['io'][k]) is not int or not 0 <= raw['io'][k] <= (512 if k == 'openAttempts' else 524288) for k in io_keys[:-1])
            or raw['io']['physicalReadUpperBound'] < raw['io']['readBytes']):
        fail()
    if raw['io']['readBytesUnknown'] and raw['io']['physicalReadUpperBound'] != 524288:
        fail()
    if previous is None:
        if raw['sequence'] != 1 or raw['stage'] != 'accepted' or raw['operation'] != 'begin' or raw['actionsUsed'] != 0 or raw['scopeDigest'] is not None or any(raw['io'].values()):
            fail()
        return None
    if (previous['stage'] == 'closing' or raw['runId'] != previous['runId'] or raw['expiresAtMs'] != previous['expiresAtMs']
            or raw['sequence'] != previous['sequence']+1 or raw['actionsUsed'] < previous['actionsUsed']
            or any(raw['io'][k] < previous['io'][k] for k in io_keys)
            or previous['scopeDigest'] is not None and raw['scopeDigest'] != previous['scopeDigest']):
        fail()
    if raw['stage'] == 'reserved':
        if pending or raw['operation'] not in ('select_scope', 'metadata') or raw['actionsUsed'] != previous['actionsUsed']+1 or raw['io'] != previous['io']:
            fail()
        if (raw['operation'] == 'select_scope' and raw['actionsUsed'] != 1
                or raw['operation'] == 'metadata' and raw['scopeDigest'] is None or raw['scopeDigest'] != previous['scopeDigest']):
            fail()
        return raw['operation']
    if raw['stage'] in ('settled', 'withheld'):
        if not pending or raw['operation'] != pending or raw['actionsUsed'] != previous['actionsUsed']:
            fail()
        if raw['scopeDigest'] != previous['scopeDigest'] and pending != 'select_scope':
            fail()
        if raw['stage'] == 'settled' and (raw['io']['readBytes'] or raw['io']['readBytesUnknown']):
            fail()  # metadata-only issuer; body requires a later explicitly reviewed profile
        return None
    if (raw['stage'] != 'closing' or raw['operation'] != 'lifecycle' or pending
            or raw['actionsUsed'] != previous['actionsUsed'] or raw['io'] != previous['io'] or raw['scopeDigest'] != previous['scopeDigest']):
        fail()
    return None


class _CopyNative(abi._Native):
    _capacity = CAPACITY
    _file_access = 0xc0000000 | 0x80 | 0x00100000  # new file only: readback + write; old v2 access unchanged

    def __init__(self):
        super().__init__()
        kernel = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
        self.seek = kernel.SetFilePointerEx
        self.seek.argtypes, self.seek.restype = [w.HANDLE, ctypes.c_longlong, ctypes.POINTER(ctypes.c_longlong), w.DWORD], w.BOOL
        self.read_file = kernel.ReadFile
        self.read_file.argtypes, self.read_file.restype = [w.HANDLE, w.LPVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID], w.BOOL

    def readback(self, handle, size):
        value = abi._Standard()
        if (not self.standard(handle, 1, ctypes.byref(value), ctypes.sizeof(value)) or value.end != size
                or value.allocation < CAPACITY or value.links != 1 or value.directory or value.delete_pending
                or not self.seek(handle, 0, None, 0)):
            fail()
        data, count = ctypes.create_string_buffer(size), w.DWORD()
        if not self.read_file(handle, data, size, ctypes.byref(count), None) or count.value != size:
            fail()
        return data.raw[:size]  # pointer remains at exact end, next write appends


class _Store:
    _validator = staticmethod(validate_record)
    _audit_version = 'local-copy-audit-v1'
    def __init__(self, native, root, identity):
        self._native, self._root, self._root_id = native, root, identity
        self._file = self._file_id = self._previous = self._pending = None
        self._failed = self._closed = self._create_attempted = False
        self._data = b''
        self._records = 0
        self._lock = threading.Lock()

    def _own(self):
        if self not in _STORES:
            fail()

    def append(self, raw):
        self._own()
        if not self._lock.acquire(blocking=False):
            fail()
        try:
            if self._failed or self._closed or abi.cleanup_state()['closeFailed']:
                fail()
            # Clone before validation; do not retain caller-owned nested objects.
            record = json.loads(canonical(raw))
            pending = self._validator(record, self._previous, self._pending)
            digest = hashlib.sha256(canonical(record)).hexdigest()
            line = canonical({'auditVersion': self._audit_version, 'previousHash': hashlib.sha256(self._data).hexdigest(), 'record': record})+b'\n'
            if len(line) > MAX_LINE or self._records >= MAX_RECORDS or len(self._data)+len(line) > CAPACITY:
                fail()
            if self._native.identity(self._root.handle, directory=True) != self._root_id:
                fail()
            if self._file is None:
                if self._create_attempted:
                    fail()
                self._create_attempted = True
                self._file = abi._open_owned(self._native, record['runId']+'.jsonl', root=self._root.handle)
                self._file_id = self._native.identity(self._file.handle, directory=False)
                if self._file_id[0] != self._root_id[0] or self._file_id[3] != 1:
                    fail()
                self._native.reserved(self._file.handle)
            if self._native.identity(self._file.handle, directory=False) != self._file_id:
                fail()
            if self._native.write(self._file.handle, line) != len(line):
                fail()  # short write is uncertain; never retry remaining bytes
            self._native.flush(self._file.handle)
            expected = self._data+line
            if (self._native.readback(self._file.handle, len(expected)) != expected
                    or self._native.identity(self._file.handle, directory=False) != self._file_id):
                fail()
            self._data, self._records, self._previous, self._pending = expected, self._records+1, record, pending
            return {'version': 'local-copy-parent-ack-v1', 'runId': record['runId'], 'sequence': record['sequence'], 'digest': digest}
        except Exception:
            self._failed = True
            fail()
        finally:
            self._lock.release()

    def close(self):
        self._own()
        if not self._lock.acquire(blocking=False):
            return False
        try:
            # Close resources even after a write/ACK failure; failure is never cleared.
            for lease in [self._file, self._root]:
                if lease is not None and not lease.closed:
                    abi._close_owned(lease)
            self._closed = self._root.closed and (self._file is None or self._file.closed) and not abi.cleanup_state()['cleanupPending']
            if not self._closed:
                self._failed = True
            return self._closed
        finally:
            self._lock.release()

    def status(self):
        self._own()
        owned = abi.cleanup_state()
        return {'records': self._records, 'committedBytes': len(self._data), 'sha256': hashlib.sha256(self._data).hexdigest(),
                'failed': self._failed, 'closed': self._closed, 'terminal': bool(self._previous and self._previous['stage'] == 'closing'),
                'ownedHandles': owned['ownedHandles'],
                'cleanup': 'complete' if self._closed else 'unknown' if owned['closeFailed'] else 'pending',
                'capacity': CAPACITY, 'productionReady': False}


def _capture(enabled, host_path, store_type):
    if type(enabled) is not bool:
        fail()
    if not enabled:
        return None
    path = abi._host_path(host_path)
    native, lease = _CopyNative(), None
    try:
        lease = abi._open_owned(native, '\\??\\'+path, directory=True)
        identity = native.identity(lease.handle, directory=True)
        native.local_ntfs(lease.handle)
        store = store_type(native, lease, identity)
        _STORES.add(store)
        return store
    except Exception:
        if lease is not None:
            abi._close_owned(lease)
        fail()


def capture_copy_audit(*, enabled=False, host_path=None):
    return _capture(enabled, host_path, _Store)


def validate_body_record(raw, previous, state):
    return _validate_body_record(raw, previous, state, view=False)


def validate_view_record(raw, previous, state):
    return _validate_body_record(raw, previous, state, view=True)


def _validate_body_record(raw, previous, state, *, view):
    if type(raw) is not dict or set(raw) != {'version', 'runId', 'sequence', 'stage', 'operation', 'actionsUsed', 'expiresAtMs', 'scopeDigest', 'bodyDigest', 'io'}:
        fail()
    version = 'local-copy-parent-view-audit-v1' if view else 'local-copy-parent-body-audit-v1'
    if raw['version'] != version or previous and previous['version'] != version or not (raw['bodyDigest'] is None or type(raw['bodyDigest']) is str and _HASH.fullmatch(raw['bodyDigest'])):
        fail()
    current = dict(state) if state else {'step': None, 'consent': False, 'capture': False}
    views = ('view_list', 'view_read', 'view_search') if view else ()
    if previous and previous['bodyDigest'] is not None and raw['bodyDigest'] != previous['bodyDigest']:
        fail()
    if raw['bodyDigest'] is not None and (not previous or previous['bodyDigest'] is None) and not (raw['stage'] == 'reserved' and raw['operation'] == 'body_consent'):
        fail()

    def projected(row):
        if row is None:
            return None
        value = {k: v for k, v in row.items() if k != 'bodyDigest'}
        value['version'] = 'local-copy-parent-audit-v1'
        if value['operation'] in ('body_consent', 'body_capture')+views:
            value['operation'] = 'metadata'
        # Reuse old IO shape/monotonic checks via its WITHHELD branch; only this
        # distinct body profile may then assert an approved capture succeeded.
        if row['operation'] in ('body_capture',)+views and row['stage'] == 'settled':
            value['stage'] = 'withheld'
        return value

    step = current['step']
    validate_record(projected(raw), projected(previous), 'metadata' if step in ('body_consent', 'body_capture')+views else step)
    op, stage = raw['operation'], raw['stage']
    if current['capture'] and not (op == 'body_capture' and stage in ('settled', 'withheld') or stage == 'closing'
                                  or op in views and current.get('captured') is True):
        fail()
    if op in views and (not current.get('captured') or raw['io'] != previous['io'] or raw['bodyDigest'] is None):
        fail()
    if stage == 'reserved':
        if op == 'body_consent':
            if current['consent'] or raw['bodyDigest'] is None:
                fail()
        elif op == 'body_capture':
            if not current['consent'] or current['capture']:
                fail()
            current['capture'] = True
        elif current['consent'] and op not in views:
            fail()
        current['step'] = op
    elif stage in ('settled', 'withheld'):
        if step != op:
            fail()
        if op == 'body_consent' and stage == 'settled':
            current['consent'] = True
        if op == 'body_capture' and stage == 'settled' and (raw['io']['readBytesUnknown'] or raw['io']['readBytes'] > 262144):
            fail()
        if view and op == 'body_capture' and stage == 'settled':
            current['captured'] = True
        current['step'] = None
    return current


class _BodyStore(_Store):
    _validator = staticmethod(validate_body_record)
    _audit_version = 'local-copy-body-audit-v1'


def capture_copy_body_audit(*, enabled=False, host_path=None):
    return _capture(enabled, host_path, _BodyStore)


class _ViewStore(_Store):
    _validator = staticmethod(validate_view_record)
    _audit_version = 'local-copy-view-audit-v1'


def capture_copy_view_audit(*, enabled=False, host_path=None):
    return _capture(enabled, host_path, _ViewStore)
