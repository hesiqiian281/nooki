"""R28 candidate-only composition. No startup/network/private data access at import.
All live adapters are invoked only in the user's separately started R28 profile.
"""
from __future__ import annotations
import copy
import hashlib
import hmac
import json
import os
import re
import time
import uuid
from dataclasses import asdict
from pathlib import Path

from . import jsonstore, r27_daily_host, r26_capability_host
from .desktop_daily_delivery import Principal
from .r28_proactive_generation import ControlledGenerator, HostState, GenerationRequest, GenerationResult
from .r28_delivery_contract import UnifiedDesktopInbox, Context as Context, local_timezone_label as local_timezone_label

BUILD_REVISION='ph1-r28-unified-daily'
VIEW_TTL=45
GENERATION_VIEW_LEASE=135


def _hash(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,default=str).encode()).hexdigest()


def record_presented_history(identity,candidate):
    """One idempotent assistant event in the existing chat log, never memory.

    Normal chatlog.append swallows disk failures; a presentation receipt needs a
    durable write and cache rollback, as the existing desktop input path does.
    """
    from . import chatlog, config
    p=r27_daily_host.principal(identity)
    event_id=candidate.get('event_id');text=candidate.get('text')
    reminder=candidate.get('kind')=='reminder'
    meta_key='desktop_reminder_event' if reminder else 'desktop_proactive_event'
    if (not isinstance(event_id,str) or not re.fullmatch(r'[a-f0-9]{32}',event_id)
            or type(text)is not str or not text.strip() or len(text)>(1200 if reminder else 280)):
        raise ValueError('invalid_presented_event')
    if not getattr(config,'CHATLOG_ENABLED',False):return 'disabled'
    chatlog.flush()
    with chatlog._SAVE_LOCK:
        data=chatlog._load();slot=data.get(p.scope) or {}
        for row in slot.get('messages',[]):
            meta=row.get('meta') or {}
            if meta.get('desktop_message_id')==event_id:
                if (row.get('role')!='assistant' or row.get('content')!=text
                        or meta.get(meta_key)!=event_id):
                    raise ValueError('presented_event_conflict')
                return {'status':'recorded','messageId':event_id,'created':False} if reminder else 'recorded'
        if event_id in chatlog.recall_tombstones(slot):raise ValueError('presented_event_recalled')
        old=copy.deepcopy(data.get(p.scope));slot=chatlog._slot(p.scope)
        now=time.time()
        slot['messages'].append({'role':'assistant','content':text,'ts':now,'meta':{
            'desktop_message_id':event_id,meta_key:event_id,'desktop_memory_source':'ineligible'}})
        slot['updated']=now
        try:jsonstore.dump(chatlog.FILE,data,indent=None)
        except Exception:
            if old is None:data.pop(p.scope,None)
            else:data[p.scope]=old
            raise
    return {'status':'recorded','messageId':event_id,'created':True} if reminder else 'recorded'


def direct_local_reminder(source,args):
    """Narrow host eligibility after strict proposal parsing, not an intent fallback.

    The current authenticated desktop utterance itself must grant this exact
    first-person once action. Other phrasing keeps the existing review boundary.
    """
    if (type(source)is not str or type(args)is not dict or set(args)!={'when','text'}
            or not all(type(args[k])is str and args[k].strip() for k in args)):
        return False
    if re.search(r'QQ|微信|私聊|群聊|转告|发消息|每天|每周|每隔|每次|不要|不用|如果|假如|假设|转述|模拟|[“”「」\"\n]',source,re.I):
        return False
    value=source.strip().rstrip('。！!')
    when=args['when'].strip();task=args['text'].strip().rstrip('。！!')
    times={when}
    if when.endswith('后'):times.add(when[:-1])
    else:times.add(when+'后')
    prefix=r'(?:请|麻烦你?|帮我)?(?:在本机|在这台电脑上)?'
    for time_words in times:
        for task_words in {task,'去'+task}:
            if (re.fullmatch(prefix+re.escape(time_words)+r'(?:提醒我|叫我)'+re.escape(task_words),value)
                or re.fullmatch(prefix+r'提醒我(?:在)?'+re.escape(time_words)+re.escape(task_words),value)):
                return True
    return False


