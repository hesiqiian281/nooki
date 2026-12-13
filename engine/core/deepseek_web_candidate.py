"""Fixed DeepSeek Search/Fetch protocol. No configuration or credentials read.

Importing this module enables nothing. The opt-in Search caller must supply a key and
an original monotonic deadline. Fetch cannot attest the final redirected URL;
its output must NOT be promoted to chat_web's official_page_read evidence.
"""
import asyncio
from dataclasses import dataclass
import json
import time
from urllib.parse import urlsplit

import httpx

from . import chat_web, webread
from .web_lookup_errors import WebLookupError

BASE_URL = 'https://api.deepseek.com'
MAX_RESPONSE_BYTES = 512 * 1024
FETCH_HOSTS = frozenset(host for _, hosts in chat_web._HOSTS for host in hosts)


@dataclass(frozen=True, slots=True)
class FetchPage:
    title: str
    excerpt: str
    requested_url: str
    final_url_verified: bool = False


def _key(value):
    if (type(value) is not str or not value or len(value) > 4096
            or any(ord(c) < 33 or ord(c) > 126 for c in value)):
        raise WebLookupError('auth', '搜索凭据缺失或格式无效')
    return value


def _remaining(deadline):
    if type(deadline) not in (int, float) or not 0 < deadline - time.monotonic() < float('inf'):
        raise TimeoutError('lookup_deadline_expired')
    return min(6.0, deadline - time.monotonic())


async def _post(endpoint, payload, *, api_key, deadline, before_send=None, observe_status=None):
    key, remaining = _key(api_key), _remaining(deadline)
    # Fixed endpoint, no caller-supplied base URL, redirects, proxy environment or retries.
    async with asyncio.timeout(remaining):
        async with httpx.AsyncClient(timeout=remaining, follow_redirects=False, trust_env=False) as client:
            if before_send is not None:
                before_send()
            async with client.stream('POST', BASE_URL + endpoint,
                    headers={'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'},
                    json=payload) as response:
                if observe_status is not None:
                    observe_status(response.status_code)
                response.raise_for_status()
                if response.status_code != 200:
                    raise WebLookupError('invalid_response', '查询响应状态不符合约定')
                declared = response.headers.get('content-length', '')
                if declared.isdigit() and int(declared) > MAX_RESPONSE_BYTES:
                    raise WebLookupError('response_too_large', '查询响应超过大小上限')
                body = bytearray()
                async for part in response.aiter_bytes():
                    body.extend(part)
                    if len(body) > MAX_RESPONSE_BYTES:
                        raise WebLookupError('response_too_large', '查询响应超过大小上限')
                try:
                    value = json.loads(bytes(body))
                except (ValueError, UnicodeError) as from_error:
                    raise WebLookupError('invalid_response', '查询响应不是有效JSON') from from_error
                if type(value) is not dict:
                    raise WebLookupError('invalid_response', '查询响应结构不符合约定')
                return value


async def search(query, *, api_key, deadline, site_host=None, before_send=None, observe_status=None):
    if not chat_web._query_safe(query):
        raise ValueError('public_query_required')
    if site_host is not None and site_host not in FETCH_HOSTS:
        raise ValueError('reviewed_official_host_required')
    search_query = query + (' site:' + site_host if site_host else '')
    value = await _post('/v1/tools/search', dict(query=search_query, count=3, need_content=False),
                        api_key=api_key, deadline=deadline, before_send=before_send, observe_status=observe_status)
    rows = value.get('results')
    if type(rows) is not list:
        raise WebLookupError('invalid_response', '搜索结果结构不符合约定')
    out, seen = [], set()
    for row in rows[:3]:
        if type(row) is not dict:
            continue
        url = chat_web._safe_url(row.get('url'))
        if not url or url in seen or type(row.get('title')) is not str:
            continue
        seen.add(url)
        snippet = row.get('snippet')
        if type(snippet) is not str:
            snippet = row.get('summary') if type(row.get('summary')) is str else ''
        out.append(dict(title=chat_web._text(row['title'], 160), url=url,
                        snippet=chat_web._text(snippet, 300),
                        published_at=chat_web._text(row.get('date') if type(row.get('date')) is str else '', 60)))
    if rows and not out:
        raise WebLookupError('invalid_response', '搜索未返回安全可用的结果')
    return out


async def fetch(url, *, api_key, deadline):
    _key(api_key)
    safe = chat_web._safe_url(url)
    if not safe or urlsplit(safe).hostname not in FETCH_HOSTS:
        raise ValueError('reviewed_official_url_required')
    # Same caller deadline covers DNS validation and the one paid fetch request.
    async with asyncio.timeout(_remaining(deadline)):
        await webread.check_public_url(safe)
        value = await _post('/v1/tools/fetch', dict(url=safe), api_key=api_key, deadline=deadline)
    if type(value.get('content')) is not str or not value['content'].strip():
        raise WebLookupError('empty_document', '未取得页面正文')
    return FetchPage(chat_web._text(value.get('title') if type(value.get('title')) is str else '', 160),
                     value['content'][:chat_web.MAX_BODY_CHARS], safe)
