"""Opt-in chat Search admission. No remote Fetch or chat-model calls here."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import math
import time
from urllib.parse import urlsplit

from .web_lookup_errors import WebLookupError

_PAID_LOCK = asyncio.Semaphore(1)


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
    if provider not in ('duckduckgo_html', 'deepseek'):
        raise WebLookupError('provider_unavailable', '查证提供方不受支持')
    usage[:] = [SearchUsage(provider)]
    if provider == 'duckduckgo_html':
        # Preserve the original free-search path and legacy command behavior.
        search_query = query + (' site:' + site_host if site_host else '')
        usage[:] = [SearchUsage(provider, 1, outcome='started')]
        rows = await websearch.search(search_query, limit=chat_web.MAX_SOURCES)
        usage[:] = [SearchUsage(provider, 1, outcome='success' if rows else 'empty')]
        return rows
    if paid is not True:
        raise WebLookupError('paid_search_disabled', '尚未明确启用收费搜索')
    from . import config, deepseek_web_candidate as api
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
        if (binding != (config.OWNED_DRAFT_CONFIG_EPOCH, config.PROVIDER, config._PROVIDER_RAW, config.BASE_URL)
                or config.API_KEY != key or _selection() != ('deepseek', True) or not chat_web._enabled()):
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
