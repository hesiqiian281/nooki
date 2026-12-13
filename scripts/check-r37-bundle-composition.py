"""Original actual mount/shutdown/ASGI fixture pointed at R37; no socket HTTP."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r36-bundle-composition.py').read_text(encoding='utf-8')
source=source.replace('r36-build-identity-20261113','r37-natural-background-stickers-20261113').replace('candidate-ph1-r36-build-identity','candidate-ph1-r37-natural-background').replace('ph1-r36-build-identity','ph1-r37-natural-background').replace('r36-build-capture','r37-build-capture')
exec(compile(source,__file__,'exec'),globals())
