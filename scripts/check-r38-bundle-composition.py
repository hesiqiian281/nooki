"""Reuse actual mounted ASGI routes on R38 with owned data and no external I/O."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r36-bundle-composition.py').read_text(encoding='utf-8')
source=source.replace('r36-build-identity-20261113','r38-message-boundaries-20261114').replace('candidate-ph1-r36-build-identity','candidate-ph1-r38-qq-message-boundaries').replace('ph1-r36-build-identity','ph1-r38-qq-message-boundaries').replace('r36-build-capture','r38-build-capture')
exec(compile(source,__file__,'exec'),globals())
