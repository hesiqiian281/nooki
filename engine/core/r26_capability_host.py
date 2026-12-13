"""Desktop host integration: model suggestion -> exact current-source check -> receipt.
No paid calls, QQ sends, scheduler startup, or credential reads in this module.
"""
from __future__ import annotations
import os
import json
import re
import time
from pathlib import Path
from . import natural_capability_router as protocol
from .desktop_daily_delivery import DesktopInbox, Principal
from . import inline_receipt

_LEGACY_ACTION=object()


def enabled():
    return os.getenv('WHALE_R26_CAPABILITIES') == '1'


def principal(identity):
    value = Principal('local-user', identity.persona_id, identity.scope)
    value.key()
    return value


def source_live(identity, message_id, text):
    from . import chatlog, desktop_relation
    live = desktop_relation.capture(identity.scope)
    if live.persona_id != identity.persona_id:
        return False
    rows = chatlog.recent(identity.scope, limit=200, for_model=False, include_meta=True, include_recalled=True)
    return any(r.get('role') == 'user' and not chatlog.recalled(r)
        and (r.get('meta') or {}).get('desktop_message_id') == message_id
        and r.get('content') == text for r in rows)


def unreceipted_reminder_claim(reply):
    """Business-success guard only; never infers permission or creates a task.

    Quoted dialogue/code, negations and hypothetical statements are not receipts.
    This finite guard is not an intent classifier or a general reply rewriter.
    """
    value=re.sub(r'```.*?```|[“「‘][^”」’]*[”」’]|"[^"\n]*"', '', reply, flags=re.S)
    for sentence in re.split(r'[，,。！？!?\n]',value):
        if re.search(r'不会|不能|无法|没有|尚未|未曾|假如|如果|要是',sentence):continue
        if re.search(r'(?:我会|我将|到时|到时候|届时).{0,20}(?:提醒你|叫你|通知你)|'
                     r'我.{0,12}后提醒你|(?:已|已经)(?:为你|帮你|给你)?(?:创建|设置|设好|登记|添加).{0,8}提醒|'
                     r'提醒.{0,8}(?:已登记|已设置|设好了|创建好了)',sentence):return True
    return False


