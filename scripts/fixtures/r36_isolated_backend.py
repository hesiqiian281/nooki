"""Owned test bootstrap: real R36 services, synthetic HTTP, no real API/QQ.

Not a model budget permit, production feature, or credential reuse mechanism.
"""
import os
import sys
import json
import socket
from pathlib import Path

ENGINE=Path(__file__).resolve().parent
RUN=os.getenv('WHALE_ACCEPTANCE_RUN')
if RUN not in {'probe','manual'}:raise RuntimeError('acceptance_run_invalid')
ROOT=ENGINE.parents[3]/('acceptance-probe-root' if RUN=='probe' else 'acceptance-root')
BASE=ROOT/'appdata'/'WhaleBuddy-R36-Isolated-Acceptance-20261113'/'鲸鱼娘工作台'
if os.getenv('WHALE_ACCEPTANCE_ISOLATED')!='offline-replay-only' or os.getenv('PORT')!='18336':raise RuntimeError('acceptance_identity_invalid')
for key,name in [('BOT_DATA_DIR','data'),('BOT_ENV_FILE','settings/.env'),('BOT_LOG_DIR','logs'),('BOT_STICKER_DIR','stickers')]:
    if Path(os.environ[key]).resolve()!=BASE/name:raise RuntimeError('acceptance_path_invalid')
if os.getenv('DESKTOP_QQ_ENABLED')!='0':raise RuntimeError('acceptance_qq_denied')
sys.dont_write_bytecode=True
sys.path.insert(0,str(ENGINE))

def socketpair_frame():
    frame=sys._getframe(2)
    while frame:
        if frame.f_code is getattr(socket.socketpair,'__code__',None):return frame
        frame=frame.f_back
    return None

def audit(event,args):
    if event in {'subprocess.Popen','os.system','os.startfile'}:raise RuntimeError('acceptance_external_process_denied')
    if event=='socket.getaddrinfo' and args[0] not in ('127.0.0.1','localhost',None):raise RuntimeError('acceptance_dns_denied')
    if event=='socket.connect':
        frame=sys._getframe(1)
        if (args[1]==('127.0.0.1',18336) and frame.f_code.co_name=='_check_port'
                and Path(frame.f_code.co_filename).resolve()==ENGINE/'bot.py'):
            return  # Original startup's exact owned-port availability check only.
        frame=socketpair_frame();listener=frame.f_locals.get('lsock') if frame else None
        if listener is None or listener.getsockname()[:2]!=args[1][:2]:raise RuntimeError('acceptance_external_connection_denied')
    if event=='socket.bind' and not socketpair_frame():
        if args[1] != ('127.0.0.1',18336):raise RuntimeError('acceptance_bind_denied')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        p=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        if p.is_relative_to(ROOT):return
        if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):raise RuntimeError('acceptance_write_denied')
        if p.is_relative_to(ENGINE) and not any(x.lower() in {'data','logs','.env'} for x in p.relative_to(ENGINE).parts):return
        if any(p.is_relative_to(Path(x).resolve()) for x in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('acceptance_private_read_denied')

sys.addaudithook(audit)
from dotenv import load_dotenv
load_dotenv(BASE/'settings/.env',override=True)
import platform
platform.uname=lambda:platform.uname_result('Windows','synthetic-host','10','synthetic','AMD64')
import httpx
status_file=BASE/'data'/'replay-status.json'
count=json.loads(status_file.read_text(encoding='utf-8')).get('synthetic_requests',0) if status_file.exists() else 0
def current_turn_text(payload):
    messages=payload.get('messages')
    if not isinstance(messages,list) or not messages or messages[-1].get('role')!='user':return ''
    text=messages[-1].get('content')
    if not isinstance(text,str):return ''
    try:wire=json.loads(text)
    except json.JSONDecodeError:return text.strip()
    if not isinstance(wire,dict) or set(wire)!={'current_request','current_source_id','sources','targets'}:return ''
    current=wire['current_request'];source_id=wire['current_source_id'];sources=wire['sources']
    if not isinstance(current,str) or not isinstance(source_id,str) or not isinstance(sources,list):return ''
    selected=[s for s in sources if isinstance(s,dict) and s.get('id')==source_id and s.get('origin')=='current']
    return current.strip() if len(selected)==1 and selected[0].get('text')==current else ''

def replay(request):
    global count
    if str(request.url)!='https://api.deepseek.com/chat/completions' or request.method!='POST':raise RuntimeError('acceptance_transport_denied')
    p=json.loads(request.content);text=current_turn_text(p);action=None
    for task in ('核对隔离取消样例','核对隔离到期样例','核对隔离修改样例'):
        if text=='两分钟提醒我'+task:action={'tool':'reminder.create','args':{'when':'两分钟','text':task}};break
    content=json.dumps({'version':2,'reply':'这是本机隔离回放，不是真实模型回复。','memory':{'intent':'none'},'action':action,'sticker':None},ensure_ascii=False)
    count+=1
    (BASE/'data'/'replay-status.json').write_text(json.dumps({'mode':'offline-replay-only','synthetic_requests':count,'real_calls':0,'real_spent_cny':'0','authorized_ceiling_calls':10,'authorized_ceiling_cny':'1','real_send_enabled':False}),encoding='utf-8')
    return httpx.Response(200,json={'model':p['model'],'choices':[{'index':0,'message':{'role':'assistant','content':content},'finish_reason':'stop'}],
        'usage':{'prompt_tokens':100,'completion_tokens':100,'total_tokens':200}})

original_init=httpx.AsyncClient.__init__
def client_init(self,*args,**kwargs):
    if kwargs.get('transport') is not None:raise RuntimeError('acceptance_transport_override_denied')
    kwargs.update(transport=httpx.MockTransport(replay),trust_env=False,follow_redirects=False)
    original_init(self,*args,**kwargs)
httpx.AsyncClient.__init__=client_init

from core import config,jsonstore,memory,desktop_memory,persona_memory_link,desktop_relation,relation,personas,adminauth
if config.DATA_DIR!=BASE/'data':raise RuntimeError('acceptance_data_changed')
if config.API_KEY!='SYNTHETIC-OFFLINE-NOT-A-CREDENTIAL':raise RuntimeError('acceptance_requires_synthetic_configuration')
marker=config.DATA_DIR/'acceptance-seeded.json'
if not marker.exists():
    identity=desktop_relation.capture('desktop:local-user:persona:p_36aa0001')
    data=memory._load();state=desktop_memory._state(data)
    persona_memory_link.change(state,identity,'10000001',unified=True)
    jsonstore.dump(memory.FILE,data,indent=2);memory.reload()
    values=relation._load()
    values['records']=[{'conv':identity.scope,'persona':'p_36aa0001','user':'local-user','affection':19,'trust':20},
        {'conv':'private:10000001','persona':'合成设置验收角色','user':'10000001','affection':39,'trust':30}]
    jsonstore.dump(relation.FILE,values,indent=2);relation.reload()
    jsonstore.dump(config.DATA_DIR/'reminders.json',{'items':[]},indent=2)
    created,_,_=adminauth.create_admin('synthetic','LocalTest1234','10000001')
    if not created:raise RuntimeError('acceptance_admin_seed_failed')
    # Synthetic test account only; original login/session checks remain active.
    marker.write_text(json.dumps({'schema':1,'synthetic':True,'role':'p_36aa0001','qq_binding':'10000001','network_qq':False}),encoding='utf-8')
if __name__=='__main__':
    import runpy
    runpy.run_path(str(ENGINE/'bot.py'),run_name='__main__')
