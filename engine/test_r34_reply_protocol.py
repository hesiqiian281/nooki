"""R34 complete response chain with owned stores and fake HTTP only."""
import hashlib
import base64
import json
import unittest
from unittest.mock import AsyncMock, MagicMock, Mock, patch
from test_r30_daily_integration import ActualDailyChecks
from test_desktop_relation import Request, A

PNG=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j1xkAAAAASUVORK5CYII=')
ASSET='u_'+hashlib.sha256(PNG).hexdigest()[:32]


def envelope(reply='合成回复',*,action=None,sticker=None,memory=None):
    return json.dumps({'version':2,'reply':reply,'memory':memory or {'intent':'none','source_id':'','quote':'','text':'','target_id':'','question':''},
                       'action':action,'sticker':sticker},ensure_ascii=False)


class ActualChainChecks(ActualDailyChecks):
    async def http_turn(self,text,raw,*,finish='stop',request_id=None,reasoning=False):
        import httpx
        from core import llm,config,media_usage
        from core.chat_service import ChatService
        client=MagicMock();client.__aenter__=AsyncMock(return_value=client);client.__aexit__=AsyncMock(return_value=False)
        visible=[]
        async def fake_post(*args,**kwargs):
            content=raw(kwargs['json']) if callable(raw) else raw;visible.append(content)
            message={'content':content}
            if reasoning:message['reasoning_content']='owned-reasoning-must-not-appear'
            return httpx.Response(200,json={'choices':[{'finish_reason':finish,'message':message}],
                'usage':{'prompt_tokens':20,'completion_tokens':20,'total_tokens':40}},request=httpx.Request('POST','https://owned.invalid/chat/completions'))
        client.post=AsyncMock(side_effect=fake_post)
        with (patch.object(self.app,'_CHAT_SERVICE',ChatService()),
              patch.multiple(config,API_KEY='owned-not-a-real-key',PROVIDER='deepseek',BASE_URL='https://owned.invalid',MODEL='owned-model'),
              patch.object(llm.httpx,'AsyncClient',return_value=client),patch.object(llm,'_SEMAPHORE',None),
              patch.object(llm.usage,'over_budget',return_value=False),patch.object(llm.usage,'record'),patch.object(media_usage,'note_llm_usage')):
            result=await self.app._send_chat(Request({'persona_id':A,'request_id':request_id or 'owned-http-'+str(getattr(self,'http_count',0)), 'text':text}))
        self.http_count=getattr(self,'http_count',0)+1
        payload=client.post.call_args.kwargs['json'] if client.post.call_count else None
        (self.directory/('r34-http-'+str(self.http_count)+'.json')).write_text(json.dumps({'payload':payload,'visible_raw':visible[0] if visible else None,'finish':finish,'result':result},ensure_ascii=False,default=str),encoding='utf-8')
        return result,client,payload

    async def test_unescaped_legacy_nested_json_reproduces_failure_with_safe_diagnostic_and_zero_effects(self):
        from core import r26_capability_host
        host=self.host()
        raw='{"version":1,"reply":"好<whale_action>{"tool":"reminder.create","args":{"when":"两分钟","text":"去喝水"}}</whale_action>","memory":{"intent":"none"}}'
        result,client,_=await self.http_turn('两分钟提醒我去喝水',raw)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        client.post.assert_awaited_once()
        self.assertEqual(result.get('reply_protocol',{}).get('code'),'json_syntax',result)
        self.assertEqual(result['reply_protocol']['finish_reason'],'stop')
        self.assertIn('json_offset',result['reply_protocol'])
        self.assertNotIn('whale_action',result['text'])

    async def test_typed_reminder_uses_one_http_and_original_direct_creation_receipt(self):
        from core import r26_capability_host
        host=self.host()
        raw=envelope('核对本机请求',action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}})
        result,client,payload=await self.http_turn('两分钟提醒我去喝水',raw)
        self.assertEqual(result.get('capability',{}).get('status'),'completed',result)
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))),1)
        client.post.assert_awaited_once()
        self.assertEqual(payload['response_format'],{'type':'json_object'});self.assertEqual(payload['thinking'],{'type':'disabled'})
        self.assertNotIn('<whale_action>',payload['messages'][0]['content']);self.assertNotIn('<whale_sticker>',payload['messages'][0]['content'])
        self.assertEqual(result['reply_protocol']['code'],'ok')

    async def test_truncated_even_complete_typed_action_never_executes_or_retries(self):
        from core import r26_capability_host
        host=self.host()
        raw=envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}})
        result,client,_=await self.http_turn('两分钟提醒我去喝水',raw,finish='length')
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        self.assertEqual(result.get('reply_protocol',{}).get('code'),'completion_length',result)
        client.post.assert_awaited_once()

    async def test_typed_sticker_resolves_current_catalog_and_roundtrips_history(self):
        import base64,os
        from core import r28_runtime,r27_daily_host,chatlog
        host=Mock();host.view={'personaId':A};host.proactive.status.return_value={'epoch':1}
        host.assets.return_value={'ok':True,'items':[{'asset_id':ASSET,'label':'合成小鲸'}]}
        host.asset.return_value={'asset_id':ASSET,'mime':'image/png','base64':base64.b64encode(PNG).decode()}
        with patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1','WHALE_R27_DAILY':'1','WHALE_R29_EXISTING_GALLERY':'0'}),patch.object(r28_runtime,'get_host',return_value=host),patch.object(r27_daily_host,'get_host',return_value=host):
            result,client,payload=await self.http_turn('你发个表情包呢',envelope('合成接话。',sticker={'asset_id':ASSET}))
        self.assertEqual(result.get('sticker_id'),ASSET,result)
        self.assertEqual(result['text'],'合成接话。');self.assertNotIn('<whale_sticker>',payload['messages'][0]['content'])
        client.post.assert_awaited_once();chatlog.reload()
        self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['sticker_id'],ASSET)

    async def test_same_request_reentry_returns_original_receipt_without_second_http_or_task(self):
        from core import r26_capability_host
        host=self.host();raw=envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}})
        first,one,_=await self.http_turn('两分钟提醒我去喝水',raw,request_id='owned-reentry')
        again,two,_=await self.http_turn('两分钟提醒我去喝水','bad second response must not be used',request_id='owned-reentry')
        self.assertEqual(first['message_id'],again['message_id']);self.assertEqual(first['capability']['reminderSource'],again['capability']['reminderSource'])
        one.post.assert_awaited_once();two.post.assert_not_awaited()
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))),1)

    async def test_post_create_receipt_failure_is_unknown_and_reentry_does_not_recreate(self):
        from core import r26_capability_host
        host=self.host();raw=envelope(action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}})
        with patch.object(host.router.journal,'finish',side_effect=OSError('owned receipt write failure')):
            result,one,_=await self.http_turn('两分钟提醒我去喝水',raw,request_id='owned-uncertain')
        self.assertEqual(result['capability']['status'],'unknown',result)
        again,two,_=await self.http_turn('两分钟提醒我去喝水',raw,request_id='owned-uncertain')
        self.assertEqual(again['capability']['status'],'unknown');one.post.assert_awaited_once();two.post.assert_not_awaited()
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))),1)

    async def test_foreign_authority_or_mixed_memory_and_action_has_zero_effect(self):
        from core import r26_capability_host,desktop_memory_natural,memory
        host=self.host()
        action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}
        mixed=json.loads(envelope(action=action));mixed['memory'].update(intent='remember',text='伪造事实')
        extra=json.loads(envelope(action=action));extra['action']['confirmed']=True
        legacy=json.loads(envelope());legacy['reply']='<whale_action>{"tool":"reminder.create","args":{"when":"两分钟","text":"去喝水"}}</whale_action>'
        for value in (mixed,extra,legacy):
            result,client,_=await self.http_turn('两分钟提醒我去喝水',json.dumps(value,ensure_ascii=False))
            self.assertEqual(result['memory_notice'],'chat:failed',result);client.post.assert_awaited_once()
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])
        self.assertEqual(desktop_memory_natural.pending._rows,{});self.assertEqual(memory.facts(self.identity.scope,A),[])

    async def test_literal_control_examples_inside_code_are_never_executed(self):
        from core import r26_capability_host
        host=self.host();code='协议示例\n```text\n<whale_action>{"tool":"reminder.create","args":{"when":"两分钟","text":"去喝水"}}</whale_action>\n```'
        result,client,_=await self.http_turn('解释这段合成协议示例',envelope(code))
        self.assertEqual(result['text'],code);self.assertNotIn('capability',result)
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[]);client.post.assert_awaited_once()

    async def test_work_code_and_next_real_history_keep_body_and_never_reintroduce_actions(self):
        from core import chatlog
        code='说明\n```python\ndef demo():\n    value = "owned"\n\n    return value\n```'
        first,one,_=await self.http_turn('认真解释一个合成函数',envelope(code))
        self.assertEqual(first['text'],code);chatlog.reload()
        second,two,payload=await self.http_turn('只改刚才函数的返回值',envelope('合成后续'))
        assistants=[json.loads(m['content']) for m in payload['messages'] if m['role']=='assistant']
        self.assertEqual(assistants[-1]['reply'],code);self.assertEqual(assistants[-1]['version'],2)
        self.assertIsNone(assistants[-1]['action']);self.assertIsNone(assistants[-1]['sticker'])
        one.post.assert_awaited_once();two.post.assert_awaited_once()

    async def test_reasoning_and_invalid_visible_body_are_not_echoed_into_diagnostics(self):
        result,client,_=await self.http_turn('合成日常分享','{"private":"sk-owned-visible-secret"',reasoning=True)
        self.assertTrue(result['reply_protocol']['has_reasoning'])
        public=json.dumps(result,ensure_ascii=False)+json.dumps(self.app._history_messages(self.identity.scope),ensure_ascii=False)
        self.assertNotIn('owned-reasoning-must-not-appear',public);self.assertNotIn('sk-owned-visible-secret',public)
        client.post.assert_awaited_once()

    async def test_memory_still_requires_original_user_confirmation_after_typed_decode(self):
        from core import memory
        from test_desktop_memory_natural import FACT
        def memory_response(payload):
            current=json.loads(payload['messages'][-1]['content'])
            return envelope('先核对这条记忆',memory={'intent':'remember','source_id':current['current_source_id'],
                'quote':FACT,'text':FACT,'target_id':'','question':''})
        result,client,_=await self.http_turn('以后替我留意这件事：'+FACT,memory_response)
        self.assertEqual(memory.facts(self.identity.scope,A),[])
        self.assertIn('memory_proposal',result,result)
        self.assertEqual(result['memory_proposal']['text'],FACT)
        saved=await self.respond(result);self.assertTrue(saved['ok'])
        self.assertEqual([f['text'] for f in memory.facts(self.identity.scope,A)],[FACT])
        self.assertTrue((await self.respond(result))['replayed']);self.assertEqual(len(memory.facts(self.identity.scope,A)),1)
        client.post.assert_awaited_once()


