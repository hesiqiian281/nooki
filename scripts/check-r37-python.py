"""Actual R37 modules, isolated owned data, no network/credentials/app startup."""
from pathlib import Path
import faulthandler
import os
import socket
import subprocess
import sys
import tempfile
import unittest
ROOT=Path(__file__).resolve().parents[1]
E=ROOT/'.runtime-cache/r37-natural-background-stickers-20261113'
(E/'tests').mkdir(exist_ok=True)
tempfile.tempdir=str(E/'tests'); data=Path(tempfile.mkdtemp(prefix='python-'))
empty=data/'empty.env';empty.write_text('',encoding='utf-8')
os.environ.update(BOT_DATA_DIR=str(data),BOT_ENV_FILE=str(empty),MEME_DIRS=str(data/'empty-gallery'),
    STICKER_DIR=str(data/'empty-gallery'),WHALE_R28_UNIFIED='0',WHALE_R27_DAILY='0',WHALE_R26_CAPABILITIES='0')
def audit(event,args):
    if event=='open' and isinstance(args[0],(str,bytes)):
        path=Path(os.fsdecode(args[0])).resolve();s=str(path).lower().replace('\\','/')
        if ('/api key' in s or '/.dsh/' in s or '/engine/data/' in s or '/whalebuddy-' in s
                or (path.name=='.env' or path.name.endswith('.env')) and not path.is_relative_to(data)):
            raise AssertionError('private input forbidden')
sys.addaudithook(audit)
original=socket.socket.connect
def connect(sock,address):
    caller=sys._getframe(1)
    if caller.f_code.co_name=='_fallback_socketpair' and Path(caller.f_code.co_filename).name=='socket.py' and address[0] in ('127.0.0.1','::1'):
        return original(sock,address)
    raise AssertionError('offline socket connection forbidden')
socket.socket.connect=connect
socket.create_connection=lambda *_a,**_k:(_ for _ in ()).throw(AssertionError('network forbidden'))
class ForbiddenPopen(subprocess.Popen):
    def __init__(self,*_a,**_k):raise AssertionError('subprocess forbidden')
subprocess.Popen=ForbiddenPopen
sys.path.insert(0,str(ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources/engine'))
sys.path.append(str(ROOT/'engine'))
faulthandler.dump_traceback_later(40,exit=True)
names=sys.argv[1:] or ['test_receipt_narration','test_shared_sticker_selection','test_sticker_retrieval']
suite=unittest.defaultTestLoader.loadTestsFromNames(names)
result=unittest.TextTestRunner(verbosity=2).run(suite)
faulthandler.cancel_dump_traceback_later()
raise SystemExit(not result.wasSuccessful())
