"""Reuse R32 isolated mount/audit fixture, with R33 explicit-local semantics."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
source=(root/'scripts/check-r32-bundle-composition.py').read_text(encoding='utf-8')
source=source.replace('r32-chat-repairs-20261112','r33-daily-experience-20261112').replace('candidate-ph1-r32-chat-repairs','candidate-ph1-r33-daily-experience').replace('ph1-r32-chat-repairs','ph1-r33-daily-experience')
before="_,card,_=await capability.observe(identity,'bundle_request',source,user,raw);assert card['status']=='pending',card"
assert source.count(before)==1
source=source.replace(before,"_,card,_=await capability.observe(identity,'bundle_request',source,user,raw);assert card['status']=='completed',card")
before="decision=await client.post('/app/api/capability/decision',json={'personaId':PID,'proposalId':card['proposalId'],'decision':'approve'});assert decision.json()['capability']['status']=='completed',decision.text"
assert source.count(before)==1
source=source.replace(before,"assert card['reminderSource'].startswith('r_') and 'proposalId' not in card")
before="            assert (await client.get('/app/api/daily-inbox?persona_id='+PID)).json()['items']==[]"
assert source.count(before)==1
source=source.replace(before,before+'''
            snapshot=(await client.get('/app/api/r27/reminders?persona_id='+PID+'&include_legacy_qq=0')).json()
            item=snapshot['overview']['desktop'][0]
            assert item['id']==committed and len(item['revision'])==32,snapshot
            edit={'personaId':PID,'source':committed,'when':'两分钟后','text':'合成修改事项','revision':item['revision']}
            assert (await client.post('/app/api/r27/reminders/edit',json=edit)).json()['status']=='updated'
            assert (await client.post('/app/api/r27/reminders/edit',json=edit)).json()['status']=='not_current'
            updated=capability.inbox.list_reminders(p);assert len(updated)==1 and updated[0]['source']==committed
            capability.clock=lambda:updated[0]['due_at']+1
            due=(await client.get('/app/api/daily-inbox?persona_id='+PID)).json()['items']
            assert len(due)==1 and due[0]['historyStatus']=='recorded',due
            assert desktop_app._history_messages(identity.scope)[-1]['message_id']==due[0]['messageId']
            ack=await client.post('/app/api/daily-inbox/ack',json={'personaId':PID,'id':due[0]['id']})
            assert ack.json()['acknowledged'] is True,ack.text
            chatlog.reload()
            assert sum(row['message_id']==due[0]['messageId'] for row in desktop_app._history_messages(identity.scope))==1
            assert (await client.get('/app/api/daily-inbox?persona_id='+PID)).json()['items']==[]
''')
source=source.replace("'checks':18,","'inheritedChecks':18,'addedRouteScenarios':5,'checks':23,")
exec(compile(source,__file__,'exec'),globals())
