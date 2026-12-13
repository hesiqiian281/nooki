"""Linked-owner adapters for the EXISTING DailyHost, outbox and QQ service.

No new store, timer, binding, model budget, executor or generic agent framework.
"""
import asyncio
import copy
import hashlib
import json
import os
import re
import time
from .desktop_daily_delivery import Principal

class Suppressed(ValueError):pass

def _plugin():
    from plugins import proactive
    return proactive

def peer(host,identity):
    from . import personas
    if identity.scope!='desktop:local-user:persona:'+identity.persona_id:return None
    link=host.binding(identity)
    if not link or link.get('pool_mode')!='unified-v1':return None
    uid=str(link.get('qq_user') or '')
    if not re.fullmatch(r'[1-9][0-9]{4,11}',uid):raise Suppressed('invalid_owner')
    private='private:'+uid
    current=personas.for_scope(private,'') or {}
    if current.get('id')!=identity.persona_id or len([r for r in personas.items() if r.get('name')==current.get('name')])!=1:return None
    stamp=hashlib.sha256(json.dumps([identity.scope,identity.persona_id,uid,'unified-v1']).encode()).hexdigest()
    return {'uid':uid,'binding':stamp,'principal':Principal('local-user',identity.persona_id,identity.scope)}

def from_qq(host,kind,tid):
    """Original binding resolver; uncertainty never falls back to another sender."""
    if kind!='user' or os.getenv('WHALE_R28_UNIFIED')!='1':return None
    if not re.fullmatch(r'[1-9][0-9]{4,11}',str(tid)):raise Suppressed('invalid_owner')
    from . import persona_memory_link
    identity=persona_memory_link.for_qq('private:'+str(tid))
    if identity is None:return None
    live=host.resolve_identity(identity.persona_id)
    owner=peer(host,live)
    if owner is None or owner['uid']!=str(tid):raise Suppressed('owner_changed')
    return live

def context(identity):
    from .receipt_narration import fingerprint,model_parameters
    return fingerprint([identity.card,model_parameters()])

def present(host,identity):
    v=host.view
    return bool(v.get('personaId')==identity.persona_id and v.get('focused') is True and v.get('visible') is True
        and not v.get('chatting') and 0<=host.clock()-v.get('seen',0)<=30)

def _ensure(host,identity):
    owner=peer(host,identity)
    if owner is None:return None
    plugin=_plugin();users,_=plugin.roster()
    inherited=plugin.is_enabled() and owner['uid'] in users
    if host.proactive.shared_setup(owner['principal'],owner['binding'],qq_previously_enabled=bool(inherited))['status']!='ready':
        raise Suppressed('binding_changed')
    return owner

def policy(host,identity):
    owner=_ensure(host,identity)
    return host.proactive.shared_policy(owner['principal'],owner['binding']) if owner else None

def configure(host,identity,enabled,policy=None):
    if type(enabled)is not bool:raise ValueError('invalid shared switch')
    owner=_ensure(host,identity)
    if not owner:raise Suppressed('owner_unavailable')
    host.proactive.shared_configure(owner['principal'],owner['binding'],enabled=enabled,policy=policy)
    return host.status(identity)

def activity(host,identity):
    owner=_ensure(host,identity)
    if owner:host.proactive.activity(owner['principal'],now=host.clock())
    return bool(owner)

def _qq_target(owner):
    plugin=_plugin();users,_=plugin.roster()
    if not plugin.is_enabled() or owner['uid'] not in users:return None
    bots=plugin.get_bots()
    return next(iter(bots.values()),None)

