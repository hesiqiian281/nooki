"""R29-only host adapter for explicitly authorized existing raster galleries.

No default gallery scan, import/upload, model call or external send. The same
LegacyGallery instance backs the desktop picker and the same-turn model IDs.
"""
from __future__ import annotations
import hmac
import os
import re
import threading
from pathlib import Path

from . import r27_daily_host

REVISION = 'ph1-r29-existing-gallery'
_PID = re.compile(r'p_[a-f0-9]{8}')
_ID = re.compile(r'u_[a-f0-9]{32}')
_GEN = re.compile(r'[a-f0-9]{32}')
_STATUSES = {'ready', 'unauthorized', 'unavailable', 'capacity_exceeded'}
_HEADERS = {'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'}


class GalleryHost:
    def __init__(self, gallery, daily_host, resolve_identity, *, managed_root):
        self.gallery, self.daily, self.resolve_identity = gallery, daily_host, resolve_identity
        self.managed_root = str(managed_root)
        self.original_asset = daily_host.asset
        self.lock = threading.RLock()

    def _identity(self, identity, *, active=False):
        p = r27_daily_host.principal(identity)
        if p.scope != 'desktop:local-user:persona:' + p.persona:
            raise ValueError('gallery_desktop_identity_required')
        fresh = self.resolve_identity(p.persona)
        if (fresh.persona_id != p.persona or fresh.scope != identity.scope
                or fresh.card != identity.card):
            raise ValueError('gallery_identity_changed')
        view = self.daily.view
        if active and (view.get('personaId') != p.persona
                or type(view.get('viewEpoch')) is not int or view['viewEpoch'] < 0):
            raise ValueError('gallery_current_role_required')
        return (p.persona, identity.scope, repr(fresh.card),
                view.get('viewEpoch') if active else None)

    def _token(self, identity, *, channel='desktop'):
        if channel != 'desktop':
            raise ValueError('gallery_channel_not_authorized')
        identity_token = self._identity(identity, active=True)
        epoch = self.daily.proactive.status(r27_daily_host.principal(identity))['epoch']
        if type(epoch) is not int or epoch < 0:
            raise ValueError('gallery_invalid_epoch')
        state = self.gallery.state(identity, channel=channel)
        return identity_token, epoch, state.get('generation'), state.get('authorized')

    @staticmethod
    def _public(raw, pid, *, catalog=False):
        if (type(raw) is not dict or raw.get('ok') is not True
                or type(raw.get('authorized')) is not bool
                or raw.get('generation') is not None and (not isinstance(raw['generation'],str) or not _GEN.fullmatch(raw['generation']))
                or raw.get('source') not in {None,'native','managed'}
                or raw['authorized'] and (raw.get('generation') is None or raw.get('source') is None)
                or not raw['authorized'] and raw.get('source') is not None):
            raise ValueError('gallery_state_unconfirmed')
        out = {name:raw[name] for name in ('ok','authorized','generation','source')}
        out['personaId'] = pid
        if catalog:
            items, limit, total = raw.get('items'), raw.get('limit'), raw.get('total')
            offset, more, next_offset = raw.get('offset'), raw.get('more'), raw.get('nextOffset')
            if (raw.get('status') not in _STATUSES or type(limit) is not int or not 1 <= limit <= 256
                    or type(offset) is not int or not 0 <= offset <= 4096
                    or type(items) is not list or len(items) > limit
                    or total is not None and (type(total) is not int or not 0 <= total <= 4096)
                    or type(more) is not bool
                    or next_offset is not None and (type(next_offset) is not int or not offset < next_offset <= 4096)
                    or more != (next_offset is not None)
                    or raw.get('status') == 'ready' and (not raw['authorized'] or total is None)
                    or raw.get('status') != 'ready' and items):
                raise ValueError('gallery_catalog_unconfirmed')
            projected = []
            for item in items:
                if (type(item) is not dict or set(item) != {'asset_id','label'}
                        or not isinstance(item['asset_id'],str) or not _ID.fullmatch(item['asset_id'])
                        or type(item['label']) is not str or not item['label'].strip()
                        or len(item['label']) > 40 or any(ord(c)<32 for c in item['label'])):
                    raise ValueError('gallery_item_unconfirmed')
                projected.append(dict(item))
            out.update(items=projected, status=raw['status'], limit=limit, offset=offset,
                       total=total, more=more, nextOffset=next_offset)
            if 'tags' in raw:
                tags=raw['tags']
                if (type(tags) is not list or len(tags)>128 or any(type(value) is not str
                        or not value.strip() or len(value)>40 or any(ord(c)<32 for c in value) for value in tags)):
                    raise ValueError('gallery_tags_unconfirmed')
                out['tags']=tags[:]
        return out

    def state(self, identity, *, channel='desktop'):
        if channel != 'desktop':
            raise ValueError('gallery_channel_not_authorized')
        with self.lock:
            before = self._identity(identity)
            result = self._public(self.gallery.state(identity, channel=channel), identity.persona_id)
            if before != self._identity(identity):
                raise ValueError('gallery_identity_changed')
            return result

    def catalog(self, identity, *, channel='desktop', offset=0, limit=64, query='', tag=''):
        if type(offset) is not int or not 0 <= offset <= 4096 or type(limit) is not int or not 1 <= limit <= 256:
            raise ValueError('gallery_invalid_page')
        with self.lock:
            before = self._token(identity, channel=channel)
            raw = self.gallery.catalog(identity, channel=channel, offset=offset, limit=limit, query=query, tag=tag)
            if before != self._token(identity, channel=channel):
                raise ValueError('gallery_catalog_changed')
            return self._public(raw, identity.persona_id, catalog=True)

    def assets(self, identity):
        # The AI sees a bounded subset, never a silently implied whole gallery.
        return self.catalog(identity, offset=0, limit=256)

    def asset(self, identity, asset_id, *, channel='desktop'):
        if not isinstance(asset_id,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,80}',asset_id):
            raise ValueError('gallery_invalid_asset_id')
        with self.lock:
            before = self._token(identity, channel=channel)
            if self.gallery.owns_id(asset_id):
                # A reserved ID belongs to the authorized-reference service even
                # after revoke/restart/missing file. Never fall back on failure.
                result = self.gallery.asset(identity,asset_id,channel=channel)
            else:
                result = self.original_asset(identity,asset_id)
            if before != self._token(identity,channel=channel):
                raise ValueError('gallery_asset_changed')
            return result

    def authorize(self, identity, selected_root, *, source):
        if (source not in {'native','managed'} or type(selected_root) is not str
                or not 1 <= len(selected_root) <= 4096 or any(ord(c)<32 for c in selected_root)):
            raise ValueError('gallery_invalid_authorization')
        if source == 'managed' and os.path.normcase(os.path.abspath(selected_root)) != os.path.normcase(os.path.abspath(self.managed_root)):
            raise ValueError('gallery_managed_root_mismatch')
        with self.lock:
            before = self._identity(identity,active=True)
            result = self.gallery.authorize(identity,selected_root,source=source)
            try:
                if before != self._identity(identity,active=True):
                    raise ValueError('gallery_identity_changed')
                self.daily.activity(identity)  # Revokes stale candidate/catalog epochs.
                return self._public(result,identity.persona_id)
            except Exception:
                self.gallery.revoke(identity)
                raise

    def revoke(self, identity):
        with self.lock:
            before = self._identity(identity,active=True)
            result = self.gallery.revoke(identity)
            self.daily.activity(identity)
            if before != self._identity(identity,active=True):
                raise ValueError('gallery_identity_changed')
            return self._public(result,identity.persona_id)

    def reject_second_library_write(self, *_args, **_kwargs):
        raise ValueError('use_existing_gallery_management')


