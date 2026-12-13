"""Extend original QQ handler/sender; no new gallery or external calls."""
from pathlib import Path
import shutil,json
ROOT=Path(__file__).resolve().parents[1]
BASE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources/engine'
E=ROOT/'.runtime-cache/r37-natural-background-stickers-20261113'
assert not (E/'qq-stickers-integrated.json').exists()
changes={}
def edit(file,old,new):
    text=changes.get(file,file.read_text(encoding='utf-8'))
    assert text.count(old)==1,(file,old[:90],text.count(old))
    changes[file]=text.replace(old,new)
p=BASE/'core/send.py'
edit(p,'async def send_voice(bot, event: MessageEvent, path, quote: bool = False) -> None:', '''async def send_sticker_bytes(bot,event,content):
    """Already host-scoped immutable raster bytes; no paths from model output."""
    import base64
    if type(content)is not bytes or not 0<len(content)<=4*1024*1024:return False
    from .desktop_sticker_assets import validate_raster
    validate_raster(content)
    result=await bot.send(event,MessageSegment.image(file='base64://'+base64.b64encode(content).decode('ascii')))
    message_id=result.get('message_id') if type(result)is dict else None
    return (type(message_id)is int and message_id>0 or type(message_id)is str and message_id.isdigit() and int(message_id)>0)


async def send_voice(bot, event: MessageEvent, path, quote: bool = False) -> None:''')
p=BASE/'plugins/deepseek_chat.py'
edit(p,'    for kind, arg in actions:\n        if kind not in limits:',"    for kind, arg in actions:\n        if kind == 'sticker':continue  # Structured, revalidated selection replaces random tag sending.\n        if kind not in limits:")
anchor='    # 角色提醒属于主机组装的 system，不伪装成用户本轮说的话。'
edit(p,anchor,'''    from core import qq_sticker_selection as qq_stickers
    import uuid as _sticker_uuid
    try:
        qq_catalog=qq_stickers.capture(ctx.key,card,current_text,_sticker_uuid.uuid4().hex,group=ctx.is_group)
    except Exception:
        qq_catalog=None
    sys_prompt=prompt.with_turn_context(sys_prompt,qq_stickers.instruction(qq_catalog))
    qq_selection=None

'''+anchor)
edit(p,'        raw = generated.content','        raw, qq_selection = qq_stickers.decode(generated.content,qq_catalog)')
edit(p,'                    raw = revised.content','                    raw, qq_selection = qq_stickers.decode(revised.content,qq_catalog)')
# Legacy retry policy stays bounded as before; any revised raw text is decoded again.
anchor='        if delivered_text and delivery_complete:\n            for kind, arg in actions:'
edit(p,anchor,'''        if delivered_text and delivery_complete:
            sticker_status=await qq_stickers.send(ctx,qq_catalog,qq_selection,
                current_card=lambda:personas.for_scope(ctx.key,current_text) or {})
            if qq_selection is not None and sticker_status!='accepted':
                await ctx.send('表情发送未确认，文字回复已保留；没有自动重试。')
            for kind, arg in actions:''')

# An explicit unknown tag no longer falls back to the whole library.
p=BASE/'core/memes.py'
text=p.read_text(encoding='utf-8')
old='''    if not pool:
        pool = [p for files in index.values() for p in files]'''
if old in text:
    edit(p,old,'''    if not pool and tag:
        return None
    if not pool:
        pool = [p for files in index.values() for p in files]''')
p=BASE/'plugins/meme_cmd.py'
edit(p,'guard=lambda event: match(event.get_plaintext()) is not None,',"guard=lambda event: (match(event.get_plaintext()) or (None,None))[0]=='list' or (event.get_plaintext() or '').strip()=='随机表情',")
for file,text in changes.items():file.write_text(text,encoding='utf-8')
shutil.copyfile(ROOT/'engine/core/qq_sticker_selection.py',BASE/'core/qq_sticker_selection.py')
(E/'qq-stickers-integrated.json').write_text(json.dumps({'modified':[str(f.relative_to(BASE)) for f in changes],'new':['core/qq_sticker_selection.py'],'realApiCalls':0,'qqSends':0}),encoding='utf-8')
print(json.dumps({'modified':len(changes),'new':1,'realApiCalls':0,'qqSends':0}))
