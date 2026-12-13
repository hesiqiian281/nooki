"""Narrow, reproducible SOURCE ONLY overlay on retained R43. Never starts an app.

Root orchestration is older than the verified release; do not overwrite either.
This overlay contains only reviewed changed files, not a second runtime/profile.
"""
import hashlib
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r43-reminder-replies'
OUT=ROOT/'.runtime-cache/cross-channel-unify-20261114/stage-source'
changes={}

def digest(raw):return hashlib.sha256(raw).hexdigest()
def source(rel):
    path=BASE/('bundle/win-unpacked/resources/'+rel if rel.startswith('engine/') else 'stage/app/'+rel)
    raw=path.read_bytes()
    changes[rel]={'base':str(path.relative_to(ROOT)),'before':digest(raw)}
    return raw.decode('utf-8').replace('\r\n','\n')
def replace(code,old,new):
    if code.count(old)!=1:raise ValueError('source anchor count '+repr(old[:70]))
    return code.replace(old,new)
def write(rel,text):
    path=OUT/rel;path.parent.mkdir(parents=True,exist_ok=True)
    raw=text.encode('utf-8');path.write_bytes(raw);changes[rel]['after']=digest(raw)
def overlay(rel):
    source(rel) if (BASE/'bundle/win-unpacked/resources'/rel).exists() else changes.setdefault(rel,{'base':None,'before':None})
    write(rel,(ROOT/rel).read_text(encoding='utf-8'))

