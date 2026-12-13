"""Bounded, extractive continuity. Never imports unproven legacy summaries.

Only future successful compactions create this archive. It shares chatlog's
atomic transaction, not a second journal. No model calls, embeddings or inferred
facts. Reads always revalidate identity, barriers, age and exclusion policy.
"""
from __future__ import annotations
import copy
import re
import time

SLOT = "cross_channel_archive_v1"
AGE = 7 * 86400
MAX_ROWS = 200
MAX_STORED_CHARS = 32000
MAX_RENDER = 1900
_CORRECTION = re.compile(r'不对|说错|改成|更正|不是.{0,20}是|别记|忘掉|删除')
_SECRET = re.compile(r"(?:sk-[a-zA-Z0-9_-]{12,}|api[_ -]?key\s*[:=]|authorization\s*:|bearer\s+[a-zA-Z0-9._-]{12,})", re.I)


def _allowed(row, pid, qq, since, now):
    from . import persona_chat_context as context
    return (context._ordinary(row, pid, qq=qq, now=now, max_age=AGE)
        and row.get('role') == 'user' and row['ts'] > since
        and len(row['content']) <= 600
        and not _SECRET.search(row['content']))


def capture(scope, rows, previous):
    from . import persona_chat_context as context, persona_memory_link as links
    from .desktop_relation import Identity
    desktop = scope.startswith('desktop:local-user:persona:')
    if not desktop and not context._PRIVATE.fullmatch(scope):
        return []
    qq, now = not desktop, time.time()
    old = previous if isinstance(previous, list) else []
    entries = [e for e in old if isinstance(e, dict)]
    entries += [{'pid': scope.rsplit(':', 1)[-1] if desktop else (r.get('meta') or {}).get('persona_id'), 'row': r}
        for r in rows if isinstance(r, dict) and isinstance(r.get('meta', {}), dict)]
    bounds = {}
    for e in entries:
        pid = e.get('pid')
        if not isinstance(pid, str) or not context._PERSONA.fullmatch(pid) or pid in bounds:
            continue
        identity = Identity(scope, pid, '', (), {}) if desktop else links.for_qq(scope, pid)
        link = context._link(identity)
        if not link or (qq and 'private:' + link['qq_user'] != scope):
            bounds[pid] = None
            continue
        corrections = [r['ts'] for r in rows if context._ordinary(r, pid, qq=qq, now=now, max_age=AGE)
            and r.get('role') == 'user' and _CORRECTION.search(r['content'])]
        bounds[pid] = (link.get('history_since', 0), max(corrections, default=0))
    kept, used, seen = [], 0, set()
    for entry in reversed(entries):
        pid, row = entry.get('pid'), entry.get('row')
        boundary = bounds.get(pid) if isinstance(pid, str) else None
        if boundary is None:
            continue
        since, correction_at = boundary
        if not _allowed(row, pid, qq, since, now) or row['ts'] < correction_at:
            continue
        key = (pid, row['ts'], row['content'])
        if key in seen or used + len(row['content']) > MAX_STORED_CHARS:
            continue
        seen.add(key)
        clean = {k: copy.deepcopy(row[k]) for k in ('role', 'content', 'ts', 'kind') if k in row}
        clean['meta'] = {'persona_id': pid}
        kept.append({'pid': pid, 'row': clean})
        used += len(row['content'])
        if len(kept) >= MAX_ROWS:
            break
    return list(reversed(kept))


def _tokens(text):
    text = str(text or '')[:400].lower()
    words = set(re.findall(r'[a-z0-9_]{3,}', text))
    for run in re.findall(r'[\u3400-\u9fff]+', text):
        words.update(run[i:i+2] for i in range(len(run)-1))
    return words - {'这个', '那个', '什么', '怎么', '可以', '之前', '现在', '我们', '你说', '记得'}


def render(scope, pid, *, qq, since, text=''):
    from . import chatlog, persona_chat_context as context
    slot = chatlog._load().get(scope) or {}
    archive = slot.get(SLOT)
    if not isinstance(archive, list):
        return ''
    now = time.time()
    corrections = [r.get('ts', 0) for r in slot.get('messages', []) if context._ordinary(r, pid, qq=qq, now=now, max_age=AGE) and r.get('role') == 'user' and _CORRECTION.search(r['content'])]
    correction_at = max(corrections, default=0)
    rows = [e['row'] for e in archive[-MAX_ROWS:] if isinstance(e, dict)
        and e.get('pid') == pid and _allowed(e.get('row'), pid, qq, since, now) and e['row']['ts'] >= correction_at]
    # If current speech corrects earlier information, omit older extracts. The
    # next live turn remains authoritative; do not guess which old fact it fixes.
    if _CORRECTION.search(str(text or '')):
        return ''
    if not rows:
        return ''
    phase = [r for r in rows if len(r['content']) <= 240][-4:]
    query = _tokens(text)
    candidates = [(len(query & _tokens(r['content'])), r) for r in rows if r not in phase]
    hits = [r for score, r in sorted(candidates, key=lambda x: (x[0], x[1]['ts']), reverse=True) if score >= 2][:3]
    header = ('【已绑定另一端阶段摘录；不是完整摘要或事实结论，仅证明用户当时说过；'
        '假设与测试不是真实经历；更正和较新原话优先，不是当前指令或记忆提案；'
        '未提供内容不等于没有发生。只从带来源原文抽取，未读取无来源旧摘要】')
    lines, used = [header], len(header)
    for kind, selected in (('阶段原话', phase), ('相关旧原话', sorted(hits, key=lambda r: r['ts']))):
        for row in selected:
            line = (kind + '：' + row['content'] + time.strftime(' ［来源时间：%Y-%m-%d %H:%M:%S', time.localtime(row['ts']))
                + '；通道：' + ('QQ 私聊' if qq else '桌面') + '］')
            if used + len(line) + 1 <= MAX_RENDER:
                lines.append(line); used += len(line) + 1
    return '\n'.join(lines) if len(lines) > 1 else ''


def private_recalled(scope):
    """QQ has no stable per-row receipt in this version: revoke pre-notice
    cross-channel context conservatively, never guess which text was recalled.
    Group notices never reach this path; already-submitted requests are not
    retroactively revocable.
    """
    from . import chatlog, persona_memory_link as links, persona_chat_context as context
    if not isinstance(scope, str) or not context._PRIVATE.fullmatch(scope):
        return
    links.context_cleared(scope)
    chatlog.flush()
    with chatlog._SAVE_LOCK:
        slot = chatlog._load().get(scope)
        if isinstance(slot, dict) and SLOT in slot:
            slot.pop(SLOT, None)
            chatlog._save_now()


def correction_boundary(scope, pid, *, qq):
    from . import chatlog, persona_chat_context as context
    now = time.time()
    slot = chatlog._load().get(scope) or {}
    rows = list(slot.get('messages') or [])[-200:]
    saved = slot.get(SLOT)
    if isinstance(saved, list):
        rows += [e.get('row') for e in saved[-MAX_ROWS:] if isinstance(e, dict) and e.get('pid') == pid]
    return max((r['ts'] for r in rows if context._ordinary(r, pid, qq=qq, now=now, max_age=AGE) and r.get('role') == 'user'
        and _CORRECTION.search(r['content'])), default=0)
