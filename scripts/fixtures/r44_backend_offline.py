"""R44 original bot, empty owned data, unchanged private/network/process guard."""
from pathlib import Path
root = Path(__file__).resolve().parents[2]
code = (root / 'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
code = code.replace('candidate-ph1-r37-natural-background', 'candidate-ph1-r44-shared-services')
code = code.replace('r37-natural-background-stickers-20261113', 'r44-shared-services-20261114')
exec(compile(code, __file__, 'exec'), globals())
