"""R2-A private main-pipe source and METADATA-ONLY native adapter, default off.

Private channel objects are process-local brands, not an OS security boundary.
The actual Node original-parent issuer owns stdin and the original budget.
No body open, ReadFile, enumeration, model, audit storage or body approval API.
"""
import hashlib
import json
import math
import os
import re
import threading
import time
import weakref

from . import project_read_copy_source as syntax
from . import project_read_windows as abi

VERSION = 'selected-copy-metadata-scope-v1'
_CHANNELS = weakref.WeakKeyDictionary()
_SOURCES = weakref.WeakKeyDictionary()
_READERS = weakref.WeakSet()
_ID = re.compile(r'[a-f0-9]{48}')


def exact(value, keys):
    return type(value) is dict and value.keys() == set(keys)


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')


def _fail():
    raise ValueError('selected_source_invalid')


class _MainChannel:
    __slots__ = ('__weakref__',)


class SelectedCopySource:
    __slots__ = ('__weakref__',)

    def __repr__(self):
        return '<private selected metadata source>'


def _new_main_channel(*, enabled=False, parent_pid=None, nonce=None, cancelled=None):
    if type(enabled) is not bool:
        _fail()
    if not enabled:
        return None
    if (type(parent_pid) is not int or parent_pid != os.getppid() or type(nonce) is not str
            or not _ID.fullmatch(nonce) or type(cancelled) is not threading.Event):
        _fail()
    channel = _MainChannel()
    _CHANNELS[channel] = {'cancelled': cancelled, 'accepted': False, 'claimed': False, 'binding': None}
    return channel


def _accept_main_scope(channel, raw, remaining_ms, sent_at_ms):
    row = _CHANNELS.get(channel) if type(channel) is _MainChannel else None
    if row is None or row['accepted']:
        _fail()
    row['accepted'] = True  # burn before parsing; no replacement seed on this pipe
    keys = ['version', 'contractVersion', 'bootRef', 'runId', 'documentRef', 'generation', 'policyRevision',
            'recipientRevision', 'expiresAtMs', 'scopeDigest', 'rootPath', 'relativeFiles', 'limits', 'modelSlots', 'readBodyAllowed']
    now = time.time_ns() // 1000000
    if (not exact(raw, keys) or raw['version'] != VERSION or raw['contractVersion'] != syntax.VERSION
            or any(type(raw[k]) is not str or not _ID.fullmatch(raw[k]) for k in ('bootRef', 'runId', 'documentRef'))
            or type(raw['generation']) is not int or raw['generation'] != 1
            or any(type(raw[k]) is not str or not re.fullmatch(r'[A-Za-z0-9._:-]{1,80}', raw[k]) for k in ('policyRevision', 'recipientRevision'))
            or type(raw['expiresAtMs']) is not int or not now < raw['expiresAtMs'] <= now + 60000
            or type(remaining_ms) is not int or not 1 <= remaining_ms <= 60000
            or type(sent_at_ms) is not int or not raw['expiresAtMs']-60000 <= sent_at_ms <= now
            or remaining_ms > raw['expiresAtMs']-sent_at_ms or now-sent_at_ms >= remaining_ms
            or type(raw['modelSlots']) is not int or raw['modelSlots'] != 0 or raw['readBodyAllowed'] is not False
            or row['cancelled'].is_set()):
        _fail()
    root = raw['rootPath']
    if (type(root) is not str or len(root) > 2048 or not re.fullmatch(r'[A-Za-z]:\\[^<>:"|?*\x00-\x1f]+', root)
            or any(not p or p.startswith('.') or p[-1] in '. ' for p in root[3:].split('\\'))):
        _fail()
    limits = syntax.limits_for_copy(raw['limits'])
    if set(raw['limits']) != set(syntax.LIMITS):
        _fail()
    files = syntax.selected_copy_files(raw['relativeFiles'], limits)
    if list(files) != raw['relativeFiles']:
        _fail()
    binding = {k: raw[k] for k in ('contractVersion', 'rootPath', 'relativeFiles', 'runId', 'policyRevision', 'recipientRevision', 'expiresAtMs')}
    digest = hashlib.sha256(canonical(binding)).hexdigest()
    if type(raw['scopeDigest']) is not str or raw['scopeDigest'] != digest:
        _fail()
    source = SelectedCopySource()
    row['binding'] = (raw['runId'], raw['scopeDigest'])
    _SOURCES[source] = {'channel': channel, 'root': root, 'files': files, 'limits': limits,
                        'context': {k: raw[k] for k in ('runId', 'scopeDigest', 'expiresAtMs', 'policyRevision', 'recipientRevision', 'generation')},
                        'expires': raw['expiresAtMs'], 'deadline': time.monotonic() + (remaining_ms-(now-sent_at_ms))/1000, 'claimed': False}
    return source


