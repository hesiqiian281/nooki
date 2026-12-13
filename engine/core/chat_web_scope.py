"""Conservative lexical retrieval scope, not a fact or relevance verifier."""
import re

_PLATFORMS = (
    ('steam', r'(?<![a-z0-9])steam(?![a-z0-9])'),
    ('epic', r'(?<![a-z0-9])epic(?![a-z0-9])'),
    ('playstation', r'(?<![a-z0-9])(?:ps[45]|playstation)(?![a-z0-9])'),
    ('xbox', r'(?<![a-z0-9])xbox(?![a-z0-9])'),
    ('android', r'(?<![a-z0-9])android(?![a-z0-9])|安卓'),
    ('ios', r'(?<![a-z0-9])ios(?![a-z0-9])|苹果手机'),
    ('mobile', r'移动端|手機版|手机版|手游版'),
    ('pc', r'(?<![a-z0-9])pc(?![a-z0-9])|电脑版|電腦版'),
)
_RELEASE = re.compile(r'上线|上線|上市|发[布行]|發[布行]|公[测測]|release|launch', re.I)
_GLOBAL = re.compile(r'全球|全平台|正式发[布行]|正式發[布行]|worldwide|global(?:ly)?', re.I)
_UPDATE = re.compile(r'版本更新|更新公告|维护|維護|patch|update', re.I)


def focus(query):
    value = str(query or '')
    return dict(event='release' if _RELEASE.search(value) else 'other',
                platforms=[name for name, pattern in _PLATFORMS if re.search(pattern, value, re.I)])


def relation(query, title, snippet=''):
    """A lexical mismatch cannot support the requested scope; unknown stays unknown.

    Titles identify platform announcements. A platform mentioned only in a
    global announcement's body does not reclassify it as platform-only.
    """
    wanted = focus(query)
    if wanted['event'] != 'release':
        return 'unconfirmed'
    title, snippet = str(title or ''), str(snippet or '')
    named = {name for name, pattern in _PLATFORMS if re.search(pattern, title, re.I)}
    requested = set(wanted['platforms'])
    if requested:
        if named:
            return 'platform_match' if requested <= named else 'other_platform'
        return 'unconfirmed'
    if named:
        return 'platform_only'
    if _GLOBAL.search(title + ' ' + snippet):
        return 'global_release'
    if _UPDATE.search(title):
        return 'other_event'
    return 'unconfirmed'


MISMATCHES = frozenset({'platform_only', 'other_platform', 'other_event'})


def rank(value):
    return {'global_release': 0, 'platform_match': 0, 'unconfirmed': 1}.get(value, 2)
