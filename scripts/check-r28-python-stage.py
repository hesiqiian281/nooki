"""Offline stage tests; isolate data/env/gallery before importing handlers."""
import os
import faulthandler
import importlib
import socket
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
EVIDENCE=ROOT/'.runtime-cache/r27-continuation-20261112'
EVIDENCE.mkdir(parents=True,exist_ok=True)
TEMP=EVIDENCE/'python-stage-test-temp'
TEMP.mkdir(exist_ok=True)
tempfile.tempdir=str(TEMP)
data=Path(tempfile.mkdtemp(prefix='isolated-'))
envfile=data/'empty.env'
envfile.write_text('',encoding='utf-8')
os.environ.update(BOT_DATA_DIR=str(data), BOT_ENV_FILE=str(envfile), MEME_DIRS=str(data/'no-gallery'),
                  STICKER_DIR=str(data/'no-stickers'), WHALE_R28_UNIFIED='0', WHALE_R27_DAILY='0',
                  WHALE_R26_CAPABILITIES='0')
original_connect=socket.socket.connect
def refuse_network(sock,address):
    # Windows asyncio's standard socketpair fallback owns both loopback ends.
    # Permit only that direct stdlib call, never ordinary HTTP/QQ connections.
    caller=sys._getframe(1)
    if (caller.f_code.co_name=='_fallback_socketpair'
            and Path(caller.f_code.co_filename).name=='socket.py'
            and isinstance(address,tuple) and address[0] in ('127.0.0.1','::1')):
        return original_connect(sock,address)
    raise AssertionError('offline stage tests forbid all socket connections')
socket.socket.connect=refuse_network
socket.create_connection=lambda *_a,**_k: (_ for _ in ()).throw(AssertionError('real transport forbidden'))
class ForbiddenPopen(subprocess.Popen):
    def __init__(self,*_args,**_kwargs):
        raise AssertionError('test subprocess forbidden')
subprocess.Popen=ForbiddenPopen
sys.path.insert(0,str(ROOT/'engine'))
faulthandler.dump_traceback_later(35, exit=True)
from core import config, memes
config.STICKER_DIR=data/'no-stickers'
config.BUILTIN_STICKER_DIR=data/'no-stickers'
memes._roots=lambda:[]
import nonebot
original_init=nonebot.init
def isolated_init(**options):
    options['_env_file']=()
    return original_init(**options)
nonebot.init=isolated_init
import test_r28_python_stage as checks
suite=unittest.TestSuite()
if '--adjacent' in sys.argv:
    # Existing API fixtures import plugins.desktop_app/deepseek_chat. Bind those
    # names to the explicitly audited candidate, not the older shared source.
    checks.StageDesktopTests.setUpClass()
    sys.modules['plugins.desktop_app']=checks.StageDesktopTests.app
    qq_path=checks.STAGE/'plugins/deepseek_chat.py'
    qq_spec=importlib.util.spec_from_file_location('plugins.deepseek_chat',qq_path)
    qq_module=importlib.util.module_from_spec(qq_spec)
    sys.modules[qq_spec.name]=qq_module
    qq_spec.loader.exec_module(qq_module)
    modules=('test_r27_daily_host','test_r27_reminder_overview','test_r27_reminder_cancel',
             'test_r26_capability_host','test_natural_capability_router',
             'test_cross_channel_archive','test_desktop_chat_recall','test_r27_chat_activity')
    for name in modules:
        module=importlib.import_module(name)
        for value in vars(module).values():
            if (isinstance(value,type) and issubclass(value,unittest.TestCase)
                    and value.__module__==name):
                # Only this module's declared affected cases, not imported base
                # suites or unrelated methods inherited from natural-memory QA.
                suite.addTests(value(method) for method in sorted(value.__dict__)
                    if method.startswith('test_') and callable(value.__dict__[method]))
else:
    for cls in (checks.StageDesktopTests, checks.StagePrivateAndProactiveTests):
        suite.addTests(cls(name) for name in unittest.defaultTestLoader.getTestCaseNames(cls) if name.startswith('test_stage_'))
result=unittest.TextTestRunner(verbosity=2).run(suite)
faulthandler.cancel_dump_traceback_later()
print('owned isolated fixtures:', data)
raise SystemExit(not result.wasSuccessful())
