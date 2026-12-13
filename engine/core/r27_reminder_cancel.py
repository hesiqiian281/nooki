"""Authenticated desktop-only cancellation. No QQ provider or store access.

cancel_provider must atomically check a current-persona scheduled/queued local
schedule before cancelling; it must return only cancelled or not_found status.
A provider failure is uncertain, never proof that cancellation did not occur.
"""
import json
import re

_PID = re.compile(r'p_[a-f0-9]{8}')
_SOURCE = re.compile(r'[A-Za-z0-9_-]{1,80}')


def _unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate field')
        result[key] = value
    return result


def register_routes(app, *, authorized, resolve_identity, cancel_provider,
                    enabled=lambda: False):
    from fastapi.responses import JSONResponse
    from starlette.requests import Request
    from .desktop_daily_delivery import Principal

    async def cancel(request):
        if (enabled() is not True or request.client is None
            or request.client.host not in {'127.0.0.1', '::1'}
            or authorized(request) is not True):
            return JSONResponse({'ok': False, 'error': 'unauthorized'}, status_code=401)
        try:
            if request.query_params:
                raise ValueError('query not allowed')
            raw = bytearray()
            async for chunk in request.stream():
                raw.extend(chunk)
                if len(raw) > 512:
                    raise ValueError('body too large')
            body = json.loads(raw.decode('utf-8'), object_pairs_hook=_unique)
            if (not isinstance(body, dict) or set(body) != {'personaId', 'source'}
                or not isinstance(body['personaId'], str) or not _PID.fullmatch(body['personaId'])
                or not isinstance(body['source'], str) or not _SOURCE.fullmatch(body['source'])):
                raise ValueError('invalid body')
        except (ValueError, UnicodeError):
            return JSONResponse({'ok': False, 'error': 'invalid request'}, status_code=400)
        try:
            identity = resolve_identity(body['personaId'])
            if getattr(identity, 'persona_id', None) != body['personaId']:
                raise ValueError('identity mismatch')
            principal = Principal('local-user', identity.persona_id, identity.scope)
            principal.key()
            result = cancel_provider(principal, body['source'])
            if not isinstance(result, dict) or result.get('status') not in {'cancelled', 'not_found'}:
                raise ValueError('invalid cancellation receipt')
            return {'ok': True, 'status': result['status']}
        except Exception:
            # The provider may already have committed. Do not automatically retry.
            return JSONResponse({'ok': False, 'error': 'unavailable'}, status_code=409)

    cancel.__annotations__['request'] = Request
    app.add_api_route('/app/api/r27/reminders/cancel', cancel, methods=['POST'])


def register_edit_route(app,*,authorized,resolve_identity,edit_provider,enabled=lambda:False):
    """Current local task edit only. Same store, no QQ sender and no create route."""
    from fastapi.responses import JSONResponse
    from starlette.requests import Request
    from .desktop_daily_delivery import Principal

    async def edit(request):
        if (enabled()is not True or request.client is None or request.client.host not in {'127.0.0.1','::1'}
            or authorized(request)is not True):return JSONResponse({'ok':False,'error':'unauthorized'},status_code=401)
        try:
            if request.query_params:raise ValueError('query')
            raw=bytearray()
            async for chunk in request.stream():
                raw.extend(chunk)
                if len(raw)>4096:raise ValueError('size')
            body=json.loads(raw.decode('utf-8'),object_pairs_hook=_unique)
            if (type(body)is not dict or set(body)!={'personaId','source','when','text','revision'}
                or not all(type(v)is str for v in body.values())
                or not _PID.fullmatch(body['personaId']) or not _SOURCE.fullmatch(body['source'])
                or not re.fullmatch(r'[a-f0-9]{32}',body['revision'])
                or not 1<=len(body['when'])<=80 or not 1<=len(body['text'])<=500):raise ValueError('body')
        except (ValueError,UnicodeError):return JSONResponse({'ok':False,'error':'invalid request'},status_code=400)
        try:
            identity=resolve_identity(body['personaId'])
            if identity.persona_id!=body['personaId']:raise ValueError('identity')
            principal=Principal('local-user',identity.persona_id,identity.scope);principal.key()
            result=edit_provider(principal,body['source'],body['when'],body['text'],body['revision'])
            if type(result)is not dict or result.get('status')not in {'updated','not_current'}:raise ValueError('receipt')
            return {'ok':True,'status':result['status']}
        except Exception:return JSONResponse({'ok':False,'error':'修改未确认，请刷新核对；没有另建或自动重试'},status_code=409)
    edit.__annotations__['request']=Request
    app.add_api_route('/app/api/r27/reminders/edit',edit,methods=['POST'])
