"""Use existing strict owned runner with an exact R43 source-only overlay."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
code=code.replace('r32-chat-repairs-20261112','cross-channel-unify-20261114').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r43-reminder-replies')
hook="""
STAGE=ROOT/'.runtime-cache/cross-channel-unify-20261114/stage-source/engine'
EXACT_STAGE={STAGE/rel for rel in ('core/r28_runtime.py','core/llm.py','core/desktop_proactive_outbox.py','core/shared_proactive.py','plugins/proactive.py',
    'core/shared_dsh_tasks.py','core/desktop_background_tasks.py','core/dsh.py','plugins/dsh_bridge.py','plugins/desktop_app.py',
    'core/relation_owner.py','core/relation.py','core/desktop_relation.py','plugins/relation_cmd.py','core/persona_chat_context.py','plugins/console.py','core/r24_dsh.py')}
"""
code=code.replace('CHILD_PROGRAM=None',hook+'\nCHILD_PROGRAM=None',1)
anchor="        if path==Path(__file__).resolve():return"
assert code.count(anchor)==1
code=code.replace(anchor,anchor+"\n        if path in EXACT_STAGE:return",1)
anchor='from core import memes'
assert code.count(anchor)==1
code=code.replace(anchor,"""import core,plugins
core.__path__.append(str(ROOT/'engine/core'))  # Only new module absent from frozen R43.
if '--baseline' not in sys.argv and '--retained' not in sys.argv:
    import importlib.abc,importlib.util,importlib.machinery
    modules={'.'.join(p.relative_to(STAGE).with_suffix('').parts):p for p in EXACT_STAGE}
    class OwnedSource(importlib.machinery.SourceFileLoader):
        def get_code(self,fullname):
            path=modules[fullname]
            return compile(path.read_text(encoding='utf-8'),str(path),'exec')
    class ExactSourceFinder(importlib.abc.MetaPathFinder):
        def find_spec(self,fullname,path=None,target=None):
            if fullname in modules:
                source=modules[fullname]
                return importlib.util.spec_from_file_location(fullname,source,loader=OwnedSource(fullname,str(source)))
    sys.meta_path.insert(0,ExactSourceFinder())
"""+anchor,1)
code=code.replace('import test_r32_chat_repairs as repairs','import test_shared_proactive_runtime as repairs\nimport test_shared_dsh_records as dsh_checks\nimport test_relation_owner as owner_checks\nimport test_desktop_relation as original_relation_checks\nimport test_persona_chat_context as original_context_checks\nimport test_desktop_background_tasks as original_dsh_checks\nimport test_r43_reminder_replies as current_reminder_checks')
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)','((current_reminder_checks.Adjacent,current_reminder_checks.AdditionalActual,current_reminder_checks.TransportChecks,current_reminder_checks.PromptChecks) if "--reminder-current" in sys.argv else (original_relation_checks.DesktopIdentityTests,original_relation_checks.DesktopGrowthTests,original_relation_checks.DesktopRelationApiTests,original_context_checks.PersonaChatContextTests,original_dsh_checks.DesktopBackgroundTaskTests) if "--identity-adjacent" in sys.argv else (dsh_checks.ReadonlyRecordChecks,) if "--readonly" in sys.argv else (owner_checks.OwnerManagementChecks,) if "--manage" in sys.argv else (owner_checks.OwnerRelationChecks,) if "--owner" in sys.argv else (dsh_checks.SharedDshChecks,) if "--dsh" in sys.argv else (repairs.SharedRuntimeChecks,))')
code=code.replace('repairs.ChatRepairs.app','None')
anchor="    suite.addTests(cls(name) for name in sorted(cls.__dict__) if name.startswith('test_') and callable(cls.__dict__[name]))"
assert code.count(anchor)==1
code=code.replace(anchor,"""    suite.addTests(cls(name) for name in sorted(cls.__dict__)
        if name.startswith('test_') and callable(cls.__dict__[name])
        and ('--baseline' not in sys.argv or name=='test_bound_status_uses_original_shared_policy_not_narration_permit'))""")
code=code.replace("        assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'",
    "        assert source.is_relative_to(CANDIDATE) or source in EXACT_STAGE, 'reviewed module source mismatch'")
exec(compile(code,__file__,'exec'),globals())
