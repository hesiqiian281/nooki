"""Same audited full backend lifecycle; add owned legacy/new history cold-read check."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=(root/'scripts/fixtures/r37_backend_offline.py').read_text(encoding='utf-8')
source=source.replace('candidate-ph1-r37-natural-background','candidate-ph1-r38-qq-message-boundaries').replace('r37-natural-background-stickers-20261113','r38-message-boundaries-20261114')
anchor='    servers.append(server)'
assert source.count(anchor)==1
extra='''    import json
    from core import chatlog
    expected=json.loads((OWN/'seed-snapshot.json').read_text(encoding='utf-8'))
    def project(rows):
        return [{k:row.get(k) for k in ('role','content','ts','kind','meta')} for row in rows]
    before=chatlog.recent('private:12345',limit=100,for_model=False,include_meta=True)
    assert project(before)==project(expected), 'cold history changed'
    tagged=[row for row in before if row.get('role')=='user' and (row.get('meta') or {}).get('qq_message_id')]
    assert len(tagged)==2 and any(not row.get('meta') for row in before)
    assert all(not (row.get('meta') or {}).get('qq_message_id') for row in before if row.get('role')=='assistant')
    row=tagged[-1]
    chatlog.append('private:12345','user',row['content'],meta=row['meta'])
    chatlog.flush();chatlog.reload()
    after=chatlog.recent('private:12345',limit=100,for_model=False,include_meta=True)
    assert project(after)==project(expected), 'cold duplicate changed history'
    result={'coldRead':True,'legacyAndOriginalSourceRowsUnchanged':True,'deduplicatedAfterColdRead':True,
            'rowCount':len(after),'pid':os.getpid(),'realApiCalls':0,'keyReads':0,'qqOperations':0}
    (OWN/('cold-check-'+str(os.getpid())+'.json')).write_text(json.dumps(result),encoding='utf-8')
    print(json.dumps(result),flush=True)
'''
source=source.replace(anchor,extra+anchor)
exec(compile(source,__file__,'exec'),globals())
