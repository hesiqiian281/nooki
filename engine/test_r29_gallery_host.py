"""Owned raster fixtures and ASGI only; no live profile/gallery/model/QQ."""
import base64
import hashlib
import io
import importlib
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch
from contextlib import ExitStack

import httpx
from fastapi import FastAPI
from PIL import Image
from core import r28_sticker_protocol as protocol
from core.r29_gallery_host import GalleryHost, register_routes, resolve_selection, install
from core.r29_legacy_gallery import LegacyGallery, GalleryRejected

A='p_12345678'
B='p_87654321'


def identity(pid=A):
    return SimpleNamespace(persona_id=pid,scope='desktop:local-user:persona:'+pid,card={'name':'合成角色'+pid})


class Fixtures:
    def setUp(self):
        self.directory=tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root=Path(self.directory.name)
        self.library=self.root/'owned-library'
        self.tag=self.library/'开心'
        self.tag.mkdir(parents=True)
        image=Image.new('RGB',(2,2),(20,50,80));out=io.BytesIO();image.save(out,'PNG');self.raw=out.getvalue()
        self.file=self.tag/'owned-file-name.png';self.file.write_bytes(self.raw)
        self.index=Mock(return_value={'开心':[self.file]})
        self.gallery=LegacyGallery(self.root/'grants',index_provider=self.index)
        self.daily=SimpleNamespace(view={'personaId':A,'viewEpoch':7},proactive=SimpleNamespace(status=lambda _p:{'epoch':self.epoch}),
            asset=Mock(return_value={'asset_id':'u_'+'e'*32,'mime':'image/png','base64':base64.b64encode(self.raw).decode()}),
            assets=Mock(),import_asset=Mock(),label_asset=Mock())
        self.epoch=2
        self.daily.activity=Mock(side_effect=self.activity)
        self.ident=identity()
        self.adapter=GalleryHost(self.gallery,self.daily,identity,managed_root=self.library)
        self.daily.assets=self.adapter.assets
        self.daily.asset=self.adapter.asset
        self.daily._r29_gallery_adapter=self.adapter

    def activity(self,_identity):self.epoch+=1

    def grant(self):return self.adapter.authorize(self.ident,str(self.library),source='native')

    def selection(self):
        catalog=protocol.capture_catalog(self.daily,self.ident,epoch=self.epoch,turn_id='owned-turn')
        selected=protocol.normalize_reply('正文<whale_sticker>'+json.dumps({'asset_id':catalog.items[0][0]})+'</whale_sticker>',catalog).selection
        def current():return dict(persona_id=self.daily.view['personaId'],epoch=self.epoch,turn_id='owned-turn',channel='desktop',recalled=False)
        return catalog,selected,current


