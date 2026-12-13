"""T2-B default-off OWNED-copy Windows component. No app/root picker authority.

Uses PR2's native ABI and held-object checks, NOT its fixed hash-catalog reader
or its grant registry. No enumeration, caller path/content, model, writes or execution.
"""
import hashlib
import json
import math
import re
import threading
import time
import weakref

from . import project_read_copy_source as sources
from . import project_read_windows as abi

_READERS = weakref.WeakSet()
_APPROVALS = weakref.WeakKeyDictionary()
_CODES = abi._CODES | {'source_invalid', 'selection_invalid', 'prepare_required', 'approval_required', 'approval_invalid',
                       'metadata_changed', 'limits_invalid', 'closed', 'owned_copy_metadata', 'owned_copy_capture'}
_NATIVE_LIMITS = {'opens': 512, 'metadata': 4096}


class _OwnedApproval:
    __slots__ = ('__weakref__',)


def _clone(value):
    return json.loads(json.dumps(value, ensure_ascii=False))


def _canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def _identity(info):
    return {'volumeId': str(info.volume), 'fileId': info.file_id.hex(),
            'generation': hashlib.sha256(repr(info.version()).encode()).hexdigest()}


class _OwnedCopyReader:
    def __init__(self, source, cancelled, guard, expires_at_ms, deadline, now, clock, limits, native):
        self._source, self._cancelled, self._guard = source, cancelled, guard
        self._expires, self._deadline, self._now, self._clock, self._limits = expires_at_ms, deadline, now, clock, limits
        self._native = native
        self._last_wall = self._last_mono = -1
        self._leases, self._dirs, self._entries = [], {}, {}
        self._busy = threading.Lock()
        self._reason = None
        self._closed = self._prepared = self._prepare_attempted = self._capture_attempted = self._approval_issued = False
        self._manifest = self._digest = None
        self._selected = ()
        self._opens = self._meta = self._ports = self._reads = self._bytes = self._upper = self._peak = 0
        self._unknown = False

    def _own(self):
        if self not in _READERS:
            raise abi.ReadError('reader_invalid')

    def _live(self):
        if self._reason:
            raise abi.ReadError(self._reason)
        if self._closed:
            raise abi.ReadError('closed')
        def clocks():
            wall, mono = self._now(), self._clock()
            if type(wall) is not int or type(mono) not in (int, float) or not math.isfinite(mono) or wall < self._last_wall or mono < self._last_mono:
                raise abi.ReadError('clock_invalid')
            self._last_wall, self._last_mono = wall, mono
            if wall >= self._expires or mono >= self._deadline:
                raise abi.ReadError('expired')
            if self._cancelled.is_set():
                raise abi.ReadError('cancelled')
        clocks()
        if self._guard() is not True:
            raise abi.ReadError('parent_denied')
        clocks()

    def _error(self, error):
        self._reason = str(error) if type(error) in (abi.ReadError, ValueError) and str(error) in _CODES else 'source_unavailable'

    def _info(self, lease):
        self._live()
        if self._meta >= _NATIVE_LIMITS['metadata']:
            raise abi.ReadError('metadata_limit')
        self._meta += 1
        info = abi.supported(self._native.metadata(lease.handle), directory=lease.directory, ancestor=lease.ancestor)
        self._live()
        if lease.metadata is not None and (info.key() != lease.metadata.key() or not lease.ancestor and info.version() != lease.metadata.version()):
            raise abi.ReadError('identity_changed')
        return info

    def _acquire(self, name, parent=None, *, directory=False, body=False, ancestor=False):
        self._live()
        if self._opens >= _NATIVE_LIMITS['opens']:
            raise abi.ReadError('open_limit')
        lease = abi._Lease()
        lease.directory, lease.ancestor, lease.parent, lease.name = directory, ancestor, parent, name
        self._leases.append(lease)
        self._opens += 1
        try:
            lease.handle = self._native.open(name, root=parent.handle if parent else None, directory=directory, body=body)
        except abi.OpenUncertain as error:
            lease.handle = error.handle
            raise abi.ReadError('open_uncertain') from None
        self._peak = max(self._peak, sum(l.handle is not None and not l.closed for l in self._leases))
        lease.metadata = self._info(lease)
        self._native.local_ntfs(lease.handle)
        if parent and parent.metadata.volume != lease.metadata.volume:
            raise abi.ReadError('volume_changed')
        self._live()
        return lease

    def _close_one(self, lease):
        if lease.handle is None or lease.closed or lease.close_attempted:
            return
        lease.close_attempted = True
        try:
            if self._native.close(lease.handle) is not None:
                raise abi.ReadError('close_unknown')
            lease.closed = True
        except Exception:
            lease.close_unknown = True

    def _cleanup(self):
        for lease in reversed(self._leases):
            self._close_one(lease)
        self._closed = all(l.handle is None or l.closed for l in self._leases)

    def _port(self):
        self._live()
        if self._ports >= self._limits['metadataCalls']:
            raise abi.ReadError('metadata_limit')
        self._ports += 1

    def _metadata(self):
        root = self._dirs[''].metadata
        dirs = [(name, lease.metadata.version()) for name, lease in sorted(self._dirs.items())]
        root_id = _identity(root)
        root_id['generation'] = hashlib.sha256(repr(dirs).encode()).hexdigest()
        return {'rootIdentity': root_id, 'files': [{'relative': name, 'byteCount': lease.metadata.size,
                'identity': _identity(lease.metadata)} for name, lease in sorted(self._entries.items())], 'selectionComplete': True}

    def _freeze_metadata(self, metadata):
        manifest = {'contractVersion': sources.VERSION, **metadata, 'limits': dict(self._limits),
                    'selectedBytes': sum(f['byteCount'] for f in metadata['files']), 'inventoryComplete': False}
        return _clone(manifest), hashlib.sha256(_canonical(manifest)).hexdigest()

    def _reverify(self):
        self._port()
        for lease in self._leases:
            if lease.handle is not None and not lease.closed:
                self._info(lease)
        metadata = self._metadata()
        _, digest = self._freeze_metadata(metadata)
        if digest != self._digest:
            raise abi.ReadError('metadata_changed')
        return metadata

    def prepare(self):
        self._own()
        if not self._busy.acquire(blocking=False):
            return {'ok': False, 'code': 'busy', 'metadata': None}
        try:
            if self._prepare_attempted or self._capture_attempted:
                raise abi.ReadError('request_replayed')
            self._prepare_attempted = True
            self._port()
            root, selected = sources._claim_owned_copy(self._source)
            self._selected = sources.selected_copy_files(selected, self._limits)
            raw = str(root)
            if not re.match(r'^[A-Za-z]:\\', raw) or any(p in ('', '.', '..') for p in raw[3:].split('\\')):
                raise abi.ReadError('source_invalid')
            names = raw[3:].split('\\')
            parent = self._acquire('\\??\\'+raw[:3], directory=True, ancestor=True)
            for index, name in enumerate(names):
                parent = self._acquire(name, parent, directory=True, ancestor=index != len(names)-1)
            self._dirs[''] = parent
            seen = {parent.metadata.key()}
            for relative in self._selected:
                parts = relative.split('/')
                parent = self._dirs['']
                for i, name in enumerate(parts[:-1]):
                    key = '/'.join(parts[:i+1])
                    if key not in self._dirs:
                        self._dirs[key] = self._acquire(name, parent, directory=True)
                    parent = self._dirs[key]
                entry = self._acquire(parts[-1], parent)
                if entry.metadata.key() in seen:
                    raise abi.ReadError('object_unsupported')
                seen.add(entry.metadata.key())
                if entry.metadata.size > self._limits['fileBytes']:
                    raise abi.ReadError('file_limit')
                self._entries[relative] = entry
            size = sum(l.metadata.size for l in self._entries.values())
            if size > self._limits['captureBytes'] or size > self._limits['physicalBytes']:
                raise abi.ReadError('capture_limit')
            self._manifest, self._digest = self._freeze_metadata(self._metadata())
            self._prepared = True
            return {'ok': True, 'code': 'owned_copy_metadata', 'metadata': _clone(self._metadata())}
        except Exception as error:
            self._error(error)
            self._cleanup()
            return {'ok': False, 'code': self._reason, 'metadata': None}
        finally:
            self._busy.release()

    def verify(self):
        self._own()
        if not self._busy.acquire(blocking=False):
            return None
        try:
            if not self._prepared or self._capture_attempted:
                raise abi.ReadError('prepare_required')
            return _clone(self._reverify())
        except Exception as error:
            self._error(error)
            self._cleanup()
            return None
        finally:
            self._busy.release()

    def _issue_owned_approval(self, metadata_digest):
        self._own()
        if not self._busy.acquire(blocking=False):
            return None
        try:
            if self._approval_issued or not self._prepared or self._capture_attempted:
                raise abi.ReadError('approval_invalid')
            self._approval_issued = True
            self._reverify()
            if metadata_digest != self._digest:
                raise abi.ReadError('approval_invalid')
            approval = _OwnedApproval()
            _APPROVALS[approval] = (weakref.ref(self), self._digest)
            return approval
        except Exception as error:
            self._error(error)
            self._cleanup()
            return None
        finally:
            self._busy.release()

    def _open_body(self, relative, held):
        for lease in self._dirs.values():
            self._info(lease)
        self._info(held)
        parent = self._dirs['/'.join(relative.split('/')[:-1])]
        body = self._acquire(relative.split('/')[-1], parent, body=True)
        if body.metadata.version() != held.metadata.version():
            raise abi.ReadError('identity_changed')
        return body

    def _read_one(self, relative, held, body):
        for lease in self._dirs.values():
            self._info(lease)
        wanted, blocks = held.metadata.size, []
        while wanted:
            self._info(held)
            self._info(body)
            count = min(wanted, self._limits['chunkBytes'])
            if self._upper+count > self._limits['physicalBytes']:
                raise abi.ReadError('read_limit')
            self._live()
            self._upper += count
            self._reads += 1
            try:
                block = self._native.read(body.handle, count)
            except Exception:
                self._unknown = True
                raise abi.ReadError('read_count_unknown') from None
            if type(block) is not bytes or len(block) > count:
                self._unknown = True
                raise abi.ReadError('read_count_unknown')
            self._bytes += len(block)
            self._live()
            if not block:
                raise abi.ReadError('short_read')
            blocks.append(block)
            wanted -= len(block)
        self._info(held)
        self._info(body)
        data = b''.join(blocks)
        try:
            text = data.decode('utf-8', errors='strict')
        except UnicodeError:
            raise abi.ReadError('encoding_denied') from None
        if '\0' in text:
            raise abi.ReadError('encoding_denied')
        if 'FIXTURE_SECRET:' in text:
            raise abi.ReadError('content_withheld')  # explicit fixture negative, not a complete secret classifier
        self._close_one(body)
        if not body.closed:
            raise abi.ReadError('close_unknown')
        return {'relative': relative, 'bytes': data, 'sha256': hashlib.sha256(data).hexdigest(), 'identity': _identity(body.metadata)}

    def capture(self, approval):
        self._own()
        if not self._busy.acquire(blocking=False):
            return {'ok': False, 'code': 'busy', 'files': None}
        result = None
        try:
            if self._capture_attempted:
                raise abi.ReadError('request_replayed')
            self._capture_attempted = True
            self._live()
            row = _APPROVALS.get(approval) if type(approval) is _OwnedApproval else None
            if row is None or row[0]() is not self or row[1] != self._digest:
                raise abi.ReadError('approval_required')
            del _APPROVALS[approval]  # burn before any native body open; never regrant or retry
            self._reverify()
            # Bounded <=16 handles: preflight ALL selected read opens before ReadFile.
            # A pre-existing writer on a later file must not cause earlier body reads.
            bodies = {name: self._open_body(name, self._entries[name]) for name in self._selected}
            self._reverify()
            result = [self._read_one(name, self._entries[name], bodies[name]) for name in self._selected]
            for lease in [*self._dirs.values(), *self._entries.values()]:
                self._info(lease)
            self._live()
        except Exception as error:
            self._error(error)
        finally:
            self._cleanup()
            self._busy.release()
        if not self._closed:
            self._reason = self._reason or 'close_unknown'
        return {'ok': self._reason is None and self._closed, 'code': self._reason or 'owned_copy_capture',
                'files': result if self._reason is None and self._closed else None}

    def close(self):
        self._own()
        self._cancelled.set()
        if not self._busy.acquire(blocking=False):
            return False
        try:
            self._cleanup()
            return self._closed
        finally:
            self._busy.release()

    def status(self):
        self._own()
        return {'prepared': self._prepared, 'attempted': self._capture_attempted, 'reason': self._reason,
                'busy': self._busy.locked(), 'cleanup': 'pending' if self._busy.locked() else 'complete' if self._closed else
                'unknown' if any(l.close_unknown for l in self._leases) else 'held',
                'metadataPortCalls': self._ports, 'nativeMetadataCalls': self._meta, 'openAttempts': self._opens,
                'readCalls': self._reads, 'readBytes': self._bytes, 'readBytesUnknown': self._unknown, 'physicalReadUpperBound': self._upper,
                'ownedHandles': sum(l.handle is not None and not l.closed for l in self._leases), 'peakHandles': self._peak,
                'metadataDigest': self._digest, 'limits': dict(self._limits), 'inventoryComplete': False,
                'contractVersion': sources.VERSION, 'sourceKind': 'fixed-owned-cooperative-copy', 'productionReady': False,
                'applicationParentLedgerBound': False, 'arbitraryUserRootsSupported': False, 'globalZeroReadRaceGuarantee': False}


