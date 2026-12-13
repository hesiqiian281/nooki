"""Authenticated local R27 adapter; no model, QQ, scheduler or native picker.
Import is bytes ONLY after the native host has let the user pick/confirm a file.
Identity selectors are resolved by the host; no client actor/scope is accepted.
"""
from __future__ import annotations
import base64
import binascii
import hashlib
import os
import re
import time
from pathlib import Path
from . import jsonstore
from .desktop_daily_delivery import Principal
from .desktop_proactive_outbox import ProactiveOutbox
from .desktop_sticker_assets import StickerAssets, MAX_BYTES, validate_raster

MAX_BASE64=((MAX_BYTES+2)//3)*4
HEADERS={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}


def principal(identity):
    p=Principal('local-user',identity.persona_id,identity.scope);p.key();return p


class Host:
    def __init__(self,root,*,builtin_root,builtin_manifest,clock=time.time,host_state=None):
        self.root=Path(root)
        if self.root.is_symlink() or getattr(self.root,'is_junction',lambda:False)():
            raise ValueError('root alias rejected')
        self.root.mkdir(parents=True,exist_ok=True)
        self.root=self.root.resolve(strict=True)
        self.clock=clock
        self.proactive=ProactiveOutbox(self.root/'proactive.json')
        self.builtin=StickerAssets(builtin_root,builtin_manifest)
        self.host_state=host_state or (lambda p:{'sleeping':True,'chatting':True})

    def _state(self,p):
        state=self.host_state(p)
        if not isinstance(state,dict) or set(state)!={'sleeping','chatting'} or any(type(v)is not bool for v in state.values()):
            raise ValueError('invalid live host state')
        return dict(now=self.clock(),local_hour=time.localtime(self.clock()).tm_hour,**state)

    def _role_root(self,p):
        p.key();target=self.root/p.persona
        if target.is_symlink() or getattr(target,'is_junction',lambda:False)():
            raise ValueError('role alias rejected')
        target.mkdir(exist_ok=True)
        return target

    def _manifest(self,p):
        role=self._role_root(p)
        data=jsonstore.load(role/'manifest.json',{})
        if not isinstance(data,dict) or len(data)>64:
            raise ValueError('invalid import manifest')
        return role,data

    def status(self,identity):
        p=principal(identity)
        return {'ok':True,'personaId':p.persona,'policy':self.proactive.status(p),
            'candidate_provider':'not_connected','note':'主动内容生成尚未接入；自测不调用模型或发送QQ'}

    def configure(self,identity,enabled):
        p=principal(identity)
        old=self.proactive.status(p)
        self.proactive.configure(p,enabled=enabled,**{k:old[k] for k in ('quiet_start','quiet_end','cooldown','idle')})
        return self.status(identity)

    def activity(self,identity):
        result=self.proactive.activity(principal(identity),now=self.clock())
        return {**self.status(identity),'status':result['status']}

    def pending(self,identity):
        p=principal(identity)
        return {'ok':True,'items':self.proactive.pending(p,**self._state(p))}

    def acknowledge(self,identity,event_id):
        p=principal(identity)
        return {'ok':True,'eventId':event_id,**self.proactive.acknowledge(p,event_id,**self._state(p))}

    def cancel(self,identity):
        return {'ok':True,**self.proactive.cancel(principal(identity))}

    def offer_candidate(self,identity,text,*,expected_epoch):
        """Host-only future provider interface; deliberately no HTTP offer route."""
        p=principal(identity)
        return self.proactive.offer(p,text,expected_epoch=expected_epoch,**self._state(p))

    def preview(self,identity):
        principal(identity)
        return {'ok':True,'kind':'local_test','text':'本地资源链路预览/自测：没有调用模型、没有主动冒泡、没有发送QQ。'}

    def assets(self,identity):
        p=principal(identity);_,manifest=self._manifest(p)
        return {'ok':True,'items':[{'asset_id':key,'label':'内置图标/资源预览'} for key in self.builtin.items]
            +[{'asset_id':key,'label':'本角色已导入图片'} for key in manifest]}

    def asset(self,identity,asset_id):
        p=principal(identity)
        if asset_id in self.builtin.items:return self.builtin.payload(asset_id)
        root,manifest=self._manifest(p)
        return StickerAssets(root,manifest).payload(asset_id)

    def import_asset(self,identity,encoded):
        p=principal(identity)
        if not isinstance(encoded,str) or not 1<=len(encoded)<=MAX_BASE64:
            raise ValueError('invalid bounded base64')
        try:raw=base64.b64decode(encoded,validate=True)
        except (ValueError,binascii.Error) as exc:raise ValueError('invalid base64') from exc
        mime=validate_raster(raw);digest=hashlib.sha256(raw).hexdigest();asset_id='u_'+digest[:32]
        suffix={'image/png':'.png','image/jpeg':'.jpg','image/gif':'.gif','image/webp':'.webp'}[mime]
        root=self._role_root(p);manifest_path=root/'manifest.json'
        with jsonstore.lock_for(manifest_path):
            _,manifest=self._manifest(p)
            if asset_id in manifest:return {'ok':True,'asset_id':asset_id}
            if len(manifest)>=64 or sum(int(r.get('size',0)) for r in manifest.values())+len(raw)>32*1024*1024:
                raise ValueError('role asset capacity')
            filename=digest+suffix;target=root/filename
            if target.exists():
                if target.is_symlink() or getattr(target,'is_junction',lambda:False)() or hashlib.sha256(target.read_bytes()).hexdigest()!=digest:
                    raise ValueError('content-addressed file conflict')
            else:
                with target.open('xb') as stream:
                    stream.write(raw);stream.flush();os.fsync(stream.fileno())
            manifest[asset_id]={'file':filename,'sha256':digest,'size':len(raw)}
            jsonstore.dump(manifest_path,manifest)
        return {'ok':True,'asset_id':asset_id}


def register_routes(app,*,host,authorized,read_json,resolve_identity):
    from starlette.requests import Request
    from fastapi.responses import JSONResponse
    def fail(status,code):return JSONResponse({'ok':False,'error':code},status_code=status,headers=HEADERS)
    async def dispatch(request,action):
        try:allowed=(request.client is not None and request.client.host in {'127.0.0.1','::1'} and authorized(request) is True)
        except Exception:allowed=False
        if not allowed:return fail(401,'unauthorized')
        try:
            if request.method=='GET':
                expected={'persona_id','asset_id'} if action=='asset' else {'persona_id'}
                if set(request.query_params)!=expected or any(len(request.query_params.getlist(k))!=1 for k in expected):return fail(400,'invalid_query')
                body={'personaId':request.query_params['persona_id']}
                if action=='asset':body['asset_id']=request.query_params['asset_id']
            else:
                if request.scope.get('query_string',b''):return fail(400,'invalid_query')
                body,error=await read_json(request,MAX_BASE64+256 if action=='import' else 1024)
                if error:return error
                required={'personaId'}|({'enabled'} if action=='config' else {'eventId'} if action=='ack' else {'base64'} if action=='import' else set())
                if type(body)is not dict or set(body)!=required:return fail(400,'invalid_schema')
            pid=body.get('personaId')
            if not isinstance(pid,str) or not re.fullmatch(r'p_[a-f0-9]{8}',pid):return fail(400,'invalid_persona')
            identity=resolve_identity(pid);p=principal(identity)
            if p.persona!=pid:return fail(403,'identity_mismatch')
            if action=='state':result=host.status(identity)
            elif action=='config':
                if type(body['enabled'])is not bool:return fail(400,'invalid_enabled')
                result=host.configure(identity,body['enabled'])
            elif action=='activity':result=host.activity(identity)
            elif action=='pending':result=host.pending(identity)
            elif action=='ack':
                if not isinstance(body['eventId'],str) or not re.fullmatch(r'[a-f0-9]{32}',body['eventId']):return fail(400,'invalid_event')
                result=host.acknowledge(identity,body['eventId'])
            elif action=='cancel':result=host.cancel(identity)
            elif action=='preview':result=host.preview(identity)
            elif action=='assets':result=host.assets(identity)
            elif action=='asset':result=host.asset(identity,body['asset_id'])
            elif action=='import':result=host.import_asset(identity,body['base64'])
            else:return fail(404,'not_found')
            return JSONResponse(result,headers=HEADERS)
        except (ValueError,TypeError,KeyError,OSError,OverflowError):return fail(409,'daily_operation_rejected')
    entries=[('state','GET','proactive/state'),('config','POST','proactive/config'),('activity','POST','proactive/activity'),
        ('pending','GET','proactive/pending'),('ack','POST','proactive/ack'),('cancel','POST','proactive/cancel'),
        ('preview','POST','proactive/preview'),('assets','GET','stickers'),('asset','GET','sticker'),('import','POST','sticker/import')]
    for action,method,route in entries:
        def make_endpoint(action):
            async def endpoint(request):return await dispatch(request,action)
            endpoint.__annotations__['request']=Request
            return endpoint
        app.add_api_route('/app/api/r27/'+route,make_endpoint(action),methods=[method],include_in_schema=False)


_instances={}
def get_host():
    from . import config
    root=config.DATA_DIR/'r27-daily'
    key=str(root.resolve())
    if key not in _instances:
        builtin=Path(__file__).resolve().parent.parent/'assets'/'r27-stickers'
        manifest=jsonstore.load(builtin/'manifest.json',{})
        _instances[key]=Host(root,builtin_root=builtin,builtin_manifest=manifest)
    return _instances[key]
