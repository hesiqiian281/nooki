"""Opt-in chat Search admission. No remote Fetch or chat-model calls here."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
import math
import time
from urllib.parse import urlsplit

import httpx

from .web_lookup_errors import WebLookupError

_PAID_LOCK = asyncio.Semaphore(1)
_TAVILY_URL = 'https://api.tavily.com/search'
_TAVILY_MAX_BYTES = 512 * 1024


@dataclass(frozen=True, slots=True)
class SearchUsage:
    provider: str
    request_attempts: int = 0
    http_status: int | None = None
    outcome: str = 'not_attempted'
    documented_cost_usd_estimate: str | None = '0'
    actual_bill_checked: bool = False


def _selection():
    from .feature import get
    item = get('web_search')
    if item is None:
        return 'duckduckgo_html', False
    return item.setting('CHAT_PROVIDER'), item.setting('DEEPSEEK_PAID_ENABLED')


def _feature_setting(name: str, default=''):
    from .feature import get
    item = get('web_search')
    if item is None:
        return default
    try:
        return item.setting(name)
    except KeyError:
        return default


def _standalone_deepseek_key() -> str:
    raw = _feature_setting('DEEPSEEK_API_KEY', '')
    return str(raw or '').strip() if type(raw) is str else ''


def _tavily_key() -> str:
    raw = _feature_setting('TAVILY_API_KEY', '')
    return str(raw or '').strip() if type(raw) is str else ''


def _allow_proxy() -> bool:
    return bool(_feature_setting('ALLOW_PROXY', False))


def _official(config):
    # Unknown provider spellings must not inherit config's legacy fallback.
    if config.PROVIDER != 'deepseek' or config._PROVIDER_RAW not in ('', 'deepseek'):
        return False
    try:
        parts = urlsplit(config.BASE_URL)
        return (parts.scheme == 'https' and parts.hostname == 'api.deepseek.com'
            and parts.port in (None, 443) and not parts.username and not parts.password
            and not parts.query and not parts.fragment and parts.path.rstrip('/') in ('', '/v1'))
    except (ValueError, TypeError):
        return False


async def _search_tavily(query: str, *, site_host: str | None, deadline: float, usage: list) -> list[dict]:
    from . import chat_web, deepseek_web_candidate as api
    key = api._key(_tavily_key())
    search_query = query + (' site:' + site_host if site_host else '')
    attempts, status, outcome = 0, None, 'not_attempted'

    def publish():
        usage[:] = [SearchUsage('tavily', attempts, status, outcome, '0')]

    remaining = min(6.0, deadline - time.monotonic())
    if remaining <= 0:
        raise TimeoutError('lookup_deadline_expired')
    try:
        async with asyncio.timeout(remaining):
            async with _PAID_LOCK:
                if _tavily_key() != key or _selection()[0] != 'tavily' or not chat_web._enabled():
                    raise WebLookupError('search_settings_changed', '查询配置已变化')
                if time.monotonic() >= deadline:
                    raise TimeoutError('lookup_deadline_expired')
                attempts, outcome = 1, 'response_unknown'
                publish()
                async with httpx.AsyncClient(timeout=remaining, follow_redirects=False,
                                             trust_env=_allow_proxy()) as client:
                    async with client.stream(
                        'POST',
                        _TAVILY_URL,
                        headers={'Content-Type': 'application/json'},
                        json={
                            'api_key': key,
                            'query': search_query,
                            'max_results': chat_web.MAX_SOURCES,
                            'search_depth': 'basic',
                            'include_answer': False,
                        },
                    ) as response:
                        status = response.status_code
                        if status != 200:
                            outcome = 'failed'
                            publish()
                        response.raise_for_status()
                        declared = response.headers.get('content-length', '')
                        if declared.isdigit() and int(declared) > _TAVILY_MAX_BYTES:
                            raise WebLookupError('response_too_large', '查询响应超过大小上限')
                        body = bytearray()
                        async for part in response.aiter_bytes():
                            body.extend(part)
                            if len(body) > _TAVILY_MAX_BYTES:
                                raise WebLookupError('response_too_large', '查询响应超过大小上限')
                try:
                    value = json.loads(bytes(body))
                except (ValueError, UnicodeError) as from_error:
                    raise WebLookupError('invalid_response', '查询响应不是有效JSON') from from_error
                rows = value.get('results') if isinstance(value, dict) else None
                if type(rows) is not list:
                    raise WebLookupError('invalid_response', '搜索结果结构不符合约定')
                out, seen = [], set()
                for row in rows[:chat_web.MAX_SOURCES]:
                    if type(row) is not dict:
                        continue
                    url = chat_web._safe_url(row.get('url'))
                    if not url or url in seen or type(row.get('title')) is not str:
                        continue
                    seen.add(url)
                    snippet = row.get('content')
                    if type(snippet) is not str:
                        snippet = row.get('snippet') if type(row.get('snippet')) is str else ''
                    out.append(dict(
                        title=chat_web._text(row['title'], 160),
                        url=url,
                        snippet=chat_web._text(snippet, 300),
                        published_at=chat_web._text(
                            row.get('published_date') if type(row.get('published_date')) is str else '', 60
                        ),
                    ))
                outcome = 'success' if out else 'empty'
                return out
    finally:
        publish()


async def search(query: str, *, site_host: str | None, deadline: float, usage: list) -> list[dict]:
    """Exactly one selected search; receipt survives failure/cancel; never fallback.

    A fresh call represents a new host lookup, not a retry permit. The caller
    must retain its original task deadline; waiting for the paid lock consumes it.
    The feature's explicit cost opt-in is separate from model token accounting.
    """
    from . import chat_web, websearch
    if not chat_web._query_safe(query):
        raise ValueError('public_query_required')
    if site_host is not None and site_host not in {host for _, hosts in chat_web._HOSTS for host in hosts}:
        raise ValueError('reviewed_official_host_required')
    if type(deadline) not in (int, float) or not math.isfinite(deadline) or deadline <= time.monotonic():
        raise TimeoutError('lookup_deadline_expired')
    provider, paid = _selection()
    if provider not in ('duckduckgo_html', 'deepseek', 'tavily'):
        raise WebLookupError('provider_unavailable', '查证提供方不受支持')
    usage[:] = [SearchUsage(provider)]
    if provider == 'duckduckgo_html':
        # Preserve the original free-search path and legacy command behavior.
        search_query = query + (' site:' + site_host if site_host else '')
        usage[:] = [SearchUsage(provider, 1, outcome='started')]
        if _allow_proxy():
            rows = await websearch.search(search_query, limit=chat_web.MAX_SOURCES, trust_env=True)
        else:
            rows = await websearch.search(search_query, limit=chat_web.MAX_SOURCES)
        usage[:] = [SearchUsage(provider, 1, outcome='success' if rows else 'empty')]
        return rows
    if provider == 'tavily':
        return await _search_tavily(query, site_host=site_host, deadline=deadline, usage=usage)
    if paid is not True:
        raise WebLookupError('paid_search_disabled', '尚未明确启用收费搜索')
    from . import config, deepseek_web_candidate as api
    standalone = _standalone_deepseek_key()
    using_standalone = bool(standalone)
    if using_standalone:
        # Standalone DeepSeek Search key works with ANY main chat model (e.g. Gemini/Claude RP).
        key = api._key(standalone)
        binding = None
    else:
        if not _official(config):
            raise WebLookupError('provider_config_mismatch', '需要官方DeepSeek模型配置')
        # Read the selected credential only after the metadata and cost gates.
        key = api._key(config.API_KEY)
        binding = (config.OWNED_DRAFT_CONFIG_EPOCH, config.PROVIDER, config._PROVIDER_RAW, config.BASE_URL)
    attempts, status, outcome = 0, None, 'not_attempted'

    def publish():
        if outcome == 'success':
            cost = '0.00075'
        elif outcome == 'empty' or not attempts or status is not None and status != 200:
            cost = '0'
        else:
            cost = None  # Lost/invalid/oversized 200 response: cannot infer no charge.
        usage[:] = [SearchUsage('deepseek', attempts, status, outcome, cost)]

    def before_send():
        nonlocal attempts, outcome
        if attempts:
            raise WebLookupError('search_permit_spent', '本次查询发送许可已使用')
        if using_standalone:
            key_changed = (_standalone_deepseek_key() != key)
        else:
            key_changed = (
                binding != (config.OWNED_DRAFT_CONFIG_EPOCH, config.PROVIDER, config._PROVIDER_RAW, config.BASE_URL)
                or config.API_KEY != key
            )
        if key_changed or _selection() != ('deepseek', True) or not chat_web._enabled():
            raise WebLookupError('search_settings_changed', '查询配置已变化')
        if time.monotonic() >= deadline:
            raise TimeoutError('lookup_deadline_expired')
        attempts, outcome = 1, 'response_unknown'
        publish()

    def observe_status(value):
        nonlocal status, outcome
        status = value
        if value != 200:
            outcome = 'failed'
        publish()

    try:
        async with asyncio.timeout(min(6.0, deadline - time.monotonic())):
            async with _PAID_LOCK:
                rows = await api.search(query, site_host=site_host, api_key=key, deadline=deadline,
                    before_send=before_send, observe_status=observe_status)
                outcome = 'success' if rows else 'empty'
                return rows
    finally:
        # No exception, HTTP object, credential or query goes into this receipt.
        publish()
