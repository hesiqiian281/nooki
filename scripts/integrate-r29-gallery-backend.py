"""Apply only the new R29 candidate gallery host wiring; no runtime imports."""
import hashlib
import json
from pathlib import Path

ROOT=Path(__file__).resolve().parents[1]
CANDIDATE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery'
TARGET=CANDIDATE/'bundle/win-unpacked/resources/engine/plugins/desktop_app.py'
EVIDENCE=ROOT/'.runtime-cache/r29-gallery-20261112/backend-before'


def patch_source(text):
    def one(old,new):
        nonlocal text
        if text.count(old)!=1:raise ValueError('nonunique R29 gallery anchor: '+old[:100])
        text=text.replace(old,new,1)
    one('''    payload = r28_sticker_protocol.resolve_asset(host, identity, catalog, selection, current=current)
''','''    gallery_adapter = getattr(host, '_r29_gallery_adapter', None)
    if (os.environ.get('WHALE_R29_EXISTING_GALLERY') == '1' and gallery_adapter is not None
            and gallery_adapter.gallery.owns_id(selection.asset_id)):
        from core import r29_gallery_host
        payload = r29_gallery_host.resolve_selection(host, identity, catalog, selection, current=current)
    else:
        payload = r28_sticker_protocol.resolve_asset(host, identity, catalog, selection, current=current)
''')
    one('''                    system += r28_sticker_protocol.catalog_prompt(r28_catalog)
''','''                    system += r28_sticker_protocol.catalog_prompt(r28_catalog)
                    if os.environ.get('WHALE_R29_EXISTING_GALLERY') == '1' and r28_catalog.items:
                        system += "\\n【图库范围】本轮目录是已授权旧图库的有界分类与ID子集，不代表全部图库；只从本轮ID中选择，没有合适图片就保留文字。"
''')
    one('''        r28_runtime.install(app, authorized=_authorized, read_json=_read_json_body,
            resolve_identity=capability_identity, on_shutdown=_driver.on_shutdown)
''','''        r28_runtime.install(app, authorized=_authorized, read_json=_read_json_body,
            resolve_identity=capability_identity, on_shutdown=_driver.on_shutdown)
        if os.environ.get('WHALE_R29_EXISTING_GALLERY') == '1':
            from core import r29_gallery_host
            r29_gallery_host.install(app, authorized=_authorized, read_json=_read_json_body,
                resolve_identity=capability_identity)
''')
    compile(text,str(TARGET),'exec')
    return text


def main():
    raw=TARGET.read_bytes()
    new=patch_source(raw.decode('utf-8').replace('\r\n','\n')).encode('utf-8')
    EVIDENCE.mkdir(parents=True,exist_ok=True)
    with (EVIDENCE/'desktop_app.py').open('xb') as backup:backup.write(raw)
    TARGET.write_bytes(new)
    report=dict(path=str(TARGET.relative_to(ROOT)),beforeSHA256=hashlib.sha256(raw).hexdigest(),afterSHA256=hashlib.sha256(new).hexdigest())
    (EVIDENCE/'patch-record.json').write_text(json.dumps(report,indent=2),encoding='utf-8')
    print(json.dumps(report))


if __name__=='__main__':main()
