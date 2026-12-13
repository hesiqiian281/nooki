"""Select R35 scenarios on R34's strict owned-data audit runner."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r34-offline.py').read_text(encoding='utf-8')
source=source.replace('r34-reply-protocol-20261113','r35-shared-settings-20261113').replace('candidate-ph1-r34-reply-protocol','candidate-ph1-r35-shared-settings')
source=source.replace('import test_r34_reply_protocol as repairs','import test_r35_shared_settings as repairs')
source=source.replace('(repairs.ProtocolChecks,repairs.ActualChainChecks,repairs.DiagnosticChecks)','(repairs.SettingsChecks,)')
anchor='    actual_modules+=(desktop_reply_protocol,natural_capability_router,r28_sticker_protocol)'
assert source.count(anchor)==1
source=source.replace(anchor,anchor+'''
    from core import reminders,relation,desktop_relation,desktop_daily_delivery,r28_delivery_contract
    actual_modules+=(reminders,relation,desktop_relation,desktop_daily_delivery,r28_delivery_contract)
    if '--repairs' in sys.argv:
        from plugins import reminder_cmd,console
        actual_modules+=(reminder_cmd,console)
''')
exec(compile(source,__file__,'exec'),globals())
