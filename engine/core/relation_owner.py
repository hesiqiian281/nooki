"""Explicit, reversible owner adoption INSIDE the original relation.json.

No new binding/database; nothing activates on import, read, or ordinary chat.
All numerical policy remains the existing desktop commit policy.
"""
import copy
import hashlib
import json
import re
import time
import uuid

AXES=('affection','trust','mood','arousal')
LIMIT=8192  # Refuse further growth, never silently discard post-adoption events.

def _hash(value):return hashlib.sha256(json.dumps(value,ensure_ascii=True,sort_keys=True).encode()).hexdigest()
def _key(row):return tuple(str(row.get(k) or '') for k in ('conv','persona','user'))
def _values(row):return {k:row[k] for k in AXES}

def peer(identity):
    from . import persona_memory_link,personas
    if identity.scope!='desktop:local-user:persona:'+identity.persona_id:raise ValueError('independent_role_required')
    link=persona_memory_link.binding(identity)
    if not link or link.get('pool_mode')!='unified-v1':raise ValueError('owner_not_linked')
    private='private:'+link['qq_user'];card=personas.for_scope(private,'') or {}
    if card.get('id')!=identity.persona_id or len([r for r in personas.items() if r.get('name')==card.get('name')])!=1:
        raise ValueError('owner_not_unique')
    return {'desktop':(identity.scope,identity.persona_id,'local-user'),
        'qq':(private,card['name'],link['qq_user']),
        'stamp':_hash([identity.scope,identity.persona_id,link['qq_user'],'unified-v1'])}

def identity_for_key(conv,persona,user):
    from . import personas,desktop_relation,persona_memory_link
    if re.fullmatch(r'desktop:local-user:persona:p_[a-f0-9]{8}',str(conv)) and user=='local-user':
        pid=conv.rsplit(':',1)[-1];card=personas.get(pid) or {}
        if card.get('id')!=pid or persona not in personas.memory_keys(card):return None
        return desktop_relation.Identity(conv,pid,str(card.get('name') or ''),personas.memory_keys(card),copy.deepcopy(card))
    if re.fullmatch(r'private:[1-9][0-9]{4,11}',str(conv)) and str(user)==conv[8:]:
        return persona_memory_link.for_qq(conv,persona)
    return None

def entry(data,identity):
    node=(data.get('owner_relations') or {}).get(identity.scope)
    if not node or node.get('status')!='active':return None
    if peer(identity)['stamp']!=node.get('stamp'):raise ValueError('owner_identity_changed')
    return node

def canonical(data,identity):
    node=entry(data,identity)
    if not node:return None
    rows=[r for r in data['records'] if r.get('shared_owner')==node['stamp']]
    if len(rows)!=1:raise ValueError('owner_record_ambiguous')
    return rows[0]

def lookup(data,conv,persona,user):
    if not data.get('owner_relations'):return None
    identity=identity_for_key(conv,persona,user)
    return canonical(data,identity) if identity else None

def _sources(data,identity,metadata):
    desktop=[r for r in data['records'] if _key(r)==metadata['desktop']]
    if not desktop:
        desktop=[r for r in data['records'] if r.get('conv')==identity.scope and r.get('user')=='local-user'
            and r.get('persona') in identity.memory_keys[1:]]
    qq=[r for r in data['records'] if _key(r)==metadata['qq']]
    if len(desktop)>1 or len(qq)>1:raise ValueError('old_records_ambiguous')
    return {'desktop':desktop[0] if desktop else None,'qq':qq[0] if qq else None}

def preview(identity,data=None):
    from . import relation
    data=relation._load() if data is None else data
    meta=peer(identity);rows=_sources(data,identity,meta)
    revision=_hash([meta,rows])
    return {'revision':revision,'sources':{k:{'present':v is not None,'values':_values(v) if v else None,
        'history_count':len(v.get('history',[])) if v else 0,'from_genesis_complete':False} for k,v in rows.items()}}