class DailyHost(r27_daily_host.Host):
    def __init__(self,root,*,builtin_root,builtin_manifest,clock=time.time,resolve_identity,
                 binding=lambda identity:None,provider=None,configured=lambda:False,model_snapshot=lambda:None,
                 resting=None,history_recorder=None):
        super().__init__(root,builtin_root=builtin_root,builtin_manifest=builtin_manifest,clock=clock)
        self.resolve_identity=resolve_identity;self.binding=binding;self.configured=configured;self.model_snapshot=model_snapshot
        self.resting=resting or (lambda identity:True)
        self.history_recorder=history_recorder or record_presented_history
        self.view={'personaId':'','viewEpoch':-1,'visible':False,'chatting':True,'seen':0}
        self.consents={};self.permits={};self._view_lease=None
        self.generator=ControlledGenerator(self.proactive,self.root/'generation-ledger.json',
            snapshot=self.snapshot,provider=provider,clock=clock)

    def binding_revision(self,identity):
        # Hash metadata only; no messages or memory facts are projected into generation.
        return _hash({'scope':identity.scope,'persona':identity.persona_id,'binding':self.binding(identity),
            'card':identity.card})

    def snapshot(self,p):
        identity=self.resolve_identity(p.persona)
        if identity.persona_id!=p.persona or identity.scope!=p.scope:raise ValueError('identity_changed')
        v=self.view
        sleeping=self.resting(identity)
        if type(sleeping)is not bool:raise ValueError('invalid_resting_state')
        lease=self._view_lease
        leased=(lease is not None and lease[:4]==(v['personaId'],v['viewEpoch'],v['visible'],v['chatting'])
            and self.clock()<lease[4])
        return HostState(p.key(),v['personaId'],self.binding_revision(identity),time.localtime(self.clock()).tm_hour,
            sleeping,not v['visible'] or v['chatting'] or self.clock()-v['seen']>VIEW_TTL and not leased)

    def update_view(self,identity,epoch,visible,chatting,focused=False):
        p=r27_daily_host.principal(identity)
        if type(epoch)is not int or epoch<0 or any(type(v)is not bool for v in (visible,chatting,focused)):raise ValueError('invalid_view')
        old=self.view
        if epoch<old['viewEpoch'] or epoch==old['viewEpoch'] and old['personaId'] not in ('',p.persona):raise ValueError('stale_view')
        changed=(old['personaId'],old['viewEpoch'],old['visible'],old['chatting'])!=(p.persona,epoch,visible,chatting)
        if changed:self._view_lease=None
        if old['personaId'] and old['personaId']!=p.persona:
            previous=Principal('local-user',old['personaId'],'desktop:local-user:persona:'+old['personaId'])
            self.generator.activity(previous,channel='desktop',source_id=uuid.uuid4().hex,reason='switch')
            self.consents.pop(previous.key(),None);self.permits.pop(previous.key(),None)
        if old['personaId']==p.persona and changed:
            self.generator.activity(p,channel='desktop',source_id=uuid.uuid4().hex,
                reason='task_start' if chatting or not visible else 'task_end',busy_for=45 if chatting or not visible else 0)
        self.view=dict(personaId=p.persona,viewEpoch=epoch,visible=visible,chatting=chatting,focused=focused and visible,seen=self.clock())
        return {'ok':True}

    def configure(self,identity,enabled):
        """The inherited public R27 switch is never R28 native spending consent."""
        if enabled is not False:raise ValueError('native_generation_confirmation_required')
        return self.configure_generation(identity,False)

    def cancel(self,identity):
        p=r27_daily_host.principal(identity)
        self.consents.pop(p.key(),None);self.permits.pop(p.key(),None);self._view_lease=None
        return {'ok':True,**self.generator.cancel(p)}

    def status(self,identity):
        p=r27_daily_host.principal(identity);policy=self.proactive.status(p);state=self.generator.status(p)
        # Saved preference and the current paid execution permit are different.
        # A restart never restores a permit or starts paid generation.
        return {'ok':True,'personaId':p.persona,'build_revision':BUILD_REVISION,'policy':policy,'candidate_provider':'controlled_host_model',
            'generation':state,'note':'偏好可保留；付费执行只在本次原生许可期限/预算内生效，重开不自动调用，不发QQ'}

    def configure_generation(self,identity,enabled):
        p=r27_daily_host.principal(identity)
        if type(enabled)is not bool:raise ValueError('invalid_enabled')
        if not enabled:
            self.consents.pop(p.key(),None);self.permits.pop(p.key(),None);self._view_lease=None;self.generator.cancel(p,reason='disable')
            super().configure(identity,False);return self.status(identity)
        if self.view['personaId']!=p.persona or not self.view['visible'] or self.view['chatting'] or self.clock()-self.view['seen']>VIEW_TTL or not self.configured():raise ValueError('generation_not_configured')
        pinned=self.model_snapshot();revision=self.binding_revision(identity);nonce=uuid.uuid4().hex
        self.consents[p.key()]=nonce
        def authority():
            return self.consents.get(p.key())==nonce and self.configured() and self.model_snapshot()==pinned
        super().configure(identity,True)
        permit=self.generator.issue_permit(p,authority=authority,expires_at=self.clock()+86400,
            model_id='deepseek-flash',max_calls=2,max_output_tokens=1200,reserve_micros=2106752,budget_micros=4220000)
        self.permits[p.key()]=(permit,revision)
        return self.status(identity)

    def activity(self,identity):
        p=r27_daily_host.principal(identity)
        self.generator.activity(p,channel='desktop',source_id=uuid.uuid4().hex,reason='chat')
        return self.status(identity)

    def lifecycle(self,identity,reason,source_id):
        p=r27_daily_host.principal(identity)
        self.generator.activity(p,channel='desktop',source_id=source_id,reason=reason)
        self._view_lease=None
        if reason in {'switch','clear','unbind','recall','disable','cancel'}:
            self.consents.pop(p.key(),None);self.permits.pop(p.key(),None)

    def pending(self,identity):
        return {'ok':True,'items':self.generator.pending(r27_daily_host.principal(identity))}

    def acknowledge(self,identity,event_id):
        p=r27_daily_host.principal(identity)
        candidates=self.generator.pending(p)
        candidate=next((item for item in candidates if item['event_id']==event_id),None)
        if candidate is None:return {'ok':True,'eventId':event_id,'status':'not_found'}
        try:history=self.history_recorder(identity,candidate)
        except Exception:
            self.cancel(identity)
            return {'ok':False,'eventId':event_id,'status':'unknown','historyStatus':'unknown'}
        result=self.generator.acknowledge(p,event_id)
        return {'ok':True,'eventId':event_id,'historyStatus':history,**result}

    async def tick(self,identity):
        p=r27_daily_host.principal(identity);permit=self.permits.get(p.key(),(None,None))[0]
        # Native visibility is fresh at admission. Keep only that exact view alive
        # across the bounded 120s provider wait, not through hide/role/busy changes.
        v=self.view
        if (self.clock()-v['seen']<=VIEW_TTL and v['personaId']==p.persona
                and v['visible'] and not v['chatting'] and self.generator._capture(p,permit) is not None):
            self._view_lease=(v['personaId'],v['viewEpoch'],v['visible'],v['chatting'],self.clock()+GENERATION_VIEW_LEASE)
        return {'ok':True,**await self.generator.generate(p,permit)}

    def guard_generation(self,p,request):
        """Rechecked by llm immediately after its semaphore and before HTTP POST."""
        if type(request)is not GenerationRequest or self.clock()>=request.deadline:raise ValueError('generation_expired')
        permit=self.permits.get(p.key(),(None,None))[0]
        captured=self.generator._capture(p,permit)
        if captured is None or p.key() not in self.generator._running:raise ValueError('generation_not_authorized')
        matches=[row for row in captured['row']['attempts'] if row['id']==request.generation_id]
        if (len(matches)!=1 or matches[0]['status']!='reserved' or matches[0]['session']!=self.generator.session_id
                or request.model_id!=permit.model_id or request.max_output_tokens!=permit.max_output_tokens
                or matches[0]['model_id']!=request.model_id or matches[0]['max_output_tokens']!=request.max_output_tokens
                or request.deadline!=min(permit.expires_at,matches[0]['started']+120)):
            raise ValueError('generation_reservation_mismatch')
        return captured

    def assets(self,identity):
        p=r27_daily_host.principal(identity);_,manifest=self._manifest(p)
        return {'ok':True,'items':[{'asset_id':key,'label':'内置图标/资源预览'} for key in self.builtin.items]
            +[{'asset_id':key,'label':row.get('label') or '本角色已导入图片'} for key,row in manifest.items()]}

    def label_asset(self,identity,asset_id,label):
        p=r27_daily_host.principal(identity)
        if not isinstance(asset_id,str) or not re.fullmatch(r'u_[a-f0-9]{32}',asset_id) or type(label)is not str or len(label)>40 or any(ord(c)<32 for c in label):raise ValueError('invalid_asset_label')
        role=self._role_root(p);manifest_path=role/'manifest.json'
        with jsonstore.lock_for(manifest_path):
            _,manifest=self._manifest(p)
            if asset_id not in manifest:raise ValueError('unknown_asset')
            # Existing safe payload verifies the exact per-role content before metadata mutation.
            self.asset(identity,asset_id)
            manifest[asset_id]={**manifest[asset_id],'label':label.strip()};jsonstore.dump(manifest_path,manifest)
        return {'ok':True,'asset_id':asset_id,'label':label.strip()}