class GalleryHostTests(Fixtures,unittest.TestCase):
    def test_installed_configured_gallery_needs_no_extra_binding_and_keeps_role_checks(self):
        from core import config, memes, r28_runtime
        daily=SimpleNamespace(**self.daily.__dict__)
        del daily._r29_gallery_adapter
        daily.asset=self.adapter.original_asset
        with (patch.object(config,'DATA_DIR',self.root/'configured-data'),
              patch.object(config,'STICKER_DIR',self.library),
              patch.object(config,'MEME_DIRS_RAW',''),
              patch.object(config,'BUILTIN_STICKER_DIR',self.root/'owned-empty-builtin',create=True),
              patch.object(memes,'_roots',side_effect=AssertionError('no default/private discovery')),
              patch.object(r28_runtime,'BUILD_REVISION',r28_runtime.BUILD_REVISION)):
            installed=install(FastAPI(),authorized=lambda _request:True,read_json=Mock(),resolve_identity=identity,
                              daily_host=daily,host_secret='owned',revision='ph1-r30-daily-integration')
            self.assertTrue(installed.state(self.ident)['authorized'])
            self.assertFalse(installed.gallery.path.exists())
            item=installed.catalog(self.ident)['items'][0]
            self.assertEqual(base64.b64decode(installed.asset(self.ident,item['asset_id'])['base64']),self.raw)
            daily.view['personaId']=B
            with self.assertRaises(ValueError):installed.asset(self.ident,item['asset_id'])
            other=installed.catalog(identity(B))['items'][0]
            self.assertNotEqual(other['asset_id'],item['asset_id'])
            self.assertFalse(installed.gallery.path.exists())

    def test_unauthorized_state_catalog_no_default_scan(self):
        state=self.adapter.state(self.ident)
        catalog=self.adapter.assets(self.ident)
        self.assertFalse(state['authorized'])
        self.assertEqual(catalog['status'],'unauthorized')
        self.assertEqual(catalog['items'],[])
        self.assertEqual(catalog['personaId'],A)
        self.index.assert_not_called()

    def test_same_gallery_picker_model_ids_metadata_no_paths(self):
        self.grant()
        picker=self.adapter.catalog(self.ident)
        model=self.daily.assets(self.ident)
        self.assertEqual(picker['items'],model['items'])
        self.assertEqual(picker['generation'],model['generation'])
        self.assertEqual(picker['limit'],64)
        self.assertEqual(model['limit'],256)
        self.assertNotIn(self.file.name,json.dumps(model,ensure_ascii=False))
        self.assertNotIn(str(self.library),json.dumps(model,ensure_ascii=False))
        self.assertEqual(model['items'][0]['label'],'开心')
        self.assertTrue(self.gallery.owns_id(model['items'][0]['asset_id']))
        self.daily.activity.assert_called_once()

    def test_public_page64_and_model256_do_not_hide_more(self):
        paths=[]
        for n in range(65):
            path=self.tag/f'{n:03d}.png';path.write_bytes(self.raw);paths.append(path)
        self.index.return_value={'开心':paths}
        self.grant()
        first=self.adapter.catalog(self.ident)
        self.assertEqual(len(first['items']),64)
        self.assertEqual((first['total'],first['more'],first['nextOffset']),(65,True,64))
        second=self.adapter.catalog(self.ident,offset=64)
        self.assertEqual(len(second['items']),1)
        self.assertFalse(second['more'])
        self.assertEqual(len(self.daily.assets(self.ident)['items']),65)

    def test_reserved_id_never_falls_back_after_revoke_or_unknown(self):
        self.grant();asset_id=self.adapter.catalog(self.ident)['items'][0]['asset_id']
        self.adapter.revoke(self.ident)
        for value in (asset_id,'u_0a29cafe'+'a'*24):
            with self.assertRaises(GalleryRejected):self.daily.asset(self.ident,value)
        self.adapter.original_asset.assert_not_called()
        self.assertEqual(self.daily.activity.call_count,2)

    def test_r28_history_asset_fallback_survives_without_new_authorization(self):
        asset_id='u_'+'e'*32
        result=self.daily.asset(self.ident,asset_id)
        self.assertEqual(result['asset_id'],asset_id)
        self.adapter.original_asset.assert_called_once_with(self.ident,asset_id)
        self.index.assert_not_called()

    def test_role_channel_view_and_permission_epoch_changes_fail_closed(self):
        self.grant()
        with self.assertRaises(ValueError):self.adapter.catalog(self.ident,channel='qq_private')
        def changed(roots):
            self.daily.view['viewEpoch']+=1
            return {'开心':[self.file]}
        self.index.side_effect=changed
        with self.assertRaises(ValueError):self.adapter.catalog(self.ident)
        self.index.side_effect=None
        self.daily.view['personaId']=B
        with self.assertRaises(ValueError):self.adapter.asset(self.ident,'u_'+'e'*32)

    def test_managed_authorization_requires_exact_single_configured_root(self):
        with self.assertRaises(ValueError):self.adapter.authorize(self.ident,str(self.root),source='managed')
        self.assertFalse(self.adapter.state(self.ident)['authorized'])
        self.assertTrue(self.adapter.authorize(self.ident,str(self.library),source='managed')['authorized'])
        self.assertEqual(self.adapter.state(self.ident)['source'],'managed')

    def test_old_content_hash_resolver_rejects_reference_new_resolver_accepts(self):
        self.grant();catalog,selected,current=self.selection()
        self.assertNotEqual(selected.asset_id,'u_'+hashlib.sha256(self.raw).hexdigest()[:32])
        # Saved compatibility counterexample: the original R28 resolver must
        # reject this non-content-hash ID, even with correct decoded image bytes.
        self.assertIsNone(protocol.resolve_asset(self.daily,self.ident,catalog,selected,current=current))
        self.assertTrue(protocol.presentation_allowed(selected,catalog,**current()))
        self.assertEqual(protocol.capture_catalog(self.daily,self.ident,epoch=catalog.epoch,
            turn_id=catalog.turn_id).fingerprint,catalog.fingerprint)
        self.assertEqual(self.adapter.asset(self.ident,selected.asset_id)['asset_id'],selected.asset_id)
        payload=resolve_selection(self.daily,self.ident,catalog,selected,current=current)
        self.assertEqual(payload['asset_id'],selected.asset_id)
        self.assertEqual(base64.b64decode(payload['base64']),self.raw)

    def test_new_resolver_rejects_reauthorization_file_change_and_late_turn(self):
        self.grant();catalog,selected,current=self.selection()
        self.adapter.revoke(self.ident)
        self.assertIsNone(resolve_selection(self.daily,self.ident,catalog,selected,current=current))
        self.grant();catalog,selected,current=self.selection()
        self.file.write_bytes(b'changed owned image bytes')
        self.assertIsNone(resolve_selection(self.daily,self.ident,catalog,selected,current=current))
        self.file.write_bytes(self.raw)
        catalog,selected,current=self.selection()
        def other_turn():return {**current(),'turn_id':'different-turn'}
        self.assertIsNone(resolve_selection(self.daily,self.ident,catalog,selected,current=other_turn))

    def test_authorization_role_change_during_publish_revokes_new_grant(self):
        actual=self.gallery.authorize
        def changed(*args,**kwargs):
            result=actual(*args,**kwargs);self.daily.view['personaId']=B;return result
        with patch.object(self.gallery,'authorize',side_effect=changed),self.assertRaises(ValueError):
            self.grant()
        self.assertFalse(self.gallery.state(self.ident)['authorized'])