def status(identity,data=None):
    from . import relation
    data=relation._load() if data is None else data
    node=(data.get('owner_relations') or {}).get(identity.scope)
    if node and node.get('status')=='active':
        rows=[r for r in data['records'] if r.get('shared_owner')==node['stamp']]
        if len(rows)!=1:return {'status':'unavailable'}
        return {'status':'active','revision':node['revision'],'values':_values(rows[0]),
            'post_events':len(node['events']),'desktop_rollback_available':node['backup'].get('desktop') is not None}
    if node:return {'status':'rolled_back','post_events':len(node.get('events',[])),'re_adoption':'requires_review'}
    try:return {'status':'separate',**preview(identity,data)}
    except (ValueError,KeyError,TypeError):return {'status':'unavailable'}

def activate(identity,baseline,expected_revision):
    """Only an explicitly reviewed migration calls this; ordinary paths never do."""
    from . import relation,jsonstore
    if baseline not in {'desktop','qq'}:raise ValueError('choose_one_existing_baseline')
    with jsonstore.lock_for(relation.FILE):
        data=copy.deepcopy(relation._load());meta=peer(identity)
        if identity.scope in data.get('owner_relations',{}):raise ValueError('prior_adoption_requires_review')
        state=preview(identity,data)
        if state['revision']!=expected_revision:raise ValueError('source_changed')
        fresh=jsonstore.load(relation.FILE,{})
        if (type(fresh)is not dict or 'records' not in fresh or preview(identity,fresh)['revision']!=expected_revision
                or fresh.get('modes',{})!=data.get('modes',{}) or fresh.get('off',{})!=data.get('off',{})):
            raise ValueError('persisted_source_changed')
        data=copy.deepcopy(fresh)
        from . import desktop_relation
        if desktop_relation.shared_settings(identity,data)['status']!='shared':raise ValueError('existing_shared_settings_differ')
        rows=_sources(data,identity,meta);chosen=rows[baseline]
        if chosen is None:raise ValueError('selected_record_absent')
        record=copy.deepcopy(chosen)
        record.update(conv='owner:'+identity.scope,persona=identity.persona_id,user='local-user',shared_owner=meta['stamp'])
        data['records'].append(record)
        data.setdefault('owner_relations',{})[identity.scope]={'status':'active','stamp':meta['stamp'],
            'baseline':baseline,'source_revision':expected_revision,'backup':copy.deepcopy(rows),
            'source_keys':[list(_key(r)) for r in rows.values() if r is not None],
            'events':[],'revision':0,'last_values':_values(record),'adopted_at':time.time()}
        jsonstore.dump(relation.FILE,data,indent=2);relation.reload();relation._cache=data
    return {'status':'active','baseline':baseline,'values':_values(record)}

def event_key(origin,request_id):return _hash([origin,request_id])
def new_event(data,identity,origin,request_id):
    node=entry(data,identity)
    if not node:return True
    if not isinstance(request_id,str) or not request_id or len(request_id)>200:raise ValueError('event_identity_required')
    return not any(e['id']==event_key(origin,request_id) for e in node['events'])
def new_turn(data,identity,origin,turn_id):
    node=entry(data,identity)
    return not node or not any(e.get('turn')==event_key(origin,turn_id) for e in node['events'])

def record_event(data,identity,origin,request_id,turn_id):
    node=entry(data,identity)
    if not node:return
    if not new_event(data,identity,origin,request_id):raise ValueError('duplicate_relation_event')
    if len(node['events'])>=LIMIT:raise ValueError('owner_event_capacity')
    row=canonical(data,identity);after=_values(row);before=node['last_values']
    node['revision']+=1
    node['events'].append({'id':event_key(origin,request_id),'turn':event_key(origin,turn_id),
        'origin':origin,'ts':time.time(),'before':copy.deepcopy(before),'after':copy.deepcopy(after),'revision':node['revision']})
    node['last_values']=copy.deepcopy(after)

def observe_legacy(data):
    """Manual adjustments/decay use the original save, with strict audit/rollback."""
    from . import personas,desktop_relation
    for scope,node in (data.get('owner_relations') or {}).items():
        if node.get('status')!='active':continue
        rows=[r for r in data['records'] if r.get('shared_owner')==node['stamp']]
        if len(rows)!=1:raise ValueError('owner_record_ambiguous')
        if _values(rows[0])==node['last_values']:continue
        pid=scope.rsplit(':',1)[-1];card=personas.get(pid) or {}
        identity=desktop_relation.Identity(scope,pid,str(card.get('name') or ''),personas.memory_keys(card),copy.deepcopy(card))
        row=canonical(data,identity)
        if _values(row)!=node['last_values']:
            unique=uuid.uuid4().hex
            record_event(data,identity,'host_manual_or_state',unique,unique)

