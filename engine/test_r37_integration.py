"""Actual R37 adapters/routes/HTTP-to-task, owned fixtures only."""
import json
import os
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from test_r28_runtime import RuntimeChecks
from test_r35_shared_settings import SettingsChecks
from test_r34_reply_protocol import envelope
from test_r29_gallery_host import Fixtures,GalleryRouteTests
from test_companion_media_feedback import MediaWireTests

class QQWireChecks(MediaWireTests):
    async def test_actual_private_and_addressed_group_retrieve_metadata_in_primary_http(self):
        from PIL import Image
        from core import memes,feature
        root=self.directory/'owned-stickers';file=root/'happy'/'one.png';file.parent.mkdir(parents=True)
        Image.new('RGB',(3,3),'blue').save(file)
        original=feature.get
        def get(name):
            return SimpleNamespace(is_enabled=lambda:True,enabled=None) if name=='meme' else original(name)
        with patch.object(memes,'_roots',return_value=[root]),patch.object(memes,'index_for_roots',return_value={'happy':[file]}),patch.object(memes,'descriptions_for_roots',return_value={os.path.normcase(str(file)):{'description':'合成开心喝可可','keywords':'开心'}}),patch.object(feature,'get',side_effect=get):
            for index,channel in enumerate(('qq_private','qq_group')):
                wire=await self.wire(channel,'合成开心分享',image=False,number=444400+index)
                system=wire['messages'][0]['content']
                self.assertIn('QQ本轮外层格式',system);self.assertIn('asset_id',system);self.assertNotIn(str(file),system)
                rows=[line for line in system.splitlines() if line.startswith('[{"asset_id"')]
                self.assertEqual(len(rows),1);self.assertEqual(json.loads(rows[0])[0]['description'],'合成开心喝可可')
                self.assertEqual(wire['messages'][-1]['content'],'合成开心分享')
        self.bot.call_api.assert_not_awaited()

class GalleryServiceChecks(Fixtures,unittest.TestCase):
    def test_shared_description_retrieval_and_presentation_dedup_are_original_scoped(self):
        from core import memes,chatlog,sticker_retrieval as search
        self.grant()
        meta={os.path.normcase(str(self.file)):{'description':'合成开心的鲸','keywords':'合成 开心'}}
        with patch.object(memes,'descriptions_for_roots',return_value=meta):
            result=self.adapter.relevant_assets(self.ident,'合成开心','owned-turn')
        self.assertEqual(len(result['items']),1);item=result['items'][0];self.assertEqual(item['description'],'合成开心的鲸');self.assertNotIn('relative',item)
        with patch.object(memes,'descriptions_for_roots',return_value=meta):
            self.assertEqual(self.adapter.relevant_assets(self.ident,'unrelated vocabulary','owned-turn')['items'],[])
        # Rebuild exact current record, then only a real same-role stored image row may ACK.
        self.adapter.assets(self.ident);mid='f'*32
        row={'role':'assistant','content':'owned','meta':{'desktop_message_id':mid,'sticker_id':item['asset_id']}}
        with patch.object(chatlog,'recent',return_value=[row]):
            self.assertTrue(self.adapter.note_presented(self.ident,item['asset_id'],mid)['ok'])
            first=search.recent_for(self.ident.persona_id)
            self.adapter.note_presented(self.ident,item['asset_id'],mid)
            self.assertEqual(search.recent_for(self.ident.persona_id),first)
        with patch.object(chatlog,'recent',return_value=[]),self.assertRaises(ValueError):
            self.adapter.note_presented(self.ident,item['asset_id'],mid)

class GallerySeenRouteChecks(GalleryRouteTests):
    async def test_seen_requires_private_host_token_and_durable_same_role_history(self):
        self.grant();item=self.adapter.assets(self.ident)['items'][0]
        body={'personaId':self.ident.persona_id,'assetId':item['asset_id'],'messageId':'e'*32}
        self.assertEqual((await self.client.post('/app/api/gallery/seen',json=body,headers=self.headers)).status_code,403)
        self.assertEqual((await self.client.post('/app/api/gallery/seen',json={**body,'path':'fake'},headers=self.private)).status_code,400)
        self.assertEqual((await self.client.post('/app/api/gallery/seen',json=body,headers=self.private)).status_code,409)

