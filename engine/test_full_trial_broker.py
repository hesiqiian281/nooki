import asyncio
import json
import tempfile
import unittest
from pathlib import Path
from core.full_trial_broker import BrokerDenied, SharedBroker


class BrokerTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.file = Path(self.tmp.name) / 'ledger.json'
        self.b = SharedBroker(self.file, clock=lambda: 100)
        self.b.authorize(approval_id='synthetic-only', calls=2, ceiling_cny='2', expires_at=200,
                         provider='https://api.deepseek.com', model='deepseek-flash')
        self.b.set_key('synthetic-not-a-real-key')
        self.payload = {'model': 'deepseek-flash', 'thinking': {'type': 'disabled'}}
        self.calls = 0

    async def fake(self, payload, key):
        self.calls += 1
        return {'cost_cny': '.2', 'response': 'synthetic response'}

    async def test_shared_chat_work_limit(self):
        for kind in ('chat', 'work'):
            await self.b.send(kind, self.payload, reserve_cny='1', transport=self.fake)
        with self.assertRaises(BrokerDenied):
            await self.b.send('chat', self.payload, reserve_cny='1', transport=self.fake)
        self.assertEqual(self.calls, 2)
        self.assertNotIn('synthetic-not-a-real-key', self.file.read_text())

    async def test_failure_stops_and_retains_risk(self):
        async def fail(*args):
            raise RuntimeError('synthetic transport failure')
        with self.assertRaises(RuntimeError):
            await self.b.send('work', self.payload, reserve_cny='1', transport=fail)
        with self.assertRaises(BrokerDenied):
            await self.b.send('chat', self.payload, reserve_cny='1', transport=self.fake)
        self.assertEqual(self.b.rows[0]['risk'], '1')
        self.assertEqual(self.b.rows[0]['status'], 'unknown')
        self.assertEqual(self.calls, 0)

    async def test_no_network_default_reasoning_expiry(self):
        with self.assertRaises(BrokerDenied):
            await self.b.send('chat', self.payload, reserve_cny='1')
        with self.assertRaises(BrokerDenied):
            await self.b.send('chat', {**self.payload, 'thinking': {'type':'enabled'}}, reserve_cny='1', transport=self.fake)
        self.b.clock=lambda:201
        with self.assertRaises(BrokerDenied):
            await self.b.send('chat', self.payload, reserve_cny='1', transport=self.fake)
        self.assertEqual(self.calls,0)

    async def test_cancel_keeps_actual_task_until_settlement(self):
        entered=asyncio.Event()
        release=asyncio.Event()
        async def delayed(payload,key):
            entered.set()
            await release.wait()
            return {'cost_cny':'.2','response':'late'}
        task=asyncio.create_task(self.b.send('chat',self.payload,reserve_cny='1',transport=delayed))
        await entered.wait()
        task.cancel()
        with self.assertRaises(asyncio.CancelledError):
            await task
        self.assertEqual(self.b.rows[0]['status'],'unknown')
        self.assertEqual(self.b.rows[0]['risk'],'1')
        closing=asyncio.create_task(self.b.settle_close())
        await asyncio.sleep(0)
        self.assertFalse(closing.done())
        release.set()
        result=await closing
        self.assertEqual(result['inflight'],0)
        self.assertTrue(result['unknown_preserved'])
        self.assertEqual(self.b.key,'')
    async def test_existing_ledger_no_restart(self):
        with self.assertRaises(BrokerDenied):
            SharedBroker(self.file)
        self.b.close()
        self.assertEqual(self.b.key,'')
        self.assertTrue(json.loads(self.file.read_text())['stopped'])

if __name__ == '__main__':
    unittest.main()