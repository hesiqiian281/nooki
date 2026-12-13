"""Original strict owned runner, exact source overlay, no real application data."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
code=code.replace('r32-chat-repairs-20261112','cross-channel-unify-20261114').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r43-reminder-replies')
# Rebind the same reviewed original class before test imports; no live app import.
at='import test_r32_chat_repairs as repairs'
replacement="""from core import desktop_proactive_outbox as shared_outbox
exec(compile((ROOT/'engine/core/desktop_proactive_outbox.py').read_text(encoding='utf-8'),str(ROOT/'engine/core/desktop_proactive_outbox.py'),'exec'),shared_outbox.__dict__)
import test_shared_proactive_delivery as repairs"""
assert code.count(at)==1;code=code.replace(at,replacement)
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','(repairs.SharedOutboxChecks,)')
code=code.replace('repairs.ChatRepairs.app','None')
exec(compile(code,__file__,'exec'),globals())
