"""Reuse the sealed protocol suite against an identical isolated snapshot."""
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
source=(ROOT/'scripts/check-r47-dsh-http-protocol.py').read_text(encoding='utf-8')
assert 'r47-dsh-http-protocol-20261116' in source
source=source.replace('r47-dsh-http-protocol-20261116','r47-dsh-http-boundary-20261116')
source=source.replace('r47-dsh-http-lease-child.py','r47-dsh-boundary-lease-child.py')
exec(compile(source,__file__,'exec'),globals())