class CapabilityHost(r26_capability_host.Host):
    def __init__(self,root,*,clock=time.time,**kwargs):
        super().__init__(root,clock=clock,**kwargs)
        self.inbox=UnifiedDesktopInbox(Path(root)/'unified-delivery.sqlite3',clock=clock)

    async def decision(self,identity,ticket,decision):
        rec=self.pending.get(ticket)
        if rec and rec['identity'].scope==identity.scope and rec['identity'].persona_id==identity.persona_id:
            try:current=asdict(self.inbox.context(r26_capability_host.principal(identity)))
            except (ValueError,TypeError,OSError):current=None
            if rec.get('r28_delivery_context')!=current:
                self.pending.pop(ticket,None);self.router.cancel(ticket)
                return {'ok':True,'capability':self._card('expired',identity.persona_id,'创建场合或权限已变化；请重新提出，没有保存。')}
        result=await super().decision(identity,ticket,decision)
        receipt=(rec or {}).get('reminder_receipt')
        if result.get('ok')is True and result.get('capability',{}).get('status')=='completed' and receipt:
            result['capability'].update(reminderSource=receipt['source'],dueAt=receipt['due_at'])
        return result

    def lifecycle(self,identity,reason,source_id=None):
        """Revoke proposals, not previously committed local reminder promises."""
        p=r26_capability_host.principal(identity)
        selected=[]
        for key,rec in list(self.turn_records.items()):
            turn=rec['turn']
            if rec['identity'].scope!=identity.scope or rec['identity'].persona_id!=identity.persona_id:continue
            if reason=='recall' and source_id not in (rec['message_id'],turn.request_id):continue
            selected.append(turn.request_id);self.turn_records.pop(key,None)
            for ticket,pending in list(self.pending.items()):
                if pending is rec:self.pending.pop(ticket,None);self.router.cancel(ticket)
        context=self.inbox.context(p)
        if reason=='recall':
            for request_id in selected:self.inbox.coordinator.invalidate(context,reason='recall',source_id=request_id)
        else:self.inbox.coordinator.invalidate(context,reason={'switch':'role_switch'}.get(reason,reason))
        return {'status':'invalidated_pending','reason':reason}

    async def _create(self,turn,args,operation_id):
        rec=self._record(turn);p=r26_capability_host.principal(rec['identity'])
        if rec.get('r28_delivery_context')!=asdict(self.inbox.context(p)):raise ValueError('delivery_context_changed')
        result=self.inbox.create_reminder(p,args['when'],args['text'],operation_id,now=self.clock(),
            due_snapshot=rec['due_snapshot'],source_id=turn.request_id,source_proof=hashlib.sha256(turn.source.encode()).hexdigest())
        if result.get('status')!='scheduled':raise ValueError('receipt_uncertain')
        rec['reminder_receipt']=dict(result)
        at=time.strftime('%Y-%m-%d %H:%M',time.localtime(result['due_at']))
        summary=(f"好，{at} 在这里提醒你：{args['text']}。工作台关闭时没法提醒。" if self.inbox.shared
                 else f"本机提醒已登记：{at} {args['text']}。关闭应用时不能提醒。")
        return {'status':'completed','receipt_id':result['source'],'summary':summary}

    async def observe(self,identity,request_id,message_id,text,reply,*,action=r26_capability_host._LEGACY_ACTION,receipt=None):
        if self.inbox.shared and type(action)is dict and action.get('tool')=='reminder.create':
            from . import reminders
            if not reminders.enabled():
                line=self._inline_initial(identity,request_id,message_id,text,receipt,'提醒功能现在关着，这次没有登记。')
                return (line,self._card('failed',identity.persona_id,'可在同一个提醒管理页开启；没有创建或自动重试。'),None)
        result=await super().observe(identity,request_id,message_id,text,reply,action=action,receipt=receipt)
        visible,card,dsh=result
        if card and card.get('status')=='pending':
            rec=self.pending.get(card['proposalId'])
            if rec:
                context=self.inbox.context(r26_capability_host.principal(identity))
                rec['r28_delivery_context']=asdict(context)
                card={**card,'detail':card['detail']+' 冻结时区：'+context.time_zone+'；调度所有者：'+context.scheduler_owner}
                # The model supplied only when/text; current source and host
                # principal provide authority. Never run this after invalid JSON.
                proposal=self.router._current(card['proposalId'],rec['turn'])['proposal']
                args=proposal['args']
                if direct_local_reminder(text,args):
                    outcome=await self.decision(identity,card['proposalId'],'approve')
                    done=outcome.get('capability')
                    if outcome.get('ok')is True and done:
                        return (done.get('receiptLead','')+done['detail'] if done['status']=='completed' else '提醒结果未确认；请查看提醒管理，未自动重试。',done,None)
                    return '提醒结果未确认；请查看提醒管理，未自动重试。',self._card('unknown',identity.persona_id,'未取得创建回执，不自动再次创建。'),None
        return visible,card,dsh

    def poll_reminders(self,identity):
        """Durable local timeline first; ACK is presentation, never user-read.

        Unknown local delivery may be reconciled from its exact durable chat
        row. This does not retry an external send or touch the QQ JSON store.
        """
        p=r26_capability_host.principal(identity);context=self.inbox.context(p);now=self.clock();items=[]
        if self.inbox.shared:
            from . import reminders
            from datetime import datetime
            if not reminders.enabled():return []
            for event in self.inbox.shared_due(p,now=now):
                message_id=hashlib.sha256(('desktop-reminder:'+event['event_id']).encode()).hexdigest()[:32]
                saved=record_presented_history(identity,{'kind':'reminder','event_id':message_id,'text':event['payload']['text']})
                if type(saved)is not dict or saved.get('status')!='recorded':raise ValueError('reminder_history_not_recorded')
                if event['status']=='presented' and not saved['created']:
                    reminders.mark_fired(event['source'],event['occurrence'],datetime.fromtimestamp(now))
                    continue
                items.append({**event,'messageId':message_id,'historyStatus':'recorded'})
        coordinator=self.inbox.coordinator
        for task in sorted(coordinator.list_tasks(context),key=lambda row:row['due_at']):
            if task['due_at']>now or now>=task['due_at']+43200:continue
            for part in task['deliveries']:
                if (part['part_index']!=0 or part['state'] not in {'queued','sending','accepted','unknown','presented'}
                    or json.loads(part['target'])!=asdict(context.default_target())):continue
                with coordinator._connect() as db:row=coordinator._get_delivery(db,part['delivery_id'])
                if not row or row['task_state']!='scheduled':continue
                body=json.loads(row['body'])
                if row['state']not in {'queued','sending','accepted','unknown','presented'} or not coordinator._current(body,context):continue
                message_id=hashlib.sha256(('desktop-reminder:'+part['delivery_id']).encode()).hexdigest()[:32]
                text='提醒：'+task['text']
                saved=record_presented_history(identity,{'kind':'reminder','event_id':message_id,'text':text})
                if type(saved)is not dict or saved.get('status')!='recorded':raise ValueError('reminder_history_not_recorded')
                if row['state']=='presented' and not saved['created']:continue
                if row['state']=='queued':
                    claim=coordinator.claim(part['delivery_id'],context,now=now)
                    if claim.get('status')!='claimed':continue
                items.append({'event_id':part['delivery_id'],'source':task['source'],'due_at':task['due_at'],
                    'payload':{'kind':'reminder','text':text},'messageId':message_id,'historyStatus':'recorded'})
                if len(items)>=20:return items
        return items

    def ack_reminder(self,identity,event_id):
        p=r26_capability_host.principal(identity);context=self.inbox.context(p);coordinator=self.inbox.coordinator
        if self.inbox.shared:
            from . import reminders
            from datetime import datetime
            outbox=self.inbox.shared_inbox
            with jsonstore.lock_for(outbox.path):event=copy.deepcopy(outbox._load()['events'].get(event_id))
            if event:
                row=reminders.get(event['source'])
                if (event['scope']!=p.key() or not row or row.get('scope')!=p.key() or row.get('persona_id')!=p.persona
                        or row.get('delivery_channel')!='desktop' or row.get('at')!=event['occurrence']
                        or not row.get('enabled',True) and row.get('lastFiredOccurrence')!=event['occurrence']
                        or not event['due_at']<=self.clock()<event['expires']):return {'status':'not_found'}
                text='提醒：'+row['text'];message_id=hashlib.sha256(('desktop-reminder:'+event_id).encode()).hexdigest()[:32]
                saved=record_presented_history(identity,{'kind':'reminder','event_id':message_id,'text':text})
                if type(saved)is not dict or saved.get('status')!='recorded':return {'status':'unknown'}
                receipt=outbox.acknowledge_presented(p,event_id,now=self.clock())
                if receipt['status']=='presented':reminders.mark_fired(row['id'],event['occurrence'],datetime.fromtimestamp(self.clock()))
                return receipt
        with coordinator._connect() as db:row=coordinator._get_delivery(db,event_id)
        if not row:return {'status':'not_found'}
        body=json.loads(row['body'])
        if (not coordinator._belongs(body,context) or not coordinator._current(body,context)
            or not body['due_at']<=self.clock()<body['expires_at']
            or json.loads(row['target'])!=asdict(context.default_target()) or row['part_index']!=0
            or row['state']not in {'sending','accepted','unknown','presented'}):return {'status':'not_found'}
        text='提醒：'+body['text'];message_id=hashlib.sha256(('desktop-reminder:'+event_id).encode()).hexdigest()[:32]
        saved=record_presented_history(identity,{'kind':'reminder','event_id':message_id,'text':text})
        if type(saved)is not dict or saved.get('status')!='recorded':return {'status':'unknown'}
        if row['state']=='presented':return {'status':'presented'}
        return coordinator.record_receipt(event_id,row['claim_token'],state='presented',receipt_id='durable-desktop-chat:'+message_id)


