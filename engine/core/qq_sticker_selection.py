"""QQ adapter for the shared original-gallery retrieval and typed selection.

No registration/import/settings store, network provider or automatic retries.
Only the existing QQ handler may capture and send after text delivery succeeds.
"""
from __future__ import annotations
from dataclasses import dataclass
import hashlib
import json
import os
from pathlib import Path
import re

from . import r28_sticker_protocol as protocol, sticker_retrieval as search


@dataclass(frozen=True)
class Captured:
    scope: str
    persona: str
    card_hash: str
    query: str
    catalog: protocol.Catalog
    records: dict


def _hash(value):
    return hashlib.sha256(json.dumps(value,ensure_ascii=False,sort_keys=True,default=str).encode()).hexdigest()


def capture(scope, card, query, turn_id, *, group=False):
    from . import memes, feature
    from .r29_legacy_gallery import _checked_directory, _stat, _fingerprint
    if (type(card)is not dict or not re.fullmatch(r'p_[a-f0-9]{8}',str(card.get('id','')))
            or not re.fullmatch(r'(?:private|group):[1-9][0-9]{4,11}',str(scope))):
        return None
    enabled=feature.get('meme')
    if enabled is not None and (not enabled.is_enabled() or callable(enabled.enabled) and not enabled.enabled()):return None
    roots=tuple(dict.fromkeys(_checked_directory(p) for p in memes._roots(bounded=True)))
    index=memes.index_for_roots(roots,max_files=4096,max_tags=128,max_entries=8192)
    meta=memes.descriptions_for_roots(roots,metadata=True)
    rows=[];records={}
    for files in index.values():
        for value in files:
            file=Path(value);root=next((r for r in roots if file.is_relative_to(r)),None)
            if root is None or len(file.relative_to(root).parts)!=2:continue
            fingerprint=_fingerprint(_stat(file));parent=_fingerprint(_stat(file.parent,directory=True))
            if not 0<fingerprint[3]<=4*1024*1024:continue
            asset='u_'+_hash([scope,card['id'],turn_id,str(file),fingerprint])[:32]
            details=meta.get(os.path.normcase(str(file)),{})
            rows.append({'asset_id':asset,'label':file.parent.name[:40],
                'description':search.description(details.get('description','')),
                'keywords':search.description(details.get('keywords','')),'use_key':search.use_key(file)})
            records[asset]=(file,root,fingerprint,parent)
    selected=search.retrieve(rows,query,recent=search.recent_for(card['id']),seed=turn_id)
    catalog=protocol.snapshot(selected,persona_id=card['id'],epoch=0,turn_id=turn_id,
        channel='qq_group' if group else 'qq_private',query=query)
    return Captured(scope,card['id'],_hash(card),query,catalog,
        {key:records[key] for key,_ in catalog.items})


def instruction(captured):
    if captured is None or not captured.catalog.items:
        return '\n【本轮图片边界】没有检索到合适候选，正常文字接话，不输出随机图片或表情分类标记。'
    return protocol.catalog_prompt(captured.catalog,structured=True)+(
        '\n【QQ本轮外层格式】只输出完整JSON：{"reply":"正常回复正文","sticker":null}。'
        'sticker也可为{"asset_id":"上述目录ID"}；最多一个或不选。'
        'reply须保留认真帮助的完整内容，原工具标记仅在reply内部，不新增其它外层字段。'
        '不要嵌套表情JSON，不输出路径，不先说图已经发出。')


def decode(raw, captured):
    if type(raw)is not str:return '',None
    if captured is None or not raw.lstrip().startswith('{'):return raw,None
    try:
        value=json.loads(raw,object_pairs_hook=protocol._object)
        if type(value)is dict and not set(value)&{'reply','sticker'}:
            return raw,None  # A normal JSON answer remains text, never a sticker action.
        if type(value)is not dict or set(value)!={'reply','sticker'} or type(value['reply'])is not str or not value['reply'].strip():raise ValueError()
        result=protocol.normalize_structured(value['reply'],value['sticker'],captured.catalog)
        return result.reply,result.selection
    except (ValueError,TypeError,RecursionError):
        return '这轮回复格式没有对上，图片没有发送。',None


async def send(ctx, captured, selection, *, current_card):
    """Freeze/revalidate selected bytes, use original sender and require receipt."""
    if captured is None or selection is None:return 'not_selected'
    from .r29_legacy_gallery import _checked_directory, _stat, _fingerprint, _same_open_identity
    from .desktop_sticker_assets import validate_raster
    from . import send as sender, mode_policy
    try:
        if ctx.key!=captured.scope or _hash(current_card())!=captured.card_hash:return 'changed'
        if not mode_policy.allows_action(ctx.state.get('mode','hybrid'),'sticker'):return 'not_allowed'
        if not protocol.presentation_allowed(selection,captured.catalog,persona_id=captured.persona,
                epoch=0,turn_id=captured.catalog.turn_id,channel=captured.catalog.channel,recalled=False):return 'changed'
        file,root,before,parent=captured.records[selection.asset_id]
        _checked_directory(root)
        if _fingerprint(_stat(file))!=before or _fingerprint(_stat(file.parent,directory=True))!=parent:return 'changed'
        with file.open('rb') as stream:
            opened=_fingerprint(os.fstat(stream.fileno()))
            if not _same_open_identity(before,opened):return 'changed'
            content=stream.read(4*1024*1024+1)
            if _fingerprint(os.fstat(stream.fileno()))!=opened:return 'changed'
        if _fingerprint(_stat(file))!=before or _hash(current_card())!=captured.card_hash:return 'changed'
        validate_raster(content)
        if await sender.send_sticker_bytes(ctx.bot,ctx.event,content):
            search.note_used(captured.persona,search.use_key(file),event_id='qq:'+captured.catalog.turn_id);return 'accepted'
        return 'unknown'
    except Exception:
        return 'unknown'