def qq_update(data,conv,persona,user,event_id,deltas):
    from . import relation,desktop_relation
    identity=identity_for_key(conv,persona,user)
    if not identity or canonical(data,identity) is None:return None
    if not re.fullmatch(r'[A-Za-z0-9:_-]{1,150}',event_id or ''):raise ValueError('qq_event_identity_required')
    request='qq:'+event_id
    if not new_event(data,identity,'qq_private',request):return relation.get(conv,persona,user)
    if relation.is_off(conv,user):return relation.get(conv,persona,user)
    names={'affection':'好感变化','trust':'信任变化','mood':'心情变化','arousal':'激动变化'}
    text=''.join('<'+names[k]+':'+str(int(v))+'>' for k,v in deltas.items() if k in names)
    desktop_relation.commit(identity,relation.mode_of(conv,persona),text,request,_hash(deltas),
        {'ok':True,'mode':relation.mode_of(conv,persona),'text':''},valid_reply=True,
        relation_origin='qq_private',relation_turn_id=event_id.rsplit(':',1)[0])
    return relation.get(conv,persona,user)

def reset_alias(data,conv,persona,user):
    row=lookup(data,conv,persona,user)
    if row is None:return False
    from . import relation
    relation.set_values(conv,persona,user,**relation._init())
    return True

def archived_source(data,row):
    return any(node.get('status')=='active' and list(_key(row)) in node.get('source_keys',[])
        for node in (data.get('owner_relations') or {}).values())

def view_records(data,conv,persona):
    # One authoritative global row; a channel-filtered view is an alias, not a copy.
    out=[r for r in data['records'] if not r.get('shared_owner') and not archived_source(data,r)]
    from . import personas,desktop_relation
    for scope,node in (data.get('owner_relations') or {}).items():
        if node.get('status')!='active':continue
        pid=scope.rsplit(':',1)[-1];card=personas.get(pid) or {}
        identity=desktop_relation.Identity(scope,pid,str(card.get('name') or ''),personas.memory_keys(card),copy.deepcopy(card))
        meta=peer(identity);row=canonical(data,identity)
        target=meta['qq'] if conv==meta['qq'][0] else meta['desktop']
        out.append({**row,'conv':target[0],'persona':target[1],'user':target[2],'shared_view':True})
    return [r for r in out if (not conv or r['conv']==conv) and (persona is None or r.get('persona','')==persona)]

def rollback(identity,target,expected_revision):
    """Keep ALL post-adoption events/state on the chosen original target once.

    Other original source is untouched. Do not replay/apply deltas to both ends.
    """
    from . import relation,jsonstore
    with jsonstore.lock_for(relation.FILE):
        cached=relation._load();data=copy.deepcopy(jsonstore.load(relation.FILE,{}))
        if _hash(data)!=_hash(cached):raise ValueError('persisted_state_changed')
        node=(data.get('owner_relations') or {}).get(identity.scope)
        if (identity.scope!='desktop:local-user:persona:'+identity.persona_id or not node
                or node.get('status')!='active' or node['revision']!=expected_revision):raise ValueError('owner_revision_changed')
        if target=='qq' and peer(identity)['stamp']!=node['stamp']:raise ValueError('qq_owner_changed')
        original=node['backup'].get(target)
        if original is None:raise ValueError('rollback_target_absent')
        rows=[r for r in data['records'] if r.get('shared_owner')==node['stamp']]
        if len(rows)!=1:raise ValueError('owner_record_ambiguous')
        row=rows[0];snapshot=copy.deepcopy(row)
        node.update(status='rolled_back',final_snapshot=snapshot,rolled_back_at=time.time(),rollback_target=target)
        restored=copy.deepcopy(row);restored.pop('shared_owner',None)
        restored.update({k:original[k] for k in ('conv','persona','user')})
        restored['shared_post_events']=copy.deepcopy(node['events'])
        key=_key(original)
        data['records']=[restored if _key(r)==key else r for r in data['records'] if r is not row]
        jsonstore.dump(relation.FILE,data,indent=2);relation.reload();relation._cache=data
    return {'status':'rolled_back','retained_events':len(node['events']),'values':_values(restored)}