_daily=None
_capability=None


def get_host():
    if _daily is None:raise ValueError('R28 not initialized')
    return _daily


def note_lifecycle(persona_id,reason,source_id=None):
    """Trusted source hooks only; no data lookup or application initialization."""
    if os.getenv('WHALE_R28_UNIFIED')!='1' or _daily is None or _capability is None:return False
    if (not isinstance(persona_id,str) or not re.fullmatch(r'p_[a-f0-9]{8}',persona_id)
            or reason not in {'clear','unbind','recall','switch'}
            or source_id is not None and (type(source_id)is not str or not re.fullmatch(r'[A-Za-z0-9_-]{1,100}',source_id))
            or reason=='recall' and source_id is None):return False
    try:
        identity=_daily.resolve_identity(persona_id)
        if identity.persona_id!=persona_id:return False
        _daily.lifecycle(identity,reason,source_id or uuid.uuid4().hex)
        _capability.lifecycle(identity,reason,source_id)
        return True
    except (ValueError,TypeError,KeyError,OSError):return False


def note_qq_activity(scope,persona_id,source_id):
    """Trusted actual QQ handler metadata only. No body or external send."""
    if _daily is None or not isinstance(scope,str) or not re.fullmatch(r'private:[1-9][0-9]{4,11}',scope) or not re.fullmatch(r'p_[a-f0-9]{8}',persona_id or ''):return False
    try:
        identity=_daily.resolve_identity(persona_id);binding=_daily.binding(identity)
        if not binding or binding.get('pool_mode')!='unified-v1' or scope!='private:'+str(binding.get('qq_user')):return False
        _daily.generator.activity(r27_daily_host.principal(identity),channel='qq_private',source_id=str(source_id),reason='chat',busy_for=120)
        return True
    except (ValueError,TypeError,OSError):return False