def stage_dsh():
    overlay('engine/core/shared_dsh_tasks.py')
    rel='engine/core/desktop_background_tasks.py';s=source(rel)
    s=replace(s,'import copy\n','import copy\nimport re\n')
    s=replace(s,'_TERMINAL = {"completed", "failed", "cancelled", "interrupted"}',
        '_TERMINAL = {"completed", "failed", "cancelled", "interrupted", "unknown"}')
    s=replace(s,'        self._initialized = False','        self._initialized = False\n        self._source_index = {}')
    s=replace(s,'            rows = saved.get("tasks", []) if isinstance(saved, dict) else []',
        '            rows = saved.get("tasks", []) if isinstance(saved, dict) else []\n            self._source_index=dict(saved.get("source_index",{})) if isinstance(saved,dict) else {}')
    start=s.index('            row["error"] = "应用上次退出时任务仍在执行；')
    end=s.index('        self._initialized = True',start)
    original_restart=s[start:end]
    s=s[:start]+'''            if row.get('owner_scope') or row.get('origin')=='desktop_readonly':
                row["error"] = "应用上次退出时任务仍在执行；当前结果未知，本次不连接、取消或自动续跑，请在DSH核对。"
                continue
'''+original_restart+s[end:]
    s=replace(s,'            "cancel_acknowledged": bool(row.get("cancel_acknowledged")),', '''            "cancel_acknowledged": bool(row.get("cancel_acknowledged")),
            "origin": row.get("origin") if row.get("origin") in {"desktop","qq_private","desktop_readonly"} else "legacy_unassigned",
            "owner_scope": str(row.get("owner_scope") or ""),
            "result_truncated": bool(row.get("result_truncated")),
            "cancel_owner": "original_approval" if row.get("origin")=="desktop_readonly" else "task_manager",
''')
    s=replace(s,'jsonstore.dump(self.path, {"version": 1, "tasks": rows})',
        'jsonstore.dump(self.path, {"version": 1, "tasks": rows, "source_index": self._source_index})')
    s=replace(s,'    async def status(self, force: bool = False) -> dict:','    async def status(self, force: bool = False, owner_scope: str = "") -> dict:')
    s=replace(s,'        public_rows = copy.deepcopy(rows)',
        '        if owner_scope:rows=[r for r in sorted(self.tasks.values(),key=lambda r:r["created_at"],reverse=True) if r.get("owner_scope")==owner_scope or not r.get("owner_scope")][:8]\n        public_rows = copy.deepcopy(rows)')
    s=replace(s,'    async def submit(self, prompt: str, confirmed: bool, scope_acknowledged: bool) -> dict:',
        '    async def submit(self, prompt: str, confirmed: bool, scope_acknowledged: bool, *, owner_scope: str = "") -> dict:')
    s=replace(s,'        await self.initialize()\n        text = str(prompt or "").strip()',
        '        await self.initialize()\n        if owner_scope and not re.fullmatch(r"desktop:local-user:persona:p_[a-f0-9]{8}",owner_scope):return {"ok":False,"error":"角色来源未确认"}\n        text = str(prompt or "").strip()')
    s=replace(s,'                "cancel_requested": False,',
        '                "origin":"desktop","owner_scope":owner_scope,"result_truncated":False,\n                "cancel_requested": False,')
    s=replace(s,'                row["result"] = str(result or "")[:_MAX_RESULT]',
        '                row["result"] = str(result or "")[:_MAX_RESULT]\n                row["result_truncated"] = len(str(result or ""))>_MAX_RESULT')
    s=replace(s,'                row["status"] = "failed"\n                row["error"] = str(exc)[:1000] or "DSH 任务失败。"',
        '                row["status"] = "unknown"\n                row["error"] = "没有取得确定的DSH结果；未自动重跑，请在原会话核对。"')
    s=replace(s,'    async def shutdown(self) -> None:', '''    async def register_qq(self,task_id,owner_scope,prompt):
        """Register ONLY; original approved QQ handler still executes locally."""
        await self.initialize()
        if (not re.fullmatch(r'[a-f0-9]{32}',task_id or '')
                or not re.fullmatch(r'desktop:local-user:persona:p_[a-f0-9]{8}',owner_scope or '')
                or type(prompt)is not str or not prompt.strip() or len(prompt)>_MAX_PROMPT):
            return {'created':False,'status':'invalid_source'}
        async with self._lock:
            if self._store_error:return {'created':False,'status':'storage_unknown'}
            if task_id in self._source_index or task_id in self.tasks:
                return {'created':False,'status':self.tasks.get(task_id,{}).get('status','already_recorded')}
            if len(self._source_index)>=10000:return {'created':False,'status':'source_capacity'}
            if any(r['status'] in _ACTIVE for r in self.tasks.values()):return {'created':False,'status':'inflight'}
            now=time.time()
            row=self._clean_record({'id':task_id,'prompt':prompt,'scope':str(config.DSH_CWD or ''),
                'origin':'qq_private','owner_scope':owner_scope,'status':'queued','created_at':now,'updated_at':now})
            self.tasks[task_id]=row;self._source_index[task_id]=owner_scope;self._persist()
            if self._store_error:return {'created':False,'status':'storage_unknown'}
            return {'created':True,'status':'queued','task_id':task_id}

    def attach_qq_session(self,task_id,session):
        row=self.tasks.get(task_id)
        if (not row or row.get('origin')!='qq_private' or row['status']!='queued'
                or getattr(session,'namespace',None)!='qq-dsh'):raise ValueError('original_qq_session_required')
        self.sessions[task_id]=session
        row.update(status='running',session_id=str(session.session_id),updated_at=time.time());self._persist()
        if self._store_error:raise ValueError('task_record_unconfirmed')

    async def external_progress(self,task_id,progress):
        row=self.tasks.get(task_id)
        if not row or row.get('origin')!='qq_private' or row['status'] not in _ACTIVE:return
        if type(progress)is not dict:return
        row['progress']={'elapsed':max(0,int(progress.get('elapsed') or 0)),
            'tool':str(progress.get('tool') or '')[:100],'tool_count':max(0,int(progress.get('tool_count') or 0)),
            'text':str(progress.get('text') or '')[:_MAX_PROGRESS]}
        if time.time()-self._last_saved_at.get(task_id,0)>=10:
            row['updated_at']=time.time();self._persist();self._last_saved_at[task_id]=time.time()

    async def external_finish(self,task_id,status,*,result=''):
        row=self.tasks.get(task_id)
        if (not row or row.get('origin') not in {'qq_private','desktop_readonly'} or row['status'] not in _ACTIVE
                or status not in _TERMINAL):return {'status':'not_current'}
        row.update(status=status,result=str(result or '')[:_MAX_RESULT],result_truncated=len(str(result or ''))>_MAX_RESULT,
            error='' if status=='completed' else '没有确认完成；未自动重跑，请核对原DSH会话。',updated_at=time.time())
        self._persist();self.sessions.pop(task_id,None)
        # QQ sessions retain original same-role work continuity; never release a desktop session by a QQ record id.
        return {'status':'storage_unknown' if self._store_error else status}

    async def register_readonly(self,task_id,owner_scope,prompt):
        """Record-only adapter AFTER original native approval and broker checks."""
        await self.initialize()
        if (not re.fullmatch(r'[a-f0-9]{32}',task_id or '')
                or owner_scope and not re.fullmatch(r'desktop:local-user:persona:p_[a-f0-9]{8}',owner_scope)
                or type(prompt)is not str or not prompt.strip() or len(prompt)>_MAX_PROMPT):
            return {'created':False,'status':'invalid_source'}
        async with self._lock:
            if self._store_error:return {'created':False,'status':'storage_unknown'}
            if task_id in self._source_index or task_id in self.tasks:return {'created':False,'status':'already_recorded'}
            if len(self._source_index)>=10000:return {'created':False,'status':'source_capacity'}
            now=time.time()
            self.tasks[task_id]=self._clean_record({'id':task_id,'prompt':prompt,'scope':str(config.DSH_CWD or ''),
                'origin':'desktop_readonly','owner_scope':owner_scope,'status':'running','created_at':now,'updated_at':now})
            self._source_index[task_id]=owner_scope;self._persist()
            return {'created':not bool(self._store_error),'status':'storage_unknown' if self._store_error else 'running'}

    async def shutdown(self) -> None:''')
    s=replace(s,'        row["cancel_requested"] = True',
        '        if row.get("origin")=="desktop_readonly":return {"ok":False,"error":"请从原检查进度取消；任务记录不增加本机执行权限。"}\n        row["cancel_requested"] = True')
    write(rel,s)
    rel='engine/core/r24_dsh.py';s=source(rel)
    s=replace(s,"async def model(body):\n    broker,pinned=TASKS[body['token']]",
        "async def model(body):\n    from . import shared_dsh_tasks\n    shared_dsh_tasks.readonly_guard(body['token'])\n    broker,pinned=TASKS[body['token']]")
    s=replace(s,"    if 'facts' in body:\n        facts=body['facts']",
        "    if 'facts' in body:\n        from . import shared_dsh_tasks\n        shared_dsh_tasks.readonly_guard(token)\n        facts=body['facts']")
    s=replace(s,"    TASKS.pop(token,None)\n    CONTEXTS.pop(token,None)",
        "    from . import shared_dsh_tasks\n    await shared_dsh_tasks.readonly_finish(token,'completed' if 'facts' in body else 'unknown',summary if 'facts' in body else '')\n    TASKS.pop(token,None)\n    CONTEXTS.pop(token,None)")
    s=replace(s,"async def shutdown():\n    await asyncio.gather",
        "async def shutdown():\n    from . import shared_dsh_tasks\n    await shared_dsh_tasks.readonly_close()\n    await asyncio.gather")
    s=replace(s,"                return begin(body) if action=='begin' else await (model(body) if action=='model' else finish(body))", """                if action=='begin':
                    result=begin(body)
                    from . import shared_dsh_tasks
                    try:await shared_dsh_tasks.readonly_start(body,result,SCOPE_RESOLVER(body['context']['persona_id']))
                    except Exception:
                        await finish({'token':result['token']})
                        raise
                    return result
                return await (model(body) if action=='model' else finish(body))""")
    s=replace(s,"            except Exception:\n                return JSONResponse({'ok':False,'error':'dsh_task_denied_or_failed'},status_code=400)",
        "            except Exception:\n                from . import shared_dsh_tasks\n                if isinstance(body,dict):await shared_dsh_tasks.readonly_finish(body.get('token'),'unknown')\n                return JSONResponse({'ok':False,'error':'dsh_task_denied_or_failed'},status_code=400)")
    write(rel,s)
    rel='engine/core/dsh.py';s=source(rel)
    s=replace(s,'def session_for(chat_key: str) -> DshSession:\n',
        'def session_for(chat_key: str) -> DshSession:\n    from . import shared_dsh_tasks\n    linked=shared_dsh_tasks.session_for(chat_key)\n    if linked is not None:return linked\n')
    s=replace(s,'def reset(chat_key: str) -> None:\n',
        'def reset(chat_key: str) -> None:\n    from . import shared_dsh_tasks\n    chat_key=shared_dsh_tasks.session_key(chat_key) or chat_key\n')
    s=replace(s,'def mark_pending(chat_key: str, session_id: str, preview: str) -> str:',
        'def mark_pending(chat_key: str, session_id: str, preview: str, *, shared_task_id=None) -> str:')
    # Only a new linked task can carry the no-auto-recovery mark; legacy untouched.
    # Inspect the precise pending row anchor, never replace an entire original function.
    begin=s.index('def mark_pending(');end=s.index('\ndef clear_pending',begin)
    piece=s[begin:end]
    # Add metadata to the same original pending row after append.
    anchor='        _save_pending(items)'
    piece=replace(piece,anchor,'''        if shared_task_id is not None:
            if not re.fullmatch(r'[a-f0-9]{32}',shared_task_id):raise DshError('invalid shared task source')
            items[-1]['shared_task_id']=shared_task_id
'''+anchor)
    s=s[:begin]+piece+s[end:]
    # Recovery of shared tasks is a result-inspection issue, never automatic resend.
    begin=s.index('async def recover_pending(');end=s.index('\ndef _slot(',begin)
    piece=s[begin:end]
    marker='    for rec in items:'
    piece=replace(piece,marker,marker+"\n        if rec.get('shared_task_id'):\n            keep.append(rec);continue  # Shared registry retains unknown/completed state; no auto send.")
    s=s[:begin]+piece+s[end:]
    write(rel,s)
    rel='engine/plugins/dsh_bridge.py';s=source(rel)
    s=replace(s,'async def handle_bridge(ctx) -> None:\n',
        'async def handle_bridge(ctx) -> None:\n    from core import shared_dsh_tasks\n    shared_dsh_tasks.capture(ctx)\n')
    s=replace(s,'    session = dsh.session_for(chat_key)\n    progress: dict = {}',
        '''    from core import shared_dsh_tasks
    try:shared_task_id=await shared_dsh_tasks.start(ctx,prompt)
    except shared_dsh_tasks.TaskNotStarted:
        await ctx.finish("这条任务已有记录或来源未确认；没有重新执行，请在任务记录核对。")
        return
    session = dsh.session_for(chat_key)
    shared_dsh_tasks.attach(shared_task_id,session)
    progress: dict = {}''')
    s=replace(s,'        progress.update(p)','        progress.update(p)\n        await shared_dsh_tasks.progress(shared_task_id,p)')
    s=replace(s,'dsh.mark_pending(chat_key, session.session_id, prompt)',
        'dsh.mark_pending(chat_key, session.session_id, prompt,shared_task_id=shared_task_id)')
    s=replace(s,'    except dsh.DshCancelled as e:\n        files.forget',
        "    except dsh.DshCancelled as e:\n        await shared_dsh_tasks.finish(shared_task_id,'cancelled')\n        files.forget")
    s=replace(s,'    except dsh.DshError as e:\n        files.forget',
        "    except dsh.DshError as e:\n        await shared_dsh_tasks.finish(shared_task_id,'unknown')\n        files.forget")
    s=replace(s,'    except asyncio.CancelledError:\n        task.cancel()\n        raise',
        "    except asyncio.CancelledError:\n        await shared_dsh_tasks.finish(shared_task_id,'interrupted')\n        task.cancel()\n        raise\n    except Exception:\n        await shared_dsh_tasks.finish(shared_task_id,'unknown')\n        raise")
    s=replace(s,'    dsh.clear_pending(pending_id)        # 拿到结果了，不用补发',
        "    await shared_dsh_tasks.finish(shared_task_id,'completed' if answer else 'unknown',result=answer or '')\n    dsh.clear_pending(pending_id)        # 拿到结果了，不用补发")
    s=replace(s,"async def handle_progress(ctx) -> None:\n", """async def handle_progress(ctx) -> None:
    from core import shared_dsh_tasks,send
    shared=shared_dsh_tasks.qq_status(ctx)
    if shared is not None:
        await ctx.finish(send.qq_text(shared))
        return
""")
    s=replace(s,'async def _drain_live_attachments(ctx, chat_key: str) -> None:\n',
        'async def _drain_live_attachments(ctx, chat_key: str) -> None:\n    from core import shared_dsh_tasks\n    shared_dsh_tasks.capture(ctx)\n')
    begin=s.index('async def _drain_live_attachments(');end=s.index('\ndef _schedule_live_followup',begin)
    part=s[begin:end]
    part=replace(part,'    session = dsh.session_for(chat_key)','    session = None\n    followup_id=None')
    part=replace(part,'    try:\n        while True:',
        '    try:\n        shared_dsh_tasks.verify(ctx)\n        session=dsh.session_for(chat_key)\n        while True:')
    part=replace(part,'            try:\n                answer = await session.ask(prompt, image_urls or None,',
        '            followup_id=await shared_dsh_tasks.start(ctx,prompt,followup=True)\n            shared_dsh_tasks.attach(followup_id,session)\n            shared_dsh_tasks.verify(ctx)\n            try:\n                answer = await session.ask(prompt, image_urls or None,')
    part=replace(part,'            except dsh.DshCancelled:\n',
        "            except dsh.DshCancelled:\n                await shared_dsh_tasks.finish(followup_id,'cancelled')\n")
    part=replace(part,'            except dsh.DshError as e:\n',
        "            except dsh.DshError as e:\n                await shared_dsh_tasks.finish(followup_id,'unknown')\n")
    part=replace(part,'            current_queued = []',
        "            await shared_dsh_tasks.finish(followup_id,'completed' if answer else 'unknown',result=answer or '')\n            followup_id=None\n            current_queued = []")
    part=replace(part,'    except asyncio.CancelledError:\n        raise',
        "    except asyncio.CancelledError:\n        await shared_dsh_tasks.finish(followup_id,'interrupted')\n        raise")
    part=replace(part,'\n    except Exception as e:  # noqa: BLE001\n', """
    except shared_dsh_tasks.TaskNotStarted:
        reschedule=False
        if current_queued:files.remember(key,current_queued)
        await ctx.send("补收任务的来源或前次结果尚未确认，附件已保留；没有自动重试，请手动核对。")
    except Exception as e:  # noqa: BLE001
""")
    part=replace(part,'\n    except Exception as e:  # noqa: BLE001\n',
        "\n    except Exception as e:  # noqa: BLE001\n        await shared_dsh_tasks.finish(followup_id,'unknown')\n")
    part=replace(part,'        reschedule = failures < 3',
        '        reschedule = failures < 3 and not shared_dsh_tasks.managed(ctx)')
    s=s[:begin]+part+s[end:]
    s=replace(s,'def _schedule_live_followup(ctx, chat_key: str) -> None:\n',
        'def _schedule_live_followup(ctx, chat_key: str) -> None:\n    from core import shared_dsh_tasks\n    shared_dsh_tasks.capture(ctx)\n')
    s=replace(s,'🧠 转给 DSH 了，稍等…','🧠 收到，正在准备任务…')
    s=replace(s,'，转给 DSH 了，稍等…','，正在准备任务…')
    write(rel,s)
    rel='engine/plugins/desktop_app.py';s=source(rel)
    s=replace(s,'    return await desktop_background_tasks.manager.status(force=force)',"""    pid=request.query_params.get('persona_id','')
    if pid and not re.fullmatch(r'p_[a-f0-9]{8}',pid):return _error('角色来源无效',400)
    return await desktop_background_tasks.manager.status(force=force,owner_scope='desktop:local-user:persona:'+pid if pid else '')""")
    s=replace(s,'        prompt_text, confirmed, scope_acknowledged,\n    )',"""        prompt_text, confirmed, scope_acknowledged,
        owner_scope='desktop:local-user:persona:'+body['owner_persona_id'] if re.fullmatch(r'p_[a-f0-9]{8}',str(body.get('owner_persona_id') or '')) else '',
    )""")
    write(rel,s)
    rel='desktop/ipc-napcat-background.js';s=source(rel)
    s=replace(s,"return requestApi('/app/api/background/status' + (force ? '?refresh=1' : ''));",
        "const pid=require('./r28-host-view').current().personaId;\n    return requestApi('/app/api/background/status' + (force ? '?refresh=1' : '?refresh=0')+(/^p_[a-f0-9]{8}$/.test(pid||'')?'&persona_id='+pid:''));")
    s=replace(s,"body: JSON.stringify({ prompt, confirmed: true, scope_acknowledged: true })",
        "body: JSON.stringify({ prompt, confirmed: true, scope_acknowledged: true, owner_persona_id:require('./r28-host-view').current().personaId })")
    write(rel,s)

    rel='ui/app.js';s=source(rel)
    s=replace(s,"completed: '已完成', failed: '失败', cancelled: '已取消', interrupted: '中断待核对',",
        "completed: '已有结果', failed: '失败', cancelled: '已取消', interrupted: '中断待核对', unknown: '结果未知',")
    s=replace(s,"旧版 DSH 任务 ·","DSH 共用任务 ·")
    s=replace(s,"    task.result ?", "    '来源：'+(task.origin==='qq_private'?'本人QQ私聊':task.origin==='desktop_readonly'?'桌面原批准检查':task.origin==='desktop'?'桌面':'旧未归属'),\n    task.result ?")
    s=replace(s,"  cancel.hidden = !active;","  cancel.hidden = !active || task.cancel_owner==='original_approval';")
    s=replace(s,"    task.error && task.status", "    task.result_truncated?'（此处超过原存储上限；完整结果请核对原DSH会话）':'',\n    task.error && task.status")
    s=replace(s,"['completed', 'failed', 'cancelled', 'interrupted'].includes(task.status)",
        "['completed', 'failed', 'cancelled', 'interrupted', 'unknown'].includes(task.status)")
    write(rel,s)

