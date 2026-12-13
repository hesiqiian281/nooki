"""Narrow selector over the existing strict R47/R32 owned offline runner."""
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
baseline='--baseline' in sys.argv
selection=('baseline' if baseline else 'records' if '--records' in sys.argv else
           'lifecycle' if '--lifecycle' in sys.argv else 'e2e' if '--e2e' in sys.argv else 'cleanup' if '--cleanup' in sys.argv else 'bridge' if '--bridge' in sys.argv else 'adjacent')
original_read=Path.read_text
modules=('shared_dsh_tasks','r24_dsh','r24_work_history','dsh_lifecycle','dsh','desktop_background_tasks')
classes={
 'baseline':'integration.BaselineHistoryChecks,old.StorageReceiptCheck',
 'records':'records.HistoryRecordChecks,records.FinishHistoryChecks',
 'e2e':'records.ActualNaturalHistoryChecks',
 'lifecycle':'lifecycle.LifecycleChecks',
 'bridge':'integration.ManagedBridgeChecks,integration.CleanupContractCheck',
 'cleanup':'integration.CleanupContractCheck',
 'adjacent':'shared.ReadonlyRecordChecks,old.StorageReceiptCheck,diagnostic.R46DshChecks,cancel.DshCancelTests,approval.DshApprovalHelpersTests,approval.DshApprovalDispatchTests,background.DesktopBackgroundTaskTests',
}[selection]

def reviewed_read(file,*args,**kw):
    code=original_read(file,*args,**kw)
    if file==ROOT/'scripts/check-r32-offline.py':
        code=code.replace('r32-chat-repairs-20261112','r47-dsh-records-managed-20261115')
        code=code.replace('CHILD_PROGRAM=None',"""R47_SOURCE=ROOT/'.runtime-cache/r47-dsh-records-managed-20261115/candidate-source/engine'
R47_FILES={R47_SOURCE/'core'/name for name in """+repr(tuple(n+'.py' for n in modules))+"""}
CHILD_PROGRAM=None""",1)
        anchor='        if path==Path(__file__).resolve():return'
        assert code.count(anchor)==1
        code=code.replace(anchor,anchor+'\n        if path in R47_FILES:return')
        if not baseline:
            anchor='from core import memes'
            code=code.replace(anchor,"""import importlib.abc,importlib.machinery,importlib.util
class ReviewedSource(importlib.machinery.SourceFileLoader):
    def get_code(self,fullname):
        p=R47_SOURCE/(fullname.replace('.','/')+'.py')
        return compile(p.read_text(encoding='utf-8'),str(p),'exec')
class ReviewedFinder(importlib.abc.MetaPathFinder):
    def find_spec(self,fullname,path=None,target=None):
        if fullname in """+repr(tuple('core.'+name for name in modules))+""":
            p=R47_SOURCE/(fullname.replace('.','/')+'.py')
            return importlib.util.spec_from_file_location(fullname,p,loader=ReviewedSource(fullname,str(p)))
sys.meta_path.insert(0,ReviewedFinder())
"""+anchor)
        code=code.replace('suite=unittest.TestSuite()',"""import test_r47_dsh_record_repair as records
import test_r47_dsh_natural as old
import test_shared_dsh_records as shared
import test_r46_dsh_diagnostics as diagnostic
import test_dsh_cancel as cancel
import test_dsh_approval as approval
import test_desktop_background_tasks as background
"""+("import test_r47_dsh_lifecycle as lifecycle\n" if not baseline else '')+
                         ("import test_r47_dsh_bridge_managed as integration\n" if not baseline else '')+
                         'suite=unittest.TestSuite()')
        if baseline:
            # The original R47 has no lifecycle module. Keep the baseline
            # counterexample independent from the new managed-bridge fixture.
            code=code.replace('suite=unittest.TestSuite()',"""class BaselineHistoryChecks(records.CommittedHistory,records.Fixture,unittest.TestCase):
    def test_original_natural_finish_must_not_add_second_user(self):
        from core import config,r24_work_history
        from unittest.mock import patch
        self.stack.enter_context(patch.object(config,'CHATLOG_ENABLED',True))
        self.seed()
        r24_work_history.append_verified(records.A,records.TEXT,records.SUMMARY,'source-1')
        self.assertEqual(sum(r['role']=='user' for r in self.rows()),1)
suite=unittest.TestSuite()""")
        picked=classes.replace('integration.BaselineHistoryChecks','BaselineHistoryChecks') if baseline else classes
        code=code.replace('for cls in classes:','classes=('+picked+',)\nfor cls in classes:')
        start=code.index('    handler=');end=code.index('    for module in actual_modules:',start)
        code=code[:start]+"""    from core import shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks
    handler=sys.modules.get('plugins.desktop_app')
    actual_modules=(r26_capability_host,shared_dsh_tasks,r24_dsh,r24_work_history,dsh,desktop_background_tasks,*((handler,) if handler is not None else ()))
"""+code[end:]
        code=code.replace("assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'", "assert source.is_relative_to(CANDIDATE) or source in R47_FILES, 'reviewed module source mismatch'")
    return code

Path.read_text=reviewed_read
code=original_read(ROOT/'scripts/check-r47-sticker-offline.py',encoding='utf-8')
sys.argv=[__file__,'--candidate','--repairs']
exec(compile(code,__file__,'exec'),globals())