async def tick(host,identity):
    owner=_ensure(host,identity)
    if not owner:return {'status':'not_authorized'}
    if getattr(host,'_shared_closed',False):return {'status':'suppressed'}
    plugin=_plugin();p=owner['principal'];binding=owner['binding'];now=host.clock()
    if host.resting(identity) is not False or not plugin._allowed('user',owner['uid'],shared=True):return {'status':'suppressed'}
    bot=_qq_target(owner);desktop=present(host,identity);pinned=context(identity)
    event=host.proactive.shared_claim(p,binding,now=now,local_hour=time.localtime(now).tm_hour,
        day=time.strftime('%Y-%m-%d',time.localtime(now)),desktop_present=desktop,qq_authorized=bot is not None,
        sleeping=False,chatting=bool(host.view.get('chatting')),context=pinned)
    if event['status']!='reserved':return event
    event_id=event['event_id'];task=asyncio.current_task()
    host._shared_tasks.add(task)
    def guard():
        fresh=peer(host,host.resolve_identity(identity.persona_id))
        if (host._shared_closed or not fresh or fresh['binding']!=binding or context(identity)!=pinned
                or host.resolve_identity(identity.persona_id).card!=identity.card
                or not host.proactive.shared_guard(p,binding,event_id,now=host.clock())
                or host.resting(identity) is not False
                or not plugin._allowed('user',owner['uid'],shared=True)):raise Suppressed('changed')
        if event['destination']=='desktop' and not present(host,identity):raise Suppressed('desktop_presence_changed')
        if event['destination']=='qq_private' and _qq_target(owner) is not bot:raise Suppressed('qq_permission_changed')
    try:
        guard()
        decision=await asyncio.wait_for(plugin._compose('user',owner['uid'],shared=True,guard=guard),120)
        guard()
        if type(decision)is not dict or set(decision)!={'worth','text'} or type(decision['worth'])is not bool:
            raise ValueError('invalid proactive decision')
        result=host.proactive.shared_finish(p,binding,event_id,now=host.clock(),worth=decision['worth'],text=decision['text'])
        if result['status']!='sending':return {'status':result['status'],'event_id':event_id}
        # This is the original QQ sender and roster. Never a group or new target.
        current=peer(host,host.resolve_identity(identity.persona_id))
        if not current or current['binding']!=binding or _qq_target(owner) is not bot:raise Suppressed('qq_permission_changed')
        from . import send
        receipt=await asyncio.wait_for(bot.send_private_msg(user_id=int(owner['uid']),message=send.qq_text(result['text'])),30)
        message_id=receipt.get('message_id') if type(receipt)is dict else None
        if type(message_id) not in (str,int) or not re.fullmatch(r'-?[1-9][0-9]{0,19}',str(message_id)):raise RuntimeError('send_unconfirmed')
        history_status='skipped_context_changed'
        if host.proactive.shared_delivery_live(p,binding,event_id,now=host.clock()):
            record_qq_history(identity,owner,result,now=host.clock(),message_id=str(message_id),bot_self_id=str(getattr(bot,'self_id','')))
            plugin._remember_bubble('user',owner['uid'],result['text'],history_recorded=True)
            history_status='recorded'
        host.proactive.shared_settle(p,binding,event_id,now=host.clock(),status='delivered')
        return {'status':'presented','event_id':event_id,'historyStatus':history_status}  # Sent receipt; never claims read.
    except Suppressed:
        host.proactive.shared_settle(p,binding,event_id,now=host.clock(),status='discarded')
        return {'status':'discarded'}
    except BaseException as error:
        host.proactive.shared_settle(p,binding,event_id,now=host.clock(),status='unknown')
        if isinstance(error,asyncio.CancelledError):raise
        if not isinstance(error,Exception):raise
        return {'status':'unknown'}
    finally:host._shared_tasks.discard(task)

def pending(host,identity):
    owner=_ensure(host,identity)
    if not owner:return []
    return host.proactive.shared_pending(owner['principal'],owner['binding'],now=host.clock(),
        local_hour=time.localtime(host.clock()).tm_hour,desktop_present=present(host,identity),
        sleeping=host.resting(identity),chatting=bool(host.view.get('chatting')),context=context(identity))

def acknowledge(host,identity,event_id):
    owner=_ensure(host,identity);rows=pending(host,identity)
    candidate=next((r for r in rows if r['event_id']==event_id),None)
    if not owner or not candidate:return {'ok':True,'eventId':event_id,'status':'not_found'}
    try:
        history=host.history_recorder(identity,candidate)
        if history=='recorded':history={'status':'recorded'}
        if not isinstance(history,dict) or history.get('status')!='recorded':raise ValueError('history_unconfirmed')
    except Exception:
        host.proactive.shared_settle(owner['principal'],owner['binding'],event_id,now=host.clock(),status='unknown')
        return {'ok':False,'eventId':event_id,'status':'unknown','historyStatus':'unknown'}
    result=host.proactive.shared_settle(owner['principal'],owner['binding'],event_id,now=host.clock(),status='presented')
    return {'ok':True,'eventId':event_id,'historyStatus':history,**result}

