"""Reuse the original owned runner with exact R46 repair edges; never start bot."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
code=(root/'scripts/check-r32-offline.py').read_text(encoding='utf-8')
code=code.replace('r32-chat-repairs-20261112','r46-sticker-protocol-20261115').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r46-shared-settings-dsh')
hook="""
STAGE=ROOT/'.runtime-cache/r46-sticker-protocol-20261115/stage-source/engine'
EXACT_STAGE={STAGE/rel for rel in ('core/prompt.py','core/reply.py','core/qq_sticker_selection.py','plugins/deepseek_chat.py','plugins/desktop_app.py')}
"""
code=code.replace('CHILD_PROGRAM=None',hook+'\nCHILD_PROGRAM=None',1)
anchor="        if path==Path(__file__).resolve():return"
assert code.count(anchor)==1
code=code.replace(anchor,anchor+'\n        if path in EXACT_STAGE:return',1)
anchor='from core import memes'
assert code.count(anchor)==1
code=code.replace(anchor,"""if '--baseline' not in sys.argv:
    import importlib.abc,importlib.util,importlib.machinery
    modules={'.'.join(p.relative_to(STAGE).with_suffix('').parts):p for p in EXACT_STAGE}
    class ReviewedSource(importlib.machinery.SourceFileLoader):
        def get_code(self,fullname):return compile(modules[fullname].read_text(encoding='utf-8'),str(modules[fullname]),'exec')
    class ExactSourceFinder(importlib.abc.MetaPathFinder):
        def find_spec(self,fullname,path=None,target=None):
            if fullname in modules:
                return importlib.util.spec_from_file_location(fullname,modules[fullname],loader=ReviewedSource(fullname,str(modules[fullname])))
    sys.meta_path.insert(0,ExactSourceFinder())
"""+anchor,1)
code=code.replace('import test_r32_chat_repairs as repairs','import test_r46_sticker_protocol as repairs')
code=code.replace('(repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)',
                  '(repairs.ProtocolChecks,repairs.QQHandlerChecks,repairs.DesktopHandlerChecks)')
code=code.replace('repairs.ChatRepairs.app','repairs.DesktopHandlerChecks.app')
if '--selection-adjacent' in __import__('sys').argv:
    anchor='suite=unittest.TestSuite()'
    assert code.count(anchor)==1
    code=code.replace(anchor,"""from types import ModuleType
selection_fixture=ROOT/'engine/test_shared_sticker_selection.py'
fixture=selection_fixture.read_text(encoding='utf-8')
old="tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.runtime-cache')"
assert fixture.count(old)==1
fixture=fixture.replace(old,'tempfile.TemporaryDirectory(dir=OWN)')
anchor='        self.stack.start();self.addCleanup(self.stack.stop)'
assert fixture.count(anchor)==1
fixture=fixture.replace(anchor,anchor+'''
        # The full handler runner already imported core package attributes.
        # Bind the same original fake modules there as well as in sys.modules.
        import core
        from contextlib import ExitStack
        self.package_stack=ExitStack();self.addCleanup(self.package_stack.close)
        for name,value in {'feature':self.feature,'memes':self.memes,'send':self.fake_sender,
                           'mode_policy':__import__('sys').modules['core.mode_policy']}.items():
            self.package_stack.enter_context(patch.object(core,name,value))
''')
selection_checks=ModuleType('owned_shared_sticker_selection');selection_checks.__file__=str(selection_fixture)
selection_checks.__dict__['OWN']=OWN
exec(compile(fixture,str(selection_fixture),'exec'),selection_checks.__dict__)
"""+anchor)
    code=code.replace('for cls in classes:',"classes=(selection_checks.SharedStickerTests,)\nfor cls in classes:")
code=code.replace("assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'",
                  "assert source.is_relative_to(CANDIDATE) or source in EXACT_STAGE, 'reviewed module source mismatch'")
exec(compile(code,__file__,'exec'),globals())
