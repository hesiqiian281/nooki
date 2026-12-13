"""Narrow reuse of the owned-data runner for R38 message-boundary checks."""
from pathlib import Path
import sys
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
candidate='candidate-ph1-r37-natural-background' if any(a in sys.argv for a in ('--baseline','--rollback-compat')) else 'candidate-ph1-r38-qq-message-boundaries'
source=source.replace('r32-chat-repairs-20261112','r38-message-boundaries-20261114').replace('candidate-ph1-r32-chat-repairs',candidate)
if '--rollback-compat' in sys.argv:
    anchor='for name in list(os.environ):'
    seed='''
log=(EVIDENCE/'target-final.log').read_text(encoding='utf-8-sig')
captured=Path(re.search(r'owned fixtures: ([^\\r\\n]+)',log).group(1)).resolve()
assert captured.is_relative_to(EVIDENCE.resolve())
seed=captured/'media-results/test_legacy_merged_rows_are_loaded_without_invented_ids_or_splits-history.json'
(OWN/'rollback-seed.json').write_bytes(seed.read_bytes())
'''
    assert source.count(anchor)==1
    source=source.replace(anchor,seed+'\n'+anchor)
source=source.replace('import test_r32_chat_repairs as repairs','import test_r38_qq_message_boundaries as repairs')
source=source.replace('import test_desktop_memory_natural as natural_checks',
    'import test_desktop_memory_natural as natural_checks\n'
    'if "--history-adjacent" in sys.argv:\n'
    '    import test_chat_session_guard as guard_checks\n'
    '    import test_chat_context_recovery as recovery_checks\n'
    '    import test_persona_first_batch as first_checks\n'
    '    import test_persona_chat_context as cross_checks\n'
    '    import test_audit_report_fixes as audit_checks')
source=source.replace('classes=((natural_checks.',
    'classes=((guard_checks.ChatSessionGuardTests,guard_checks.MessageDeduplicatorTests,guard_checks.ChatSessionGateTests,'
    'recovery_checks.RecoveryTests,first_checks.StickerShortLineTests,first_checks.CompanionFileTests,'
    'cross_checks.PersonaChatContextTests,audit_checks.UnansweredChatHistoryTests) if "--history-adjacent" in sys.argv else (natural_checks.')
source=source.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
    '(repairs.DesktopMediaChecks,repairs.QQMediaChecks) if "--baseline" in sys.argv else (repairs.DesktopMediaChecks,repairs.QQMediaChecks,repairs.BoundaryChecks)')
source=source.replace('repairs.ChatRepairs.app','repairs.DesktopMediaChecks.app')
source=source.replace('handler=repairs.DesktopMediaChecks.app',
    'handler=sys.modules["plugins.deepseek_chat"] if "--history-adjacent" in sys.argv else repairs.DesktopMediaChecks.app')
source=source.replace('classes=(', 'classes=((repairs.RollbackChecks,) if "--rollback-compat" in sys.argv else ',1)
source=source.replace('handler=sys.modules[', 'handler=None if "--rollback-compat" in sys.argv else sys.modules[',1)
exec(compile(source,__file__,'exec'),globals())
