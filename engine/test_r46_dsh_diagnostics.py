"""Only synthetic HTTP/model state; no live DSH, credentials or user files."""
import json
import unittest
from unittest.mock import patch
import httpx
from core import dsh,r24_dsh,natural_capability_router as protocol

class R46DshChecks(unittest.IsolatedAsyncioTestCase):
    async def probe(self,reply=None,error=None):
        class Client:
            def __init__(self,**kw):pass
            async def __aenter__(self):return self
            async def __aexit__(self,*a):pass
            async def post(self,*a,**kw):
                if error:raise error
                return httpx.Response(reply[0],json=reply[1],request=httpx.Request('POST','http://127.0.0.1/synthetic'))
        with patch.object(dsh.dshauth,'headers',lambda *a:{}),patch.object(dsh.dshauth,'forget',lambda:None),patch.object(httpx,'AsyncClient',Client):
            return await dsh._probe()

    async def test_connect_timeout_auth_interface_and_online_are_distinct(self):
        states=[await self.probe(error=httpx.ConnectError('synthetic')),
                await self.probe(error=httpx.ReadTimeout('synthetic')),
                await self.probe((401,{})),await self.probe((404,{})),await self.probe((200,{'result':{'ok':True}}))]
        self.assertTrue(all(not x[0] for x in states[:-1]));self.assertTrue(states[-1][0])
        self.assertIn('连接失败',states[0][1]);self.assertIn('超时',states[1][1]);self.assertIn('鉴权',states[2][1]);self.assertIn('接口不匹配',states[3][1])

    def test_model_config_denial_is_exact_and_does_not_open_a_task(self):
        before=len(r24_dsh.TASKS)
        with patch.object(r24_dsh,'configured',lambda:False):
            with self.assertRaisesRegex(r24_dsh.BrokerDenied,'dsh_official_model_not_configured'):r24_dsh.begin({})
        self.assertEqual(len(r24_dsh.TASKS),before)

    def test_directory_list_has_no_model_path_or_command_arguments(self):
        turn=protocol.Turn('desktop','local-user','p_12345678','synthetic-r46','列出文件夹内容',10**12)
        payload={'version':1,'reply':'等待本机选择与批准','proposal':{'tool':'dsh.inspect','args':{'kind':'directory_list'},'source_quote':turn.source}}
        self.assertEqual(protocol.parse(json.dumps(payload,ensure_ascii=False),turn)['proposal']['args'],{'kind':'directory_list'})
        for extra in ({'path':'E:\\作业'},{'command':'dir'}):
            payload['proposal']['args']={'kind':'directory_list',**extra}
            with self.assertRaises(ValueError):protocol.parse(json.dumps(payload,ensure_ascii=False),turn)
