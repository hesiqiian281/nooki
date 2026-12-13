"""Reuse original strict owned-data runner; no new execution framework."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
name='candidate-ph1-r40-reminder-voice' if '--gate-audit' in sys.argv else 'candidate-ph1-r41-default-reminder'
code=code.replace('r32-chat-repairs-20261112','r41-default-reminder-20261114').replace('candidate-ph1-r32-chat-repairs',name)
code=code.replace('import test_r32_chat_repairs as repairs','import test_r41_default_reminder as repairs')
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
    '(repairs.GateAudit,) if "--gate-audit" in sys.argv else (repairs.DefaultAdjacentChecks,) if "--reminder-adjacent" in sys.argv else (repairs.DefaultVoiceChecks,repairs.DefaultActualChecks,repairs.DefaultProviderChecks,repairs.DefaultRouteChecks,repairs.DefaultQQMarkerChecks,repairs.DefaultTemplateChecks)')
code=code.replace('repairs.ChatRepairs.app','None if "--gate-audit" in sys.argv else repairs.DefaultAdjacentChecks.app if "--reminder-adjacent" in sys.argv else repairs.DefaultActualChecks.app')
exec(compile(code,__file__,'exec'),globals())