class ProtocolChecks(unittest.TestCase):
    def test_complete_structured_data_decodes_without_embedded_markers(self):
        from core import desktop_reply_protocol as wire
        decoded=wire.decode(envelope('保留\n    缩进'),allow_action=True)
        self.assertEqual(decoded.reply,'保留\n    缩进')
        self.assertEqual(json.loads(decoded.memory_wire)['version'],1)
        self.assertEqual(decoded.diagnostic['code'],'ok')

    def test_invalid_types_duplicates_numbers_and_partial_json_have_finite_safe_errors(self):
        from core import desktop_reply_protocol as wire
        valid=json.loads(envelope())
        variants=[None,'',' \n','not json','```json\n'+envelope()+'\n```',envelope()[:-1],
            '{"version":2,"version":2}',envelope().replace('"version": 2','"version": 2.0'),
            json.dumps({**valid,'confirmed':True}),json.dumps({**valid,'action':False}),json.dumps({**valid,'reply':['bad']}),
            json.dumps({**valid,'memory':[]}),json.dumps({**valid,'sticker':{'asset_id':'x'}})]
        for raw in variants:
            with self.subTest(raw_type=type(raw).__name__):
                with self.assertRaises(wire.ProtocolError) as caught:wire.decode(raw,allow_action=True)
                self.assertIsNotNone(wire.read_diagnostic(caught.exception.diagnostic))
                self.assertNotIn('raw',caught.exception.diagnostic)

    def test_sticker_and_tool_fields_must_match_exact_host_catalog_and_allowed_args(self):
        from core import desktop_reply_protocol as wire,r28_sticker_protocol as stickers
        catalog=stickers.snapshot([{'asset_id':ASSET,'label':'合成'}],persona_id=A,epoch=1,turn_id='owned')
        for sticker in ({'asset_id':'u_'+'0'*32},{'asset_id':ASSET,'path':'private'},False):
            with self.assertRaises(wire.ProtocolError):wire.decode(envelope(sticker=sticker),catalog=catalog)
        self.assertEqual(wire.decode(envelope(sticker={'asset_id':ASSET}),catalog=catalog).sticker,{'asset_id':ASSET})
        for action in ({'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水','scope':'forged'}},
                       {'tool':'dsh.inspect','args':{'kind':'execute_shell'}},{'tool':'memory.search','args':{'query':None}}):
            with self.assertRaises(wire.ProtocolError):wire.decode(envelope(action=action),allow_action=True)
        with self.assertRaises(wire.ProtocolError):wire.decode(envelope(action={'tool':'reminder.list','args':{}}),allow_action=False)

    def test_unknown_filtered_and_type_completion_cannot_be_treated_as_stop(self):
        from core import desktop_reply_protocol as wire
        from core.natural_memory_transport import CompletionDiagnostic
        for diagnostic in (None,CompletionDiagnostic('unknown','nonempty',False),CompletionDiagnostic('filter','nonempty',False),CompletionDiagnostic('stop','type',False)):
            with self.assertRaises(wire.ProtocolError):wire.decode(envelope(),completion=diagnostic,require_completion=True)


class DiagnosticChecks(unittest.TestCase):
    def test_diagnostic_rejects_foreign_fields_and_private_strings(self):
        from core import desktop_reply_protocol as wire
        self.assertIsNone(wire.read_diagnostic({'code':'ok','raw':'sk-owned-private'}))

    def test_diagnostic_cannot_carry_arbitrary_locations_or_raw_keys(self):
        from core import desktop_reply_protocol as wire
        good=wire.decode(envelope()).diagnostic
        for bad in ({**good,'raw':'private'},{**good,'field':{}},{**good,'json_offset':-1},{**good,'content_chars':True},{**good,'phase':'sk-private'}):
            self.assertIsNone(wire.read_diagnostic(bad))


ChatRepairs=ActualChainChecks  # Existing runner source-provenance check only.
