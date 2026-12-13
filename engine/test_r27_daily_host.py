import base64
import io
import json
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from PIL import Image
from fastapi import FastAPI
from fastapi.testclient import TestClient
from core.r27_daily_host import Host, register_routes

A='p_12345678';B='p_87654321'
def identity(pid):return SimpleNamespace(persona_id=pid,scope='desktop:local-user:persona:'+pid)


class HostTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name);self.builtin=self.root/'builtin';self.builtin.mkdir()
        self.host=Host(self.root/'store',builtin_root=self.builtin,builtin_manifest={},clock=lambda:1800000000)
        self.app=FastAPI()
        async def read_json(request,limit):
            raw=await request.body()
            if len(raw)>limit:raise ValueError('oversized')
            return json.loads(raw),None
        register_routes(self.app,host=self.host,authorized=lambda r:r.headers.get('x-owned')=='yes',read_json=read_json,resolve_identity=identity)
        self.client=TestClient(self.app,client=('127.0.0.1',1234));self.headers={'x-owned':'yes'}

    def encoded(self):
        out=io.BytesIO();Image.new('RGB',(3,3),'green').save(out,format='PNG')
        return base64.b64encode(out.getvalue()).decode()

    def test_role_import_has_no_path_and_other_role_cannot_read(self):
        encoded=self.encoded();receipt=self.host.import_asset(identity(A),encoded)
        self.assertEqual(receipt,self.host.import_asset(identity(A),encoded))
        payload=self.host.asset(identity(A),receipt['asset_id'])
        self.assertEqual(payload['base64'],encoded);self.assertNotIn('path',payload)
        self.assertEqual(len(self.host.assets(identity(A))['items']),1)
        self.assertEqual(self.host.assets(identity(B))['items'],[])
        with self.assertRaises(ValueError):self.host.asset(identity(B),receipt['asset_id'])
        stored=(self.root/'store'/A/'manifest.json').read_text()
        self.assertNotIn('filename',stored);self.assertNotIn(str(self.root),stored)

    def test_raw_paths_remote_svg_or_bad_base64_rejected(self):
        for bad in ('file:///c:/secret','https://remote','not base64',base64.b64encode(b'<svg/>').decode()):
            with self.subTest(bad=bad),self.assertRaises(Exception):self.host.import_asset(identity(A),bad)

    def test_api_auth_schema_and_role_selector(self):
        url='/app/api/r27/proactive/state?persona_id='+A
        self.assertEqual(self.client.get(url).status_code,401)
        result=self.client.get(url,headers=self.headers)
        self.assertEqual(result.status_code,200);self.assertFalse(result.json()['policy']['enabled'])
        self.assertEqual(result.headers['cache-control'],'no-store')
        self.assertEqual(self.client.get(url+'&scope=private:12345',headers=self.headers).status_code,400)
        self.assertEqual(self.client.post('/app/api/r27/proactive/config',headers=self.headers,json={'personaId':A,'enabled':True,'scope':'private:12345'}).status_code,400)
        self.assertEqual(self.client.post('/app/api/r27/sticker/import',headers=self.headers,json={'personaId':A,'path':'c:/secret'}).status_code,400)

    def test_api_config_activity_and_preview_contract(self):
        state=self.client.post('/app/api/r27/proactive/config',headers=self.headers,json={'personaId':A,'enabled':True}).json()
        self.assertTrue(state['policy']['enabled']);epoch=state['policy']['epoch']
        active=self.client.post('/app/api/r27/proactive/activity',headers=self.headers,json={'personaId':A}).json()
        self.assertGreater(active['policy']['epoch'],epoch)
        preview=self.client.post('/app/api/r27/proactive/preview',headers=self.headers,json={'personaId':A}).json()
        self.assertEqual(preview['kind'],'local_test');self.assertIn('没有调用模型',preview['text'])
        self.assertEqual(self.host.pending(identity(A))['items'],[])

    def test_api_import_and_asset_minimal_payload(self):
        result=self.client.post('/app/api/r27/sticker/import',headers=self.headers,json={'personaId':A,'base64':self.encoded()})
        self.assertEqual(result.status_code,200)
        aid=result.json()['asset_id']
        get=self.client.get('/app/api/r27/sticker?persona_id='+A+'&asset_id='+aid,headers=self.headers)
        self.assertEqual(set(get.json()),{'asset_id','mime','base64'})
        self.assertEqual(self.client.get('/app/api/r27/sticker?persona_id='+B+'&asset_id='+aid,headers=self.headers).status_code,409)

    def test_no_remote_client_access(self):
        with TestClient(self.app,client=('192.0.2.1',1234)) as remote:
            self.assertEqual(remote.get('/app/api/r27/proactive/state?persona_id='+A,headers=self.headers).status_code,401)

    def test_config_toggle_preserves_host_policy(self):
        from core.desktop_daily_delivery import Principal
        p=Principal('local-user',A,'desktop:local-user:persona:'+A)
        self.host.proactive.configure(p,enabled=False,quiet_start=20,quiet_end=9,cooldown=10000,idle=3000)
        policy=self.host.configure(identity(A),True)['policy']
        self.assertEqual((policy['quiet_start'],policy['quiet_end'],policy['cooldown'],policy['idle']),(20,9,10000,3000))

