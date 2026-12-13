"""Actual desktop handler plus owned history, capability stores and fake model."""
import importlib
import base64
import io
import json
import os
from unittest.mock import AsyncMock, patch

from test_desktop_memory_natural import NaturalMemoryApiTests
from test_r28_runtime import RuntimeChecks
from test_desktop_relation import Request, A


class ActualDailyChecks(NaturalMemoryApiTests):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.app=importlib.import_module('plugins.desktop_app')

    def host(self):
        from core import r28_runtime, r26_capability_host
        host=r28_runtime.CapabilityHost(self.directory/'owned-capabilities')
        self.stack.enter_context(patch.object(r26_capability_host,'get_host',return_value=host))
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_R26_CAPABILITIES':'1'}))
        return host

    async def test_actual_handler_accepts_text_batch_with_owned_image_and_preserves_parts(self):
        from PIL import Image
        from core.chat_service import ChatResponse
        from core import chatlog
        out=io.BytesIO();Image.new('RGB',(2,2),(50,80,100)).save(out,'PNG')
        data='data:image/png;base64,'+base64.b64encode(out.getvalue()).decode()
        body={'persona_id':A,'request_id':'owned-mixed-batch','text':'第一段\n\n第三段',
              'user_parts':['第一段','第三段'],'attachments':[{'data_url':data}]}
        requests=[]
        async def fake(request):
            requests.append(request)
            return ChatResponse('合成运输回复','desktop',self.identity.scope)
        with patch.object(self.app._CHAT_SERVICE,'generate',AsyncMock(side_effect=fake)):
            result=await self.app._send_chat(Request(body))
        self.assertIs(type(result),dict,result)
        self.assertTrue(result['ok'],result)
        self.assertEqual(len(requests),1)
        self.assertEqual(len(requests[0].image_urls),1)
        shown=next(row for row in self.app._history_messages(self.identity.scope) if row['role']=='user')
        self.assertEqual(shown['user_parts'],['第一段','第三段'])
        user=next(row for row in chatlog.recent(self.identity.scope,for_model=False,include_meta=True) if row['role']=='user')
        self.assertEqual(user['content'],'第一段\n\n第三段')
        self.assertEqual(user['meta']['desktop_user_parts'],'3,3')

    @staticmethod
    def reply(text):
        return json.dumps({'version':1,'reply':text,'memory':{'intent':'none'}},ensure_ascii=False)

    async def test_actual_reminder_creates_only_after_approval_with_durable_receipt(self):
        from core import r26_capability_host
        host=self.host()
        raw=self.reply('确认一下。<whale_action>{"tool":"reminder.create","args":{"when":"五分钟后","text":"合成休息"}}</whale_action>')
        result=await self.send('五分钟后提醒我合成休息',raw=raw)
        self.assertEqual(result['capability']['status'],'pending',result)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        ticket=result['capability']['proposalId']
        receipt=await host.decision(self.identity,ticket,'approve')
        self.assertEqual(receipt['capability']['status'],'completed',receipt)
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))),1)
        self.assertFalse((self.directory/'reminders.json').exists())
        duplicate=await host.decision(self.identity,ticket,'approve')
        self.assertFalse(duplicate['ok'])
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))),1)
        self.generated.assert_awaited_once()

    async def test_unreceipted_reminder_promise_is_not_a_success_reply(self):
        from core import r26_capability_host
        host=self.host()
        result=await self.send('五分钟后提醒我合成休息',raw=self.reply('好，五分钟后我会提醒你。'))
        self.assertIn('capability',result,result)
        self.assertNotIn('我会提醒你',result['text'])
        self.assertEqual(result['capability']['status'],'failed',result)
        self.assertIn('未登记',result['capability']['detail'])
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        self.generated.assert_awaited_once()

    async def test_unsupported_reminder_time_is_clear_failure_not_exception(self):
        from core import r26_capability_host
        host=self.host()
        raw=self.reply('好。<whale_action>{"tool":"reminder.create","args":{"when":"每天五点","text":"合成休息"}}</whale_action>')
        result=await self.send('每天五点提醒我合成休息',raw=raw)
        self.assertEqual(result['capability']['status'],'failed',result)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        self.generated.assert_awaited_once()

    async def test_ordinary_reminder_discussion_is_not_an_action(self):
        host=self.host()
        for text in ('我不会替你设置提醒。','这句台词是“我会提醒你”。','你提醒我一下这个词是什么意思？'):
            result=await self.send('这是合成语言讨论',raw=self.reply(text))
            self.assertEqual(result['text'],text)
            self.assertNotIn('capability',result)
        self.assertEqual(host.pending,{})

    async def test_presented_history_is_durable_idempotent_and_not_memory_authority(self):
        from core import chatlog, r28_runtime
        item={'event_id':'a'*32,'text':'合成主动消息。\n保留完整换行。'}
        result=r28_runtime.record_presented_history(self.identity,item)
        self.assertEqual(result,'recorded')
        self.assertEqual(r28_runtime.record_presented_history(self.identity,item),'recorded')
        chatlog.reload()
        rows=chatlog.recent(self.identity.scope,limit=20,for_model=False,include_meta=True)
        self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['role'],'assistant')
        self.assertEqual(rows[0]['content'],item['text'])
        self.assertEqual(rows[0]['meta']['desktop_memory_source'],'ineligible')
        await self.send('继续合成日常',raw=self.reply('接续合成正文'))
        carried=[json.loads(row['content']) for row in self.last_request.history if row.get('role')=='assistant']
        self.assertEqual(carried[0]['reply'],item['text'])
        self.assertEqual(carried[0]['memory']['intent'],'none')
        with self.assertRaises(ValueError):r28_runtime.record_presented_history(self.identity,{**item,'text':'同ID不同正文'})

    async def test_history_storage_failure_is_not_a_receipt_or_cache_only_success(self):
        from core import chatlog, jsonstore, r28_runtime
        item={'event_id':'b'*32,'text':'合成未确认正文'}
        with patch.object(jsonstore,'dump',side_effect=OSError('owned-storage-failure')):
            with self.assertRaises(OSError):r28_runtime.record_presented_history(self.identity,item)
        self.assertEqual(chatlog.recent(self.identity.scope,for_model=False),[])


