"""R30 actual packaged Python import/mount with owned data and fake transport.
No real app, QQ, HTTP socket, credential or user profile is used.
"""
import os
import sys
import tempfile
import socket
import faulthandler
import platform
from pathlib import Path
sys.stdout.reconfigure(encoding='utf-8')
sys.stderr.reconfigure(encoding='utf-8')

ROOT=Path(__file__).resolve().parents[1]
EVIDENCE=ROOT/'.runtime-cache/r32-chat-repairs-20261112'
OWN=Path(tempfile.mkdtemp(prefix='bundle-composition-',dir=EVIDENCE))
ENGINE=ROOT/'.runtime-cache/companion-ph1/candidate-ph1-r32-chat-repairs/bundle/win-unpacked/resources/engine'
for name in list(os.environ):
    if any(word in name.upper() for word in ('KEY','TOKEN','PROXY')):os.environ.pop(name,None)
os.environ.update(BOT_DATA_DIR=str(OWN/'data'),BOT_ENV_FILE=str(OWN/'unused.env'),BOT_LOG_DIR=str(OWN/'logs'),
    BOT_STICKER_DIR=str(OWN/'no-gallery'),DESKTOP_APP_TOKEN='synthetic-app-token',R24_DSH_HOST_TOKEN='synthetic-host-token',
    WHALE_R29_EXISTING_GALLERY='1',WHALE_R28_UNIFIED='1',WHALE_R27_DAILY='1',WHALE_R26_CAPABILITIES='1',DESKTOP_QQ_ENABLED='0',USERPROFILE=str(OWN),HOME=str(OWN))
sys.dont_write_bytecode=True
sys.pycache_prefix=str(OWN/'unused-bytecode')
sys.path.insert(0,str(ENGINE));tempfile.tempdir=str(OWN)

def audit(event,args):
    if event in {'socket.getaddrinfo','subprocess.Popen','os.system','os.startfile'}:raise RuntimeError('offline external denied')
    if event=='socket.connect':
        frame=sys._getframe(1)
        while frame:
            if frame.f_code is getattr(socket.socketpair,'__code__',None):
                listener=frame.f_locals.get('lsock')
                if listener is not None and listener.getsockname()[:2]==args[1][:2]:return
            frame=frame.f_back
        raise RuntimeError('offline socket denied')
    if event=='open' and isinstance(args[0],(str,bytes,os.PathLike)):
        file=Path(os.fsdecode(args[0])).resolve();mode=args[1] if isinstance(args[1],str) else '';flags=args[2] if isinstance(args[2],int) else 0
        if file.is_relative_to(OWN):return
        if any(c in mode for c in 'wax+') or flags&(os.O_WRONLY|os.O_RDWR|os.O_CREAT|os.O_TRUNC|os.O_APPEND):raise RuntimeError('offline write denied')
        if file==Path(__file__).resolve():return
        if file.is_relative_to(ENGINE) and not any(p.lower() in {'data','logs','.env'} for p in file.relative_to(ENGINE).parts):return
        if any(file.is_relative_to(Path(p).resolve()) for p in (sys.prefix,sys.base_prefix)):return
        raise RuntimeError('private read denied')
sys.addaudithook(audit)
faulthandler.dump_traceback_later(35,exit=True)
# Dependency import asks only the public OS family. Freeze owned fixture OS
# metadata rather than letting platform.py spawn cmd /c ver. This does not
# replace the event loop, transport, app code or permission checks.
platform.uname=lambda:platform.uname_result('Windows','synthetic-host','10','synthetic','AMD64')

import asyncio
import json
from types import SimpleNamespace
from unittest.mock import AsyncMock,patch
import nonebot
import httpx
from fastapi import FastAPI