def resolve_selection(host, identity, catalog, selection, *, current):
    """Reference-ID equivalent of the R28 content-hash presentation boundary.

LegacyGallery verifies the authorized original file, stat and decoded raster.
The opaque reference ID is deliberately not forced into a content-hash ID.
"""
    from . import r28_sticker_protocol as protocol
    adapter = getattr(host,'_r29_gallery_adapter',None)
    try:
        if not isinstance(adapter,GalleryHost) or not adapter.gallery.owns_id(selection.asset_id):
            return None
        before = current()
        if not protocol.presentation_allowed(selection,catalog,**before):
            return None
        generation = adapter.state(identity)['generation']
        fresh = protocol.capture_catalog(host,identity,epoch=catalog.epoch,turn_id=catalog.turn_id,channel=catalog.channel)
        if fresh.fingerprint != catalog.fingerprint:
            return None
        payload = adapter.asset(identity,selection.asset_id,channel=catalog.channel)
        if (generation != adapter.state(identity)['generation']
                or not protocol.presentation_allowed(selection,catalog,**current())):
            return None
        return payload
    except Exception:
        return None


def register_routes(app, *, adapter, authorized, read_json, resolve_identity, host_secret=None):
    from fastapi.responses import JSONResponse
    from starlette.requests import Request
    secret = os.getenv('R24_DSH_HOST_TOKEN','') if host_secret is None else host_secret
    def fail(status,code):
        return JSONResponse({'ok':False,'error':code},status_code=status,headers=_HEADERS)
    async def dispatch(request,action):
        try:
            if request.client is None or request.client.host not in {'127.0.0.1','::1'} or authorized(request) is not True:
                return fail(401,'unauthorized')
            private = action in {'authorize','revoke','managed-root'}
            if private and (not secret or not hmac.compare_digest(request.headers.get('x-dsh-host-token',''),secret)):
                return fail(403,'host_confirmation_required')
            if action=='managed-root':
                if request.scope.get('query_string',b''):
                    return fail(400,'invalid_query')
                return {'ok':True,'root':adapter.managed_root}
            if request.method=='GET':
                fields=set(request.query_params)
                valid = ('persona_id' in fields and fields <= {'persona_id','offset','query','tag'}) if action=='catalog' else fields == {'persona_id'}
                if not valid or any(len(request.query_params.getlist(k))!=1 for k in fields):
                    return fail(400,'invalid_query')
                pid=request.query_params['persona_id']
                offset=request.query_params.get('offset','0')
                if not re.fullmatch(r'0|[1-9][0-9]{0,3}',offset) or int(offset)>4096:
                    return fail(400,'invalid_offset')
            else:
                if request.scope.get('query_string',b''):
                    return fail(400,'invalid_query')
                body,error=await read_json(request,6144)
                if error:return error
                fields={'personaId','root','source'} if action=='authorize' else {'personaId'}
                if type(body)is not dict or set(body)!=fields:
                    return fail(400,'invalid_schema')
                pid=body['personaId']
            if not isinstance(pid,str) or not _PID.fullmatch(pid):
                return fail(400,'invalid_persona')
            identity=resolve_identity(pid)
            if identity.persona_id!=pid:
                return fail(403,'identity_mismatch')
            if action=='state':return adapter.state(identity)
            if action=='catalog':return adapter.catalog(identity,offset=int(offset),limit=64,
                query=request.query_params.get('query',''),tag=request.query_params.get('tag',''))
            if action=='authorize':return adapter.authorize(identity,body['root'],source=body['source'])
            return adapter.revoke(identity)
        except (ValueError,TypeError,KeyError,OSError):
            return fail(409,'gallery_operation_rejected')
    for action,method in (('state','GET'),('catalog','GET'),('managed-root','GET'),('authorize','POST'),('revoke','POST')):
        def endpoint(action):
            async def route(request):return await dispatch(request,action)
            route.__annotations__['request']=Request
            return route
        app.add_api_route('/app/api/gallery/'+action,endpoint(action),methods=[method],include_in_schema=False)


