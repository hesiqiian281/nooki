"""图片搜索：用 Bing 图片搜索（免 key），返回图片直链。

    pics.search("猫", 3) -> [(图片URL, 说明), ...]
"""
import random
import re

import httpx
from nonebot.log import logger

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0 Safari/537.36")

_MURL = re.compile(r'murl&quot;:&quot;(https?://[^&]+?)&quot;')
_MURL2 = re.compile(r'"murl":"(https?://[^"]+)"')
_TITLE = re.compile(r't&quot;:&quot;(.*?)&quot;')
_BAD = re.compile(r"\.(svg|gif)$", re.I)


def _clean(url: str) -> str:
    return url.replace("&amp;", "&").strip()


async def search(keyword: str, count: int = 3) -> list:
    """搜图，返回 [(url, title), ...]。"""
    kw = (keyword or "").strip()
    if not kw:
        return []
    try:
        async with httpx.AsyncClient(timeout=20, follow_redirects=True,
                                     headers={"User-Agent": UA}) as c:
            r = await c.get("https://www.bing.com/images/search",
                            params={"q": kw, "form": "HDRSC2", "first": 1})
            r.raise_for_status()
            html = r.text
    except Exception as e:
        logger.warning("搜图失败 {}: {}", kw, e)
        return []
    urls = [_clean(u) for u in _MURL.findall(html)] or [_clean(u) for u in _MURL2.findall(html)]
    out, seen = [], set()
    for u in urls:
        if u in seen or _BAD.search(u):
            continue
        seen.add(u)
        out.append((u, ""))
        if len(out) >= count:
            break
    return out


def pick_one(results: list):
    return random.choice(results) if results else None
