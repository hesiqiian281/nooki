"""Reuse the strict owned runner with exact frozen-R45 source edges."""
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
code=(ROOT/'scripts/check-shared-services-offline.py').read_text(encoding='utf-8')
code=code.replace('cross-channel-unify-20261114','r46-shared-proactive-dsh-20261114')
code=code.replace('candidate-ph1-r43-reminder-replies','candidate-ph1-r45-startup-log')
# Existing review runner overlays only these reviewed files; all remaining imports
# come from frozen R45. This is a source test, never a production boot.
code=code.replace("'core/r28_runtime.py','core/llm.py','core/desktop_proactive_outbox.py','core/shared_proactive.py','plugins/proactive.py',\n    'core/shared_dsh_tasks.py','core/desktop_background_tasks.py','core/dsh.py','plugins/dsh_bridge.py','plugins/desktop_app.py',\n    'core/relation_owner.py','core/relation.py','core/desktop_relation.py','plugins/relation_cmd.py','core/persona_chat_context.py','plugins/console.py','core/r24_dsh.py'",
                  "'core/desktop_proactive_outbox.py','core/shared_proactive.py','plugins/proactive.py','core/dsh.py','core/r24_dsh.py','core/desktop_reply_protocol.py','core/natural_capability_router.py'")
code=code.replace('import test_shared_proactive_runtime as repairs', 'import test_shared_proactive_runtime as repairs\\nimport test_r46_shared_settings as r46\\nimport test_r46_dsh_diagnostics as r46dsh\\nimport test_shared_proactive_delivery as outbox_checks')
code=code.replace('(repairs.SharedRuntimeChecks,)', '(outbox_checks.SharedOutboxChecks,) if "--outbox" in sys.argv else (r46.R46ProactiveChecks,repairs.SharedRuntimeChecks,r46dsh.R46DshChecks)')
exec(compile(code,__file__,'exec'),globals())
