"""Narrow R36 -> R37 sticker wiring; never loads config/gallery or touches profiles."""
from pathlib import Path
import json
import shutil

ROOT=Path(__file__).resolve().parents[1]
TARGET=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background'
ENGINE=TARGET/'bundle/win-unpacked/resources/engine'
APP=TARGET/'stage/app'
E=ROOT/'.runtime-cache/r37-natural-background-stickers-20261113'
assert not (E/'stickers-integrated.json').exists()
changes={}

def edit(file, before, after):
    value=changes.get(file,file.read_text(encoding='utf-8'))
    assert value.count(before)==1,(str(file),before[:100],value.count(before))
    changes[file]=value.replace(before,after)

p=ENGINE/'core/memes.py'
edit(p,'def descriptions_for_roots(roots):','def descriptions_for_roots(roots, *, metadata=False):')
edit(p,"result[os.path.normcase(str(root/tag/name))] = ' '.join(value for value in (caption,keywords) if type(value) is str)","result[os.path.normcase(str(root/tag/name))] = ({'description':caption if type(caption)is str else '', 'keywords':keywords if type(keywords)is str else ''} if metadata else ' '.join(value for value in (caption,keywords) if type(value) is str))")

p=ENGINE/'core/r29_legacy_gallery.py'
edit(p,'    def _revalidate(self,p,grant,record):','''    def relevant(self,identity,query,turn_id):
        from . import sticker_retrieval as search
        from .memes import descriptions_for_roots
        p=_identity(identity)
        with jsonstore.lock_for(self.path):
            grant=self._grant(p)
            if not self._public(grant)['authorized']:return {'ok':True,'items':[]}
            records=self._scan(p,grant)
            metadata=descriptions_for_roots(self._live_roots(grant),metadata=True)
            rows=[]
            for item in records:
                location=Path(item['root'])/item['relative']
                meta=metadata.get(os.path.normcase(str(location)),{})
                rows.append({'asset_id':item['asset_id'],'label':item['label'],
                    'description':search.description(meta.get('description','')),
                    'keywords':search.description(meta.get('keywords','')),
                    'use_key':search.use_key(location)})
            selected=search.retrieve(rows,query,recent=search.recent_for(p.persona),seed=turn_id)
            self._unchanged(p,grant)
            return {'ok':True,'items':[{k:v for k,v in r.items() if k!='use_key'} for r in selected]}

    def _revalidate(self,p,grant,record):''')

p=ENGINE/'core/r28_sticker_protocol.py'
edit(p,"    status: str = 'ready'","    status: str = 'ready'\n    query: str = ''\n    metadata: tuple = ()")
edit(p,"def snapshot(items, *, persona_id, epoch, turn_id, channel='desktop', status='ready'):","def snapshot(items, *, persona_id, epoch, turn_id, channel='desktop', status='ready', query=''):")
edit(p,'    accepted = {}','    accepted = {}\n    descriptions = {}\n    from .sticker_retrieval import description\n    if type(query)is not str or len(query)>16000:raise ValueError("invalid retrieval query")')
edit(p,'        accepted[asset_id] = label','        accepted[asset_id] = label\n        descriptions[asset_id]=(description(row.get("description", "")),description(row.get("keywords", "")))')
edit(p,'    encoded = json.dumps([persona_id, epoch, turn_id, channel, limited],','    metadata=tuple((key,*descriptions[key]) for key,_ in limited if any(descriptions[key]))\n    encoded = json.dumps([persona_id, epoch, turn_id, channel, limited, metadata],')
edit(p,'                   hashlib.sha256(encoded).hexdigest(), status)','                   hashlib.sha256(encoded).hexdigest(), status, query, metadata)')
edit(p,"def capture_catalog(host, identity, *, epoch, turn_id, channel='desktop'):","def capture_catalog(host, identity, *, epoch, turn_id, channel='desktop', query=''):")
edit(p,'        catalog = host.assets(identity)','        catalog = (host.relevant_assets(identity,query,turn_id)\n                   if query and callable(getattr(host,"relevant_assets",None)) else host.assets(identity))')
edit(p,'        catalog = (host.relevant_assets(identity,query,turn_id)',"        from . import feature\n        enabled=feature.get('meme')\n        if enabled is not None and (not enabled.is_enabled() or callable(enabled.enabled) and not enabled.enabled()):\n            return snapshot([],persona_id=pid,epoch=epoch,turn_id=turn_id,channel=channel,query=query)\n        catalog = (host.relevant_assets(identity,query,turn_id)")
edit(p,'        return snapshot(catalog[\'items\'], persona_id=pid, epoch=epoch, turn_id=turn_id, channel=channel)','        return snapshot(catalog[\'items\'], persona_id=pid, epoch=epoch, turn_id=turn_id, channel=channel,query=query)')
edit(p,"    rows = [{'asset_id': asset_id, 'label': label} for asset_id, label in catalog.items]","    meta={row[0]:row[1:] for row in catalog.metadata}\n    rows = [{'asset_id': asset_id, 'label': label, **({'description':meta[asset_id][0],'keywords':meta[asset_id][1]} if asset_id in meta else {})} for asset_id, label in catalog.items]")