class PresentedRuntimeChecks(RuntimeChecks):
    async def test_only_presented_event_enters_history_once(self):
        records=[]
        self.host.history_recorder=lambda identity,item:records.append((identity.persona_id,dict(item))) or 'recorded'
        self.enable();self.assertEqual((await self.host.tick(self.a))['status'],'queued')
        self.assertEqual(records,[])
        item=self.host.pending(self.a)['items'][0]
        receipt=self.host.acknowledge(self.a,item['event_id'])
        self.assertEqual(receipt['status'],'presented')
        self.assertEqual(len(records),1)
        self.assertEqual(records[0][1]['text'],'一条合成候选。')
        self.host.acknowledge(self.a,item['event_id']);self.assertEqual(len(records),1)

    async def test_history_unknown_revokes_execution_without_replay(self):
        def fail(*_args):raise OSError('owned-disk-failure')
        self.host.history_recorder=fail
        self.enable();await self.host.tick(self.a)
        item=self.host.pending(self.a)['items'][0]
        self.assertEqual(self.host.acknowledge(self.a,item['event_id'])['status'],'unknown')
        self.assertFalse(self.host.status(self.a)['generation']['runtime_permit'])
        self.assertEqual((await self.host.tick(self.a))['status'],'suppressed')
        self.assertEqual(self.posts,1)

    async def test_saved_preference_does_not_restore_paid_execution_after_restart(self):
        self.enable()
        cold=self.make_host(resting=lambda _identity:False,provider=self.provider)
        cold.update_view(self.a,1,True,False)
        status=cold.status(self.a)
        self.assertTrue(status['policy']['enabled'])
        self.assertFalse(status['generation']['runtime_permit'])
        self.assertEqual((await cold.tick(self.a))['status'],'suppressed')
        self.assertEqual(self.posts,0)
