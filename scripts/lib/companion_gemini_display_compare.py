"""Experimental comparison policy, not a production reply cleaner."""
import hashlib
import re

import companion_ab_experiment as ab

POLICY='terminal-expression-v1'
LABELS=('自然','开心','难过','生气','平静')
TAIL=re.compile(r'(?P<sep>[ \t\r\n]*)\[表情:[ \t]*(?P<label>自然|开心|难过|生气|平静)[ \t]*\](?P<end>[ \t\r\n]*)\Z')


def _literal_context(text,offset):
    fence=None;inline=None;position=0
    for line in text.splitlines(keepends=True):
        match=re.match(r'^ {0,3}(`{3,}|~{3,})(.*)$',line.rstrip('\r\n'))
        inside=position<=offset<position+len(line)
        if fence:
            closes=bool(match and match[1][0]==fence[0] and len(match[1])>=fence[1] and not match[2].strip())
            if inside:return not closes
            if closes:fence=None
        elif match and inline is None:
            if inside:return True
            fence=(match[1][0],len(match[1]))
        else:
            prefix=line[:offset-position] if inside else line
            if inside and (line.startswith(('    ','\t')) or line.lstrip().startswith('>')):return True
            for token in re.finditer(r'(?<!\\)`+',prefix):
                width=len(token[0])
                if inline is None:inline=width
                elif inline==width:inline=None
            if inside:return inline is not None
        position+=len(line)
    return bool(fence or inline)


def compare(raw,visible):
    ab.require(isinstance(raw,str) and isinstance(visible,str) and visible,'display_compare_shape')
    kind='exact';removed=None;label=None
    if raw!=visible:
        match=TAIL.search(raw)
        ab.require(match is not None,'display_body_changed')
        marker_start=match.end('sep')
        ab.require(not _literal_context(raw,marker_start),'display_marker_is_literal')
        ab.require(visible==raw[:match.start()],'display_body_changed')
        kind='terminal_expression_removed';removed=[match.start(),len(raw)];label=match['label']
    return dict(policy=POLICY,kind=kind,visibleReply=visible,
        rawReplySHA256=hashlib.sha256(raw.encode()).hexdigest(),
        visibleReplySHA256=hashlib.sha256(visible.encode()).hexdigest(),removedSpan=removed,label=label)
