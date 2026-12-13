"""Reuse owned-data/single-fake-HTTP runner for the R39 receipt extension."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
candidate='candidate-ph1-r38-qq-message-boundaries' if '--baseline' in sys.argv else 'candidate-ph1-r39-inline-receipts'
source=source.replace('r32-chat-repairs-20261112','r39-inline-receipts-20261114').replace('candidate-ph1-r32-chat-repairs',candidate)
source=source.replace('import test_r32_chat_repairs as repairs','import test_r39_inline_receipts as repairs')
source=source.replace('import test_desktop_memory_natural as natural_checks',
    'import test_desktop_memory_natural as natural_checks\n'
    'if "--media-adjacent" in sys.argv:\n'
    '    import test_r38_qq_message_boundaries as media_checks\n'
    '    media_checks.media.CANDIDATE=CANDIDATE\n'
    'if "--host-adjacent" in sys.argv:\n'
    '    import test_r26_capability_host as host_checks\n'
    '    import test_natural_capability_router as router_checks')
source=source.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
    '(repairs.BaselineChecks,) if "--baseline" in sys.argv else (repairs.ActualReceiptChecks,repairs.ReceiptBindingChecks,repairs.ProtocolChecks)')
source=source.replace('repairs.ChatRepairs.app','repairs.ActualReceiptChecks.app')
source=source.replace('handler=repairs.ActualReceiptChecks.app',
    'handler=repairs.BaselineChecks.app if "--baseline" in sys.argv else repairs.ActualReceiptChecks.app')
source=source.replace('classes=(', 'classes=((media_checks.DesktopMediaChecks,media_checks.QQMediaChecks,media_checks.BoundaryChecks) if "--media-adjacent" in sys.argv else (host_checks.HostTests,router_checks.RouterTests) if "--host-adjacent" in sys.argv else ',1)
source=source.replace('handler=repairs.BaselineChecks.app',
    'handler=media_checks.DesktopMediaChecks.app if "--media-adjacent" in sys.argv else None if "--host-adjacent" in sys.argv else repairs.BaselineChecks.app',1)
exec(compile(source,__file__,'exec'),globals())