def linked_desktop_busy(kind,tid):
    # No QQ sender authorization. Only adds suppression under the R28 flag.
    if _daily is None or kind!='user':return False
    pid=_daily.view['personaId']
    if not pid:return False
    try:
        identity=_daily.resolve_identity(pid);binding=_daily.binding(identity)
        if not binding or binding.get('pool_mode')!='unified-v1' or str(binding.get('qq_user'))!=str(tid):return False
        p=r27_daily_host.principal(identity);v=_daily.view
        # Desktop eligibility fails closed when hidden/stale. That is not QQ
        # activity: suppress QQ only for fresh native activity or actual work.
        return (p.key() in _daily.generator._running
            or 0<=_daily.clock()-v['seen']<=VIEW_TTL and (v['visible'] or v['chatting']))
    except (ValueError,TypeError,OSError):return True


def _dsh_model_hooks():
    try:
        from .r24_dsh import configured, snapshot
        return configured, snapshot
    except ImportError:
        from . import config

        def _configured():
            return (
                config.PROVIDER == 'deepseek'
                and config.BASE_URL in ('https://api.deepseek.com', 'https://api.deepseek.com/v1')
                and config.MODEL == 'deepseek-flash'
                and bool(config.API_KEY)
            )

        def _snapshot():
            return (config.PROVIDER, config.BASE_URL, config.MODEL, config.API_KEY)

        return _configured, _snapshot


