"""Existing strict owned runner; sealed R47 imports, finite recovery suite only."""
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
code=(ROOT/'scripts/check-r47-sticker-offline.py').read_text(encoding='utf-8')
# Existing adapters are nested. Intercept only their exact source read, rather
# than broadening their I/O guard or copying a test framework.
original_read=Path.read_text
def reviewed_read(p,*args,**kw):
    value=original_read(p,*args,**kw)
    if p==ROOT/'scripts/check-r32-offline.py':
        value=value.replace('r32-chat-repairs-20261112','r47-joint-recovery-20261115')
        anchor='suite=unittest.TestSuite()'
        assert value.count(anchor)==1
        value=value.replace(anchor,"""import test_chat_context_recovery as recovery_checks
import test_desktop_relation as relation_checks
"""+anchor)
        anchor='for cls in classes:'
        assert value.count(anchor)==1
        value=value.replace(anchor,"""classes=(recovery_checks.RecoveryTests,)
for cls in classes:""")
        anchor='result=unittest.TextTestRunner(verbosity=2).run(suite)'
        assert value.count(anchor)==1
        value=value.replace(anchor,"""for name in ('test_concurrent_retry_restart_and_conflict','test_status_query_repairs_history_without_new_growth',
             'test_history_failure_has_recoverable_outbox_without_second_growth','test_failure_between_history_write_and_ack_repairs_without_duplicate'):
    suite.addTest(relation_checks.DesktopRelationApiTests(name))
for name in ('test_only_legacy_marker_is_reported_and_next_message_still_works',
             'test_image_send_unknown_does_not_retry_or_poison_the_following_turn',
             'test_bad_envelope_reports_failure_once_and_does_not_retry'):
    suite.addTest(repairs.QQHandlerChecks(name))
suite.addTest(repairs.DesktopHandlerChecks('test_desktop_literal_marker_in_code_preserves_body_history_and_followup'))
"""+anchor)
    return value
Path.read_text=reviewed_read
sys.argv=[__file__,'--candidate','--repairs']
exec(compile(code,__file__,'exec'),globals())
