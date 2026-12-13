"""Same guarded owned-data runner, narrow reminder-only test selections."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
name='candidate-ph1-r42-reply-diagnostics' if '--baseline' in sys.argv else 'candidate-ph1-r43-reminder-replies'
code=code.replace('r32-chat-repairs-20261112','r43-reminder-replies-20261114').replace('candidate-ph1-r32-chat-repairs',name)
code=code.replace('import test_r32_chat_repairs as repairs','import test_r43_reminder_replies as repairs')
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','(repairs.BaselineShort,repairs.BaselineParts,repairs.BaselinePrompt) if "--baseline" in sys.argv else (repairs.Adjacent,) if "--reminder-adjacent" in sys.argv else (repairs.PromptChecks,) if "--prompt-only" in sys.argv else (repairs.AdditionalActual,repairs.TransportChecks) if "--extra-guards" in sys.argv else (repairs.PartChecks,repairs.RuntimeParts,repairs.PromptChecks,repairs.ActualParts)')
code=code.replace('repairs.ChatRepairs.app','repairs.BaselinePrompt.app if "--baseline" in sys.argv else repairs.Adjacent.app if "--reminder-adjacent" in sys.argv else repairs.PromptChecks.app if "--prompt-only" in sys.argv else repairs.AdditionalActual.app if "--extra-guards" in sys.argv else repairs.ActualParts.app')
exec(compile(code,__file__,'exec'),globals())