class NativeChecks(RuntimeChecks):
    async def test_fresh_native_hidden_view_can_generate_after_original_idle(self):
        self.enable();self.host.update_view(self.a,2,False,False)
        self.now+=1801;self.host.update_view(self.a,2,False,False)
        result=await self.host.tick(self.a)
        self.assertEqual(result['status'],'queued');self.assertEqual(self.posts,1)
        self.assertEqual(len(self.host.pending(self.a)['items']),1)
    async def test_background_still_rejects_stale_quiet_sleep_and_activity(self):
        self.enable();self.host.update_view(self.a,2,False,False);self.now+=1801
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        self.host.update_view(self.a,2,False,False);self.hour=23
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        self.hour=12;self.resting=True
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        self.resting=False;self.host.update_view(self.a,3,False,True)
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed');self.assertEqual(self.posts,0)
    async def test_receipt_route_needs_native_token_visible_role_and_exact_fields(self):
        client=await self.client();body={'personaId':self.a.persona_id,'enabled':True}
        self.assertEqual((await client.post('/app/api/r28/receipt/config',json=body)).status_code,403)
        headers={'x-dsh-host-token':'synthetic-host-secret'}
        value=await client.post('/app/api/r28/receipt/config',json=body,headers=headers)
        self.assertEqual(value.status_code,200);self.assertTrue(value.json()['receiptNarration']);self.assertEqual(self.posts,0)
        self.assertEqual((await client.post('/app/api/r28/receipt/config',json={**body,'approved':True},headers=headers)).status_code,409)
        self.host.update_view(self.a,2,False,False)
        self.assertEqual((await client.post('/app/api/r28/receipt/config',json=body,headers=headers)).status_code,409)

class ReceiptChainChecks(SettingsChecks):
    async def test_actual_create_receipt_narrates_once_then_due_uses_same_original_store(self):
        from core import r28_runtime as runtime,reminders,receipt_narration
        host=self.host(); calls=[]
        (self.directory/'builtin').mkdir(exist_ok=True)
        daily=runtime.DailyHost(self.directory/'daily',builtin_root=self.directory/'builtin',builtin_manifest={},
            resolve_identity=lambda pid:self.identity,configured=lambda:True,model_snapshot=lambda:'synthetic-only',
            resting=lambda _i:False,clock=host.clock)
        daily.update_view(self.identity,1,True,False);daily.narrator.configure(self.identity,True)
        template='好，这份{{status}}：{{when}}，在{{target}}，{{task}}。{{limit}}'
        async def provider(identity,request):
            request.guard();calls.append(request);return json.dumps({'registered':template,'due':template})
        daily.narrator.provider=provider
        with patch.object(runtime,'get_host',return_value=daily):
            result,client,_=await self.http_turn('两分钟提醒我去喝水',envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result['capability']['status'],'completed',result);client.post.assert_awaited_once()
        self.assertEqual(len(calls),1);self.assertIn('已登记',result['text']);self.assertIn('本机桌面',result['text'])
        row=reminders.get(result['capability']['reminderSource']);self.assertIn('receipt_voice',row)
        reminders.reload();self.assertEqual(reminders.get(row['id'])['receipt_voice'],row['receipt_voice'])
        self.assertEqual(len(reminders.all_items()),1)
        due=receipt_narration.due_text(row,self.identity.card,row['at'],'提醒：去喝水')
        self.assertIn('提醒：去喝水',due);self.assertIn('到期提醒',due);self.assertEqual(len(calls),1)
    async def test_no_native_receipt_permit_keeps_original_single_model_request(self):
        from core import reminders
        self.host()
        result,client,_=await self.http_turn('两分钟提醒我去喝水',envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result['capability']['status'],'completed');client.post.assert_awaited_once()
        self.assertNotIn('receipt_voice',reminders.get(result['capability']['reminderSource']))
