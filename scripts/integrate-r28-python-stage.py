"""Narrow R28 candidate-only Python integration; never imports app or profiles."""
from __future__ import annotations
import hashlib
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STAGE = ROOT / '.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/bundle/win-unpacked/resources/engine'
EVIDENCE = ROOT / '.runtime-cache/r27-continuation-20261112/python-stage-before'


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError('nonunique integration anchor: ' + old[:100])
    return text.replace(old, new, 1)


def desktop(text):
    text = replace(text, 'def _history_messages(scope: str = _CHAT_SCOPE) -> list[dict]:', '''# R28 candidate-only turn-bound sticker selection. No model-chosen paths/URLs.
def _r28_sticker_catalog(identity, turn_id):
    if os.environ.get('WHALE_R28_UNIFIED') != '1':
        return None, None
    from core import r28_runtime, r28_sticker_protocol, r27_daily_host
    fallback = r28_sticker_protocol.snapshot([], persona_id=identity.persona_id,
        epoch=0, turn_id=turn_id)
    try:
        host = r28_runtime.get_host()
        epoch = host.proactive.status(r27_daily_host.principal(identity))['epoch']
        catalog = r28_sticker_protocol.capture_catalog(host, identity, epoch=epoch, turn_id=turn_id)
        return host, catalog
    except Exception:
        return None, fallback  # Optional image failure leaves ordinary text usable.


def _r28_selected_sticker(host, identity, catalog, selection, source_live):
    if catalog is None or selection is None:
        return ''
    from core import r28_sticker_protocol, r27_daily_host
    def current():
        fresh = desktop_relation.capture(identity.scope)
        view = host.view
        return dict(persona_id=(fresh.persona_id if view['personaId'] == fresh.persona_id else ''),
            epoch=host.proactive.status(r27_daily_host.principal(fresh))['epoch'],
            turn_id=catalog.turn_id, channel='desktop', recalled=not source_live())
    payload = r28_sticker_protocol.resolve_asset(host, identity, catalog, selection, current=current)
    return selection.asset_id if payload else ''


def _history_messages(scope: str = _CHAT_SCOPE) -> list[dict]:''')
    text = replace(text, '''        if message["role"] == "assistant":
            receipt = chat_web.read_presentation''', '''        if message["role"] == "assistant":
            sticker_id = meta.get('sticker_id')
            if isinstance(sticker_id, str) and re.fullmatch(r'u_[a-f0-9]{32}', sticker_id):
                message['sticker_id'] = sticker_id
            receipt = chat_web.read_presentation''')
    text = replace(text, '''            result = desktop_chat_recall.recall(scope, message_id, mode=mode)
            result["persona_id"]''', '''            result = desktop_chat_recall.recall(scope, message_id, mode=mode)
            if os.environ.get('WHALE_R28_UNIFIED') == '1':
                from core import r28_runtime
                r28_runtime.note_lifecycle(identity.persona_id, 'recall', message_id)
            result["persona_id"]''')
    text = replace(text, '''        natural_snapshot = None
        try:''', '''        natural_snapshot = None
        r28_sticker_host = r28_catalog = r28_selection = None
        try:''')
    text = replace(text, '''            assistant_message_id = uuid.uuid4().hex
            if memory_handled:''', '''            assistant_message_id = uuid.uuid4().hex
            if not memory_handled:
                r28_sticker_host, r28_catalog = _r28_sticker_catalog(identity, user_message_id)
                if r28_catalog is not None:
                    from core import r28_sticker_protocol
                    system += r28_sticker_protocol.catalog_prompt(r28_catalog)
            if memory_handled:''')
    text = replace(text, '''            if (not memory_handled and not memory_command and 'capability_eligible' in locals()''', '''            if r28_catalog is not None:
                from core import r28_sticker_protocol
                from core.chat_service import ChatResponse
                normalized = r28_sticker_protocol.normalize_reply(generated.content, r28_catalog)
                r28_selection = normalized.selection
                generated = ChatResponse(normalized.reply, 'desktop', scope,
                    web_evidence=getattr(generated, 'web_evidence', None))
            if (not memory_handled and not memory_command and 'capability_eligible' in locals()''')
    text = replace(text, '''            assistant_meta = {"desktop_message_id": assistant_message_id}
            web_receipt''', '''            assistant_meta = {"desktop_message_id": assistant_message_id}
            sticker_id = _r28_selected_sticker(r28_sticker_host, identity, r28_catalog, r28_selection,
                lambda: not input_receipt or desktop_chat_input.current(scope, user_message_id, digest))
            if sticker_id and valid_reply:
                assistant_meta['sticker_id'] = result['sticker_id'] = sticker_id
            web_receipt''')
    text = replace(text, '''    r26_capability_host.register_routes(app, authorized=_authorized, read_json=_read_json_body, resolve_identity=capability_identity)''', '''    if os.environ.get('WHALE_R28_UNIFIED') == '1':
        from core import r28_runtime
        r28_runtime.install(app, authorized=_authorized, read_json=_read_json_body,
            resolve_identity=capability_identity, on_shutdown=_driver.on_shutdown)
    r26_capability_host.register_routes(app, authorized=_authorized, read_json=_read_json_body, resolve_identity=capability_identity)''')
    return text