def stage_relation():
    overlay('engine/core/relation_owner.py')
    rel='engine/core/relation.py';s=source(rel)
    s=replace(s,'def _find(data: dict, conv: str, persona: str, user: str) -> dict | None:\n',
        'def _find(data: dict, conv: str, persona: str, user: str) -> dict | None:\n    from . import relation_owner\n    shared=relation_owner.lookup(data,conv,persona,user)\n    if shared is not None:return shared\n')
    s=replace(s,'def _save() -> None:\n    try:', '''def _save() -> None:
    data=_load()
    if any(r.get('status')=='active' for r in (data.get('owner_relations') or {}).values()):
        from . import relation_owner
        try:
            relation_owner.observe_legacy(data)
            data['version']=2;jsonstore.dump(FILE,data,indent=2)
        except Exception:
            reload()
            raise
        return
    try:''')
    s=replace(s,'                      arousal: int = 0) -> dict:',
        '                      arousal: int = 0, *, event_id: str = "") -> dict:')
    start=s.index('def apply_model_delta(');at=s.index('    from . import runtime',start)
    s=s[:at]+'''    from . import relation_owner
    common=relation_owner.qq_update(_load(),conv,persona,user,event_id,
        {'affection':affection,'trust':trust,'mood':mood,'arousal':arousal})
    if common is not None:return common
'''+s[at:]
    for function in ('def reset(conv:', 'def reset_conv(conv:'):
        start=s.index(function);at=s.index('    data = _load()',start)
        if function=='def reset(conv:':
            prefix="""    from . import relation_owner
    if relation_owner.reset_alias(_load(),conv,persona,user):return True
"""
        else:
            prefix="""    # Canonical adoption keeps both source archives; bulk deletion must be explicit.
    from . import relation_owner
    for scope,node in (_load().get('owner_relations') or {}).items():
        if node.get('status')=='active' and (conv==scope or any(k[0]==conv for k in node.get('source_keys',[]))):
            raise ValueError('共用关系请按指定记录重置；整会话删除未执行，原备份和新事件保留')
"""
        s=s[:at]+prefix+s[at:]
    s=replace(s,'    for r in _load()["records"]:', '    from . import relation_owner\n    for r in relation_owner.view_records(_load(),conv,persona):')
    s=replace(s,'    for r in data["records"]:\n        moved = _decay_mood(r, now)',
        '    from . import relation_owner\n    for r in data["records"]:\n        if relation_owner.archived_source(data,r):continue\n        moved = _decay_mood(r, now)')
    s=replace(s,'        if idle_days > 14:','        if idle_days > 14 and not r.get("shared_owner"):')
    write(rel,s)