nonebot.init(_env_file=())
from core import memes,config,chatlog,r28_runtime,r26_capability_host,r27_daily_host,persona_memory_link
original_gallery_roots=memes._roots
def owned_bounded_roots(*,bounded=False):
    if not bounded:return []
    if bounded is not True or not Path.home().resolve().is_relative_to(OWN):
        raise AssertionError('private gallery scan forbidden')
    return original_gallery_roots(bounded=True)
memes._roots=owned_bounded_roots;memes._index={};memes._loaded=False
from plugins import desktop_app

PID='p_12345678'
identity=SimpleNamespace(persona_id=PID,scope='desktop:local-user:persona:'+PID,card={'id':PID,'name':'合成角色'},memory_keys=(PID,))

async def main():
    app=FastAPI();shutdown=[]
    driver=SimpleNamespace(server_app=app,on_shutdown=lambda callback:shutdown.append(callback))
    with patch.object(desktop_app,'_driver',driver),patch.object(desktop_app.desktop_background_tasks.manager,'initialize',new=AsyncMock()),patch.object(desktop_app.desktop_relation,'capture',return_value=identity):
        await desktop_app._mount_desktop_api()
        host=r28_runtime.get_host();assert host is r27_daily_host.get_host();assert isinstance(r26_capability_host.get_host(),r28_runtime.CapabilityHost)
        assert str(Path(r28_runtime.__file__).resolve()).startswith(str(ENGINE))
        assert config.DATA_DIR==OWN/'data'
        assert host.status(identity)['policy']['enabled'] is False
        transport=httpx.ASGITransport(app=app,client=('127.0.0.1',3456))
        headers={'authorization':'Bearer synthetic-app-token'}
        async with httpx.AsyncClient(transport=transport,base_url='http://synthetic',headers=headers) as client:
            build=await client.get('/app/api/r28/build');assert build.status_code==200,build.text
            assert build.json()['revision']=='ph1-r32-chat-repairs'
            denied=await client.post('/app/api/r28/proactive/config',json={'personaId':PID,'enabled':True});assert denied.status_code==403
            private={'x-dsh-host-token':'synthetic-host-token'}
            view=await client.post('/app/api/r28/view',headers=private,json={'personaId':PID,'viewEpoch':1,'visible':True,'chatting':False});assert view.json()=={'ok':True}
            # ControlledGenerator intentionally reports suppressed for a missing
            # runtime permit. Assert that exact contract and zero provider use.
            unsent=AsyncMock(side_effect=AssertionError('unauthorized provider'))
            with patch.object(host.generator,'provider',unsent):
                tick=await client.post('/app/api/r28/proactive/tick',headers=private,json={'personaId':PID})
                assert tick.json()['status']=='suppressed',tick.text
                unsent.assert_not_awaited()
                assert host.status(identity)['generation']['reserved_calls_24h']==0
            target=(await client.get('/app/api/r28/delivery-target?persona_id='+PID)).json();assert target['qqAvailable'] is False
            # Explicit owned root: no default global-gallery discovery.
            from PIL import Image
            gallery=OWN/'no-gallery';(gallery/'happy').mkdir(parents=True)
            Image.new('RGB',(2,2),'blue').save(gallery/'happy'/'synthetic.png')
            assert config.STICKER_DIR==gallery
            initial=(await client.get('/app/api/gallery/catalog?persona_id='+PID)).json()
            assert initial['status']=='ready' and initial['total']==1,initial
            assert not host._r29_gallery_adapter.gallery.path.exists()
            catalog=(await client.get('/app/api/gallery/catalog?persona_id='+PID+'&offset=0')).json()
            assert catalog['status']=='ready' and catalog['total']==1,catalog
            asset_id=catalog['items'][0]['asset_id'];assert asset_id.startswith('u_0a29cafe')
            image=(await client.get('/app/api/r27/sticker?persona_id='+PID+'&asset_id='+asset_id)).json()
            assert image['mime']=='image/png' and image['asset_id']==asset_id
            assert not (config.DATA_DIR/'r28-daily'/PID/'manifest.json').exists()
            # Synthetic paid permit/provider only; no credential or HTTP model.
            from datetime import datetime, timedelta
            from core.r28_proactive_generation import GenerationResult
            fixed=[(datetime.now()+timedelta(days=1)).replace(hour=12,minute=0,second=0,microsecond=0).timestamp()]
            host.clock=lambda:fixed[0];host.generator.clock=lambda:fixed[0]
            host.configured=lambda:True;host.model_snapshot=lambda:('owned-fake-provider','owned-fake-model')
            host.resting=lambda _identity:False
            fake_provider=AsyncMock(return_value=GenerationResult('合成主动消息。'+chr(10)+'保形第二行。',8,'deepseek-flash'))
            host.generator.provider=fake_provider
            host.update_view(identity,2,True,False)
            enabled=await client.post('/app/api/r28/proactive/config',headers=private,json={'personaId':PID,'enabled':True})
            assert enabled.json()['generation']['runtime_permit'] is True,enabled.text
            # Preserve the real idle gate: activity/role-epoch changes are not
            # immediately eligible. Advance owned time and refresh the SAME view.
            fixed[0]+=1801
            host.update_view(identity,2,True,False)
            generated=await client.post('/app/api/r28/proactive/tick',headers=private,json={'personaId':PID})
            assert generated.json()['status']=='queued',generated.text
            fake_provider.assert_awaited_once()
            pending=(await client.get('/app/api/r27/proactive/pending?persona_id='+PID)).json()['items']
            assert len(pending)==1
            assert chatlog.recent(identity.scope,for_model=False)==[]
            event=pending[0]
            presented=await client.post('/app/api/r27/proactive/ack',json={'personaId':PID,'eventId':event['event_id']})
            assert presented.json()['status']=='presented',presented.text
            assert presented.json()['historyStatus']=='recorded'
            rows=desktop_app._history_messages(identity.scope)
            assert rows[0]['content']==event['text'] and rows[0]['message_id']==event['event_id']
            await client.post('/app/api/r27/proactive/ack',json={'personaId':PID,'eventId':event['event_id']})
            assert len(desktop_app._history_messages(identity.scope))==1
            host.cancel(identity)
            user='一分钟后提醒我喝水';source='b'*32
            chatlog.append(identity.scope,'user',user,meta={'desktop_message_id':source});chatlog.flush()
            capability=r26_capability_host.get_host()
            raw='确认后再登记<whale_action>'+json.dumps({'tool':'reminder.create','args':{'when':'一分钟后','text':'喝水'}},ensure_ascii=False)+'</whale_action>'
            _,card,_=await capability.observe(identity,'bundle_request',source,user,raw);assert card['status']=='pending',card
            decision=await client.post('/app/api/capability/decision',json={'personaId':PID,'proposalId':card['proposalId'],'decision':'approve'});assert decision.json()['capability']['status']=='completed',decision.text
            p=r26_capability_host.principal(identity);rows=capability.inbox.list_reminders(p);assert len(rows)==1
            committed=rows[0]['source']
            persona_memory_link.context_cleared(identity.scope)
            assert capability.inbox.list_reminders(p)[0]['source']==committed
            assert capability.inbox.list_reminders(p)[0]['status']=='scheduled'
            assert (await client.get('/app/api/daily-inbox?persona_id='+PID)).json()['items']==[]
        for callback in shutdown:
            result=callback()
            if hasattr(result,'__await__'):await result
    print(json.dumps({'checks':18,'configuredGalleryWithoutBinding':True,'presentedHistoryViaActualRoutes':True,'actualCandidateImports':True,'mountAndShutdown':True,'syntheticReminderCreated':True,
        'committedReminderPreservedAfterClear':True,'realApiCalls':0,'keyReads':0,'qqSends':0,'applicationStarted':False,'owned':str(OWN)}))

asyncio.run(main())
faulthandler.cancel_dump_traceback_later()