def qq(text):
    text = replace(text, 'import asyncio\n', 'import asyncio\nimport os\n')
    return replace(text, '''    ctx.state['chat_persona_id'] = str(card.get('id') or '')
''', '''    ctx.state['chat_persona_id'] = str(card.get('id') or '')
    # R28 metadata-only activity after the actual private-chat role is selected.
    if os.environ.get('WHALE_R28_UNIFIED') == '1' and not ctx.is_group:
        from core import r28_runtime
        r28_runtime.note_qq_activity(ctx.key, ctx.state['chat_persona_id'],
            str(getattr(event, 'message_id', '') or ''))
''')


def proactive(text):
    text = replace(text, 'import random\n', 'import os\nimport random\n')
    text = replace(text, '''def _allowed(kind: str, tid: str) -> bool:
''', '''def _r28_linked_desktop_busy(kind: str, tid: str) -> bool:
    if os.environ.get('WHALE_R28_UNIFIED') != '1':
        return False
    try:
        from core import r28_runtime
        r28_runtime.get_host()  # R28 startup uncertainty must not enable old QQ bubbling.
        return r28_runtime.linked_desktop_busy(kind, tid)
    except Exception:
        return True  # No new permission or retry if R28 host state is uncertain.


def _allowed(kind: str, tid: str) -> bool:
    if _r28_linked_desktop_busy(kind, tid):
        return False
''')
    text = replace(text, '''    for budget in (1400, 2000):
        text = await deepseek.chat_text(messages, max_tokens=budget, temperature=1.15)
        text = (text or "").strip()''', '''    for budget in (1400, 2000):
        if _r28_linked_desktop_busy(kind, tid):
            return ''
        text = await deepseek.chat_text(messages, max_tokens=budget, temperature=1.15)
        if _r28_linked_desktop_busy(kind, tid):
            return ''
        text = (text or "").strip()''')
    text = replace(text, '''    if clean:
        if kind == "user":''', '''    if clean:
        if _r28_linked_desktop_busy(kind, tid):
            return
        if kind == "user":''')
    text = replace(text, '''            seg = send.image_segment(path)
            if kind == "user":''', '''            seg = send.image_segment(path)
            if _r28_linked_desktop_busy(kind, tid):
                return
            if kind == "user":''')
    text = replace(text, '''    bots = get_bots()
''', '''    if _r28_linked_desktop_busy(kind, tid):
        raise RuntimeError('R28 linked desktop busy; no proactive generation or send')
    bots = get_bots()
''')
    text = replace(text, '''        raw = await _compose(kind, tid)
    if not raw:''', '''        raw = await _compose(kind, tid)
    if _r28_linked_desktop_busy(kind, tid):
        raise RuntimeError('R28 linked desktop became busy; no proactive send')
    if not raw:''')
    text = replace(text, '''        await bot.send_private_msg(user_id=int(tid), message=send.qq_text(raw))
        _remember_bubble''', '''        if _r28_linked_desktop_busy(kind, tid):
            raise RuntimeError('R28 linked desktop became busy; no promise send')
        await bot.send_private_msg(user_id=int(tid), message=send.qq_text(raw))
        _remember_bubble''')
    return text


def main():
    files = [(STAGE/'plugins/desktop_app.py', desktop),
             (STAGE/'plugins/deepseek_chat.py', qq),
             (STAGE/'plugins/proactive.py', proactive)]
    prepared = []
    for path, patch in files:
        raw = path.read_bytes()
        old = raw.decode('utf-8').replace('\r\n', '\n')
        new = patch(old)
        compile(new, str(path), 'exec')
        prepared.append((path, raw, new.encode('utf-8')))
    EVIDENCE.mkdir(parents=True, exist_ok=True)
    report = []
    for path, old, new in prepared:
        backup = EVIDENCE/path.name
        if backup.exists():
            raise FileExistsError('never overwrite first stage backup: '+str(backup))
        backup.write_bytes(old)
        path.write_bytes(new)
        report.append(dict(path=str(path.relative_to(ROOT)), before=hashlib.sha256(old).hexdigest(),
                           after=hashlib.sha256(new).hexdigest()))
    (EVIDENCE/'patch-record.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
