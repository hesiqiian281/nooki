"""Reuse the exact owned-data, no-network runner; select only this batch's tests."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
candidate='candidate-ph1-r39-inline-receipts' if '--baseline' in sys.argv else 'candidate-ph1-r40-reminder-voice'
source=source.replace('r32-chat-repairs-20261112','r40-reminder-voice-20261114').replace('candidate-ph1-r32-chat-repairs',candidate)
source=source.replace('import test_r32_chat_repairs as repairs','import test_r40_reminder_voice as repairs')
source=source.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
    '(repairs.BaselineChecks,repairs.ActualBaseline) if "--baseline" in sys.argv else (repairs.VoiceChecks,repairs.ActualVoiceChecks,repairs.ProviderChecks,repairs.RouteChecks,repairs.QQMarkerChecks)')
source=source.replace('repairs.ChatRepairs.app','None if "--baseline" in sys.argv else repairs.ActualVoiceChecks.app')
source=source.replace('for cls in classes:',
    'if "--adjacent-small" in sys.argv:classes=(repairs.AdjacentChecks,)\nfor cls in classes:')
source=source.replace("if name.startswith('test_') and callable(cls.__dict__[name])",
    "if name.startswith('test_') and callable(cls.__dict__[name]) and ('--manual-only' not in sys.argv or name.startswith('test_manual_confirm'))")
source=source.replace('handler=None if "--baseline" in sys.argv',
    'handler=repairs.AdjacentChecks.app if "--adjacent-small" in sys.argv else None if "--baseline" in sys.argv')
exec(compile(source,__file__,'exec'),globals())
