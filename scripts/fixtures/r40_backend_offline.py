"""Original one-cycle bot/uvicorn fixture, strict private/network guards unchanged."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
source=source.replace('candidate-ph1-r37-natural-background','candidate-ph1-r40-reminder-voice').replace('r37-natural-background-stickers-20261113','r40-reminder-voice-20261114')
exec(compile(source,__file__,'exec'),globals())
