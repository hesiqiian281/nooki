"""Owned synthetic libraries only; no default gallery/config/credential access."""
import base64
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import stat
import sys
import tempfile
from types import ModuleType,SimpleNamespace
import unittest
from unittest.mock import patch

from PIL import Image
from core import r29_legacy_gallery as module
from core.r29_legacy_gallery import LegacyGallery,GalleryRejected


class GalleryChecks(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.library=self.root/'selected';self.library.mkdir()
        self.a=SimpleNamespace(persona_id='p_1234abcd',scope='desktop:local-user:persona:p_1234abcd')
        self.b=SimpleNamespace(persona_id='p_5678abcd',scope='desktop:local-user:persona:p_5678abcd')
        self.calls=[]
        candidate=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r29-existing-gallery/bundle/win-unpacked/resources/engine/core/memes.py'
        import core
        fake=ModuleType('core.config');fake.DATA_DIR=self.root/'fake-config'
        config_modules=patch.dict(sys.modules,{'core.config':fake});config_modules.start();self.addCleanup(config_modules.stop)
        config_attr=patch.object(core,'config',fake,create=True);config_attr.start();self.addCleanup(config_attr.stop)
        spec=importlib.util.spec_from_file_location('core.r29_owned_memes_fixture',candidate)
        self.memes=importlib.util.module_from_spec(spec)
        # Read exactly the reviewed candidate source, not an existing pycache.
        exec(compile(candidate.read_bytes(),str(candidate),'exec'),self.memes.__dict__)
        self.memes._roots=lambda:(_ for _ in ()).throw(AssertionError('default/private roots forbidden'))
        def index(roots):
            self.calls.append(tuple(roots))
            return self.memes.index_for_roots(roots,max_files=4096,max_tags=128,max_entries=8192)
        self.gallery=LegacyGallery(self.root/'state',index_provider=index)

    def image(self,tag='Happy',name='same.png',color=(12,34,56)):
        directory=self.library/tag;directory.mkdir(exist_ok=True)
        path=directory/name
        raw=io.BytesIO();Image.new('RGB',(3,3),color).save(raw,format='PNG');path.write_bytes(raw.getvalue())
        return path

    def authorize(self):return self.gallery.authorize(self.a,self.library)

    def first(self):return self.gallery.catalog(self.a)['items'][0]['asset_id']

    def test_configured_gallery_is_available_without_per_role_binding_or_image_copies(self):
        original=self.image();before=original.read_bytes()
        gallery=LegacyGallery(self.root/'configured-state',index_provider=self.gallery.index_provider,
                              configured_roots=(self.library,))
        self.assertEqual(self.calls,[])
        self.assertTrue(gallery.state(self.a)['authorized'])
        self.assertFalse(gallery.path.exists())
        page=gallery.catalog(self.a)
        self.assertEqual(page['total'],1)
        asset=page['items'][0]['asset_id']
        self.assertEqual(base64.b64decode(gallery.asset(self.a,asset)['base64']),before)
        other=gallery.catalog(self.b)['items'][0]['asset_id']
        self.assertNotEqual(asset,other)
        with self.assertRaises(GalleryRejected):gallery.asset(self.b,asset)
        self.assertEqual(original.read_bytes(),before)
        self.assertEqual(list(gallery.root.iterdir()),[])

    def test_only_configured_roots_shared_and_old_external_reference_never_revives(self):
        self.image()
        second=self.root/'configured-second';(second/'快乐').mkdir(parents=True)
        second_file=second/'快乐'/'two.png';second_file.write_bytes((self.library/'Happy'/'same.png').read_bytes())
        gallery=LegacyGallery(self.root/'configured-state',index_provider=self.gallery.index_provider,
                              configured_roots=(self.library,second))
        page=gallery.catalog(self.a);self.assertEqual(page['total'],2)
        self.assertEqual(self.calls[-1],(self.library,second))
        ids={row['asset_id'] for row in page['items']}
        external=self.root/'explicit-external';(external/'外部').mkdir(parents=True)
        (external/'外部'/'one.png').write_bytes(second_file.read_bytes())
        gallery.authorize(self.a,external)
        ext_id=gallery.catalog(self.a)['items'][0]['asset_id']
        gallery.revoke(self.a)
        restored=gallery.catalog(self.a)
        self.assertEqual(restored['total'],2)
        self.assertFalse(ids & {row['asset_id'] for row in restored['items']})
        with self.assertRaises(GalleryRejected):gallery.asset(self.a,ext_id)
        for old in ids:
            with self.assertRaises(GalleryRejected):gallery.asset(self.a,old)

    def test_configured_root_replacement_and_qq_are_rejected(self):
        self.image()
        gallery=LegacyGallery(self.root/'configured-state',index_provider=self.gallery.index_provider,
                              configured_roots=(self.library,))
        old=gallery.catalog(self.a)['items'][0]['asset_id']
        moved=self.root/'moved-library';self.library.rename(moved)
        self.library.mkdir();self.image()
        with self.assertRaises(GalleryRejected):gallery.asset(self.a,old)
        with self.assertRaises(GalleryRejected):gallery.catalog(self.a,channel='qq_private')

    def test_without_authority_no_discovery_scan_or_bytes(self):
        self.assertFalse(self.gallery.state(self.a)['authorized'])
        page=self.gallery.catalog(self.a)
        self.assertEqual(page['status'],'unauthorized');self.assertEqual(page['total'],0)
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,'u_0a29cafe'+'0'*24)
        self.assertEqual(self.calls,[])

    def test_authorize_persists_only_reference_metadata_and_does_not_scan(self):
        image=self.image();before=image.read_bytes()
        state=self.authorize()
        self.assertRegex(state['generation'],r'^[a-f0-9]{32}$');self.assertEqual(self.calls,[])
        persisted=json.loads(self.gallery.path.read_text(encoding='utf-8'))
        self.assertEqual(set(persisted['grants'][self.a.persona_id]),{'generation','root','root_identity','source'})
        self.assertEqual(image.read_bytes(),before)
        self.assertEqual(sorted(path.name for path in self.gallery.root.iterdir()),['authorizations.json'])
        self.assertNotIn(str(self.library),json.dumps(state))

    def test_catalog_is_metadata_only_preserves_original_category_and_exact_selected_root(self):
        path=self.image('Happy');self.authorize()
        with patch.object(module,'validate_raster',side_effect=AssertionError('catalog must not decode')):
            page=self.gallery.catalog(self.a)
        self.assertEqual(page['status'],'ready');self.assertEqual(page['total'],1)
        item=page['items'][0];self.assertEqual(item['label'],'Happy');self.assertTrue(self.gallery.owns_id(item['asset_id']))
        self.assertEqual(set(item),{'asset_id','label'});self.assertEqual(self.calls,[(self.library,)])
        self.assertNotIn(str(path),json.dumps(page));self.assertNotIn(path.name,json.dumps(page))

    def test_asset_matches_original_bytes_with_full_raster_validation(self):
        path=self.image();self.authorize();asset=self.first()
        payload=self.gallery.asset(self.a,asset)
        self.assertEqual(payload['mime'],'image/png');self.assertEqual(base64.b64decode(payload['base64']),path.read_bytes())
        self.assertEqual(set(payload),{'asset_id','mime','base64'})

    def test_default_adapter_calls_explicit_bounded_helper_only_after_authorization(self):
        import core
        fake=ModuleType('core.memes');seen=[]
        fake.index_for_roots=lambda roots,**limits:seen.append((roots,limits)) or {}
        fake._roots=lambda:(_ for _ in ()).throw(AssertionError('private scan'))
        fake.load=lambda:(_ for _ in ()).throw(AssertionError('private load'))
        with patch.dict(sys.modules,{'core.memes':fake}),patch.object(core,'memes',fake,create=True):
            host=LegacyGallery(self.root/'default-state');host.catalog(self.a)
            self.assertEqual(seen,[]);host.authorize(self.a,self.library);host.catalog(self.a)
        self.assertEqual(seen,[((self.library,),{'max_files':4096,'max_tags':128,'max_entries':8192})])

    def test_two_categories_with_same_basename_never_fall_back(self):
        one=self.image('Happy',color=(1,2,3));two=self.image('Sad',color=(3,2,1));self.authorize()
        items=self.gallery.catalog(self.a)['items'];self.assertEqual(len({r['asset_id'] for r in items}),2)
        old=next(r['asset_id'] for r in items if r['label']=='Happy');one.unlink()
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,old)
        remaining=self.gallery.catalog(self.a)['items'];self.assertEqual(remaining[0]['label'],'Sad')
        self.assertEqual(base64.b64decode(self.gallery.asset(self.a,remaining[0]['asset_id'])['base64']),two.read_bytes())

    def test_revocation_and_reauthorization_permanently_change_generation(self):
        self.image();before=self.authorize();asset=self.first()
        off=self.gallery.revoke(self.a);self.assertFalse(off['authorized']);self.assertNotEqual(off['generation'],before['generation'])
        self.assertTrue(self.gallery.owns_id(asset))
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)
        again=self.authorize();self.assertNotEqual(again['generation'],before['generation'])
        self.assertNotEqual(self.first(),asset)
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)

    def test_restart_restores_authority_and_unchanged_history_ids_without_copies(self):
        path=self.image();state=self.authorize();asset=self.first()
        reopened=LegacyGallery(self.gallery.root,index_provider=self.gallery.index_provider)
        self.assertEqual(reopened.state(self.a),state)
        fingerprints=[];original=module._fingerprint
        def tracked(info):
            result=original(info);fingerprints.append(result);return result
        with patch.object(module,'_fingerprint',side_effect=tracked):
            try:payload=reopened.asset(self.a,asset)
            except GalleryRejected:
                self.fail('Synthetic stat mismatch: '+str(fingerprints[-10:]))
        self.assertEqual(base64.b64decode(payload['base64']),path.read_bytes())
        self.assertEqual(reopened.catalog(self.a)['items'][0]['asset_id'],asset)
        self.gallery.revoke(self.a)
        cold=LegacyGallery(self.gallery.root,index_provider=self.gallery.index_provider)
        self.assertFalse(cold.state(self.a)['authorized'])
        with self.assertRaises(GalleryRejected):cold.asset(self.a,asset)

    def test_role_channel_and_page_fields_cannot_expand_authority(self):
        self.image();self.authorize();asset=self.first()
        self.assertFalse(self.gallery.state(self.b)['authorized'])
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.b,asset)
        for channel in ('qq_private','qq_group','other'):
            with self.assertRaises(GalleryRejected):self.gallery.catalog(self.a,channel=channel)
            with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset,channel=channel)
        wrong=SimpleNamespace(persona_id=self.a.persona_id,scope='private:123456')
        with self.assertRaises(GalleryRejected):self.gallery.authorize(wrong,self.library)
        for offset,limit in ((True,64),(-1,64),(0,257),(0,True),(4097,64)):
            with self.assertRaises(GalleryRejected):self.gallery.catalog(self.a,offset=offset,limit=limit)

    def test_pagination_retains_distinct_items_and_reports_more(self):
        for index in range(70):self.image(name=f'{index:03}.png')
        self.authorize();one=self.gallery.catalog(self.a);two=self.gallery.catalog(self.a,offset=one['nextOffset'])
        self.assertEqual((one['total'],len(one['items']),one['more'],one['nextOffset']),(70,64,True,64))
        self.assertEqual((two['total'],len(two['items']),two['more'],two['nextOffset']),(70,6,False,None))
        self.assertFalse({r['asset_id'] for r in one['items']}&{r['asset_id'] for r in two['items']})

    def test_capacity_is_explicit_and_not_empty_success(self):
        self.authorize()
        self.gallery.index_provider=lambda roots:(_ for _ in ()).throw(ValueError('meme_index_limit'))
        page=self.gallery.catalog(self.a)
        self.assertEqual(page['status'],'capacity_exceeded');self.assertIsNone(page['total']);self.assertEqual(page['items'],[])
        for index in range(129):(self.library/f'tag{index}').mkdir()
        with self.assertRaisesRegex(ValueError,'meme_index_limit'):
            self.memes.index_for_roots((self.library,),max_tags=128)

    def test_helper_legacy_load_still_uses_original_root_semantics(self):
        self.image('Happy');calls=[]
        self.memes._roots=lambda:calls.append(True) or [self.library]
        data=self.memes.load(force=True)
        self.assertEqual(calls,[True]);self.assertEqual(list(data),['happy'])
        self.assertEqual(self.memes.load(),data);self.assertEqual(calls,[True])
        with self.assertRaisesRegex(ValueError,'meme_index_limit'):
            self.memes.index_for_roots((self.library,),max_entries=1)

    def test_missing_library_bad_image_and_size_fail_closed(self):
        with self.assertRaises(GalleryRejected):self.gallery.authorize(self.a,self.root/'missing')
        path=self.image();path.write_bytes(b'not a real image');self.authorize();asset=self.first()
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)
        path.write_bytes(b'x'*(4*1024*1024+1));self.assertEqual(self.gallery.catalog(self.a)['total'],0)
        shutil.rmtree(self.library)
        page=self.gallery.catalog(self.a);self.assertEqual(page['status'],'unavailable');self.assertIsNone(page['total'])

    def test_label_rename_file_change_and_root_replacement_invalidate_old_ids(self):
        self.image('Happy');self.authorize();old=self.first()
        (self.library/'Happy').rename(self.library/'Renamed')
        self.assertEqual(self.gallery.catalog(self.a)['items'][0]['label'],'Renamed')
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,old)
        current=self.first();self.image('Renamed',color=(200,100,50))
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,current)
        self.library.rename(self.root/'old-library');self.library.mkdir();self.image('Renamed')
        self.assertEqual(self.gallery.catalog(self.a)['status'],'unavailable')

    def test_outside_deep_relative_and_alias_candidates_are_not_exposed(self):
        safe=self.image();outside=self.root/'outside.png';outside.write_bytes(safe.read_bytes())
        deep=self.library/'Happy'/'deeper';deep.mkdir();nested=deep/'nested.png';nested.write_bytes(safe.read_bytes())
        self.authorize();self.gallery.index_provider=lambda roots:{'happy':[outside,nested,safe]}
        self.assertEqual(self.gallery.catalog(self.a)['total'],1)
        original=Path.lstat
        with patch.object(Path,'lstat',autospec=True,side_effect=lambda path,*args,**kwargs:SimpleNamespace(st_mode=stat.S_IFLNK) if path==safe else original(path,*args,**kwargs)):
            self.assertEqual(self.gallery.catalog(self.a)['total'],0)
        with patch.object(Path,'is_junction',create=True,autospec=True,side_effect=lambda path:path==self.library):
            with self.assertRaises(GalleryRejected):self.gallery.authorize(self.a,self.library)

    def test_revoke_during_scan_or_decode_never_delivers_bytes(self):
        path=self.image();self.authorize()
        def index(roots):self.gallery.revoke(self.a);return {'happy':[path]}
        self.gallery.index_provider=index
        self.assertEqual(self.gallery.catalog(self.a)['status'],'unavailable')
        self.gallery.index_provider=lambda roots:{'happy':[path]};self.authorize();asset=self.first()
        original=module.validate_raster
        def decode(raw):
            self.gallery.revoke(self.a);return original(raw)
        with patch.object(module,'validate_raster',side_effect=decode),self.assertRaises(GalleryRejected):
            self.gallery.asset(self.a,asset)

    def test_file_change_during_decode_and_wrong_fd_are_rejected(self):
        self.image();self.authorize();asset=self.first();original=module.validate_raster
        def decode(raw):self.image(color=(90,80,70));return original(raw)
        with patch.object(module,'validate_raster',side_effect=decode),self.assertRaises(GalleryRejected):
            self.gallery.asset(self.a,asset)
        asset=self.first();outside=self.root/'wrong.png';outside.write_bytes(b'not authorized')
        real_open=os.open
        with patch.object(module.os,'open',side_effect=lambda *args,**kwargs:real_open(outside,os.O_RDONLY)),patch.object(module,'validate_raster',side_effect=AssertionError('wrong fd bytes must not decode')):
            with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)

    def test_windows_path_and_handle_ctime_semantics_are_aligned_without_losing_fields(self):
        path=self.image();self.authorize();asset=self.first();real_fstat=os.fstat
        self.assertEqual(os.name,'nt');self.assertEqual(path.lstat().st_ctime_ns,path.lstat().st_birthtime_ns)
        def different_semantics(fd):
            info=real_fstat(fd)
            fields={key:getattr(info,key) for key in ('st_dev','st_ino','st_mode','st_size','st_mtime_ns','st_ctime_ns','st_birthtime_ns')}
            fields['st_ctime_ns']=fields['st_birthtime_ns']+100
            return SimpleNamespace(**fields)
        with patch.object(module.os,'fstat',side_effect=different_semantics):
            payload=self.gallery.asset(self.a,asset)
        self.assertEqual(base64.b64decode(payload['base64']),path.read_bytes())
        p=[1,2,3,4,5,6,6];h=[1,2,3,4,5,9,6]
        self.assertTrue(module._same_open_identity(p,h))
        with patch.object(module.os,'name','posix'):self.assertFalse(module._same_open_identity(p,h))
        self.assertFalse(module._same_open_identity([1,2,3,4,5,6,0],[1,2,3,4,5,9,0]))
        for index in (0,1,2,3,4,6):
            changed=list(h);changed[index]+=1
            self.assertFalse(module._same_open_identity(p,changed))

    def test_handle_change_time_mutation_during_read_still_rejects(self):
        self.image();self.authorize();asset=self.first();real_fstat=os.fstat;seen=[]
        def mutating_handle(fd):
            info=real_fstat(fd)
            fields={key:getattr(info,key) for key in ('st_dev','st_ino','st_mode','st_size','st_mtime_ns','st_ctime_ns','st_birthtime_ns')}
            seen.append(True);fields['st_ctime_ns']=fields['st_birthtime_ns']+100*len(seen)
            return SimpleNamespace(**fields)
        with patch.object(module.os,'fstat',side_effect=mutating_handle),self.assertRaises(GalleryRejected):
            self.gallery.asset(self.a,asset)
        self.assertEqual(len(seen),2)

    def test_catalog_plus_64_previews_uses_one_scan_and_exact_file_checks(self):
        for index in range(64):self.image(name=f'{index:03}.png')
        self.authorize();page=self.gallery.catalog(self.a)
        self.assertEqual(len(page['items']),64);self.assertEqual(len(self.calls),1)
        for row in page['items']:
            payload=self.gallery.asset(self.a,row['asset_id'])
            self.assertEqual(payload['asset_id'],row['asset_id'])
            self.assertEqual(payload['mime'],'image/png')
        self.assertEqual(len(self.calls),1)

    def test_cached_metadata_never_reauthorizes_changed_or_revoked_assets(self):
        self.image();self.authorize();asset=self.first();self.assertEqual(len(self.calls),1)
        self.image(color=(90,30,40))
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)
        self.assertEqual(len(self.calls),1)
        self.gallery.revoke(self.a)
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)
        self.assertEqual(len(self.calls),1)
        self.authorize()
        with self.assertRaises(GalleryRejected):self.gallery.asset(self.a,asset)
        self.assertEqual(len(self.calls),2)

    def test_metadata_cache_holds_at_most_four_role_snapshots(self):
        self.image();roles=[];assets=[]
        for index in range(5):
            pid=f'p_{index+1:08x}';identity=SimpleNamespace(persona_id=pid,scope='desktop:local-user:persona:'+pid)
            roles.append(identity);self.gallery.authorize(identity,self.library)
            assets.append(self.gallery.catalog(identity)['items'][0]['asset_id'])
        self.assertEqual(len(self.gallery._catalogs),4);self.assertEqual(len(self.calls),5)
        self.gallery.asset(roles[0],assets[0])
        self.assertEqual(len(self.calls),6);self.assertEqual(len(self.gallery._catalogs),4)

    def test_corrupt_primary_cannot_restore_old_authority_from_backup(self):
        self.image();self.authorize();self.gallery.revoke(self.a)
        self.gallery.path.write_text('{broken',encoding='utf-8')
        with self.assertRaises(GalleryRejected):self.gallery.state(self.a)


if __name__=='__main__':unittest.main()
