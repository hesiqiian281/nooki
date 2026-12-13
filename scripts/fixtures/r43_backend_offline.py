"""One original full lifecycle; the same owned/private/network guards."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
code=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
code=code.replace('candidate-ph1-r37-natural-background','candidate-ph1-r43-reminder-replies').replace('r37-natural-background-stickers-20261113','r43-reminder-replies-20261114')
exec(compile(code,__file__,'exec'),globals())
