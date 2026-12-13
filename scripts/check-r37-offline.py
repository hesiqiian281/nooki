"""Reuse original strict owned-data runner, selecting actual R37 targeted cases."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
source=source.replace('r32-chat-repairs-20261112','r37-natural-background-stickers-20261113').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r37-natural-background')
source=source.replace('import test_r32_chat_repairs as repairs','import test_r37_integration as repairs')
source=source.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','(repairs.NativeChecks,repairs.ReceiptChainChecks,repairs.GalleryServiceChecks,repairs.GallerySeenRouteChecks,repairs.QQWireChecks,repairs.SettingsChecks)')
source=source.replace('repairs.ChatRepairs.app','repairs.ReceiptChainChecks.app')
exec(compile(source,__file__,'exec'),globals())