def create_owned_copy_reader_for_test(*, enabled=False, source=None, expires_at_ms=None, deadline=None,
                                    cancelled=None, parent_guard=None, now=None, clock=None, limits=None):
    if type(enabled) is not bool:
        raise abi.ReadError('enablement_invalid')
    if not enabled:
        return None
    if (type(source) is not sources.OwnedCopySource or source not in sources._SOURCES
            or type(expires_at_ms) is not int or expires_at_ms < 1 or type(deadline) not in (int, float)
            or not math.isfinite(deadline) or type(cancelled) is not threading.Event or not callable(parent_guard)
            or now is not None and not callable(now) or clock is not None and not callable(clock)):
        raise abi.ReadError('arguments_invalid')
    frozen = sources.limits_for_copy(limits)
    reader = _OwnedCopyReader(source, cancelled, parent_guard, expires_at_ms, deadline, now or (lambda: time.time_ns()//1000000),
                              clock or time.monotonic, frozen, abi._Native())
    _READERS.add(reader)
    return reader


def approve_owned_copy_capture_for_test(*, enabled=False, reader=None, metadata_digest=None):
    """Owned fixture test gate only. Never treats a Node plan/JSON/bool as a native permit."""
    if type(enabled) is not bool:
        raise abi.ReadError('enablement_invalid')
    if not enabled:
        return None
    if type(reader) is not _OwnedCopyReader or reader not in _READERS or type(metadata_digest) is not str or not re.fullmatch('[a-f0-9]{64}', metadata_digest):
        raise abi.ReadError('arguments_invalid')
    return reader._issue_owned_approval(metadata_digest)