p=ENGINE/'core/r29_gallery_host.py'
edit(p,'    def asset(self, identity, asset_id, *, channel=\'desktop\'):', '''    def relevant_assets(self,identity,query,turn_id):
        with self.lock:
            before=self._token(identity)
            result=self.gallery.relevant(identity,query,turn_id)
            if before!=self._token(identity):raise ValueError('gallery_catalog_changed')
            return result

    def note_presented(self,identity,asset_id,message_id):
        from . import chatlog,sticker_retrieval as search
        if not _ID.fullmatch(str(asset_id)) or not re.fullmatch(r'[a-f0-9]{32}',str(message_id)):
            raise ValueError('gallery_presentation_invalid')
        with self.lock:
            before=self._token(identity)
            p=r27_daily_host.principal(identity)
            rows=chatlog.recent(p.scope,limit=30,for_model=False,include_meta=True)
            if not any(r.get('role')=='assistant' and not chatlog.recalled(r)
                and (r.get('meta') or {}).get('desktop_message_id')==message_id
                and (r.get('meta') or {}).get('sticker_id')==asset_id for r in rows):
                raise ValueError('gallery_message_not_confirmed')
            cached=self.gallery._catalogs.get(p.key(),{})
            item=cached.get('records',{}).get(asset_id)
            if not item:raise ValueError('gallery_asset_not_current')
            self.gallery._revalidate(p,self.gallery._grant(p),item)
            if before!=self._token(identity):raise ValueError('gallery_presentation_changed')
            search.note_used(p.persona,search.use_key(Path(item['root'])/item['relative']),event_id='desktop:'+message_id)
            return {'ok':True}

    def asset(self, identity, asset_id, *, channel='desktop'):''')
edit(p,'turn_id=catalog.turn_id,channel=catalog.channel)','turn_id=catalog.turn_id,channel=catalog.channel,query=catalog.query)')
edit(p,"private = action in {'authorize','revoke','managed-root'}","private = action in {'authorize','revoke','managed-root','seen'}")
edit(p,"fields={'personaId','root','source'} if action=='authorize' else {'personaId'}","fields=({'personaId','root','source'} if action=='authorize' else {'personaId','assetId','messageId'} if action=='seen' else {'personaId'})")
edit(p,"            if action=='state':return adapter.state(identity)","            if action=='seen':return adapter.note_presented(identity,body['assetId'],body['messageId'])\n            if action=='state':return adapter.state(identity)")
edit(p,"('revoke','POST')):","('revoke','POST'),('seen','POST')):")
edit(p,'    daily_host.assets=adapter.assets','    daily_host.relevant_assets=adapter.relevant_assets\n    daily_host.assets=adapter.assets')

p=ENGINE/'plugins/desktop_app.py'
edit(p,'def _r28_sticker_catalog(identity, turn_id):','def _r28_sticker_catalog(identity, turn_id, query=""):')
edit(p,'capture_catalog(host, identity, epoch=epoch, turn_id=turn_id)','capture_catalog(host, identity, epoch=epoch, turn_id=turn_id, query=query)')
edit(p,'_r28_sticker_catalog(identity, user_message_id)','_r28_sticker_catalog(identity, user_message_id, text)')

p=APP/'desktop/r28-daily-ipc.js'
edit(p,"  ipcMain.handle('r28:target',",'''  ipcMain.handle('r37:sticker-presented', async (event,value) => {
    if(!exact(value,['personaId','assetId','messageId']) || !ASSET.test(value.assetId||'') || !/^[a-f0-9]{32}$/.test(value.messageId||'') || !active(event,value.personaId))return denied();
    try{return await deps.requestApi('/app/api/gallery/seen',{method:'POST',headers:{'x-dsh-host-token':token},body:JSON.stringify(value),timeoutMs:5000});}catch{return denied();}
  });
  ipcMain.handle('r28:target',''')
p=APP/'desktop/preload.js'
value=p.read_text(encoding='utf-8')
anchor=next(line for line in value.splitlines() if 'r28Build:' in line)
edit(p,anchor,anchor+"\n  stickerPresented: value => ipcRenderer.invoke('r37:sticker-presented', value),")
p=APP/'ui/r28-daily-ui.js'
edit(p,"ticket.status.textContent='';image.classList?.add('r33-sticker-arriving');","ticket.status.textContent='';image.classList?.add('r33-sticker-arriving');void api.stickerPresented?.({personaId:pid,assetId:value.asset_id,messageId:value.messageId});")

for file,value in changes.items():file.write_text(value,encoding='utf-8')
shutil.copyfile(ROOT/'engine/core/sticker_retrieval.py',ENGINE/'core/sticker_retrieval.py')
(E/'stickers-integrated.json').write_text(json.dumps({'modified':[str(x.relative_to(TARGET)) for x in changes],'new':['resources/engine/core/sticker_retrieval.py'],'status':'desktop_wiring_only_qq_pending','realApiCalls':0},indent=2),encoding='utf-8')
print(json.dumps({'modified':len(changes),'new':1,'realApiCalls':0}))
