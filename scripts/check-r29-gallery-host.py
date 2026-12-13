"""Offline gallery-host tests with owned roots and ordinary networking denied."""
import faulthandler
import os
import platform
import socket
import sys
import tempfile
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
EVIDENCE=ROOT/'.runtime-cache/r29-gallery-20261112'
EVIDENCE.mkdir(parents=True,exist_ok=True)
OWN=Path(tempfile.mkdtemp(prefix='host-owned-',dir=EVIDENCE))
for name in list(os.environ):
    if any(word in name.upper() for word in ('KEY','TOKEN','PROXY')):os.environ.pop(name,None)
envfile=OWN/'empty.env';envfile.write_text('',encoding='utf-8')
os.environ.update(BOT_DATA_DIR=str(OWN/'data'),BOT_ENV_FILE=str(envfile),BOT_STICKER_DIR=str(OWN/'gallery'),
                  WHALE_R29_EXISTING_GALLERY='0',WHALE_R28_UNIFIED='0',DESKTOP_QQ_ENABLED='0')
tempfile.tempdir=str(OWN)
sys.dont_write_bytecode=True
CANDIDATE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/bundle/win-unpacked/resources/engine'
sys.path.insert(0,str(ROOT/'engine'))
if '--candidate' in sys.argv:sys.path.insert(0,str(CANDIDATE))
def audit(event,args):
    if event in {'socket.getaddrinfo','subprocess.Popen','os.system','os.startfile'}:raise RuntimeError('offline external denied')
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
memes._roots=lambda:[]
import unittest
import test_r29_gallery_host as checks
suite=unittest.TestSuite()
for cls in (checks.GalleryHostTests,checks.GalleryRouteTests,checks.GalleryActualHandlerTests):
    suite.addTests(cls(name) for name in sorted(cls.__dict__) if name.startswith('test_') and callable(cls.__dict__[name]))
result=unittest.TextTestRunner(verbosity=2).run(suite)
if '--candidate' in sys.argv:
    from core import r29_gallery_host,r29_legacy_gallery
    actual_modules=(r29_gallery_host,r29_legacy_gallery,checks.GalleryActualHandlerTests.app)
    for module in actual_modules:
        source=Path(module.__file__).resolve()
        assert source.is_relative_to(CANDIDATE), 'candidate module source mismatch'
        print('candidate module:',source)
faulthandler.cancel_dump_traceback_later()
print('owned fixtures:',OWN)
raise SystemExit(not result.wasSuccessful())
