"""Reuse the R32 owned-data/audit runner; only candidate and test selection change."""
from pathlib import Path
root = Path(__file__).resolve().parents[1]
source = (root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
for before, after in (
    ('r32-chat-repairs-20261112', 'r33-daily-experience-20261112'),
    ('candidate-ph1-r32-chat-repairs', 'candidate-ph1-r33-daily-experience'),
    ('import test_r32_chat_repairs as repairs', 'import test_r33_daily_experience as repairs'),
):
    assert before in source
    source = source.replace(before, after)
marker='for cls in classes:'
assert source.count(marker)==1
source=source.replace(marker,"""if '--management' in sys.argv:
    import test_r27_reminder_overview as overview_checks
    import test_r27_reminder_cancel as cancel_checks
    import test_r26_capability_host as capability_checks
    classes=(overview_checks.OverviewTests,overview_checks.RouteTests,cancel_checks.CancelRouteTests,capability_checks.HostTests)
for cls in classes:""")
source=source.replace("('--service','--runtime','--adjacent','--protocol')","('--service','--runtime','--adjacent','--protocol','--management')")
source=source.replace('    for module in actual_modules:',"""    if '--management' in sys.argv:
        from core import r27_reminder_cancel,r27_reminder_overview
        actual_modules+=(r27_reminder_cancel,r27_reminder_overview)
    for module in actual_modules:""")
exec(compile(source, __file__, 'exec'), globals())