class _MetadataReader:
    def __init__(self, row):
        self._row = row
        self._native = abi._Native()
        self._leases = []
        self._attempted = self._closed = self._unknown = False
        self._opens = self._metadata = 0
        self._last_wall = self._last_mono = -1
        self._reason = None
        self._prepared_metadata = None
        self._port_calls = 0

    def _own(self):
        if self not in _READERS:
            _fail()

    def _live(self):
        if self._reason:
            raise abi.ReadError(self._reason)
        wall, mono = time.time_ns()//1000000, time.monotonic()
        if self._closed or self._row['channel'] not in _CHANNELS:
            raise abi.ReadError('closed')
        if not math.isfinite(mono) or wall < self._last_wall or mono < self._last_mono:
            raise abi.ReadError('clock_invalid')
        self._last_wall, self._last_mono = wall, mono
        if _CHANNELS[self._row['channel']]['cancelled'].is_set():
            raise abi.ReadError('cancelled')
        if wall >= self._row['expires'] or mono >= self._row['deadline']:
            raise abi.ReadError('expired')

    def _open(self, name, parent=None, directory=False, ancestor=False):
        self._live()
        if self._opens >= 512:
            raise abi.ReadError('open_limit')
        lease = abi._Lease()
        lease.directory, lease.ancestor = directory, ancestor
        self._leases.append(lease)
        self._opens += 1
        try:
            lease.handle = self._native.open(name, root=parent.handle if parent else None, directory=directory, body=False)
        except abi.OpenUncertain as error:
            lease.handle = error.handle
            raise abi.ReadError('open_uncertain') from None
        self._live()
        info = abi.supported(self._native.metadata(lease.handle), directory=directory, ancestor=ancestor)
        self._metadata += 1
        self._native.local_ntfs(lease.handle)
        if parent and info.volume != parent.metadata.volume:
            raise abi.ReadError('volume_changed')
        lease.metadata = info
        self._live()
        return lease

    def _revalidate(self):
        for lease in self._leases:
            self._live()
            if self._metadata >= 4096:
                raise abi.ReadError('metadata_limit')
            info = abi.supported(self._native.metadata(lease.handle), directory=lease.directory, ancestor=lease.ancestor)
            self._metadata += 1
            if info.key() != lease.metadata.key() or not lease.ancestor and info.version() != lease.metadata.version():
                raise abi.ReadError('identity_changed')
        self._live()

    def _metadata_port(self):
        self._live()
        if self._port_calls >= self._row['limits']['metadataCalls']:
            raise abi.ReadError('metadata_limit')
        self._port_calls += 1

    def prepare(self):
        self._own()
        if self._attempted:
            return {'ok': False, 'code': 'request_replayed', 'metadata': None}
        self._attempted = True
        try:
            self._metadata_port()
            root = self._row['root']
            parent = self._open('\\??\\'+root[:3], directory=True, ancestor=True)
            parts = root[3:].split('\\')
            for index, name in enumerate(parts):
                parent = self._open(name, parent, True, index != len(parts)-1)
            dirs, selected, seen, total = {'': parent}, [], {parent.metadata.key()}, 0
            for name in self._row['files']:
                parent = dirs['']
                parts = name.split('/')
                for i, part in enumerate(parts[:-1]):
                    key = '/'.join(parts[:i+1])
                    if key not in dirs:
                        dirs[key] = self._open(part, parent, True)
                    parent = dirs[key]
                lease = self._open(parts[-1], parent)
                info = lease.metadata
                if info.key() in seen or info.size > self._row['limits']['fileBytes']:
                    raise abi.ReadError('object_unsupported')
                seen.add(info.key())
                total += info.size
                selected.append({'relative': name, 'byteCount': info.size, 'identity': self._identity(info)})
            if total > min(self._row['limits']['captureBytes'], self._row['limits']['physicalBytes']):
                raise abi.ReadError('capture_limit')
            # Held metadata can change while later names are opened. Never publish
            # a mixed manifest simply because there has been no body read.
            self._revalidate()
            self._prepared_metadata = {'rootIdentity': self._identity(dirs[''].metadata), 'files': selected, 'selectionComplete': True}
            return {'ok': True, 'code': 'selected_metadata', 'metadata': json.loads(canonical(self._prepared_metadata))}
        except Exception as error:
            self._reason = str(error) if type(error) is abi.ReadError and str(error) in abi._CODES else 'source_unavailable'
            return {'ok': False, 'code': self._reason, 'metadata': None}

    def verify(self):
        self._own()
        try:
            if self._prepared_metadata is None:
                raise abi.ReadError('source_unavailable')
            self._metadata_port()
            self._revalidate()
            return {'ok': True, 'code': 'selected_metadata_verified', 'metadata': json.loads(canonical(self._prepared_metadata))}
        except Exception as error:
            self._reason = str(error) if type(error) is abi.ReadError and str(error) in abi._CODES else 'source_unavailable'
            return {'ok': False, 'code': self._reason, 'metadata': None}

    @staticmethod
    def _identity(info):
        return {'volumeId': str(info.volume), 'fileId': info.file_id.hex(),
                'generation': hashlib.sha256(repr(info.version()).encode()).hexdigest()}

    def close(self):
        self._own()
        for lease in reversed(self._leases):
            if lease.handle is not None and not lease.close_attempted:
                lease.close_attempted = True
                try:
                    if self._native.close(lease.handle) is not None:
                        raise abi.ReadError('close_unknown')
                    lease.closed = True
                except Exception:
                    lease.close_unknown = self._unknown = True
        self._closed = all(l.handle is None or l.closed for l in self._leases)
        return self._closed

    def status(self):
        self._own()
        return {'readBytes': 0, 'readCalls': 0, 'physicalReadUpperBound': 0, 'readBytesUnknown': False,
                'openAttempts': self._opens, 'nativeMetadataCalls': self._metadata,
                'ownedHandles': sum(l.handle is not None and not l.closed for l in self._leases),
                'cleanup': 'unknown' if self._unknown else 'complete' if self._closed else 'pending',
                'metadataOnly': True, 'productionReady': False}


def create_selected_metadata_reader(*, enabled=False, source=None, channel=None):
    if type(enabled) is not bool:
        _fail()
    if not enabled:
        return None
    row = _SOURCES.get(source) if type(source) is SelectedCopySource else None
    if row is None or type(channel) is not _MainChannel or row['channel'] is not channel or row['claimed']:
        _fail()
    row['claimed'] = True
    reader = _MetadataReader(row)
    _READERS.add(reader)
    return reader
