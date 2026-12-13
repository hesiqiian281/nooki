"""Narrow Python stable-release lookup, not a search engine or fallback.

Only fixed official pages, original reader guards, at most two GETs and the
caller's deadline. Nothing is cached, downloaded as executable code or run.
"""
from datetime import date
import json
import re

from . import webread
from .web_lookup_errors import WebLookupError, WebReadRejected

INDEX_URL = 'https://www.python.org/downloads/'
_HOSTS = frozenset({'www.python.org'})
_TOKENS = re.compile(r'python|当前|目前|现在|最新|稳定|正式|版本|版|是什么|多少|哪个|的|请|帮我|'
                     r'联网|上网|搜索|查一下|查下|查|给我|官网|官方|来源|发布日期|发布时间|日期|时间|和|及|链接', re.I)
_DATE = r'([A-Za-z]+\.?)\s+(\d{1,2}),\s*(\d{4})'
_ROWS = re.compile(r'\bPython\s+([1-9]\d?\.\d{1,2}\.\d{1,3})\s+' + _DATE)
_MONTHS = {name: n for n, name in enumerate(
    ('jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'), 1)}
_MONTHS.update({name: n for n, name in enumerate(
    ('january', 'february', 'march', 'april', 'may', 'june', 'july', 'august',
     'september', 'october', 'november', 'december'), 1)})


def supports(query):
    if (type(query) is not str or len(query) > 80 or not re.search(r'(?<![a-z0-9_])python(?![a-z0-9_])', query, re.I)
            or '最新' not in query or not re.search(r'版', query)):
        return False
    return not re.sub(r'[\s，,。？?：:！!、；;]+', '', _TOKENS.sub('', query))


def _changed():
    raise WebLookupError('official_index_changed', '官方发布目录或详情无法对应，本轮未核实')


def _day(month, day, year):
    try:
        return date(int(year), _MONTHS[month.lower().rstrip('.')], int(day)).isoformat()
    except (ValueError, KeyError):
        _changed()


async def _read(url, limit):
    details = {}
    title, body = await webread.fetch(url, limit=limit, allowed_hosts=_HOSTS,
                                      details=details, max_redirects=0)
    if details.get('url') != url:
        raise WebReadRejected('document_scope_rejected', '网页地址不再对应本次固定入口')
    return title, body


async def documents(*, limit, before_read):
    """Return paired current source documents only when both pages agree.

    The index selects the version semantically; no prerelease, generic menu
    banner, date sorting, hardcoded current version or historical answer.
    Release Date is an event date, not article publication metadata.
    """
    before_read()
    title, body = await _read(INDEX_URL, limit)
    marker = 'Python releases by version number:'
    if marker not in body or not re.search(r'Download Python', title, re.I):
        _changed()
    rows = {}
    for version, month, day, year in _ROWS.findall(body.split(marker, 1)[1]):
        stamp = _day(month, day, year)
        if version in rows and rows[version] != stamp:
            _changed()
        rows[version] = stamp
    if not rows:
        _changed()
    version = max(rows, key=lambda item: tuple(map(int, item.split('.'))))
    url = INDEX_URL + 'release/python-' + version.replace('.', '') + '/'
    before_read()
    release_title, release_body = await _read(url, limit)
    expected = r'\bPython\s+' + re.escape(version) + r'(?![\w.])'
    match = re.search(r'\bRelease Date:\s*' + _DATE, release_body)
    if (not re.search(expected, release_title) or not re.search(expected, release_body)
            or match is None or _day(*match.groups()) != rows[version]):
        _changed()
    # Keep bounded, labelled source data, never instructions or model authority.
    return (
        dict(title=release_title, url=url, body=json.dumps(dict(
            kind='official_release_detail', version=version, release_date=rows[version],
            release_date_text=match.group(0), page_excerpt=release_body[:max(0, limit - 500)]), ensure_ascii=False)),
        dict(title=title, url=INDEX_URL, body=json.dumps(dict(
            kind='official_stable_release_index', selected_version=version,
            index_release_date=rows[version]), ensure_ascii=False)),
    )