def stage_shared_history():
    rel='engine/core/persona_chat_context.py';s=source(rel)
    s=replace(s,'def _ordinary(row, pid, *, qq, now, max_age=MAX_AGE):',"""def _shared_proactive(row,pid,qq):
    meta=row.get('meta') or {}
    return bool(row.get('role')=='assistant' and isinstance(meta,dict)
        and meta.get('persona_id')==pid and re.fullmatch(r'[a-f0-9]{32}',str(meta.get('shared_proactive_event') or ''))
        and meta.get('shared_delivery')==('confirmed_qq' if qq else 'presented_desktop'))

def _ordinary(row, pid, *, qq, now, max_age=MAX_AGE):""")
    s=replace(s,'if row.get("role") not in {"user", "assistant"} or row.get("kind") not in _KINDS:',
        'if row.get("role") not in {"user", "assistant"} or (row.get("kind") not in _KINDS and not _shared_proactive(row,pid,qq)):')
    s=replace(s,'        if row["role"] == "user":\n            units.append([line])',
        '        if _shared_proactive(row,pid,qq):\n            units.append([line+" （主机已确认的主动接话，不是用户问题的答复）"]);previous_user=None\n        elif row["role"] == "user":\n            units.append([line])')
    write(rel,s)
    rel='engine/core/desktop_relation.py';s=source(rel)
    s=replace(s,'def _record(data: dict, identity: Identity) -> tuple[dict | None, str]:\n',
        'def _record(data: dict, identity: Identity) -> tuple[dict | None, str]:\n    from . import relation_owner\n    shared=relation_owner.canonical(data,identity)\n    if shared is not None:return shared,"shared"\n')
    s=replace(s,'history_turn: list | None = None, user_text: str = "", evidence_allowed: bool = False) -> dict:',
        'history_turn: list | None = None, user_text: str = "", evidence_allowed: bool = False,\n           relation_origin: str = "desktop", relation_turn_id: str = "") -> dict:')
    s=replace(s,'        data = copy.deepcopy(relation._load())\n        if identity.scope == "desktop:local-user" and valid_reply:',
        '''        data = copy.deepcopy(relation._load())
        from . import relation_owner
        if not relation_owner.new_event(data,identity,relation_origin,request_id):raise RequestConflict("此互动已入账；没有重复增长")
        shared_valid_turn=relation_owner.new_turn(data,identity,relation_origin,relation_turn_id or request_id)
        if identity.scope == "desktop:local-user" and valid_reply:''')
    s=replace(s,'event=event, valid_turn=len(events) < stage_growth.MAX_EVENTS, now=time.time())',
        'event=event, valid_turn=len(events) < stage_growth.MAX_EVENTS and shared_valid_turn, now=time.time())')
    s=replace(s,'            row["growth_revision"] = int(row.get("growth_revision", 0)) + 1',
        '            row["growth_revision"] = int(row.get("growth_revision", 0)) + 1\n            relation_owner.record_event(data,identity,relation_origin,request_id,relation_turn_id or request_id)')
    start=s.index('def shared_settings(');end=s.index('\ndef set_shared_settings',start)
    part=s[start:end]
    part=replace(part,'from . import persona_memory_link','from . import persona_memory_link,relation_owner')
    part=replace(part,"'status':'not_linked','value_state':'unchanged'","'status':'not_linked','numeric':relation_owner.status(identity,data),'value_state':'unchanged'")
    part=replace(part,"'revision':revision,'value_state':'separate_values_preserved','configured':configured",
        "'revision':revision,'value_state':'single_owner_record' if relation_owner.status(identity,data)['status']=='active' else 'separate_values_preserved','numeric':relation_owner.status(identity,data),'configured':configured")
    s=s[:start]+part+s[end:]
    write(rel,s)