def install(app, *, authorized, read_json, resolve_identity, daily_host=None,
            gallery=None, managed_root=None, host_secret=None, revision=REVISION, reuse_original_gallery=False):
    from . import config, r28_runtime
    from .r29_legacy_gallery import LegacyGallery
    daily_host = daily_host or r28_runtime.get_host()
    if hasattr(daily_host,'_r29_gallery_adapter'):
        raise ValueError('gallery_already_installed')
    if gallery is None:
        # These are already configured application roots. Never call memes._roots:
        # its legacy home/DSH discovery is not permission to browse private folders.
        roots=[Path(managed_root if managed_root is not None else config.STICKER_DIR)]
        roots.extend(Path(value.strip()).expanduser().absolute() for value in getattr(config,'MEME_DIRS_RAW','').split(os.pathsep) if value.strip())
        builtin=getattr(config,'BUILTIN_STICKER_DIR',None)
        if builtin is not None:roots.append(Path(builtin))
        if reuse_original_gallery:
            # R32 explicitly reuses the original manager's same bounded sources.
            from . import memes
            roots.extend(memes._roots(bounded=True))
        gallery=LegacyGallery(config.DATA_DIR/'r29-gallery',configured_roots=tuple(dict.fromkeys(roots)))
    adapter = GalleryHost(gallery,daily_host,resolve_identity,managed_root=(config.STICKER_DIR if managed_root is None else managed_root))
    register_routes(app,adapter=adapter,authorized=authorized,read_json=read_json,
                    resolve_identity=resolve_identity,host_secret=host_secret)
    daily_host.assets=adapter.assets
    daily_host.asset=adapter.asset
    daily_host.import_asset=adapter.reject_second_library_write
    daily_host.label_asset=adapter.reject_second_library_write
    daily_host._r29_gallery_adapter=adapter
    r28_runtime.BUILD_REVISION=revision
    return adapter