async def close(host):
    host._shared_closed=True
    tasks=[t for t in host._shared_tasks if not t.done() and t is not asyncio.current_task()]
    for task in tasks:task.cancel()
    if tasks:await asyncio.wait(tasks,timeout=1)

def record_qq_history(identity,owner,event,*,now,message_id='',bot_self_id=''):
    """Original chatlog, durable receipt; no memory promotion or second send."""
    from . import chatlog,jsonstore,config
    if config.CHATLOG_ENABLED is not True:raise ValueError('history_disabled')
    scope='private:'+owner['uid'];event_id=event['event_id'];text=event['text']
    if not re.fullmatch(r'[a-f0-9]{32}',event_id or '') or type(text)is not str or not text.strip() or len(text)>280:
        raise ValueError('shared_history_contract')
    chatlog.flush()
    with chatlog._SAVE_LOCK:
        data=chatlog._load()
        slot=data.get(scope) or {}
        for row in slot.get('messages',[]):
            meta=row.get('meta') or {}
            if meta.get('shared_proactive_event')==event_id:
                if row.get('role')!='assistant' or row.get('content')!=text or meta.get('persona_id')!=identity.persona_id:
                    raise ValueError('shared_history_conflict')
                return {'status':'recorded'}
        old=copy.deepcopy(data.get(scope));slot=chatlog._slot(scope)
        slot['messages'].append({'role':'assistant','content':text,'ts':now,'kind':'proactive','meta':{
            'persona_id':identity.persona_id,'shared_proactive_event':event_id,
            'shared_delivery':'confirmed_qq','desktop_memory_source':'ineligible',
            'qq_message_id':message_id,'qq_self_id':bot_self_id,'qq_actor_id':bot_self_id,'qq_scope':scope}})
        slot['updated']=now
        try:jsonstore.dump(chatlog.FILE,data,indent=None)
        except Exception:
            if old is None:data.pop(scope,None)
            else:data[scope]=old
            raise
    return {'status':'recorded'}


DECISION_TASK=(
    '\n\n【本轮主动相处任务与输出协议】这不是用户的求助，也没有必须补答的待办。'
    '结合当前角色、近期真实上下文和时间，判断现在是否有值得主动分享或自然接话的内容；'
    '没有就选择不发。一次完成判断与整句表达，不执行工具，不承诺外部操作，不催回复、不因未回复责怪对方。'
    '只输出JSON对象，且只有worth和text两项：值得发送时worth=true，text是当前角色要说的完整文字（最多280字）；'
    '不发时worth=false，text=null。此协议替代本轮普通聊天的正文及动作标记协议；不输出表情或关系动作标签。'
    '来源、时间、身份隔离、知识与经历真实性、权限和隐私边界继续适用。'
)

async def compose(messages,guard):
    """One call through the ORIGINAL loaded client and global token budget."""
    from . import llm,config
    if not callable(guard):raise ValueError('host_guard_required')
    guard()
    raw=await llm._post(config.MODEL,messages,max_tokens=config.MAX_TOKENS,retry_limit=0,
        response_format={'type':'json_object'},proactive_raw=True,proactive_guard=guard)
    guard()
    try:
        choices=raw['choices'];choice=choices[0];message=choice['message'];usage=raw['usage']
        counts=[usage.get(k) for k in ('prompt_tokens','completion_tokens','total_tokens')]
        if (len(choices)!=1 or choice.get('finish_reason')!='stop' or message.get('tool_calls')
                or message.get('function_call') or type(message.get('content'))is not str
                or config.API_KEY and config.API_KEY in message.get('content','')
                or not all(type(n)is int and n>0 for n in counts) or counts[0]+counts[1]!=counts[2]
                or counts[1]>config.MAX_TOKENS):raise ValueError('completion_contract')
        def unique(pairs):
            obj={}
            for k,v in pairs:
                if k in obj:raise ValueError('duplicate_key')
                obj[k]=v
            return obj
        value=json.loads(message['content'],object_pairs_hook=unique)
        if (type(value)is not dict or set(value)!={'worth','text'} or type(value['worth'])is not bool
                or value['worth'] and (type(value['text'])is not str or not value['text'].strip() or len(value['text'])>280)
                or not value['worth'] and value['text']is not None):raise ValueError('decision_contract')
        return value
    except (KeyError,IndexError,TypeError,ValueError):raise ValueError('shared_proactive_response') from None
