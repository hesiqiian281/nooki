"""PR2 fixed, cooperating fixture issuer. Never accepts a caller directory.

Creation writes only a fresh private stage under this checkout's .runtime-cache.
No fixture file is executable or imported. Stages remain as diagnostic artifacts.
"""
import hashlib
from pathlib import Path
import tempfile
import weakref

_FIXTURES = weakref.WeakKeyDictionary()
_BASE = Path(__file__).resolve().parents[2] / '.runtime-cache'


class OwnedFixture:
    __slots__ = ('__weakref__',)

    def __repr__(self):
        return '<private PR2 owned fixture>'


def _catalog(variant):
    if variant == 'small':
        return {'src/a.txt': b'\xef\xbb\xbf' + 'alpha\r\n鲸鱼娘🙂\r\n'.encode(),
                'docs/info.md': b'# fixed owned fixture\n',
                'src/b.txt': b'x' * 16382 + '🙂e\u0301\r\nend\n'.encode()}
    if variant == 'empty':
        return {'src/empty.txt': b''}
    if variant == 'file-max':
        return {'src/a.txt': b'x' * 65536}
    if variant == 'file-over':
        return {'src/a.txt': b'x' * 65537}
    if variant == 'total-max':
        return {f'src/a{i}.txt': bytes([65 + i]) * 65536 for i in range(4)}
    if variant == 'total-over':
        return {**_catalog('total-max'), 'src/extra.txt': b'x'}
    if variant == 'files-max':
        return {f'src/a{i}.txt': b'x' for i in range(128)}
    if variant == 'files-over':
        return {f'src/a{i}.txt': b'x' for i in range(129)}
    if variant == 'bad-utf8':
        return {'src/a.txt': b'\xc3('}
    if variant == 'nul':
        return {'src/a.txt': b'A\0B'}
    if variant == 'secret-marker':
        return {'src/a.txt': b'FIXTURE_SECRET:synthetic-not-a-credential\n'}
    if variant == 'denied-path':
        return {'.env.local': b'not a real credential\n'}
    if variant == 'depth-max':
        return {'a/b/c/d/e/f/g/a.txt': b'depth\n'}
    if variant == 'depth-over':
        return {'a/b/c/d/e/f/g/h/a.txt': b'depth\n'}
    raise ValueError('fixture_variant_invalid')


def create_owned_fixture_for_test(*, enabled=False, variant='small'):
    if type(enabled) is not bool:
        raise ValueError('enablement_invalid')
    if not enabled:
        return None
    catalog = _catalog(variant)  # validate before creating any stage
    _BASE.mkdir(exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='project-read-pr2-owned-', dir=_BASE))
    root = stage / 'project'
    root.mkdir()
    for relative, body in catalog.items():
        target = root.joinpath(*relative.split('/'))
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open('xb') as file:
            file.write(body)
    fixture = OwnedFixture()
    _FIXTURES[fixture] = {'stage': stage, 'root': root, 'catalog': catalog, 'claimed': False}
    return fixture


def _claim(fixture):
    row = _FIXTURES.get(fixture)
    if row is None or row['claimed']:
        raise ValueError('fixture_invalid')
    row['claimed'] = True
    return row['root'], {p: (len(b), hashlib.sha256(b).hexdigest()) for p, b in row['catalog'].items()}


def fixture_evidence_for_test(fixture):
    """Own stage only, for explicit probes/fault setup; not an application API."""
    row = _FIXTURES.get(fixture)
    if row is None:
        raise ValueError('fixture_invalid')
    return {'stage': str(row['stage']), 'root': str(row['root']),
            'files': {p: {'bytes': len(b), 'sha256': hashlib.sha256(b).hexdigest()} for p, b in row['catalog'].items()}}
