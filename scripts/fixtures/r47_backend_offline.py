"""Original bot lifecycle with the previously reviewed empty-owned I/O guard."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
code=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
code=code.replace('candidate-ph1-r37-natural-background','candidate-ph1-r47-sticker-protocol').replace('r37-natural-background-stickers-20261113','r47-sticker-trial-20261115')
exec(compile(code,__file__,'exec'),globals())
