"""R46 original backend with the unchanged empty-owned offline lifecycle guard."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
code=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
code=code.replace('candidate-ph1-r37-natural-background','candidate-ph1-r46-shared-settings-dsh')
code=code.replace('r37-natural-background-stickers-20261113','r46-shared-proactive-dsh-20261114')
exec(compile(code,__file__,'exec'),globals())
