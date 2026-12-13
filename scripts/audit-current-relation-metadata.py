"""Explicit R28/R43 profile metadata only; no app imports, network or writes there."""
from pathlib import Path
import json
import math
import os
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent/'lib'))
from relation_metadata_projection import project_file,ProjectionError,COUNT

ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/cross-channel-unify-20261114'
PROFILE=Path(os.environ['APPDATA'])/'WhaleBuddy-R28-Unified-Daily-20261112'
allowed=set();observed=[]

def safe_path(path):
    for item in (path,*path.parents):
        if item.is_symlink() or item.is_junction():raise ProjectionError('link_refused')
    return path.resolve()

def read(path,schema):
    path=safe_path(path);allowed.add(path)
    value,meta=project_file(path,schema);observed.append((path,meta))
    return value

def audit(event,args):
    if event.startswith('socket.') or event in {'subprocess.Popen','os.system','os.startfile'}:
        raise ProjectionError('external_io_refused')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        p=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        writing=any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND)
        if writing and p.is_relative_to(OUT):return
        if not writing and p in allowed:return
        raise ProjectionError('file_not_allowlisted')

def finite(value):return value if type(value)in(int,float) and math.isfinite(value) else None

def main():
    if sys.argv[1:]!=['--read-current-metadata']:raise ProjectionError('exact_scope_required')
    profile=safe_path(PROFILE)
    pointer=profile/'active-data-dir.json'
    if pointer.exists():
        item=read(pointer,{'version':True,'directory':True})
        if item.get('version')!=1 or not isinstance(item.get('directory'),str):raise ProjectionError('invalid_data_pointer')
        base=safe_path(Path(item['directory']))
        if not base.is_relative_to(profile):raise ProjectionError('relocated_profile_requires_scope')
    else:base=safe_path(profile/'鲸鱼娘工作台')
    data=base/'data';personas=data/'personas.json';mem=data/'memory.json';rel=data/'relation.json'
    cards=read(personas,{'current':True,'items':[{'id':True,'name':True}]})
    pid=cards.get('current');selected=[r for r in cards.get('items',[]) if r.get('id')==pid]
    if len(selected)!=1 or not isinstance(pid,str):raise ProjectionError('persisted_persona_ambiguous')
    name=selected[0].get('name');scope='desktop:local-user:persona:'+pid
    bindings=read(mem,{'desktop_memory':{'version':True,'qq_links':{'*':{'persona_id':True,'qq_user':True,'pool_mode':True}}}})
    state=bindings.get('desktop_memory') or {};links=state.get('qq_links') or {};link=links.get(scope) or {}
    import re
    uid=link.get('qq_user')
    if state.get('version')!=1 or link.get('persona_id')!=pid or not isinstance(uid,str) or not re.fullmatch(r'[1-9][0-9]{4,11}',uid):
        return {'status':'binding_not_verified','persistedPersonaSelected':True,'runtimeSelectedPersonaVerified':False,'realDataModified':False}
    qq='private:'+uid
    match=read(personas,{'current':True,'bindings':{scope:True,qq:True}})
    qq_pid=(match.get('bindings') or {}).get(qq) or match.get('current')
    unique=sum(r.get('name')==name for r in cards['items'])==1
    peers=sum(r.get('persona_id')==pid and r.get('qq_user')==uid for r in links.values())
    if qq_pid!=pid or not unique or peers!=1 or link.get('pool_mode')!='unified-v1':raise ProjectionError('owner_persona_match_refused')
    meta=read(rel,{'version':True,'records':[{'conv':True,'persona':True,'user':True}]})
    rows=meta.get('records') or []
    desktop=[i for i,r in enumerate(rows) if r.get('conv')==scope and r.get('persona')==pid and r.get('user')=='local-user']
    private=[i for i,r in enumerate(rows) if r.get('conv')==qq and r.get('persona')==name and r.get('user')==uid]
    if len(desktop)>1 or len(private)>1:raise ProjectionError('relation_record_ambiguous')
    ids=set(desktop+private)
    fields={k:True for k in ('affection','trust','mood','arousal','updated','last_seen','day','gain_today','trust_gain_today')}
    fields.update(history=[{'ts':True,'a':True,'t':True,'m':True,'ar':True}],desktop_events=COUNT,desktop_revisions=COUNT)
    values=read(rel,{'version':True,'records':lambda i:fields if i in ids else None})
    def row(indices):
        if not indices:return {'present':False,'valuesInferred':False}
        item=values['records'][indices[0]];history=item.get('history') or [];timestamps=[finite(r.get('ts')) for r in history]
        timestamps=[x for x in timestamps if x is not None]
        return {'present':True,'affection':finite(item.get('affection')),'trust':finite(item.get('trust')),
            'mood':finite(item.get('mood')),'arousal':finite(item.get('arousal')),'updated':finite(item.get('updated')),
            'historyCount':len(history),'historyFirst':min(timestamps) if timestamps else None,'historyLast':max(timestamps) if timestamps else None,
            'historyAtRetentionCap':len(history)>=60,'fullHistoryProven':False,
            'desktopEventCount':item.get('desktop_events',0),'desktopRevisionCount':item.get('desktop_revisions',0)}
    for path,info in observed:
        now=path.stat()
        if now.st_size!=info['sizeBytes'] or now.st_mtime_ns!=info['modifiedNs']:raise ProjectionError('changed_across_projection')
    return {'schema':1,'status':'persisted_owner_same_persona_verified','scope':'relationship_metadata_only',
        'profile':'WhaleBuddy-R28-Unified-Daily-20261112','runtimeSelectedPersonaVerified':False,
        'QQNumberOrPersonaBodyExported':False,'ownerBinding':'unified-v1','uniqueOwnerRole':True,
        'desktop':row(desktop),'qqPrivate':row(private),'retentionCapFromSource':60,'reconstructionFromGenesisAllowed':False,
        'sourceFiles':[{'logicalName':p.name,'sizeBytes':m['sizeBytes'],'modifiedNs':m['modifiedNs'],
            'decodedMetadataStrings':m['decodedMetadataStrings'],'skippedUnselectedStrings':m['skippedUnselectedStrings']} for p,m in observed],
        'privateBodyStringsDecoded':0,'realDataModified':False,'networkCalls':0,'credentialReads':0}

if __name__=='__main__':
    sys.addaudithook(audit)
    try:
        result=main();target=OUT/'current-relation-metadata.json'
        with target.open('x',encoding='utf-8') as stream:json.dump(result,stream,ensure_ascii=False,indent=2)
        print(json.dumps(result,ensure_ascii=False))
    except (ProjectionError,OSError,ValueError,TypeError,KeyError) as error:
        import re
        code=str(error) if isinstance(error,ProjectionError) and re.fullmatch(r'[a-z_]{1,64}',str(error)) else 'file_missing' if isinstance(error,FileNotFoundError) else 'metadata_or_access_error'
        print(json.dumps({'status':'metadata_projection_stopped','code':code,'detailsWithheld':True,'realDataModified':False}))
        raise SystemExit(2) from None
