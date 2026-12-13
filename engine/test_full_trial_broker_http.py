import tempfile
import unittest
from pathlib import Path
import httpx
from core.full_trial_broker import SharedBroker
from core.full_trial_transport import OfficialTransport
from full_trial_broker_server import create_app

class BrokerHttpTests(unittest.IsolatedAsyncioTestCase):
    async def test_both_paths_share_bound_and_auth(self):
        with tempfile.TemporaryDirectory() as directory:
            broker=SharedBroker(Path(directory)/'ledger.json',clock=lambda:100)
            broker.authorize(approval_id='fake-consent',calls=2,ceiling_cny='10',expires_at=200,provider='https://api.deepseek.com',model='deepseek-flash')
            seen=[]
            async def fake(request):
                seen.append(str(request.url))
                return httpx.Response(200,json={'model':'deepseek-flash','choices':[{'finish_reason':'stop','message':{'role':'assistant','content':'fake'}}],'usage':{'prompt_tokens':10,'completion_tokens':5,'total_tokens':15}})
            app=create_app(broker,'a'*64,transport=OfficialTransport(http_transport=httpx.MockTransport(fake)))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test') as client:
                self.assertEqual((await client.get('/state')).status_code,401)
                client.headers['x-trial-auth']='a'*64
                self.assertEqual((await client.post('/credential',json={'key':'synthetic-key'})).status_code,200)
                payload={'model':'deepseek-flash','thinking':{'type':'disabled'},'max_tokens':8192,'messages':[{'role':'user','content':'synthetic'}]}
                for route in ['/chat','/work/model']:
                    self.assertEqual((await client.post(route,json={'payload':payload})).status_code,200)
                self.assertEqual((await client.post('/chat',json={'payload':payload})).status_code,400)
                self.assertEqual(len(seen),2)
                self.assertTrue(all(url=='https://api.deepseek.com/chat/completions' for url in seen))
                self.assertNotIn('synthetic-key',broker.ledger.read_text())
                await client.post('/close')
                self.assertEqual(broker.key,'')

    async def test_max_reasoning_private_contract(self):
        async def fake(request):
            return httpx.Response(200,json={'model':'deepseek-flash','choices':[{'finish_reason':'stop','message':{'role':'assistant','content':'done','reasoning_content':'private fake reasoning'}}],'usage':{'prompt_tokens':10,'completion_tokens':8,'total_tokens':18,'completion_tokens_details':{'reasoning_tokens':3}}})
        with tempfile.TemporaryDirectory() as directory:
            broker=SharedBroker(Path(directory)/'ledger.json',clock=lambda:100)
            broker.authorize(approval_id='fake-max',calls=2,ceiling_cny=10,expires_at=200,provider='https://api.deepseek.com',model='deepseek-flash')
            broker.set_key('fake-key')
            app=create_app(broker,'a'*64,transport=OfficialTransport(http_transport=httpx.MockTransport(fake)))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test',headers={'x-trial-auth':'a'*64}) as client:
                p={'payload':{'model':'deepseek-flash','thinking':{'type':'enabled'},'reasoning_effort':'max','max_tokens':100000,'messages':[{'role':'user','content':'fake'}]}}
                work=await client.post('/work/model',json=p)
                self.assertEqual(work.status_code,200)
                self.assertEqual(work.json()['choices'][0]['message']['reasoning_content'],'private fake reasoning')
                chat=await client.post('/chat',json=p)
                self.assertEqual(chat.status_code,200)
                self.assertNotIn('private fake reasoning',chat.text)
                self.assertNotIn('private fake reasoning',broker.ledger.read_text())
    async def test_http_failure_stops_both_paths(self):
        with tempfile.TemporaryDirectory() as directory:
            broker=SharedBroker(Path(directory)/'ledger.json',clock=lambda:100)
            broker.authorize(approval_id='fake',calls=5,ceiling_cny=20,expires_at=200,provider='https://api.deepseek.com',model='deepseek-flash')
            broker.set_key('fake-key')
            calls=[]
            async def fail(request):
                calls.append(1)
                return httpx.Response(500)
            app=create_app(broker,'a'*64,transport=OfficialTransport(http_transport=httpx.MockTransport(fail)))
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://test',headers={'x-trial-auth':'a'*64}) as client:
                p={'payload':{'model':'deepseek-flash','thinking':{'type':'disabled'},'max_tokens':8192,'messages':[{'role':'user','content':'fake'}]}}
                self.assertEqual((await client.post('/chat',json=p)).status_code,400)
                self.assertEqual((await client.post('/work/model',json=p)).status_code,400)
                self.assertEqual(len(calls),1)
                self.assertEqual(broker.rows[0]['status'],'unknown')
if __name__=='__main__':
    unittest.main()