def stage_relation_management():
    rel='engine/plugins/console.py';s=source(rel)
    s=replace(s,"if body.get('action') in {'shared_get','shared_save'}:",
        "if body.get('action') in {'shared_get','shared_save','shared_adopt','shared_rollback'}:")
    s=replace(s,"action=body['action'];required={'action','persona_id'}|({'mode','enabled','revision'} if action=='shared_save' else set())",
        "action=body['action'];required={'action','persona_id'}|({'mode','enabled','revision'} if action=='shared_save' else {'baseline','revision','confirmed'} if action=='shared_adopt' else {'target','revision','confirmed'} if action=='shared_rollback' else set())")
    s=replace(s,"            if action=='shared_get':return JSONResponse({'ok':True,'settings':desktop_relation.shared_settings(identity)})",
        """            if action=='shared_get':return JSONResponse({'ok':True,'settings':desktop_relation.shared_settings(identity)})
            if action in {'shared_adopt','shared_rollback'}:
                from core import relation_owner
                if body['confirmed'] is not True:raise ValueError('explicit_confirmation_required')
                if action=='shared_adopt':
                    if body['baseline']!='desktop':raise ValueError('reviewed_desktop_baseline_only')
                    result=relation_owner.activate(identity,'desktop',body['revision'])
                else:
                    if body['target']!='desktop':raise ValueError('reviewed_desktop_rollback_only')
                    result=relation_owner.rollback(identity,'desktop',body['revision'])
                return JSONResponse({'ok':True,**result,'settings':desktop_relation.shared_settings(identity)})""")
    write(rel,s)
    rel='engine/webadmin/index.html';s=source(rel)
    s=replace(s,"    c.appendChild(box);\n  }\n  const editor=el('details',{},[desktopLink]);", """    const numbers=value.numeric||{},numericNote=el('p',{class:'msg'});
    numericNote.textContent=numbers.status==='active'
      ? '数值已共用；好感 '+numbers.values.affection+' / 信任 '+numbers.values.trust+'；迁移后事件 '+numbers.post_events+'。原记录备份保留。'
      : numbers.status==='rolled_back'?'已回退到原桌面记录，并保留迁移后互动；再次迁移需另行核对。':'数值尚未迁移；先核对起点，不相加、不按最大值或不完整历史重算。';
    box.appendChild(numericNote);
    const operation=numbers.status==='active'?'shared_rollback':'shared_adopt';
    if(numbers.status==='active'&&numbers.desktop_rollback_available || numbers.status==='separate'&&numbers.sources?.desktop?.present){
      const apply=el('button',{class:'btn',html:operation==='shared_adopt'?'采用桌面数值并保留原件':'回退到桌面并保留新互动',onclick:async()=>{
        if(apply.disabled)return;
        const values=operation==='shared_adopt'?numbers.sources.desktop.values:numbers.values;
        if(!confirm('角色：'+(role.name||role.persona_id)+'\\n以桌面记录为目标：好感 '+values.affection+'，信任 '+values.trust+'。\\n'+(operation==='shared_adopt'?'只选择这一份基准；原桌面/QQ记录归档，未来两端共用同一条关系。':'将当前数值和迁移后事件保留到原桌面记录；另一份旧记录保留。回退候选前应先完成本操作。')+'\\n不清空聊天或记忆，不重新发送消息。'))return;
        apply.disabled=true;
        try{const result=await api('relation',{action:operation,persona_id:role.persona_id,revision:numbers.revision,confirmed:true,
          ...(operation==='shared_adopt'?{baseline:'desktop'}:{target:'desktop'})});
          numericNote.textContent=result.ok?'已按指定基准保存；请刷新核对。':result.error||'结果未确认；未自动重试。';
          if(result.ok){window.parent.postMessage({type:'whale-management-changed'},'*');setTimeout(refresh,100);}
        }catch{numericNote.textContent='结果未确认；请刷新核对，未自动重试。';}
      }});
      box.appendChild(apply);
    }
    c.appendChild(box);
  }
  const editor=el('details',{},[desktopLink]);""")
    s=replace(s,"QQ 会话关系（与桌面分账）","QQ 会话关系（本人同角色按共同设置，其它保持隔离）")
    s=replace(s," 好感等既有数值仍分别保留，未相加、覆盖或迁移。",
        " 数值状态见下方；模式保存本身不迁移数值。")
    write(rel,s)
    rel='engine/plugins/relation_cmd.py';s=source(rel)
    s=replace(s,"    conv, persona, user = _who(ctx)\n    if relation.mode_of",
        "    conv, persona, user = _who(ctx)\n    pinned=ctx.state.get('chat_persona_id')\n    if pinned and (personas.for_scope(conv,'') or {}).get('id')!=pinned:return\n    if relation.mode_of")
    s=replace(s,'    relation.apply_model_delta(conv, persona, user, **kw)',"""    source=str(getattr(ctx.event,'message_id',''))
    event_id=source+':'+('_'.join(sorted(kw)))
    relation.apply_model_delta(conv, persona, user, event_id=event_id, **kw)""")
    write(rel,s)