class Host:
    def __init__(self, root, *, clock=time.time, live=source_live, memory_search=None):
        self.root=Path(root);self.root.mkdir(parents=True,exist_ok=True)
        self.clock,self.live=clock,live
        self.inbox=DesktopInbox(self.root/'daily-inbox.json')
        self.pending={}
        self.search=memory_search
        self.router=protocol.Router(mode='execute',journal=protocol.Journal(self.root/'operations.sqlite3'),
            callbacks={'reminder.create':self._create,'reminder.list':self._list,'memory.search':self._search},clock=clock)
        self.turn_records={}

    def _record(self, turn):
        rec=self.turn_records.get(turn.binding())
        if not rec or not self.live(rec['identity'],rec['message_id'],turn.source):
            raise ValueError('source_changed')
        return rec

    def _inline_lead(self,rec,identity,stage):
        """One bounded presentation use per existing host stage, never a permit."""
        if (type(rec)is not dict or stage not in {'initial','final'}
                or stage in rec.get('inline_used',set())
                or not inline_receipt.is_context(rec.get('inline_receipt'))):return None
        try:
            from . import desktop_relation
            current=desktop_relation.capture(identity.scope)
            turn=rec['turn']
            if (current.persona_id!=identity.persona_id
                    or not self.live(identity,rec['message_id'],turn.source)):return None
            lead=inline_receipt.lead(rec['inline_receipt'],current,turn.request_id,
                rec['message_id'],turn.source,now=self.clock())
            if lead is not None:rec.setdefault('inline_used',set()).add(stage)
            return lead
        except (ValueError,TypeError,KeyError,AttributeError,OSError):return None

    def _inline_initial(self,identity,request_id,message_id,text,receipt,fallback):
        rec={'identity':identity,'message_id':message_id,'inline_receipt':receipt,
            'turn':protocol.Turn('desktop','local-user',identity.persona_id,request_id,text,self.clock()+120)}
        lead=self._inline_lead(rec,identity,'initial')
        return fallback if lead is None else lead+fallback

    def _inline_card(self,rec,identity,card):
        # Pending approvals and failed/expired/unknown states remain hard text.
        if card.get('status') not in {'completed','cancelled'}:return card
        lead=self._inline_lead(rec,identity,'final')
        return {**card,'receiptLead':lead} if lead else card

    async def _create(self,turn,args,operation_id):
        rec=self._record(turn)
        result=self.inbox.create_reminder(principal(rec['identity']),args['when'],args['text'],operation_id,
            now=self.clock(),due_snapshot=rec['due_snapshot'])
        if result.get('status')!='scheduled':
            raise ValueError('receipt_uncertain')
        at=time.strftime('%Y-%m-%d %H:%M',time.localtime(result['due_at']))
        return {'status':'completed','receipt_id':result['source'],
            'summary':f"已保存本机提醒：{at} {args['text']}。应用关闭时不能弹出；重开12小时内可补看。"}

    async def _list(self,turn,args,operation_id):
        rec=self._record(turn)
        items=self.inbox.list_reminders(principal(rec['identity']))
        rec['listed_reminder_count']=len(items)
        text='\n'.join(time.strftime('%Y-%m-%d %H:%M',time.localtime(r['due_at']))+' '+r['text']+' ['+r['status']+']' for r in items[-20:])
        return {'status':'completed','receipt_id':operation_id,'summary':text[:3900] or '这个角色暂无本机提醒；没有查询QQ提醒。'}

    async def _search(self,turn,args,operation_id):
        rec=self._record(turn)
        if self.search:
            text=self.search(rec['identity'],args['query'])
        else:
            from . import desktop_recall
            found=desktop_recall.select(rec['identity'],args['query'])
            text='\n'.join(found.get(k,'') for k in ('pinned','related') if found.get(k))
        return {'status':'completed','receipt_id':operation_id,'summary':str(text)[:3900] or '本次没有检索到相关已允许记忆；不代表你从未说过。'}

    def _card(self,status,persona,detail,**extra):
        return {'status':status,'personaId':persona,'title':'鲸鱼娘本机能力','detail':detail,**extra}

    async def observe(self,identity,request_id,message_id,text,reply,*,action=_LEGACY_ACTION,receipt=None):
        if action is None or (action is _LEGACY_ACTION and '<whale_action' not in reply and '</whale_action>' not in reply):
            if unreceipted_reminder_claim(reply):
                return ('这次尚未登记提醒，没有创建回执，不能保证到时提醒。',
                        self._card('failed',identity.persona_id,'本轮未登记新提醒，既有提醒未改动；没有自动补建或重试。'),None)
            return reply,None,None
        try:
            principal(identity)
            turn=protocol.Turn('desktop','local-user',identity.persona_id,request_id,text,self.clock()+120)
            if not self.live(identity,message_id,text):
                raise ValueError('source_changed')
            self.turn_records={k:v for k,v in self.turn_records.items() if v['turn'].deadline>self.clock()}
            if len(self.turn_records)>=128:
                raise ValueError('capacity')
            self.turn_records[turn.binding()]={'identity':identity,'message_id':message_id,'turn':turn,
                'inline_receipt':receipt}
            if action is _LEGACY_ACTION:
                result=self.router.propose_text(turn,reply)
            else:
                if type(action)is not dict or set(action)!={'tool','args'}:raise ValueError('action_invalid')
                # Typed fields only. Current provenance is supplied by the host,
                # then the unchanged router validates arguments and authority.
                raw=json.dumps({'version':1,'reply':reply,
                    'proposal':{**action,'source_quote':turn.source}},ensure_ascii=False)
                result=self.router.propose(turn,raw)
            if result['status']=='chat':
                return result['reply'],None,None
            if result['status']=='external_confirmation_required':
                self.router.cancel(result['ticket'])
                line=self._inline_initial(identity,request_id,message_id,text,receipt,'这项检查需要你在电脑上批准。')
                return line,None,{'kind':result['args']['kind']}
            ticket=result['ticket'];rec=self.turn_records[turn.binding()]
            if result['status']=='confirmation_required':
                from .desktop_daily_delivery import preview_reminder
                try:due=preview_reminder(result['args']['when'],now=self.clock(),source=text)
                except (ValueError,TypeError,OverflowError):
                    self.router.cancel(ticket)
                    return ('提醒尚未建立，这个时间没有通过核对。',
                            self._card('failed',identity.persona_id,'未登记：目前支持一年内明确的一次性时间，例如“五分钟后”或“明天15:00”；不支持含糊或重复提醒。'),None)
                rec['due_snapshot']=due
                at=time.strftime('%Y-%m-%d %H:%M',time.localtime(due['due_at']))
                card=self._card('pending',identity.persona_id,at+' '+result['args']['text']+'；仅本机，不发送QQ。',proposalId=ticket,expiresAt=turn.deadline)
                self.pending[ticket]=rec
                lead=self._inline_lead(rec,identity,'initial')
                return (lead or '')+'提醒时间和内容在下面 确认后才会保存',card,None
            outcome=await self.router.execute(ticket,turn)
            status='completed' if outcome.get('status')=='completed' else 'unknown'
            detail=outcome.get('summary') or '执行结果尚未确认；没有自动重试。'
            visible='查到的结果在下面' if status=='completed' else '这次没有拿到确定结果'
            if status=='completed' and result.get('tool')=='reminder.list':
                count=rec.get('listed_reminder_count')
                lead=self._inline_lead(rec,identity,'initial')
                if lead is not None and type(count)is int and 0<=count<=100000:
                    fact=(f'当前角色查到 {count} 条本机提醒，详情在下面。' if count else
                          '当前角色暂无本机提醒；没有查询QQ提醒。')
                    visible=lead+fact
            return visible,self._card(status,identity.persona_id,detail),None
        except (ValueError,TypeError,OSError,KeyError):
            return '这次能力提案没有通过核验 没有执行',self._card('failed',getattr(identity,'persona_id',''),'原话、时间或提案格式无效；未执行、未自动重试。'),None

    async def decision(self,identity,ticket,decision):
        rec=self.pending.get(ticket)
        if not rec or rec['identity'].scope!=identity.scope or rec['identity'].persona_id!=identity.persona_id:
            return {'ok':False,'error':'提案已过期或不属于当前角色'}
        self.pending.pop(ticket,None)
        if decision=='cancel':
            self.router.cancel(ticket)
            card=self._card('cancelled',identity.persona_id,'已取消，没有保存。')
            return {'ok':True,'capability':self._inline_card(rec,identity,card)}
        try:
            if decision!='approve' or not self.live(identity,rec['message_id'],rec['turn'].source):
                raise ValueError('source_changed')
            self.router.approve(ticket,rec['turn'])
        except (ValueError,OSError):
            self.router.cancel(ticket)
            return {'ok':True,'capability':self._card('expired',identity.persona_id,'原请求已变更或过期，没有再次执行。')}
        try:
            result=await self.router.execute(ticket,rec['turn'])
            status='completed' if result.get('status')=='completed' else 'unknown'
            card=self._card(status,identity.persona_id,result.get('summary') or '执行结果不确定；没有自动重试，请查看本机提醒列表。')
            return {'ok':True,'capability':self._inline_card(rec,identity,card)}
        except (ValueError,OSError):
            return {'ok':True,'capability':self._card('unknown',identity.persona_id,'操作或回执存储可能已经发生；没有自动重试，请先检查提醒列表。')}


