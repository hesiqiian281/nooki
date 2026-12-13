"""R34 selection on the existing owned-data/audit runner; no new send harness."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
for a,b in (('r32-chat-repairs-20261112','r34-reply-protocol-20261113'),
            ('candidate-ph1-r32-chat-repairs','candidate-ph1-r34-reply-protocol'),
            ('import test_r32_chat_repairs as repairs','import test_r34_reply_protocol as repairs'),
            ('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
             '(repairs.ProtocolChecks,repairs.ActualChainChecks,repairs.DiagnosticChecks)')):
    assert a in source;source=source.replace(a,b)
marker='for cls in classes:';assert source.count(marker)==1
source=source.replace(marker,"""if '--management' in sys.argv:
    import test_r27_reminder_overview as overview_checks
    import test_r27_reminder_cancel as cancel_checks
    import test_r26_capability_host as capability_checks
    classes=(overview_checks.OverviewTests,overview_checks.RouteTests,cancel_checks.CancelRouteTests,capability_checks.HostTests)
if '--runtime-keep' in sys.argv:
    import test_r33_daily_experience as previous_repairs
    classes=(previous_repairs.ChatRepairs,)
    keep_names={'test_due_reminder_is_durable_before_ack_and_survives_reload_without_duplicates',
        'test_restart_between_history_and_ack_recovers_same_local_event_without_resending',
        'test_history_write_failure_never_claims_or_marks_presented',
        'test_edit_same_task_is_atomic_revision_bound_and_cancel_does_not_touch_qq',
        'test_history_disk_failure_rolls_back_cached_reminder_and_preserves_queued_state',
        'test_overview_combines_only_current_desktop_and_verified_bound_qq_without_writes'}
for cls in classes:""")
condition="and callable(cls.__dict__[name]))"
assert source.count(condition)==1
source=source.replace(condition,"and callable(cls.__dict__[name]) and ('--runtime-keep' not in sys.argv or name in keep_names))")
source=source.replace("('--service','--runtime','--adjacent','--protocol')","('--service','--runtime','--adjacent','--protocol','--management','--runtime-keep')")
source=source.replace('    for module in actual_modules:',"""    from core import desktop_reply_protocol,natural_capability_router,r28_sticker_protocol
    actual_modules+=(desktop_reply_protocol,natural_capability_router,r28_sticker_protocol)
    if '--management' in sys.argv:
        from core import r27_reminder_cancel,r27_reminder_overview
        actual_modules+=(r27_reminder_cancel,r27_reminder_overview)
    if '--runtime-keep' in sys.argv:actual_modules+=(previous_repairs.ChatRepairs.app,)
    for module in actual_modules:""")
exec(compile(source,__file__,'exec'),globals())