def main():
    for rel in ('engine/core/desktop_proactive_outbox.py','engine/core/shared_proactive.py'):overlay(rel)
    rel='engine/core/r28_runtime.py';s=source(rel)
    s=replace(s,"self.consents={};self.permits={};self._view_lease=None","self.consents={};self.permits={};self._view_lease=None\n        self._shared_tasks=set();self._shared_closed=False")
    s=replace(s,"        slot['updated']=now\n        try:jsonstore.dump(chatlog.FILE,data,indent=None)", """        if candidate.get('destination')=='desktop':
            slot['messages'][-1]['meta'].update(persona_id=identity.persona_id,
                shared_proactive_event=event_id,shared_delivery='presented_desktop')
        slot['updated']=now
        try:jsonstore.dump(chatlog.FILE,data,indent=None)""")
    s=replace(s,"def update_view(self,identity,epoch,visible,chatting):","def update_view(self,identity,epoch,visible,chatting,focused=False):")
    s=replace(s,"if type(epoch)is not int or epoch<0 or type(visible)is not bool or type(chatting)is not bool:raise ValueError('invalid_view')",
        "if type(epoch)is not int or epoch<0 or any(type(v)is not bool for v in (visible,chatting,focused)):raise ValueError('invalid_view')")
    s=replace(s,"self.view=dict(personaId=p.persona,viewEpoch=epoch,visible=visible,chatting=chatting,seen=self.clock())",
        "self.view=dict(personaId=p.persona,viewEpoch=epoch,visible=visible,chatting=chatting,focused=focused and visible,seen=self.clock())")
    s=replace(s,"    def status(self,identity):\n        p=", """    def status(self,identity):
        from . import shared_proactive
        policy=shared_proactive.policy(self,identity)
        if policy is not None:
            return {'ok':True,'personaId':identity.persona_id,'build_revision':BUILD_REVISION,
                'policy':policy,'candidate_provider':'shared_current_model',
                'generation':{'runtime_permit':False,'shared_owner':True},
                'reminderNarration':self.narrator.status(identity),
                'note':'本人同角色共用原主动服务；仅在场桌面优先，否则原授权QQ私聊；回执不代表已读。'}
        p=""")
    s=replace(s,"    def configure_generation(self,identity,enabled):\n        p=", """    def configure_generation(self,identity,enabled,policy=None):
        from . import shared_proactive
        if shared_proactive.peer(self,identity) is not None:
            return shared_proactive.configure(self,identity,enabled,policy)
        if policy is not None:raise ValueError('shared_owner_required')
        p=""")
    s=replace(s,"    def activity(self,identity):\n        p=", """    def activity(self,identity):
        from . import shared_proactive
        shared_proactive.activity(self,identity)
        p=""")
    s=replace(s,"    def lifecycle(self,identity,reason,source_id):\n        p=", """    def lifecycle(self,identity,reason,source_id):
        from . import shared_proactive
        shared_proactive.activity(self,identity)
        p=""")
    s=replace(s,"    def pending(self,identity):\n        return", """    def pending(self,identity):
        from . import shared_proactive
        if shared_proactive.peer(self,identity) is not None:
            return {'ok':True,'items':shared_proactive.pending(self,identity)}
        return""")
    s=replace(s,"    def acknowledge(self,identity,event_id):\n        p=", """    def acknowledge(self,identity,event_id):
        from . import shared_proactive
        if shared_proactive.peer(self,identity) is not None:
            return shared_proactive.acknowledge(self,identity,event_id)
        p=""")
    s=replace(s,"    async def tick(self,identity):\n        p=", """    async def tick(self,identity):
        from . import shared_proactive
        if shared_proactive.peer(self,identity) is not None:
            return {'ok':True,**await shared_proactive.tick(self,identity)}
        p=""")
    s=replace(s,"        _daily.generator.activity(r27_daily_host.principal(identity),channel='qq_private'",
        "        from . import shared_proactive\n        shared_proactive.activity(_daily,identity)\n        _daily.generator.activity(r27_daily_host.principal(identity),channel='qq_private'")
    s=replace(s,"            await _daily.narrator.close()",
        "            from . import shared_proactive\n            await shared_proactive.close(_daily)\n            await _daily.narrator.close()")
    s=replace(s,"            if type(body)is not dict or set(body)!=fields:raise ValueError('schema')",
        "            if type(body)is not dict or not (set(body)==fields or action=='view' and set(body)==fields|{'focused'} or action=='config' and set(body)==fields|{'policy'}):raise ValueError('schema')")
    s=replace(s,"return host.update_view(identity,body['viewEpoch'],body['visible'],body['chatting'])",
        "return host.update_view(identity,body['viewEpoch'],body['visible'],body['chatting'],body.get('focused',False))")
    s=replace(s,"return host.configure_generation(identity,body['enabled'])","return host.configure_generation(identity,body['enabled'],body.get('policy'))")
    write(rel,s)
    rel='engine/core/llm.py';s=source(rel)
    s=replace(s,'    receipt_raw=kw.get(\'receipt_raw\') is True',"""    proactive_raw=kw.get('proactive_raw') is True
    if 'proactive_raw' in kw and (not proactive_raw or not callable(kw.get('proactive_guard'))
            or model!=config.MODEL or type(kw.get('retry_limit'))is not int or kw['retry_limit']!=0
            or type(kw.get('max_tokens'))is not int or kw['max_tokens']!=config.MAX_TOKENS
            or kw.get('response_format')!={'type':'json_object'}
            or not set(kw)<={'proactive_raw','proactive_guard','retry_limit','max_tokens','response_format'}
            or _messages_have_image(messages)):
        raise LLMError('proactive_transport_contract')
    receipt_raw=kw.get('receipt_raw') is True""")
    s=replace(s,"    def assert_recipient():\n        if receipt_raw:", "    def assert_recipient():\n        if proactive_raw:kw['proactive_guard']()\n        if receipt_raw:")
    s=replace(s,"    expected_revision = kw.get(\"computer_configuration_revision\")",
        "    expected_revision = kw.get(\"computer_configuration_revision\")\n    pinned_headers=None")
    s=replace(s,"        if proactive_raw:kw['proactive_guard']()",
        "        if proactive_raw:\n            kw['proactive_guard']()\n            if pinned_headers is not None and _headers()!=pinned_headers:raise LLMError('proactive_recipient_changed')")
    # Same sanitization/raw metadata as original narration, without its permit.
    s=s.replace('policy is not None or receipt_raw','policy is not None or receipt_raw or proactive_raw')
    s=s.replace('kw.get("r24_raw") or receipt_raw:', 'kw.get("r24_raw") or receipt_raw or proactive_raw:')
    write(rel,s)
    rel='engine/plugins/proactive.py';s=source(rel)
    s=replace(s,"def _allowed(kind: str, tid: str) -> bool:\n    if _r28_linked_desktop_busy(kind, tid):",
        "def _allowed(kind: str, tid: str, *, shared=False) -> bool:\n    if not shared and _r28_linked_desktop_busy(kind, tid):")
    s=replace(s,"async def _compose(kind: str, tid: str) -> str:", "async def _compose(kind: str, tid: str, *, shared=False, guard=None) -> str:")
    s=replace(s,'    system += "\\n\\n" + tpl.replace("{now}", stamp).replace("{weekday}", _WEEK[now.weekday()])', """    if shared:
        if kind!='user' or not callable(guard):raise ValueError('shared_host_required')
        from core.shared_proactive import DECISION_TASK
        from core import persona_chat_context
        parts=prompt.source_of(memory=mem,context="\\n".join(x for x in extra if x),scope=hkey,mode=mode,is_group=False)['parts']
        excluded={'features','persona:marker_protocol','builtin:work','builtin:hybrid','builtin:companion'}
        system=''.join(p['text'] for p in parts if p['src'] not in excluded and not p.get('preview_only'))
        projected=persona_chat_context.for_qq(hkey,tid,persona_id=(personas.for_scope(hkey,'') or {}).get('id',''))
        system+=('\\n\\n'+projected if projected else '')+DECISION_TASK
    else:
        system += "\\n\\n" + tpl.replace("{now}", stamp).replace("{weekday}", _WEEK[now.weekday()])""")
    s=replace(s,"    # 注意：这个模型会先产出 reasoning，max_tokens 给小了正文会被挤成空", """    if shared:
        from core.shared_proactive import compose
        return await compose(messages,guard)
    # 注意：这个模型会先产出 reasoning，max_tokens 给小了正文会被挤成空""")
    # The original private scheduler and manual path delegate to the same host.
    at='async def bubble_now(kind: str, tid: str) -> str:'
    helper="""def _shared_identity(kind,tid):
    if kind!='user' or os.environ.get('WHALE_R28_UNIFIED')!='1':return None
    from core import r28_runtime,shared_proactive
    return shared_proactive.from_qq(r28_runtime.get_host(),kind,tid)


"""
    s=replace(s,at,helper+at)
    s=replace(s,'    """立刻冒一条（手动测试也走这里）。返回发出去的文本。"""\n',"""    """+'"""立刻冒一条（手动测试也走这里）。返回发出去的文本。"""'+"""
    linked=_shared_identity(kind,tid)
    if linked is not None:
        from core import r28_runtime
        result=await r28_runtime.get_host().tick(linked)
        return '共用主动状态：'+result['status']  # Host already chose one destination.
""")
    s=replace(s,'    for kind, tid in targets:\n        key = kind + ":" + tid',"""    for kind, tid in targets:
        try:linked=_shared_identity(kind,tid)
        except Exception:continue  # Uncertain original binding/host never enables legacy sends.
        if linked is not None:
            from core import r28_runtime
            await r28_runtime.get_host().tick(linked)
            continue  # No old next-time, compose, promise, sticker or second sender.
        key = kind + ":" + tid""")
    s=replace(s,'        _save()\n        await ctx.finish("🫧 好，以后我空闲时会随机找你聊两句。嫌烦就发「冒泡关闭」。")',"""        _save()
        linked=_shared_identity('user',uid)
        if linked is not None:
            from core import r28_runtime
            r28_runtime.get_host().configure_generation(linked,True)
        await ctx.finish("🫧 好，主动消息已开启；仍按静默、活动和原授权范围判断，不保证每次发送。")""")
    s=replace(s,'        _save()\n        await ctx.finish("🔇 关了，以后不主动找你了（你发消息我还是照回）。")',"""        _save()
        linked=_shared_identity('user',uid)
        if linked is not None:
            from core import r28_runtime
            r28_runtime.get_host().configure_generation(linked,False)
        await ctx.finish("🔇 关了，以后不主动找你了（你发消息我还是照回）。")""")
    s=replace(s,'entry_kind: str = "proactive") -> None:', 'entry_kind: str = "proactive", history_recorded: bool = False) -> None:')
    s=replace(s,'            chatlog.append(scope, "assistant", text, kind=entry_kind, defer=True)',
        '            if not history_recorded:chatlog.append(scope, "assistant", text, kind=entry_kind, defer=True)')
    write(rel,s)
    rel='desktop/r37-background.js';s=source(rel)
    s=replace(s,"visible: w.isVisible() === true && w.isMinimized?.() !== true, chatting: view.busy",
        "visible: w.isVisible() === true && w.isMinimized?.() !== true, chatting: view.busy,\n        focused: w.isFocused?.() === true && w.isVisible() === true && w.isMinimized?.() !== true && deps.locked() === false")
    write(rel,s)
    rel='desktop/r28-daily-ipc.js';s=source(rel)
    s=replace(s,"'cooldown_or_changed', 'budget_or_calls', 'blocked', 'discarded', 'unknown', 'not_authorized'",
        "'cooldown_or_changed', 'budget_or_calls', 'blocked', 'discarded', 'unknown', 'not_authorized', 'declined', 'presented'")
    s=replace(s,"visible: true, chatting: current.busy", "visible: true, chatting: current.busy,\n    focused: window()?.isFocused?.() === true && window()?.isMinimized?.() !== true && deps.systemScreenLocked === false")
    write(rel,s)
    rel='desktop/r37-native-consent.js';s=source(rel)
    s=replace(s,"keys==='enabled,personaId'","keys==='enabled,personaId' || purpose==='proactive' && keys==='enabled,personaId,policy'")
    s=replace(s,"  const limits=purpose==='receipt' ?", """  const policy=value.policy;
  if(policy && (Object.keys(policy).sort().join(',')!=='cooldown,idle,max_per_day,quiet_end,quiet_start'
    ||!Object.values(policy).every(Number.isSafeInteger)||policy.cooldown<10800||policy.cooldown>604800
    ||policy.idle<1800||policy.idle>604800||policy.max_per_day<1||policy.max_per_day>24
    ||policy.quiet_start<0||policy.quiet_start>23||policy.quiet_end<0||policy.quiet_end>23||policy.quiet_start===policy.quiet_end))return denied();
  if(Object.hasOwn(value,'policy') && !policy)return denied();
  const limits=purpose==='receipt' ?""")
    s=replace(s,'    if (value.enabled) {\n      const answer',"""    const state=await deps.requestApi('/app/api/r27/proactive/state?persona_id='+encodeURIComponent(pid),{timeoutMs:10000});
    if(!active() || state?.ok!==true || state.personaId!==pid)return denied();
    const shared=state.policy?.sharedOwner===true;
    if(policy && !shared)return denied();
    if (value.enabled && !shared) {
      const answer""")
    s=replace(s,"visible: true, chatting: false });", "visible: true, chatting: false,\n      focused:win.isFocused?.()===true && win.isMinimized?.()!==true && deps.systemScreenLocked===false });")
    s=replace(s,"personaId: pid, enabled: value.enabled, ...(limits?{limits:{...limits}}:{})",
        "personaId: pid, enabled: value.enabled, ...(policy?{policy:{...policy}}:{}), ...(limits?{limits:{...limits}}:{})")
    write(rel,s)
    rel='desktop/r27-daily-ipc.js';s=source(rel)
    s=replace(s,"runtimeAuthorized:raw.generation?.runtime_permit===true,",
        "runtimeAuthorized:raw.generation?.runtime_permit===true,sharedOwner:p.sharedOwner===true,...(p.sharedOwner===true?{commonPolicy:Object.fromEntries(['quiet_start','quiet_end','cooldown','idle','max_per_day'].map(k=>[k,p[k]]))}:{}),")
    s=replace(s,"{ok:true,eventId:r.eventId,status:r.status}:error();",
        "{ok:true,eventId:r.eventId,status:r.status,...((r.historyStatus==='recorded'||r.historyStatus?.status==='recorded')?{historyStatus:'recorded'}:{})}:error();")
    write(rel,s)
    rel='ui/r27-daily-ui.js';s=source(rel)
    s=replace(s,'configBusy=false,runtimeAuthorized=false;', 'configBusy=false,runtimeAuthorized=false,sharedOwner=false;')
    s=s.replace("executionState && enabled && !runtimeAuthorized?","sharedOwner?(enabled?'共用主动消息已开启；在场桌面优先，否则仅原授权QQ；回执不代表已读':'共用主动消息已关闭'):executionState && enabled && !runtimeAuthorized?")
    s=replace(s,"if(c.session)c.session.disabled=", "if(c.session){c.session.hidden=sharedOwner;c.session.disabled=")
    s=replace(s,"!PID.test(persona);\n  }}","!PID.test(persona);}\n  }}")
    s=s.replace('runtimeAuthorized=r.settings.runtimeAuthorized===true;', 'runtimeAuthorized=r.settings.runtimeAuthorized===true;sharedOwner=r.settings.sharedOwner===true;')
    s=s.replace('executionState && !runtimeAuthorized ||','executionState && !runtimeAuthorized && !sharedOwner ||')
    s=replace(s,"configBusy=false;runtimeAuthorized=false;", "configBusy=false;runtimeAuthorized=false;sharedOwner=false;")
    s=replace(s,"  async function configure(value){","  async function configure(value,policy){")
    s=replace(s,"host.configureProactive({personaId:pid,enabled:value})","host.configureProactive({personaId:pid,enabled:value,...(policy?{policy}:{})})")
    # Compact existing-settings editor; no duplicate panel, store or grant.
    s=replace(s,"    container.append(box);controls.add(", """    const pace=node('details'),paceTitle=node('summary','主动消息节奏'),paceStatus=node('p');
    const fields={};pace.append(paceTitle);
    for(const [key,title,defaultValue,min,max]of [['max_per_day','每天最多',2,1,24],['cooldown','间隔（分钟）',180,180,10080],['idle','聊天后安静（分钟）',30,30,10080],['quiet_start','静默起始小时',22,0,23],['quiet_end','静默结束小时',8,0,23]]){
      const label=node('label',title),input=node('input');input.type='number';input.min=min;input.max=max;input.value=String(defaultValue);fields[key]=input;label.append(input);pace.append(label);
    }
    const savePace=node('button','保存节奏');savePace.type='button';pace.append(savePace,paceStatus);box.append(pace);
    savePace.addEventListener('click',async()=>{
      const chosen=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,Number(v.value)]));
      chosen.cooldown*=60;chosen.idle*=60;
      paceStatus.textContent=await configure(enabled,chosen)?'已保存到共用主动设置；不改变QQ外发授权。':'设置未确认，请检查范围后刷新。';
    });
    pace.hidden=true;
    container.append(box);controls.add(""")
    s=replace(s,"testResult,session});","testResult,session,pace,fields});")
    s=replace(s,"box,toggle,status,resources,catalog,preview,resourceStatus,","box,toggle,status,limitation,resources,catalog,preview,resourceStatus,")
    s=replace(s,"c.toggle.checked=enabled;","c.pace.hidden=!sharedOwner;c.toggle.checked=enabled;")
    s=replace(s,"c.pace.hidden=!sharedOwner;",
        "c.pace.hidden=!sharedOwner;if(sharedOwner)c.limitation.textContent='与本人同角色QQ共用一次事件；当前模型与全局预算生效，QQ仍需原外发授权。';")
    s=replace(s,"epoch=r.settings.epoch;ready=", """epoch=r.settings.epoch;
      if(sharedOwner && r.settings.commonPolicy)for(const c of controls)for(const [k,input]of Object.entries(c.fields))input.value=String(r.settings.commonPolicy[k]/(['cooldown','idle'].includes(k)?60:1));
      ready=""")
    write(rel,s)
    stage_dsh()
    stage_relation()
    stage_shared_history()
    stage_relation_management()
    (OUT.parent/'stage-source-manifest.json').write_text(json.dumps({'scope':'source_only_not_candidate','files':changes},ensure_ascii=False,indent=2),encoding='utf-8')
    print('source-only files:',len(changes),'stage:',OUT)

if __name__=='__main__':main()
