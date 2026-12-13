"""Reuse strict owned-data runner; actual sealed R37 engine, no real send."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
source=source.replace('r32-chat-repairs-20261112','r37-incoming-media-20261114').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r37-natural-background')
source=source.replace('import test_r32_chat_repairs as repairs','import test_r37_incoming_media as repairs')
source=source.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','(repairs.DesktopMediaChecks,repairs.QQMediaChecks)')
source=source.replace('repairs.ChatRepairs.app','repairs.DesktopMediaChecks.app')
exec(compile(source,__file__,'exec'),globals())
