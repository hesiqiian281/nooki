"""T2-B fixed OWNED-copy issuer only; never accepts a user root or caller body."""
import hashlib
from pathlib import Path
import re
import tempfile
from types import MappingProxyType
import weakref

VERSION = 'cooperative-local-copy-v1'
LIMITS = MappingProxyType({'files': 16, 'depth': 8, 'fileBytes': 65536, 'captureBytes': 262144,
                          'physicalBytes': 524288, 'chunkBytes': 16384, 'metadataCalls': 32})
_SOURCES = weakref.WeakKeyDictionary()
_BASE = Path(__file__).resolve().parents[2] / '.runtime-cache'
_JOINT_BASE = Path(__file__).resolve().parents[2] / 'owned-copy-fixtures'
_DENIED = frozenset(('node_modules', 'data', 'logs', 'profile', 'profiles', 'runtime', 'release', 'dist', 'build', 'vendor', 'cache', 'credentials', 'secrets'))


def limits_for_copy(raw=None):
    if raw is None:
        raw = {}
    if type(raw) is not dict or set(raw) - set(LIMITS):
        raise ValueError('limits_invalid')
    value = {**LIMITS, **raw}
    if any(type(v) is not int or not 1 <= v <= LIMITS[k] for k, v in value.items()):
        raise ValueError('limits_invalid')
    return MappingProxyType(value)


def selected_copy_files(raw, limits=LIMITS):
    if type(raw) not in (list, tuple) or not 1 <= len(raw) <= limits['files']:
        raise ValueError('selection_invalid')
    names, keys = [], set()
    for name in raw:
        if type(name) is not str or not 1 <= len(name) <= 1024 or re.search(r'[^A-Za-z0-9 _./-]', name):
            raise ValueError('selection_invalid')
        parts = name.split('/')
        if (len(parts) > limits['depth'] or any(not p or p.startswith('.') or p[-1] in '. ' or len(p) > 120
                or p.lower() in _DENIED or re.match(r'(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)', p)
                or re.match(r'(?i)^(id_rsa|id_ed25519|private[_-]?key|secrets?)(?:[._-]|$)', p) for p in parts)
                or not re.search(r'(?i)\.(txt|md|py|js|json)$', parts[-1])):
            raise ValueError('selection_invalid')
        key = name.lower()
        if key in keys or any(k.startswith(key+'/') or key.startswith(k+'/') for k in keys):
            raise ValueError('selection_invalid')
        keys.add(key)
        names.append(name)
    return tuple(sorted(names))


class OwnedCopySource:
    __slots__ = ('__weakref__',)

    def __repr__(self):
        return '<private fixed owned-copy source>'


def _seed(variant):
    if variant == 'normal':
        return {'src/a.js': b'\xef\xbb\xbf' + 'alpha\r\n鲸鱼娘🙂\r\n'.encode(), 'docs/info.md': b'# fixed owned copy\n',
                'src/tail.txt': b'x'*16382 + '🙂e\u0301\r\nend\n'.encode()}
    if variant == 'empty':
        return {'src/a.txt': b''}
    if variant == 'file-max':
        return {'src/a.txt': b'x'*65536}
    if variant == 'file-over':
        return {'src/a.txt': b'x'*65537}
    if variant == 'total-max':
        return {f'src/a{i}.txt': bytes([65+i])*65536 for i in range(4)}
    if variant == 'total-over':
        return {**_seed('total-max'), 'src/extra.txt': b'x'}
    if variant == 'files-max':
        return {f'src/a{i}.txt': b'x' for i in range(16)}
    if variant == 'files-over':
        return {f'src/a{i}.txt': b'x' for i in range(17)}
    if variant == 'bad-utf8':
        return {'src/a.txt': b'\xc3('}
    if variant == 'nul':
        return {'src/a.txt': b'A\0B'}
    if variant == 'secret-marker':
        return {'src/a.txt': b'FIXTURE_SECRET:synthetic-only\n'}
    raise ValueError('variant_invalid')


def create_owned_copy_source_for_test(*, enabled=False, variant='normal'):
    if type(enabled) is not bool:
        raise ValueError('enablement_invalid')
    if not enabled:
        return None
    return _create_owned_copy(variant, _BASE)


def create_owned_copy_for_joint_test(*, enabled=False, variant='normal'):
    """Fixed non-dot ancestor for T2 lexical policy. Never a caller-selected base."""
    if type(enabled) is not bool:
        raise ValueError('enablement_invalid')
    if not enabled:
        return None
    return _create_owned_copy(variant, _JOINT_BASE)


def _create_owned_copy(variant, base):
    seed = _seed(variant)
    selected = selected_copy_files(list(seed))  # rejects17 before making a directory
    base.mkdir(exist_ok=True)
    if base.is_symlink() or base.resolve() != base:
        raise ValueError('source_invalid')
    stage = Path(tempfile.mkdtemp(prefix='project-read-t2b-owned-', dir=base))
    root = stage/'project'
    for name, body in {**seed, 'unselected/omitted.txt': b'not selected; never open this file\n'}.items():
        target = root.joinpath(*name.split('/'))
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as file:
            file.write(body)
    source = OwnedCopySource()
    _SOURCES[source] = {'root': root, 'selected': selected, 'claimed': False, 'stage': stage,
                        'seeds': {p: {'bytes': len(b), 'sha256': hashlib.sha256(b).hexdigest()} for p, b in seed.items()}}
    return source


def _claim_owned_copy(source):
    row = _SOURCES.get(source)
    if type(source) is not OwnedCopySource or row is None or row['claimed']:
        raise ValueError('source_invalid')
    row['claimed'] = True
    # Crucially no preknown body bytes, size or seed hash are given to the reader.
    return row['root'], tuple(row['selected'])


def bind_owned_copy_selection(source, selected):
    """Private fixed-source subset, before claim. No caller root or new files."""
    row = _SOURCES.get(source)
    if type(source) is not OwnedCopySource or row is None or row['claimed'] or row.get('selection_bound'):
        raise ValueError('selection_invalid')
    chosen = selected_copy_files(selected)
    if not set(chosen) <= set(row['selected']):
        raise ValueError('selection_invalid')
    row['selected'], row['selection_bound'] = chosen, True
    return tuple(chosen)


def owned_copy_evidence_for_test(source):
    row = _SOURCES.get(source)
    if row is None:
        raise ValueError('source_invalid')
    return {'root': str(row['root']), 'stage': str(row['stage']), 'selected': list(row['selected']),
            'seedFiles': {k: dict(v) for k, v in row['seeds'].items()}}
