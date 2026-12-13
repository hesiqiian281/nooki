"""Offline only: isolated synthetic paths and explicit denied external actions."""
import os
from pathlib import Path
import socket
import sys
import tempfile
import unittest
import faulthandler
faulthandler.dump_traceback_later(25, exit=True)
root = Path(__file__).resolve().parents[1]
stage=Path(tempfile.mkdtemp(prefix='python-',dir=root/'.runtime-cache/companion-ph1/r22-evidence-20261111'))
os.environ.update(BOT_DATA_DIR=str(stage/'data'),BOT_ENV_FILE=str(stage/'unused.env'),HOME=str(stage/'home'),USERPROFILE=str(stage/'home'),TEMP=str(stage),TMP=str(stage),PYTHONDONTWRITEBYTECODE='1')
for key in list(os.environ):
    if any(word in key.upper() for word in ('KEY','TOKEN','PROXY')):os.environ.pop(key,None)
tempfile.tempdir=str(stage)
sys.path.insert(0,str(root/'engine'))
def guard(event,args):
    if event in ('socket.getaddrinfo','subprocess.Popen','os.system','os.startfile'):raise RuntimeError('offline_external_denied')
    if event=='socket.connect':
        frame=sys._getframe(1)
        while frame:
            if frame.f_code is getattr(socket.socketpair,'__code__',None):
                listener=frame.f_locals.get('lsock')
                if listener is not None and listener.getsockname()[:2]==args[1][:2]:return
            frame=frame.f_back
        raise RuntimeError('offline_network_denied')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        file=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        if file.is_relative_to(stage):return
        write=any(c in mode for c in 'wax+') or flags & (os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
        if write:raise RuntimeError('offline_write_denied')
        if file==Path(__file__).resolve():return
        if file.is_relative_to(root/'engine') and not any(p.lower() in ('data','logs','.env') for p in file.relative_to(root/'engine').parts):return
        frozen=root/'.runtime-cache/short-style-ab-scale-20261111-dot'
        if file in [frozen/'engine/n1-persona.txt',frozen/'short-style.txt',frozen/'cases.synthetic.json',frozen/'requests.synthetic.json']:return
        if any(file.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('offline_private_read_denied')
sys.addaudithook(guard)
print('B/work offline imports; no credential or supplier access.',flush=True)
import test_b_work_trial
result=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(test_b_work_trial))
print('Evidence: '+str(stage))
faulthandler.cancel_dump_traceback_later()
raise SystemExit(0 if result.wasSuccessful() else 1)
