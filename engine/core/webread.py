"""读网页并总结：丢个链接过来，它读完给你说重点。

不依赖额外 API Key —— 自己抓 HTML、剥标签转文本，再交给 DeepSeek 总结。
"""
import asyncio
import html as html_mod
import ipaddress
import re
import socket
from urllib.parse import urljoin, urlsplit

import httpx
from nonebot.log import logger

from . import config, deepseek
from .web_lookup_errors import WebReadRejected

_TAG = re.compile(r"<[^>]+>")
_SCRIPT = re.compile(r"<(script|style|noscript)[^>]*>.*?</\1>", re.S | re.I)
_TITLE = re.compile(r"<title[^>]*>(.*?)</title>", re.S | re.I)
_WS = re.compile(r"[ \t\r\f\v]+")
_NL = re.compile(r"\n{3,}")

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")
MAX_FETCH_BYTES = 8 * 1024 * 1024


async def check_public_url(url: str) -> None:
    """校验 URL 及其解析出的真实地址，阻止网页摘要变成 SSRF。"""
    parsed = urlsplit(url)
    host = (parsed.hostname or "").strip().lower()
    if (parsed.scheme not in {"http", "https"} or not host
            or parsed.username or parsed.password):
        raise ValueError("只支持公开的 http(s) 网页地址")
    if parsed.port not in (None, 80, 443, 8080, 8443):
        raise ValueError("不支持这个网页端口")
    if host in {"localhost", "localhost.localdomain", "metadata.google.internal"}:
        raise ValueError("拒绝访问本机地址")
    try:
        infos = await asyncio.to_thread(
            socket.getaddrinfo, host, parsed.port or (443 if parsed.scheme == "https" else 80),
            socket.AF_UNSPEC, socket.SOCK_STREAM,
        )
    except OSError as exc:
        raise ValueError("网页地址无法解析") from exc
    addresses = {item[4][0] for item in infos if item[4]}
    for raw in addresses:
        try:
            ip = ipaddress.ip_address(raw)
        except ValueError as exc:
            raise ValueError("网页地址解析异常") from exc
        if (ip.is_private or ip.is_loopback or ip.is_link_local
                or ip.is_reserved or ip.is_multicast or ip.is_unspecified):
            raise WebReadRejected('document_address_rejected', "拒绝访问内网地址")


def find_url(text: str) -> str:
    m = re.search(r"https?://[^\s，,。；;）)】\]]+", text or "")
    return m.group(0) if m else ""


async def fetch(url: str, limit: int | None = None, *, allowed_hosts=None, details=None, max_redirects=3):
    """抓网页，返回 (标题, 正文)。失败抛异常。"""
    if type(max_redirects) is not int or not 0 <= max_redirects <= 3:
        raise ValueError('invalid_redirect_budget')
    limit = limit or config.WEB_SUMMARY_CHARS
    current = url
    raw = None
    max_bytes = min(MAX_FETCH_BYTES, max(256 * 1024, int(limit) * 8))
    async with httpx.AsyncClient(timeout=25, follow_redirects=False,
                                 trust_env=False, headers={"User-Agent": UA}) as c:
        for _ in range(max_redirects + 1):
            parsed = urlsplit(current)
            if allowed_hosts is not None and (parsed.hostname not in allowed_hosts
                    or parsed.scheme != 'https' or parsed.username or parsed.password
                    or parsed.port not in (None, 443)):
                raise WebReadRejected('document_scope_rejected', "网页跳转超出本次受限来源")
            await check_public_url(current)
            async with c.stream("GET", current) as r:
                if 300 <= r.status_code < 400:
                    location = r.headers.get("location")
                    if not location:
                        raise ValueError("网页重定向缺少目标地址")
                    current = urljoin(current, location)
                    continue
                r.raise_for_status()
                declared = str(r.headers.get("content-length") or "").strip()
                if declared.isdigit() and int(declared) > max_bytes:
                    raise WebReadRejected('document_too_large', "网页响应超过大小上限")
                buf = bytearray()
                async for chunk in r.aiter_bytes():
                    buf.extend(chunk)
                    if len(buf) > max_bytes:
                        raise WebReadRejected('document_too_large', "网页响应超过大小上限")
                raw = bytes(buf).decode(r.encoding or "utf-8", errors="replace")
                break
        else:
            raise ValueError("网页重定向次数过多")
    if raw is None:
        raise ValueError("网页没有返回正文")
    title = ""
    m = _TITLE.search(raw)
    if m:
        title = html_mod.unescape(_TAG.sub("", m.group(1))).strip()[:120]
    body = _SCRIPT.sub(" ", raw)
    body = _TAG.sub(" ", body)
    body = html_mod.unescape(body)
    body = _WS.sub(" ", body)
    body = re.sub(r"\n\s*\n+", "\n", body)
    body = body.strip()
    if len(body) > limit * 3:
        body = body[: limit * 3]
    if details is not None:
        # Metadata is source material, not proof of the event's date.
        date = re.search(r'<meta\b[^>]*(?:property|name)=["\'](?:article:published_time|datePublished|date)["\'][^>]*content=["\']([^"\']{1,60})', raw, re.I)
        details.update(url=current, published_at=date.group(1) if date else '')
    return title, body


# 订阅抓取等其它联网功能也必须复用同一条 SSRF 防线。
_check_public_url = check_public_url


async def summarize(url: str) -> str:
    """抓取 + 总结，返回给 QQ 的文本。"""
    try:
        title, body = await fetch(url)
    except Exception as e:
        logger.warning("抓网页失败 {}: {}", url, e)
        return "😵 这个链接打不开（" + str(e)[:60] + "）"
    if len(body) < 80:
        return "😅 页面内容抓不到（可能是动态渲染或要登录）"
    prompt = ("下面是一个网页的正文，请用中文总结：\n"
              "1) 一句话说这是什么\n"
              "2) 3~5 条要点（每行一条，行首用「·」）\n"
              "3) 如果跟用户可能相关，补一句提醒\n"
              "要求：只写纯文本，不要 Markdown 表格/加粗/标题符号，总长 300 字以内。")
    content = "标题：" + (title or "（无）") + "\n链接：" + url + "\n\n正文：\n" + body
    try:
        text = await deepseek.chat_text(
            [{"role": "system", "content": prompt},
             {"role": "user", "content": content[-8000:] if hasattr(content, "__getitem__") else content}],
            max_tokens=1600,
        )
    except deepseek.DeepSeekError as e:
        return "😵 总结失败：" + str(e)[:80]
    out = (text or "").strip()
    if not out:
        return "😶 没总结出来，换个链接试试？"
    return out[: config.WEB_SUMMARY_CHARS]