async def official_provider(principal,request):
    host=get_host();initial=host.guard_generation(principal,request)
    from . import llm,config,prompt,personas,chatlog
    configured,snapshot=_dsh_model_hooks()
    if not configured():raise ValueError('official_model_required')
    identity=host.resolve_identity(principal.persona);pinned=snapshot();binding=host.binding_revision(identity)
    def guard():
        if get_host()is not host or not configured() or snapshot()!=pinned or host.binding_revision(host.resolve_identity(principal.persona))!=binding:raise ValueError('configuration_changed')
        captured=host.guard_generation(principal,request)
        if captured['context']!=initial['context']:raise ValueError('new_activity')
    guard()
    system=prompt.system_prompt(context='【当前场合】已获本次本角色本机主动生成许可。只生成一条不超过280字的轻量文字，不安排任务、不伪称外部经历；无工具或外部动作。',
        scope=principal.scope,trigger_text='',mode='hybrid',desktop=True,persona_snapshot=identity.card,persona_text=personas.render(identity.card))
    rows=chatlog.recent(principal.scope,limit=8,for_model=False,include_meta=True,include_recalled=False)
    history=[];total=0
    for row in reversed(rows):
        content=str(row.get('content') or '')
        if row.get('role') not in ('user','assistant') or chatlog.recalled(row) or len(content)+total>2000:continue
        history.append({'role':row['role'],'content':content});total+=len(content)
    messages=[{'role':'system','content':system},*reversed(history),{'role':'user','content':'现在适合在本机轻轻接一句日常话；只给要说的这一条文字，最多280字。'}]
    if len(json.dumps(messages,ensure_ascii=False).encode())>32000:raise ValueError('context_bound')
    raw=await llm._post('deepseek-flash',messages,max_tokens=request.max_output_tokens,retry_limit=0,r24_guard=guard,r24_raw=True)
    guard();choice=raw['choices'][0];usage=raw['usage'];msg=choice['message']
    a,b,c=(usage.get(k) for k in ('prompt_tokens','completion_tokens','total_tokens'))
    if (raw.get('model')!='deepseek-flash' or len(raw['choices'])!=1 or choice.get('finish_reason')!='stop'
            or not all(type(n)is int and n>0 for n in (a,b,c)) or a+b!=c or a>1048576 or b>request.max_output_tokens
            or msg.get('tool_calls') or type(msg.get('content'))is not str or config.API_KEY and config.API_KEY in msg['content']):raise ValueError('generation_contract')
    return GenerationResult(msg['content'],b,'deepseek-flash','stop')