_instances={}
def get_host():
    from . import config
    root=config.DATA_DIR/'r26-capabilities'
    key=str(root.resolve())
    if key not in _instances:
        _instances[key]=Host(root)
    return _instances[key]


def register_routes(app,*,authorized,read_json,resolve_identity):
    from fastapi.responses import JSONResponse
    def allowed(request):
        return enabled() and request.client is not None and request.client.host in {'127.0.0.1','::1'} and authorized(request) is True
    async def decision(request):
        if not allowed(request):return JSONResponse({'ok':False,'error':'unauthorized'},status_code=401)
        body,error=await read_json(request,2048)
        if error:return error
        if type(body) is not dict or set(body)!={'personaId','proposalId','decision'} or not all(isinstance(v,str) for v in body.values()) or body['decision'] not in {'approve','cancel'}:
            return JSONResponse({'ok':False,'error':'invalid request'},status_code=400)
        try:return await get_host().decision(resolve_identity(body['personaId']),body['proposalId'],body['decision'])
        except (ValueError,TypeError,OSError):return JSONResponse({'ok':False,'error':'能力服务尚未就绪'},status_code=409)
    async def inbox(request):
        if not allowed(request):return JSONResponse({'ok':False,'error':'unauthorized'},status_code=401)
        try:
            identity=resolve_identity(request.query_params.get('persona_id',''))
            host=get_host()
            rows=host.poll_reminders(identity) if hasattr(host,'poll_reminders') else host.inbox.poll_due(principal(identity),now=time.time())
            items=[{'id':r['event_id'],'personaId':identity.persona_id,'text':r['payload']['text'],'dueAt':r['due_at'],'status':'pending',
                    **({k:r[k] for k in ('messageId','historyStatus')} if r.get('historyStatus')=='recorded' else {})} for r in rows if r['payload'].get('kind')=='reminder']
            return {'ok':True,'items':items}
        except (ValueError,KeyError,TypeError,OSError):return JSONResponse({'ok':False,'error':'本机提醒读取失败'},status_code=409)
    async def ack(request):
        if not allowed(request):return JSONResponse({'ok':False,'error':'unauthorized'},status_code=401)
        body,error=await read_json(request,1024)
        if error:return error
        if type(body)is not dict or set(body)!={'personaId','id'} or not all(isinstance(v,str) for v in body.values()):return JSONResponse({'ok':False,'error':'invalid request'},status_code=400)
        try:
            identity=resolve_identity(body['personaId'])
            host=get_host()
            result=host.ack_reminder(identity,body['id']) if hasattr(host,'ack_reminder') else host.inbox.acknowledge_presented(principal(identity),body['id'],now=time.time())
            return {'ok':True,'id':body['id'],'acknowledged':result.get('status') in {'presented','acknowledged'}}
        except (ValueError,TypeError,OSError):return JSONResponse({'ok':False,'error':'确认未完成'},status_code=409)
    # Explicit Request annotation prevents FastAPI treating it as a query field.
    from starlette.requests import Request
    for endpoint in (decision,inbox,ack):endpoint.__annotations__['request']=Request
    app.add_api_route('/app/api/capability/decision',decision,methods=['POST'])
    app.add_api_route('/app/api/daily-inbox',inbox,methods=['GET'])
    app.add_api_route('/app/api/daily-inbox/ack',ack,methods=['POST'])


def validate_known_dsh_source(persona_id, request_id, text, *, require_known=False):
    """The pre-existing native-only path remains intact. A natural proposal
    must still have its original direct user row when the approved task starts.
    No credentials or task results are involved in this check.
    """
    if not enabled():
        return not require_known
    host=get_host()
    for rec in host.turn_records.values():
        turn=rec['turn']
        if turn.persona_id==persona_id and turn.request_id==request_id:
            return (turn.source==text and host.clock()<turn.deadline
                and host.live(rec['identity'],rec['message_id'],text))
    return not require_known