class GalleryRouteTests(Fixtures,unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.app=FastAPI()
        async def read_json(request,limit):
            raw=await request.body()
            if len(raw)>limit:raise ValueError('owned oversized request')
            return await request.json(),None
        register_routes(self.app,adapter=self.adapter,authorized=lambda r:r.headers.get('authorization')=='Bearer synthetic',
                        read_json=read_json,resolve_identity=identity,host_secret='synthetic-host')
        self.client=httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app),base_url='http://synthetic')
        self.addAsyncCleanup(self.client.aclose)
        self.headers={'authorization':'Bearer synthetic'}
        self.private={**self.headers,'x-dsh-host-token':'synthetic-host'}

    async def test_private_mutation_and_managed_root_only(self):
        body={'personaId':A,'root':str(self.library),'source':'native'}
        self.assertEqual((await self.client.post('/app/api/gallery/authorize',json=body,headers=self.headers)).status_code,403)
        self.assertEqual((await self.client.get('/app/api/gallery/managed-root',headers=self.headers)).status_code,403)
        result=await self.client.get('/app/api/gallery/managed-root',headers=self.private)
        self.assertEqual(result.json(),{'ok':True,'root':str(self.library)})
        result=await self.client.post('/app/api/gallery/authorize',json=body,headers=self.private)
        self.assertEqual(result.json()['personaId'],A)
        self.assertTrue(result.json()['authorized'])
        result=await self.client.post('/app/api/gallery/revoke',json={'personaId':A},headers=self.private)
        self.assertFalse(result.json()['authorized'])
        self.assertEqual(result.json()['personaId'],A)

    async def test_strict_queries_schemas_and_canonical_fixed_page(self):
        for query in ('','?persona_id='+A+'&persona_id='+A,'?persona_id='+A+'&limit=256','?persona_id='+A+'&offset=-1','?persona_id='+A+'&offset=00'):
            result=await self.client.get('/app/api/gallery/catalog'+query,headers=self.headers)
            self.assertEqual(result.status_code,400)
        result=await self.client.get('/app/api/gallery/catalog?persona_id='+A+'&offset=0',headers=self.headers)
        self.assertEqual((result.json()['limit'],result.json()['status']),(64,'unauthorized'))
        result=await self.client.get('/app/api/gallery/state?persona_id='+A+'&offset=0',headers=self.headers)
        self.assertEqual(result.status_code,400)
        body={'personaId':A,'root':str(self.library),'source':'native','confirmed':True}
        self.assertEqual((await self.client.post('/app/api/gallery/authorize',headers=self.private,json=body)).status_code,400)
        self.assertEqual((await self.client.get('/app/api/gallery/managed-root?extra=1',headers=self.private)).status_code,400)
        self.index.assert_not_called()

    async def test_unauthorized_remote_and_invalid_role_do_not_scan(self):
        self.assertEqual((await self.client.get('/app/api/gallery/state?persona_id='+A)).status_code,401)
        self.assertEqual((await self.client.get('/app/api/gallery/state?persona_id=bad',headers=self.headers)).status_code,400)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app,client=('203.0.113.1',42)),base_url='http://synthetic') as remote:
            result=await remote.get('/app/api/gallery/state?persona_id='+A,headers=self.headers)
        self.assertEqual(result.status_code,401)
        self.index.assert_not_called()

    async def test_install_reuses_one_gallery_disables_second_writes_preserves_history(self):
        from core import r28_runtime
        daily=SimpleNamespace(**self.daily.__dict__)
        del daily._r29_gallery_adapter
        # Preserve an actual pre-install R28 asset reader rather than recurse.
        daily.asset=self.adapter.original_asset
        app=FastAPI()
        async def read_json(request,_limit):return await request.json(),None
        with patch.object(r28_runtime,'BUILD_REVISION',r28_runtime.BUILD_REVISION):
            installed=install(app,authorized=lambda _r:True,read_json=read_json,resolve_identity=identity,
                              daily_host=daily,gallery=self.gallery,managed_root=self.library,host_secret='synthetic')
            self.assertIs(installed.gallery,self.gallery)
            self.assertEqual(r28_runtime.BUILD_REVISION,'ph1-r29-existing-gallery')
            for name in ('import_asset','label_asset'):
                with self.assertRaisesRegex(ValueError,'use_existing_gallery_management'):getattr(daily,name)(self.ident,'ignored')
            self.assertEqual(daily.asset(self.ident,'u_'+'e'*32)['asset_id'],'u_'+'e'*32)

    async def test_old_console_auth_csrf_upload_and_delete_share_original_gallery_file(self):
        import nonebot
        nonebot.init(_env_file=())
        console=importlib.import_module('plugins.console')
        from core import config, memes, adminauth
        with ExitStack() as stack:
            for module,name,value in ((config,'STICKER_DIR',self.library),(config,'INBOX_DIR',self.root/'inbox'),
                    (adminauth,'FILE',self.root/'owned-admins.json'),(adminauth,'SECRET_FILE',self.root/'owned-secret'),
                    (adminauth,'_cache',{'admins':[{'user':'owned-admin'}]}),(adminauth,'_secret','owned-synthetic-signing-secret'),
                    (memes,'_roots',lambda:[self.library]),(memes,'_loaded',False),(memes,'_index',{})):
                stack.enter_context(patch.object(module,name,value))
            self.assertTrue(callable(getattr(memes,'index_for_roots',None)))
            gallery=LegacyGallery(self.root/'console-grants',index_provider=memes.index_for_roots)
            adapter=GalleryHost(gallery,self.daily,identity,managed_root=self.library)
            adapter.authorize(self.ident,str(self.library),source='managed')
            old_ids={row['asset_id'] for row in adapter.catalog(self.ident)['items']}
            app=FastAPI()
            app.middleware('http')(console._console_auth)
            app.add_api_route('/console/api/meme/upload',console.api_meme_upload,methods=['POST'])
            app.add_api_route('/console/api/meme/delete',console.api_meme_delete,methods=['POST'])
            body={'tag':'开心','name':'owned-upload.png','data':'data:image/png;base64,'+base64.b64encode(self.raw).decode()}
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://synthetic') as client:
                self.assertEqual((await client.post('/console/api/meme/upload',json=body)).status_code,401)
                client.cookies.set(adminauth.COOKIE,adminauth.issue('owned-admin'))
                client.cookies.set(console._CSRF_COOKIE,'owned-csrf')
                self.assertEqual((await client.post('/console/api/meme/upload',json=body)).status_code,403)
                headers={'x-console-csrf':'owned-csrf','origin':'http://synthetic'}
                response=await client.post('/console/api/meme/upload',json=body,headers=headers)
                self.assertEqual(response.status_code,200)
                self.assertTrue(response.json()['ok'])
                original=Path(response.json()['path'])
                self.assertTrue(original.is_relative_to(self.library))
                self.assertEqual(original.read_bytes(),self.raw)
                entries=adapter.catalog(self.ident)['items']
                new_ids={row['asset_id'] for row in entries}-old_ids
                self.assertEqual(len(new_ids),1)
                selected=next(iter(new_ids))
                self.assertEqual(base64.b64decode(adapter.asset(self.ident,selected)['base64']),original.read_bytes())
                response=await client.post('/console/api/meme/delete',json={'tag':'开心','name':original.name},headers=headers)
                self.assertTrue(response.json()['ok'])
                self.assertFalse(original.exists())
                with self.assertRaises(GalleryRejected):adapter.asset(self.ident,selected)
            self.assertFalse((self.root/'r28-daily').exists())
            self.assertEqual(list((self.root/'console-grants').rglob('*.png')),[])
            self.assertFalse(any('/upload' in route.path or '/import' in route.path for route in self.app.routes if '/gallery/' in route.path))
            baseline=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily/bundle/win-unpacked/resources/engine/plugins/console.py'
            self.assertEqual(Path(console.__file__).read_bytes(),baseline.read_bytes())


