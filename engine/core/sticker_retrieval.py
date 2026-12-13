"""Shared bounded metadata retrieval. No gallery import, model, I/O or sender.

Adapted idea: dsh-meme searchRows (MIT): substring matches, Chinese n-grams.
Opaque IDs and presentation authorization remain owned by each channel host.
"""
from __future__ import annotations
from collections import Counter, OrderedDict, deque
import hashlib
import re
import threading

LIMIT = 12
MAX_ROWS = 4096
MAX_DESCRIPTION = 320
_ID = re.compile(r'u_[a-f0-9]{32}')
_WORDS = re.compile(r'[a-z0-9_]{2,48}|[\u3400-\u9fff]{1,120}')
_recent = OrderedDict()
_presentations = OrderedDict()
_lock = threading.RLock()


def terms(query):
    if type(query) is not str or len(query) > 16000:
        return ()
    result = []
    for word in _WORDS.findall(query.casefold()):
        if word not in result:
            result.append(word)
        if re.fullmatch(r'[\u3400-\u9fff]+', word) and len(word) > 2:
            for size in (3, 2):
                for index in range(len(word)-size+1):
                    token = word[index:index+size]
                    if token not in result:
                        result.append(token)
    return tuple(result[:96])


def description(value):
    if type(value) is not str:
        return ''
    return ' '.join(value.split())[:MAX_DESCRIPTION]


def recent_for(persona):
    with _lock:
        return tuple(_recent.get(persona, ()))


def note_used(persona, use_key, *, event_id=''):
    """Call after verified presentation/send only. Never an execution permit."""
    if (type(persona) is not str or not re.fullmatch(r'p_[a-f0-9]{8}', persona)
            or type(use_key) is not str or not 1 <= len(use_key) <= 128
            or type(event_id) is not str or len(event_id)>128):
        return False
    with _lock:
        if event_id:
            key=(persona,event_id)
            if key in _presentations:return False
            _presentations[key]=True
            while len(_presentations)>4096:_presentations.popitem(last=False)
        values = _recent.setdefault(persona, deque(maxlen=24))
        values.append(use_key)
        _recent.move_to_end(persona)
        while len(_recent) > 64:
            _recent.popitem(last=False)
    return True


def use_key(path):
    # Host-supplied canonical path only; the hash is not a model-supplied path.
    return hashlib.sha256(str(path).casefold().encode('utf-8')).hexdigest()


def retrieve(rows, query, *, limit=LIMIT, recent=(), seed=''):
    """Return relevant original rows; no positive hit means text only.

    Frequent keywords are ignored in memory, never rewritten in the old index.
    Same-turn stable tie salt allows exact catalog revalidation without random
    drift. A new turn changes tie order; verified recent use is downweighted.
    """
    if (type(rows) not in (list, tuple) or len(rows) > MAX_ROWS
            or type(limit) is not int or not 1 <= limit <= LIMIT
            or type(seed) is not str or len(seed) > 160):
        raise ValueError('invalid bounded retrieval')
    tokens = terms(query)
    if not tokens:
        return []
    accepted, counts = [], Counter()
    for row in rows:
        if type(row) is not dict or not _ID.fullmatch(str(row.get('asset_id', ''))):
            continue
        label = description(row.get('label', ''))[:40]
        caption = description(row.get('description', ''))
        keys = description(row.get('keywords', ''))
        keywords = set(terms(keys))
        counts.update(keywords)
        accepted.append((row, label, caption, keywords))
    common = {key for key, count in counts.items() if len(accepted) >= 8 and count * 2 >= len(accepted)}
    used = Counter(recent)
    ranked = []
    for row, label, caption, keywords in accepted:
        hay = (caption + ' ' + label).casefold()
        specific = keywords - common
        matched = [token for token in tokens if token in hay or any(token in key for key in specific)]
        if not matched:
            continue
        score = sum(min(len(token), 12) for token in matched)
        weight = score / (1 + used[row.get('use_key', row['asset_id'])] * 2)
        tie = hashlib.sha256((seed + ':' + row['asset_id']).encode()).hexdigest()
        ranked.append((-weight, tie, row))
    ranked.sort(key=lambda item: (item[0], item[1]))
    return [row for _, _, row in ranked[:limit]]
