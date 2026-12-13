"""Explicit R2-C2 body reader; separate grant registry, no old metadata capability widening."""
import hashlib
import re
import weakref

from . import project_read_selected_metadata as meta
from . import project_read_windows as abi

VERSION = 'selected-copy-body-v1'
PERMIT = 'selected-copy-body-grant-v1'
_GRANTS = weakref.WeakKeyDictionary()


class _Grant:
    __slots__ = ('__weakref__',)


class _BodyReader(meta._MetadataReader):
    def __init__(self, row, source_ref):
        super().__init__(row)
        self._source_ref = source_ref
        self._grant_attempted = self._capture_attempted = False
        self._bytes = self._reads = self._upper = 0
        self._read_unknown = False

    def _open(self, name, parent=None, directory=False, ancestor=False):
        lease = super()._open(name, parent, directory, ancestor)
        lease.name, lease.parent = name, parent
        return lease

    def _manifest_digest(self):
        manifest = {'contractVersion': meta.syntax.VERSION, **self._prepared_metadata, 'limits': dict(self._row['limits']),
                    'selectedBytes': sum(f['byteCount'] for f in self._prepared_metadata['files']), 'inventoryComplete': False}
        return hashlib.sha256(meta.canonical(manifest)).hexdigest()

    def authorize(self, raw):
        self._own()
        if self._grant_attempted or self._capture_attempted:
            self._reason = 'approval_invalid'
            raise abi.ReadError('approval_invalid')
        self._grant_attempted = True
        try:
            self._live()
            if self._prepared_metadata is None:
                raise abi.ReadError('approval_invalid')
            self._revalidate()
            binding = {**self._row['context'], 'sourceRef': self._source_ref, 'metadataDigest': self._manifest_digest()}
            body_digest = hashlib.sha256(meta.canonical(binding)).hexdigest()
            expected = {'version': PERMIT, **binding, 'bodyDigest': body_digest, 'modelSlots': 0, 'readBodyAllowed': True}
            if (not meta.exact(raw, expected) or raw != expected or type(raw['modelSlots']) is not int
                    or raw['readBodyAllowed'] is not True or type(raw['generation']) is not int):
                raise abi.ReadError('approval_invalid')
            grant = _Grant()
            _GRANTS[grant] = weakref.ref(self)
            return grant
        except Exception as error:
            self._reason = str(error) if type(error) is abi.ReadError and str(error) in {'identity_changed', 'cancelled', 'expired', 'clock_invalid', 'metadata_limit'} else 'approval_invalid'
            raise abi.ReadError(self._reason) from None

    def _info(self, lease):
        self._live()
        if self._metadata >= 4096:
            raise abi.ReadError('metadata_limit')
        info = abi.supported(self._native.metadata(lease.handle), directory=lease.directory, ancestor=lease.ancestor)
        self._metadata += 1
        if info.key() != lease.metadata.key() or not lease.ancestor and info.version() != lease.metadata.version():
            raise abi.ReadError('identity_changed')
        self._live()
        return info

    def _body(self, held):
        self._info(held)
        if self._opens >= 512:
            raise abi.ReadError('open_limit')
        lease = abi._Lease()
        self._leases.append(lease)
        self._opens += 1
        try:
            lease.handle = self._native.open(held.name, root=held.parent.handle, body=True)
        except abi.OpenUncertain as error:
            lease.handle = error.handle
            raise abi.ReadError('open_uncertain') from None
        lease.metadata = held.metadata
        self._info(lease)
        self._native.local_ntfs(lease.handle)
        return lease

    def capture(self, grant):
        self._own()
        if self._capture_attempted:
            return {'ok': False, 'code': 'request_replayed', 'files': None}
        self._capture_attempted = True
        result, reason = [], None
        try:
            owner = _GRANTS.get(grant) if type(grant) is _Grant else None
            if owner is None or owner() is not self:
                raise abi.ReadError('approval_invalid')
            del _GRANTS[grant]
            self._live()
            self._revalidate()
            held = [l for l in self._leases if not l.directory]
            if len(held) != len(self._row['files']):
                raise abi.ReadError('source_unavailable')
            bodies = [self._body(lease) for lease in held]  # all body opens before any read
            self._revalidate()
            for name, original, body in zip(self._row['files'], held, bodies):
                wanted, chunks = original.metadata.size, []
                while wanted:
                    self._info(original)
                    self._info(body)
                    count = min(wanted, self._row['limits']['chunkBytes'])
                    if self._upper+count > self._row['limits']['physicalBytes']:
                        raise abi.ReadError('read_limit')
                    self._live()
                    self._upper += count
                    self._reads += 1
                    try:
                        data = self._native.read(body.handle, count)
                    except Exception:
                        self._read_unknown = True
                        raise abi.ReadError('read_count_unknown') from None
                    if type(data) is not bytes or len(data) > count:
                        self._read_unknown = True
                        raise abi.ReadError('read_count_unknown')
                    self._bytes += len(data)
                    self._live()
                    if not data:
                        raise abi.ReadError('short_read')
                    chunks.append(data)
                    wanted -= len(data)
                self._info(original)
                self._info(body)
                data = b''.join(chunks)
                try:
                    text = data.decode('utf-8', errors='strict')
                except UnicodeError:
                    raise abi.ReadError('encoding_denied') from None
                if '\0' in text:
                    raise abi.ReadError('encoding_denied')
                if 'FIXTURE_SECRET:' in text:
                    raise abi.ReadError('content_withheld')  # synthetic negative, not universal secret classification
                result.append({'relative': name, 'bytes': data, 'sha256': hashlib.sha256(data).hexdigest()})
            self._revalidate()
        except Exception as error:
            reason = str(error) if type(error) is abi.ReadError and str(error) in abi._CODES | {'approval_invalid'} else 'source_unavailable'
            self._reason = reason
        finally:
            closed = self.close()
        return {'ok': reason is None and closed, 'code': reason or ('selected_body' if closed else 'close_unknown'),
                'files': result if reason is None and closed else None}

    def status(self):
        value = super().status()
        value.update({'readBytes': self._bytes, 'readCalls': self._reads, 'physicalReadUpperBound': self._row['limits']['physicalBytes'] if self._read_unknown else self._upper,
                      'readBytesUnknown': self._read_unknown, 'metadataOnly': False})
        return value


def create_selected_body_reader(*, enabled=False, source=None, channel=None, source_ref=None):
    if type(enabled) is not bool:
        meta._fail()
    if not enabled:
        return None
    row = meta._SOURCES.get(source) if type(source) is meta.SelectedCopySource else None
    if (row is None or row['channel'] is not channel or row['claimed'] or type(source_ref) is not str
            or not re.fullmatch('[a-f0-9]{48}', source_ref)):
        meta._fail()
    row['claimed'] = True
    reader = _BodyReader(row, source_ref)
    meta._READERS.add(reader)
    return reader