def _life_resting(identity):
    from . import life
    return life.is_resting_now(persona=identity.persona_id)


def install(app,*,authorized,read_json,resolve_identity,on_shutdown=None):
    global _daily,_capability
    from . import config,persona_memory_link
    configured,snapshot=_dsh_model_hooks()
    root=config.DATA_DIR/'r28-daily';builtin=Path(__file__).resolve().parent.parent/'assets/r27-stickers'
    _daily=DailyHost(root,builtin_root=builtin,builtin_manifest=jsonstore.load(builtin/'manifest.json',{}),
        resolve_identity=resolve_identity,binding=persona_memory_link.binding,provider=official_provider,configured=configured,model_snapshot=snapshot,resting=_life_resting)
    _capability=CapabilityHost(config.DATA_DIR/'r28-capabilities')
    r27_daily_host.get_host=get_host
    r26_capability_host.get_host=lambda:_capability
    if on_shutdown:
        async def shutdown():
            for p in list(_daily.permits):
                pid=p.rsplit(':',1)[-1];_daily.generator.cancel(Principal('local-user',pid,p))
            await _daily.generator.wait_idle()
        on_shutdown(shutdown)
    register_routes(app,host=_daily,authorized=authorized,read_json=read_json,resolve_identity=resolve_identity)


