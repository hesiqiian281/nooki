"""QQ adapters to the ORIGINAL DesktopBackgroundTaskManager.

No second task database, executor, model transport, permission or automatic send.
Only already-authorized original private DSH handler calls start().
"""
import hashlib
import os
import re

class TaskNotStarted(ValueError):
    def __init__(self,status):self.status=status;super().__init__(status)

def owner(scope):
    if os.getenv('WHALE_R28_UNIFIED')!='1' or not re.fullmatch(r'private:[1-9][0-9]{4,11}',str(scope)):return None
    from . import persona_memory_link
    return persona_memory_link.for_qq(scope)

def capture(ctx):
    if getattr(ctx,'is_group',True):return
    identity=owner(ctx.key)
    ctx.state.setdefault('_shared_dsh_source',{'private':ctx.key,'owner':identity.scope if identity else ''})

def verify(ctx):
    capture(ctx);pinned=ctx.state.get('_shared_dsh_source')
    if not pinned:return
    identity=owner(ctx.key);scope=identity.scope if identity else ''
    if pinned!={'private':ctx.key,'owner':scope}:raise TaskNotStarted('source_changed')

def managed(ctx):
    return bool((ctx.state.get('_shared_dsh_source') or {}).get('owner'))

async def start(ctx,prompt,*,followup=False):
    if getattr(ctx,'is_group',True):return None
    verify(ctx)
    identity=owner(ctx.key)
    if identity is None:return None
    message_id=str(getattr(ctx.event,'message_id',''))
    if not re.fullmatch(r'-?[1-9][0-9]{0,19}',message_id):raise TaskNotStarted('source_unconfirmed')
    if str(getattr(ctx,'user_id',''))!=ctx.key[8:]:raise TaskNotStarted('source_changed')
    from . import desktop_background_tasks
    if followup:
        rows=[r for r in desktop_background_tasks.manager.tasks.values() if r.get('owner_scope')==identity.scope]
        if rows and max(rows,key=lambda r:r['created_at'])['status'] in {'unknown','interrupted','cancelling'}:
            raise TaskNotStarted('parent_unconfirmed')
    suffix='\0attachment:'+hashlib.sha256(prompt.encode()).hexdigest() if followup else ''
    task_id=hashlib.sha256((identity.scope+'\0'+ctx.key+'\0'+message_id+suffix).encode()).hexdigest()[:32]
    result=await desktop_background_tasks.manager.register_qq(task_id,identity.scope,prompt)
    if not result.get('created'):raise TaskNotStarted(result.get('status','unknown'))
    return task_id

def session_key(scope):
    """Same original QQ factory/namespace, separated by the actual stable card."""
    if os.getenv('WHALE_R28_UNIFIED')!='1' or not re.fullmatch(r'private:[1-9][0-9]{4,11}',str(scope)):return None
    from . import personas
    pid=(personas.for_scope(scope,'') or {}).get('id')
    return scope+':persona:'+pid if re.fullmatch(r'p_[a-f0-9]{8}',pid or '') else None

def session_for(scope):
    key=session_key(scope)
    if key is None:return None
    from . import dsh
    return dsh.session_for(key)  # The canonical key is no longer a private:<id> alias.

def attach(task_id,session):
    if task_id:
        from . import desktop_background_tasks
        desktop_background_tasks.manager.attach_qq_session(task_id,session)

async def progress(task_id,value):
    if task_id:
        from . import desktop_background_tasks
        await desktop_background_tasks.manager.external_progress(task_id,value)

async def finish(task_id,status,*,result=''):
    if task_id:
        from . import desktop_background_tasks
        await desktop_background_tasks.manager.external_finish(task_id,status,result=result)

# Original r24 token stays in memory; it is never a stored task identity.
_readonly={}

async def readonly_start(body,result,scope):
    from . import desktop_background_tasks
    task_id=hashlib.sha256(('readonly\0'+scope+'\0'+body['task_id']).encode()).hexdigest()[:32]
    owner_scope=scope if re.fullmatch(r'desktop:local-user:persona:p_[a-f0-9]{8}',scope or '') else ''
    state=await desktop_background_tasks.manager.register_readonly(task_id,owner_scope,body['context']['user_text'])
    if not state.get('created'):raise TaskNotStarted(state.get('status','unknown'))
    _readonly[result['token']]=task_id

def readonly_guard(token):
    from . import desktop_background_tasks
    if token in _readonly:
        row=desktop_background_tasks.manager.tasks.get(_readonly[token])
        if not row or row['status'] not in {'queued','running'}:raise TaskNotStarted('task_stopped')

async def readonly_finish(token,status,summary=''):
    task_id=_readonly.get(token)
    if task_id:
        from . import desktop_background_tasks
        await desktop_background_tasks.manager.external_finish(task_id,status,result=summary)
        if status=='completed':_readonly.pop(token,None)

async def readonly_close():
    for token in list(_readonly):await readonly_finish(token,'interrupted')
    _readonly.clear()

def qq_status(ctx):
    """Explicit original private progress request only; no probe or model call."""
    if getattr(ctx,'is_group',True) or str(getattr(ctx,'user_id',''))!=str(ctx.key)[8:]:return None
    identity=owner(ctx.key)
    if identity is None:return None
    from . import desktop_background_tasks
    manager=desktop_background_tasks.manager
    if not manager._initialized:return '任务记录尚未就绪；没有重新执行或查询DSH。'
    rows=[r for r in manager.tasks.values() if r.get('owner_scope')==identity.scope]
    if not rows:return '此本人同角色范围内还没有共用任务记录；旧未归属任务没有自动迁入。'
    row=max(rows,key=lambda r:r['created_at'])
    labels={'queued':'等待开始','running':'运行中','cancelling':'已请求停止，尚未确认结束',
        'completed':'已有任务结果','failed':'失败','cancelled':'已取消','interrupted':'中断待核对','unknown':'结果未知'}
    result='任务 '+row['id'][:8]+'：'+labels.get(row['status'],'状态未知')+'。'
    if row.get('result'):
        text=row['result'];result+='\n'+text[:1200]
        if row.get('result_truncated') or len(text)>1200:result+='\n（结果节选；完整记录请在原任务查看，不会重新执行。）'
    if row['status'] in {'unknown','interrupted'}:result+='\n没有自动重跑；需在原DSH会话核对。'
    return result
