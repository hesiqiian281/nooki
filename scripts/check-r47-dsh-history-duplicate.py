"""Extract two frozen helpers, replay synthetic committed history in memory.

This is a helper-level counterexample, not a whole handler/DSH acceptance.
"""
import ast
import copy
import hashlib
import json
import re
import sys
import types
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/bundle/win-unpacked/resources/engine'
SOURCES={BASE/'core/desktop_chat_input.py',BASE/'core/r24_work_history.py'}
def audit(event,args):
    if event=='open':
        file,mode,flags=args
        if isinstance(file,int):return
        if Path(file).resolve() not in SOURCES or flags & (1|2|64|512|1024):
            raise RuntimeError('only_two_frozen_source_reads_allowed')
    if event.startswith(('socket.','subprocess.','os.system','os.spawn','os.exec')):
        raise RuntimeError('offline_no_process_or_network')
sys.addaudithook(audit)

def load_function(rel,name,values):
    file=BASE/rel
    tree=ast.parse(file.read_text(encoding='utf-8'),filename=str(file))
    fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name==name)
    context=dict(values)
    exec(compile(ast.Module(body=[fn],type_ignores=[]),str(file),'exec'),context)
    return context[name]

A='p_12345678';scope='desktop:local-user:persona:'+A;rid='owned-natural-dsh-1'
text='帮我确认一下企鹅客户端是否还在后台。';summary='检查完成：没有发现 QQ 正在运行。'
normal_id=load_function('core/desktop_chat_input.py','message_id',{'hashlib':hashlib})(scope,rid)
original_user={'role':'user','content':text,'ts':1000,'meta':{'desktop_message_id':normal_id,'desktop_memory_source':'eligible:'+rid}}
original_assistant={'role':'assistant','content':'这项检查需要你在电脑上批准。','ts':1001,'meta':{'desktop_message_id':'a'*32}}
data={scope:{'messages':[copy.deepcopy(original_user),copy.deepcopy(original_assistant)],'user_turns':1,'updated':1001}}
class Lock:
    def __enter__(self):return self
    def __exit__(self,*args):pass
class DataDir:
    def __init__(self):self.mkdir_calls=0
    def mkdir(self,**kwargs):self.mkdir_calls+=1
writes=[];directory=DataDir()
chatlog=types.SimpleNamespace(_SAVE_LOCK=Lock(),FILE='owned-in-memory-chatlog',flush=lambda:None,_load=lambda:data,_slot=lambda key:data.setdefault(key,{'messages':[],'user_turns':0}),_user_turns=lambda slot:slot.get('user_turns',0))
config=types.SimpleNamespace(CHATLOG_ENABLED=True,DATA_DIR=directory)
personas=types.SimpleNamespace(items=lambda:[{'id':A}],binding_of=lambda key:{'id':A},bind=lambda *args,**kwargs:(_ for _ in ()).throw(AssertionError('unexpected bind')))
jsonstore=types.SimpleNamespace(dump=lambda file,value,**kwargs:writes.append(copy.deepcopy(value)))
append=load_function('core/r24_work_history.py','append_verified',dict(copy=copy,hashlib=hashlib,re=re,time=types.SimpleNamespace(time=lambda:1002),chatlog=chatlog,config=config,jsonstore=jsonstore,personas=personas))
first=append(A,text,summary,rid);after_first=copy.deepcopy(data[scope])
second=append(A,text,summary,rid);after_second=copy.deepcopy(data[scope])
assert after_first==after_second
assert after_second['messages'][:2]==[original_user,original_assistant]
users=[r for r in after_second['messages'] if r['role']=='user']
assert len(users)==2 and users[0]['content']==users[1]['content']==text
assert users[0]['meta']['desktop_message_id']!=users[1]['meta']['desktop_message_id']
assert len(after_second['messages'])==4 and after_second['user_turns']==2 and len(writes)==1
print(json.dumps({'method':'frozen_helper_AST_in_memory_replay_not_full_handler_integration','request_id':rid,
 'normal_user_id':normal_id,'work_user_id':first['user_message_id'],'messages':after_second['messages'],
 'user_turns':after_second['user_turns'],'second_append_added_rows':0,'fake_persist_calls':len(writes),
 'private_config_imports':0,'real_file_writes':0,'model_calls':0,'dsh_starts':0},ensure_ascii=False,indent=2))
