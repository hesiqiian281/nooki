"""Read-only, bounded reminder projection; no store/credential/network imports.

Providers are host-owned: desktop_provider(principal) returns already-scoped
rows, binding_provider(principal) returns a current verified memory binding,
legacy_qq_provider(exact_private_scope) returns old reminder rows. Binding is
read eligibility only, never permission to send, migrate or cancel anything.
"""
from __future__ import annotations
import itertools
import math
import re

MAX_SCAN = 200
MAX_ITEMS = 20
MAX_TEXT = 240
_ID = re.compile(r'[A-Za-z0-9_-]{1,80}')
_PID = re.compile(r'p_[a-f0-9]{8}')
_PRIVATE = re.compile(r'[1-9][0-9]{4,11}')
_SENSITIVE = re.compile(r'(?:sk-[A-Za-z0-9_-]{8,}|(?:api[_ -]?key|authorization|bearer|password|密码)\s*[:=]|[A-Za-z]:[\\/]|\\\\|/(?:Users|home|tmp|workspace)/)', re.I)
_DESKTOP_STATES = {'scheduled', 'queued', 'presented', 'acknowledged', 'cancelled', 'expired'}


def _identity(principal):
    if (getattr(principal, 'actor', None) != 'local-user'
        or not isinstance(getattr(principal, 'persona', None), str)
        or not _PID.fullmatch(principal.persona)
        or getattr(principal, 'scope', None) != 'desktop:local-user:persona:' + principal.persona):
        raise ValueError('invalid desktop principal')
    return principal.scope, principal.persona


def _text(value):
    if not isinstance(value, str):
        return '', False
    if _SENSITIVE.search(value):
        return '【内容含本地路径或凭据信息，已隐藏】', True
    value = ''.join(c for c in value if ord(c) >= 32 or c in '\n\t')
    return value[:MAX_TEXT], len(value) > MAX_TEXT


def _rows(provider, argument):
    # Provider exceptions are handled without exposing paths or exception text.
    rows = provider(argument)
    if isinstance(rows, (str, bytes, dict)) or rows is None:
        raise ValueError('invalid provider rows')
    return list(itertools.islice(iter(rows), MAX_SCAN))


def _id(row):
    value = row.get('source', row.get('id'))
    return value if isinstance(value, str) and _ID.fullmatch(value) else None


def _desktop(rows, scope, persona):
    out, seen = [], set()
    for row in rows:
        if not isinstance(row, dict) or row.get('scope', scope) != scope or row.get('persona_id', persona) != persona:
            continue
        rid = _id(row)
        if not rid or rid in seen:
            continue
        text, clipped = _text(row.get('text'))
        if not text:
            continue
        stamp = row.get('due_at')
        stamp = stamp if type(stamp) in (int, float) and math.isfinite(stamp) and stamp >= 0 else None
        state = row.get('status')
        state = state if isinstance(state, str) and state in _DESKTOP_STATES else 'unknown'
        out.append({'id':rid, 'origin':'desktop', 'persona_id':persona,
            'role_assignment':'current', 'text':text, 'text_limited':clipped,
            'due_at':stamp, 'status':state, 'delivery_claim':'local_record_only'})
        seen.add(rid)
        if len(out) >= MAX_ITEMS:
            break
    return out


def _legacy(rows, scope):
    out, seen = [], set()
    for row in rows:
        # Unlike the scoped desktop provider, old QQ rows must prove their
        # exact private scope. Missing scope and all group rows are rejected.
        if not isinstance(row, dict) or row.get('scope') != scope:
            continue
        rid = _id(row)
        if not rid or rid in seen:
            continue
        text, clipped = _text(row.get('text'))
        if not text:
            continue
        kind = row.get('kind')
        if kind not in ('once', 'daily', 'weekly'):
            kind = 'unknown'
        raw_when = row.get('at') if kind == 'once' else row.get('time')
        pattern = r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}' if kind == 'once' else r'\d{2}:\d{2}'
        when = raw_when if isinstance(raw_when, str) and re.fullmatch(pattern, raw_when) else ''
        days = row.get('days')
        days = sorted({d for d in days if type(d) is int and 0 <= d <= 6}) if isinstance(days, (list, tuple)) else []
        if row.get('expired') is True:
            state = 'expired'
        elif row.get('enabled', True) is False:
            state = 'legacy_fired_marker' if kind == 'once' and isinstance(row.get('lastFiredOccurrence'), str) and row['lastFiredOccurrence'] else 'disabled'
        elif row.get('enabled', True) is True:
            state = 'scheduled'
        else:
            state = 'unknown'
        out.append({'id':rid, 'origin':'legacy_qq_private', 'persona_id':None,
            'role_assignment':'unassigned_legacy', 'text':text, 'text_limited':clipped,
            'kind':kind, 'when':when, 'days':days if kind == 'weekly' else [],
            'status':state, 'delivery_claim':'legacy_record_only_not_verified_delivery'})
        seen.add(rid)
        if len(out) >= MAX_ITEMS:
            break
    return out


