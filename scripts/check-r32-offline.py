"""Offline gallery-host tests with owned roots and ordinary networking denied."""
import faulthandler
import ast
import os
import platform
import socket
import subprocess
import sys
import re
import tempfile
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

ROOT=Path(__file__).resolve().parents[1]
EVIDENCE=ROOT/'.runtime-cache/r32-chat-repairs-20261112'
EVIDENCE.mkdir(parents=True,exist_ok=True)
OWN=Path(tempfile.mkdtemp(prefix='host-owned-',dir=EVIDENCE))
for name in list(os.environ):
    if any(word in name.upper() for word in ('KEY','TOKEN','PROXY')):os.environ.pop(name,None)
envfile=OWN/'empty.env';envfile.write_text('',encoding='utf-8')
os.environ.update(BOT_DATA_DIR=str(OWN/'data'),BOT_ENV_FILE=str(envfile),BOT_STICKER_DIR=str(OWN/'gallery'),
                  WHALE_R29_EXISTING_GALLERY='0',WHALE_R28_UNIFIED='0',DESKTOP_QQ_ENABLED='0',USERPROFILE=str(OWN),HOME=str(OWN))
tempfile.tempdir=str(OWN)
sys.dont_write_bytecode=True
CANDIDATE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r32-chat-repairs/bundle/win-unpacked/resources/engine'
sys.path.insert(0,str(ROOT/'engine'))
if '--candidate' in sys.argv:sys.path.insert(0,str(CANDIDATE))
CHILD_PROGRAM=None
CHILD_ADMISSIONS=0
CHILD_CALLER_CODE=None
def audit(event,args):
    global CHILD_ADMISSIONS
    if event=='subprocess.Popen':
        executable,argv,cwd,environment=args
        frame=sys._getframe(1)
        while frame and frame.f_code is not CHILD_CALLER_CODE:frame=frame.f_back
        fixture=frame.f_locals.get('self') if frame is not None else None
        expected=([sys.executable,'-I','-B','-c',CHILD_PROGRAM,str(CANDIDATE),str(fixture.path),
                   frame.f_locals.get('event'),str(fixture.now+61)] if fixture is not None else None)
        # Windows emits its canonical command line at the audit event, not the
        # original list. Compare serialization of the exact reviewed argv;
        # never parse/execute arbitrary shell text.
        same_argv=expected is not None and (argv==expected or type(argv)is str and argv==subprocess.list2cmdline(expected))
        # Exactly two existing SQLite claim fixtures; no general -c/process gate.
        if (CHILD_PROGRAM is not None and CHILD_ADMISSIONS<2 and same_argv
                and (executable is None and os.name=='nt' or isinstance(executable,(str,os.PathLike))
                     and Path(executable).resolve()==Path(sys.executable).resolve())
                and Path(expected[6]).resolve().is_relative_to(OWN) and Path(expected[6]).name=='new-r28.sqlite3'
                and re.fullmatch(r'[a-f0-9]{64}',expected[7])
                and Path(cwd).resolve().is_relative_to(OWN) and type(environment)is dict
                and set(environment)<={'SystemRoot','WINDIR','PATH','HOME','USERPROFILE','TEMP','TMP','PYTHONDONTWRITEBYTECODE'}
                and all(Path(environment[name]).resolve()==Path(cwd).resolve() for name in ('HOME','USERPROFILE','TEMP','TMP'))
                and environment.get('PYTHONDONTWRITEBYTECODE')=='1'):
            CHILD_ADMISSIONS+=1;return
        raise RuntimeError('offline child not in exact fixture allowlist')
    if event in {'socket.getaddrinfo','os.system','os.startfile'}:raise RuntimeError('offline external denied')
    if event=='socket.connect':
        frame=sys._getframe(1)
        while frame:
            if frame.f_code is getattr(socket.socketpair,'__code__',None):
                listener=frame.f_locals.get('lsock')
                if listener is not None and listener.getsockname()[:2]==args[1][:2]:return
            frame=frame.f_back
        raise RuntimeError('offline network denied')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        path=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        if path.is_relative_to(OWN):return
        if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):raise RuntimeError('offline write denied')
        if path==Path(__file__).resolve():return
        if path==ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/bundle/win-unpacked/resources/engine/core/memes.py':return
        engine=ROOT/'engine'
        if path.is_relative_to(engine) and not any(p.lower() in {'data','logs','.env'} for p in path.relative_to(engine).parts):return
        for packaged in (CANDIDATE,ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/bundle/win-unpacked/resources/engine'):
            if path.is_relative_to(packaged) and not any(p.lower() in {'data','logs','.env'} for p in path.relative_to(packaged).parts):return
        if any(path.is_relative_to(Path(base).resolve()) for base in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('private read denied')
sys.addaudithook(audit)
platform.uname=lambda:platform.uname_result('Windows','synthetic-host','10','synthetic','AMD64')
faulthandler.dump_traceback_later(35,exit=True)
from core import memes
original_gallery_roots = memes._roots
def owned_bounded_roots(*, bounded=False):
    if not bounded:
        return []  # Original no-discovery fixture behavior.
    if bounded is not True or not Path.home().resolve().is_relative_to(OWN):
        raise AssertionError('private gallery scan forbidden')
    return original_gallery_roots(bounded=True)
memes._roots=owned_bounded_roots
import unittest
import test_r29_gallery_host as checks
import test_r29_legacy_gallery as gallery_checks
import test_r30_daily_integration as daily_checks
import test_r32_chat_repairs as repairs
import test_desktop_memory_natural as natural_checks
import test_desktop_memory_intent as intent_checks
import test_chat_presentation as presentation_checks
if '--adjacent' in sys.argv:
    from types import ModuleType
    source=ROOT/'engine/test_r28_delivery_contract.py'
    code=source.read_text(encoding='utf-8')
    # Reuse all original assertions; only the fixture output root and child
    # import root change. Never permit writes to a previous batch's evidence.
    assert code.count("Path(__file__).resolve().parents[1] / '.runtime-cache/r27-continuation-20261112'")==1
    code=code.replace("Path(__file__).resolve().parents[1] / '.runtime-cache/r27-continuation-20261112'",'Path('+repr(str(OWN))+')')
    assert code.count('engine=str(Path(__file__).resolve().parent)')==1
    code=code.replace('engine=str(Path(__file__).resolve().parent)','engine='+repr(str(CANDIDATE)))
    tree=ast.parse(code)
    programs=[node.value.value for node in ast.walk(tree) if isinstance(node,ast.Assign)
              and any(isinstance(target,ast.Name) and target.id=='program' for target in node.targets)
              and isinstance(node.value,ast.Constant) and isinstance(node.value.value,str)]
    assert len(programs)==1;CHILD_PROGRAM=programs[0]
    delivery_checks=ModuleType('test_r30_owned_delivery_contract');delivery_checks.__file__=str(source)
    exec(compile(code,str(source),'exec'),delivery_checks.__dict__)
    CHILD_CALLER_CODE=delivery_checks.DeliveryTests.test_independent_process_claims_do_not_double_dispatch.__code__
    import test_r28_proactive_generation as proactive_checks
    import test_r28_sticker_protocol as sticker_checks
    import test_natural_capability_router as router_checks
suite=unittest.TestSuite()
classes=((natural_checks.NaturalMemoryTransportTests,natural_checks.M7CompletionBindingTests,
          intent_checks.MemoryIntentContextTests,intent_checks.MemoryIntentResponseTests,
          intent_checks.NoneReplyProjectionTests,intent_checks.M6CompatibleResponseTests,
          presentation_checks.ParagraphTests,presentation_checks.DesktopPresentationTests)
         if '--protocol' in sys.argv else (repairs.GalleryRepairs,repairs.ChatRepairs,repairs.PartsWireChecks)
         if '--repairs' in sys.argv else (gallery_checks.GalleryChecks,) if '--service' in sys.argv else
         (daily_checks.ActualDailyChecks,) if '--daily' in sys.argv else
         (daily_checks.RuntimeChecks,daily_checks.PresentedRuntimeChecks) if '--runtime' in sys.argv else
         (delivery_checks.DeliveryTests,proactive_checks.R28ProactiveTests,sticker_checks.ProtocolTests,sticker_checks.HostResolutionTests,router_checks.RouterTests) if '--adjacent' in sys.argv else
         (checks.GalleryHostTests,checks.GalleryRouteTests,checks.GalleryActualHandlerTests))
for cls in classes:
    suite.addTests(cls(name) for name in sorted(cls.__dict__) if name.startswith('test_') and callable(cls.__dict__[name]))
result=unittest.TextTestRunner(verbosity=2).run(suite)
if '--candidate' in sys.argv:
    from core import r29_gallery_host,r29_legacy_gallery
    from core import r28_runtime,r26_capability_host
    handler=repairs.ChatRepairs.app if '--repairs' in sys.argv else daily_checks.ActualDailyChecks.app if '--daily' in sys.argv else checks.GalleryActualHandlerTests.app if not any(flag in sys.argv for flag in ('--service','--runtime','--adjacent','--protocol')) else None
    actual_modules=(r29_gallery_host,r29_legacy_gallery,r28_runtime,r26_capability_host,*((handler,) if handler is not None else ()))
    for module in actual_modules:
        source=Path(module.__file__).resolve()
        assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'
        print('candidate module:',source)
faulthandler.cancel_dump_traceback_later()
print('owned fixtures:',OWN)
print('exact owned fixture children:',CHILD_ADMISSIONS)
raise SystemExit(not result.wasSuccessful())

