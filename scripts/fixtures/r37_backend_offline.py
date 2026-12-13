"""Original R37 bot/uvicorn lifecycle, empty owned data, all external I/O denied."""
from pathlib import Path
import os
import runpy
import socket
import sys
import threading
import time
ENGINE=Path(sys.argv[1]).resolve();OWN=Path(sys.argv[2]).resolve();PORT=int(sys.argv[3])
ROOT=Path(__file__).resolve().parents[2]
assert ENGINE==ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources/engine'
assert OWN.is_relative_to(ROOT/'.runtime-cache/r37-natural-background-stickers-20261113')
assert 20000<=PORT<=65535 and os.environ['DESKTOP_QQ_ENABLED']=='0'
sys.path.insert(0,str(ENGINE));sys.dont_write_bytecode=True
def pair_frame():
    f=sys._getframe(2)
    while f:
        if f.f_code is getattr(socket.socketpair,'__code__',None):return f
        f=f.f_back
def audit(event,args):
    if event in {'subprocess.Popen','os.system','os.startfile'}:raise RuntimeError('offline process denied')
    if event=='socket.getaddrinfo' and args[0] not in ('127.0.0.1','localhost',None):raise RuntimeError('offline DNS denied')
    if event=='socket.connect':
        frame=sys._getframe(1)
        if args[1]==('127.0.0.1',PORT) and frame.f_code.co_name=='_check_port' and Path(frame.f_code.co_filename).resolve()==ENGINE/'bot.py':return
        frame=pair_frame();listener=frame.f_locals.get('lsock') if frame else None
        if listener is None or listener.getsockname()[:2]!=args[1][:2]:raise RuntimeError('offline connection denied')
    if event=='socket.bind' and not pair_frame() and args[1]!=('127.0.0.1',PORT):raise RuntimeError('offline bind denied')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        p=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        if p.is_relative_to(OWN):return
        if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):raise RuntimeError('offline write denied')
        if p.is_relative_to(ENGINE) and not any(x.lower() in {'data','logs','.env'} for x in p.relative_to(ENGINE).parts):return
        if any(p.is_relative_to(Path(x).resolve()) for x in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('private read denied')
sys.addaudithook(audit)
import platform
platform.uname=lambda:platform.uname_result('Windows','synthetic-host','10','synthetic','AMD64')
import uvicorn
original=uvicorn.Server.serve;servers=[]
async def serve(server,*a,**kw):
    servers.append(server)
    return await original(server,*a,**kw)
uvicorn.Server.serve=serve
def stop_when_requested():
    while True:
        if (OWN/'stop').exists() and servers:
            servers[0].should_exit=True;return
        time.sleep(.1)
threading.Thread(target=stop_when_requested,daemon=True).start()
runpy.run_path(str(ENGINE/'bot.py'),run_name='__main__')