def build_overview(principal, *, desktop_provider, legacy_qq_provider=None,
                   include_legacy_qq=False, binding_provider=None):
    """No implicit QQ lookup. A live verified binding AND explicit opt-in are
    required. No account/scope/path/config/raw provider record is returned.
    The host must ensure the authenticated requester may view this principal.
    """
    scope, persona = _identity(principal)
    if type(include_legacy_qq) is not bool:
        raise ValueError('invalid include_legacy_qq')
    result = {'schema':1, 'desktop':[], 'legacy_qq':[],
        'status':{'desktop':'unavailable', 'legacy_qq':'not_requested'},
        'limits':{'scan_per_source':MAX_SCAN, 'items_per_source':MAX_ITEMS, 'text_chars':MAX_TEXT},
        'limitations':['只读记录，不发送、取消、迁移或合并提醒。',
            '本机呈现不等于已读；QQ旧成功标记不证明这次实际送达。',
            '旧QQ提醒未分配角色，不自动归属当前角色；只列前述有界范围。']}
    if callable(desktop_provider):
        try:
            result['desktop'] = _desktop(_rows(desktop_provider, principal), scope, persona)
            result['status']['desktop'] = 'available'
        except Exception:
            result['status']['desktop'] = 'failed'
    if not include_legacy_qq:
        return result
    result['status']['legacy_qq'] = 'not_linked'
    if not callable(binding_provider):
        return result
    try:
        binding = binding_provider(principal)
        if (not isinstance(binding, dict) or binding.get('persona_id') != persona
            or binding.get('pool_mode') != 'unified-v1'
            or not isinstance(binding.get('qq_user'), str)
            or not _PRIVATE.fullmatch(binding['qq_user'])):
            return result
        if not callable(legacy_qq_provider):
            result['status']['legacy_qq'] = 'unavailable'
            return result
        keys = ('persona_id', 'pool_mode', 'qq_user', 'history_since', 'binding_epoch')
        frozen_binding = tuple(binding.get(k) for k in keys)
        qq_scope = 'private:' + binding['qq_user']
        rows = _rows(legacy_qq_provider, qq_scope)
        # Recheck after provider retrieval: unbind/rebind during a read must not
        # leak the previous private endpoint's records into the current view.
        current = binding_provider(principal)
        if not isinstance(current, dict) or tuple(current.get(k) for k in keys) != frozen_binding:
            result['status']['legacy_qq'] = 'binding_changed'
            return result
        result['legacy_qq'] = _legacy(rows, qq_scope)
        result['status']['legacy_qq'] = 'available'
    except Exception:
        result['status']['legacy_qq'] = 'failed'
    return result



def register_routes(app, *, authorized, resolve_identity, desktop_provider,
                    binding_provider=None, legacy_qq_provider=None, enabled=lambda: False):
    """Candidate-only authenticated read endpoint; no mutation/action route."""
    from fastapi.responses import JSONResponse
    from starlette.requests import Request

    async def overview(request):
        if (enabled() is not True or request.client is None
            or request.client.host not in {'127.0.0.1', '::1'} or authorized(request) is not True):
            return JSONResponse({'ok':False, 'error':'unauthorized'}, status_code=401)
        pairs = list(request.query_params.multi_items())
        query = dict(pairs)
        if (len(query) != len(pairs) or not {'persona_id'} <= set(query) <= {'persona_id','include_legacy_qq'}
            or not _PID.fullmatch(query.get('persona_id', ''))
            or query.get('include_legacy_qq', '0') not in {'0','1'}):
            return JSONResponse({'ok':False, 'error':'invalid query'}, status_code=400)
        try:
            identity = resolve_identity(query['persona_id'])
            if getattr(identity, 'persona_id', None) != query['persona_id']:
                raise ValueError('identity mismatch')
            from .desktop_daily_delivery import Principal
            principal = Principal('local-user', identity.persona_id, identity.scope)
            result = build_overview(principal, desktop_provider=desktop_provider,
                legacy_qq_provider=legacy_qq_provider, binding_provider=binding_provider,
                include_legacy_qq=query.get('include_legacy_qq', '0') == '1')
            return {'ok':True, 'overview':result}
        except Exception:
            return JSONResponse({'ok':False, 'error':'reminder overview unavailable'}, status_code=409)

    overview.__annotations__['request'] = Request
    app.add_api_route('/app/api/r27/reminders', overview, methods=['GET'])
