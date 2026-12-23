"""免 Key 的轻量网页搜索，仅返回搜索结果，不自动打开未知链接。"""
from __future__ import annotations

import asyncio
import html
import re
from html.parser import HTMLParser
from urllib.parse import parse_qs, unquote, urlencode, urljoin, urlsplit

import httpx

from .web_lookup_errors import WebLookupError

_TAG = re.compile(r"<[^>]+>")
_SEARCH_LOCK = asyncio.Semaphore(1)
_MAX_RESPONSE_BYTES = 2 * 1024 * 1024


def _clean(value: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(_TAG.sub("", value or ""))).strip()


def _real_url(value: str) -> str:
    query = parse_qs(urlsplit(value).query)
    return unquote(query.get("uddg", [value])[0])


class _Results(HTMLParser):
    """Keep each anchor's own title/URL together, including rejected rows.

    A challenge form always wins over result-looking markup. Topic words in
    real results are not by themselves a challenge; this does not solve one.
    """

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.rows = []
        self.current = None
        self.capture = None
        self.challenge = False

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        classes = (attrs.get('class') or '').split()
        if tag == 'form' and (attrs.get('id') in {'challenge-form', 'img-form'}
                              or '/anomaly.js' in (attrs.get('action') or '')):
            self.challenge = True
        if tag == 'input' and (attrs.get('name') or '').startswith('image-check_'):
            self.challenge = True
        if tag == 'a' and 'result__a' in classes:
            self.current = dict(title='', url=_real_url(attrs.get('href') or ''), snippet='')
            # The whole HTTP body is separately bounded. Only keep ten rows.
            if len(self.rows) < 10:
                self.rows.append(self.current)
            self.capture = [tag, 'title', '', 1]
        elif 'result__snippet' in classes and self.current is not None:
            self.capture = [tag, 'snippet', '', 1]
        elif self.capture and tag == self.capture[0]:
            self.capture[3] += 1

    def handle_data(self, data):
        if self.capture:
            self.capture[2] = (self.capture[2] + data)[:1200]

    def handle_endtag(self, tag):
        if self.capture and tag == self.capture[0]:
            self.capture[3] -= 1
            if self.capture[3] == 0:
                self.current[self.capture[1]] = _clean(self.capture[2])
                self.capture = None


def _results(body: str, limit: int) -> list[dict]:
    parser = _Results()
    parser.feed(body)
    parser.close()
    rows = [row for row in parser.rows if row['title'] and row['url'].startswith(('http://', 'https://'))]
    if parser.challenge or (not rows and any(word in body.lower() for word in
                                             ('captcha', 'challenge', 'unusual traffic'))):
        raise WebLookupError('challenge', "搜索服务暂时拦截了请求，请稍后再试")
    return [dict(title=row['title'][:160], url=row['url'][:500], snippet=row['snippet'][:300])
            for row in rows[:max(1, min(10, int(limit or 5)))]]


async def search(query: str, limit: int = 5, *, trust_env: bool = False) -> list[dict]:
    query = " ".join(str(query or "").split())[:120]
    if not query:
        return []
    url = "https://html.duckduckgo.com/html/?" + urlencode({"q": query})
    async with _SEARCH_LOCK:
        async with httpx.AsyncClient(timeout=12, follow_redirects=False, trust_env=bool(trust_env),
                                     headers={"User-Agent": "Mozilla/5.0 qq-deepseek-bot"}) as client:
            current = url
            for _ in range(3):
                async with client.stream("GET", current) as response:
                    if response.status_code not in (301, 302, 303, 307, 308):
                        response.raise_for_status()
                        declared = str(response.headers.get("content-length") or "")
                        if declared.isdigit() and int(declared) > _MAX_RESPONSE_BYTES:
                            raise WebLookupError('response_too_large', "搜索结果页面过大，已拒绝处理")
                        buf = bytearray()
                        async for chunk in response.aiter_bytes():
                            buf.extend(chunk)
                            if len(buf) > _MAX_RESPONSE_BYTES:
                                raise WebLookupError('response_too_large', "搜索结果页面过大，已拒绝处理")
                        body = bytes(buf).decode(response.encoding or "utf-8", errors="replace")
                        break
                    location = str(response.headers.get("location") or "").strip()
                if not location:
                    break
                next_url = urljoin(current, location)
                # 搜索页只允许继续留在 DuckDuckGo，避免把搜索服务变成
                # 任意 URL 请求器；真正打开用户链接仍走 webread 的 SSRF 守卫。
                if (urlsplit(next_url).scheme != "https"
                        or urlsplit(next_url).netloc not in {"html.duckduckgo.com", "duckduckgo.com"}):
                    raise WebLookupError('unsafe_redirect', "搜索服务返回了不安全的跳转")
                current = next_url
            if response.status_code in (301, 302, 303, 307, 308):
                return []
    return _results(body, limit)