from test_desktop_memory_natural import NaturalMemoryApiTests


class GalleryActualHandlerTests(NaturalMemoryApiTests):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.app=importlib.import_module('plugins.desktop_app')

    async def test_actual_r29_handler_shared_gallery_choice_and_history(self):
        from core import r27_daily_host, r28_runtime, memes
        import os
        library=self.directory/'owned-library';(library/'开心').mkdir(parents=True)
        image=Image.new('RGB',(2,2),(40,80,120));out=io.BytesIO();image.save(out,'PNG')
        original=library/'开心'/'owned.png';original.write_bytes(out.getvalue())
        gallery=LegacyGallery(self.directory/'gallery-grants',index_provider=memes.index_for_roots)
        epoch=[2]
        daily=SimpleNamespace(view={'personaId':self.identity.persona_id,'viewEpoch':1},
            proactive=SimpleNamespace(status=lambda _p:{'epoch':epoch[0]}),asset=Mock())
        daily.activity=lambda _i:epoch.__setitem__(0,epoch[0]+1)
        adapter=GalleryHost(gallery,daily,lambda _pid:self.identity,managed_root=library)
        daily.assets=adapter.assets;daily.asset=adapter.asset;daily._r29_gallery_adapter=adapter
        adapter.authorize(self.identity,str(library),source='native')
        chosen=adapter.catalog(self.identity)['items'][0]['asset_id']
        raw=json.dumps(dict(version=1,reply='接住了。<whale_sticker>'+json.dumps({'asset_id':chosen})+'</whale_sticker>',memory={'intent':'none'}),ensure_ascii=False)
        with (patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1','WHALE_R27_DAILY':'1','WHALE_R29_EXISTING_GALLERY':'1','WHALE_R26_CAPABILITIES':'0'}),
              patch.object(r27_daily_host,'get_host',return_value=daily),patch.object(r28_runtime,'get_host',return_value=daily),
              patch.object(memes,'_roots',return_value=[]),patch.object(memes,'_loaded',False),patch.object(memes,'_index',{})):
            result=await self.send('合成分享',raw=raw)
        self.assertEqual(result['text'],'接住了。')
        self.assertEqual(result['sticker_id'],chosen)
        self.assertIn('有界分类与ID子集',self.last_request.system)
        self.assertNotIn(original.name,self.last_request.system)
        self.assertNotIn(str(library),self.last_request.system)
        self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['sticker_id'],chosen)
        self.generated.assert_awaited_once()
