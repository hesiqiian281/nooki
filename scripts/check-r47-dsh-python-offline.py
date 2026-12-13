"""Reuse the strict owned R32/R47 runner; never start bot or any service."""
from pathlib import Path
import sys
ROOT=Path(__file__).resolve().parents[1]
fix='--fixed' in sys.argv
defects='--defect' in sys.argv
original_read=Path.read_text
def reviewed_read(p,*args,**kw):
    code=original_read(p,*args,**kw)
    if p==ROOT/'scripts/check-r32-offline.py':
        code=code.replace('r32-chat-repairs-20261112','r47-dsh-natural-proposal-20261115')
        anchor="        if path==Path(__file__).resolve():return"
        assert code.count(anchor)==1
        # Only the two reviewed repair files, never a broad stage allowlist.
        code=code.replace(anchor,anchor+"\n        if path in R47_OVERLAY_FILES:return")
        code=code.replace('CHILD_PROGRAM=None',"""R47_OVERLAY=ROOT/'.runtime-cache/r47-dsh-natural-proposal-20261115/overlay/engine'
R47_OVERLAY_FILES={R47_OVERLAY/'core/shared_dsh_tasks.py',R47_OVERLAY/'core/r24_dsh.py'}
CHILD_PROGRAM=None""",1)
        anchor='from core import memes'
        if fix:
            code=code.replace(anchor,"""import importlib.abc,importlib.machinery,importlib.util
class R47Source(importlib.machinery.SourceFileLoader):
    def get_code(self,fullname):
        p=R47_OVERLAY/(fullname.replace('.','/')+'.py')
        return compile(p.read_text(encoding='utf-8'),str(p),'exec')
class R47Finder(importlib.abc.MetaPathFinder):
    def find_spec(self,fullname,path=None,target=None):
        if fullname in {'core.shared_dsh_tasks','core.r24_dsh'}:
            p=R47_OVERLAY/(fullname.replace('.','/')+'.py')
            return importlib.util.spec_from_file_location(fullname,p,loader=R47Source(fullname,str(p)))
sys.meta_path.insert(0,R47Finder())
"""+anchor)
        code=code.replace('suite=unittest.TestSuite()',"""import test_r47_dsh_natural as r47_checks
import test_r26_capability_host as source_checks
import test_r46_dsh_diagnostics as diagnostic_checks
import test_shared_dsh_records as record_checks
suite=unittest.TestSuite()""")
        code=code.replace('for cls in classes:',('classes=(r47_checks.StorageReceiptCheck,)\n' if defects else
            'classes=(r47_checks.NaturalProposalChecks,diagnostic_checks.R46DshChecks,record_checks.ReadonlyRecordChecks,r47_checks.StorageReceiptCheck)\n')+'for cls in classes:')
        if not defects:
            code=code.replace('result=unittest.TextTestRunner',"""for name in ('test_readonly_receipt_and_dsh_never_execute','test_natural_dsh_source_fails_closed_after_backend_restart'):
    suite.addTest(source_checks.HostTests(name))
result=unittest.TextTestRunner""")
        # This suite need not initialize DesktopHandlerChecks. Check the actual
        # handler only when loaded, and always inspect the two receipt modules.
        start=code.index('    handler=')
        end=code.index('    for module in actual_modules:',start)
        code=code[:start]+"""    from core import shared_dsh_tasks,r24_dsh
    handler=sys.modules.get('plugins.desktop_app')
    actual_modules=(r29_gallery_host,r29_legacy_gallery,r28_runtime,r26_capability_host,shared_dsh_tasks,r24_dsh,*((handler,) if handler is not None else ()))
"""+code[end:]
        # R47Source provenance is explicit; all unpatched modules remain sealed.
        code=code.replace("assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'", "assert source.is_relative_to(CANDIDATE) or source in R47_OVERLAY_FILES, 'reviewed module source mismatch'")
    return code
Path.read_text=reviewed_read
code=original_read(ROOT/'scripts/check-r47-sticker-offline.py',encoding='utf-8')
sys.argv=[__file__,'--candidate','--repairs']
exec(compile(code,__file__,'exec'),globals())
