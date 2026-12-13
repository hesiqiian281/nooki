"""Reuse one original lifecycle with all private/network/process guards intact."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
source=source.replace('candidate-ph1-r37-natural-background','candidate-ph1-r41-default-reminder').replace('r37-natural-background-stickers-20261113','r41-default-reminder-20261114')
exec(compile(source,__file__,'exec'),globals())