def register_routes(app,*,host,authorized,read_json,resolve_identity,host_secret=None):
    from fastapi.responses import JSONResponse
    from starlette.requests import Request
    secret=os.getenv('R24_DSH_HOST_TOKEN','') if host_secret is None else host_secret
    async def dispatch(request,action):
        try:
            if request.client is None or request.client.host not in {'127.0.0.1','::1'} or authorized(request)is not True:return JSONResponse({'ok':False,'error':'unauthorized'},status_code=401)
            if action=='build':
                if request.scope.get('query_string',b''):raise ValueError('query')
                return {'revision':BUILD_REVISION,'schedulerOwner':'r28-desktop','qqSenderEnabled':False}
            if action=='target':
                if set(request.query_params)!={'persona_id'} or len(request.query_params.getlist('persona_id'))!=1:raise ValueError('schema')
                pid=request.query_params['persona_id']
                if not isinstance(pid,str) or not re.fullmatch(r'p_[a-f0-9]{8}',pid):raise ValueError('pid')
                identity=resolve_identity(pid);p=r27_daily_host.principal(identity)
                if p.persona!=pid:raise ValueError('identity')
                return {'ok':True,'personaId':pid,'defaultTarget':'desktop','qqAvailable':False,'permissionStatus':'not_authorized','schedulerOwner':'r28-desktop'}
            if not secret or not hmac.compare_digest(request.headers.get('x-dsh-host-token',''),secret):return JSONResponse({'ok':False,'error':'host_confirmation_required'},status_code=403)
            if request.scope.get('query_string',b''):raise ValueError('query')
            body,error=await read_json(request,2048)
            if error:return error
            fields={'view':{'personaId','viewEpoch','visible','chatting'},'tick':{'personaId'},'config':{'personaId','enabled'},'label':{'personaId','assetId','label'}}[action]
            if type(body)is not dict or not (set(body)==fields or action=='view' and set(body)==fields|{'focused'}):raise ValueError('schema')
            pid=body['personaId']
            if not isinstance(pid,str) or not re.fullmatch(r'p_[a-f0-9]{8}',pid):raise ValueError('pid')
            identity=resolve_identity(pid)
            if identity.persona_id!=pid:raise ValueError('identity')
            if action=='view':return host.update_view(identity,body['viewEpoch'],body['visible'],body['chatting'],body.get('focused',False))
            if host.view['personaId']!=pid or not host.view['visible']:raise ValueError('not_current_visible')
            if action=='config':return host.configure_generation(identity,body['enabled'])
            if action=='tick':return await host.tick(identity)
            if action=='label':return host.label_asset(identity,body['assetId'],body['label'])
        except (ValueError,TypeError,KeyError,OSError):return JSONResponse({'ok':False,'error':'r28_operation_rejected'},status_code=409)
    routes=[('view','POST','view'),('tick','POST','proactive/tick'),('config','POST','proactive/config'),('label','POST','sticker/label'),('target','GET','delivery-target'),('build','GET','build')]
    for action,method,path in routes:
        def endpoint(action):
            async def route(request):return await dispatch(request,action)
            route.__annotations__['request']=Request;return route
        app.add_api_route('/app/api/r28/'+path,endpoint(action),methods=[method],include_in_schema=False)
