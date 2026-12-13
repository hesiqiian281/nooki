"""Same actual mounted routes with owned inputs, pointed at R39."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r36-bundle-composition.py').read_text(encoding='utf-8')
source=source.replace('r36-build-identity-20261113','r39-inline-receipts-20261114').replace('candidate-ph1-r36-build-identity','candidate-ph1-r39-inline-receipts').replace('ph1-r36-build-identity','ph1-r39-inline-receipts').replace('r36-build-capture','r39-build-capture')
exec(compile(source,__file__,'exec'),globals())
