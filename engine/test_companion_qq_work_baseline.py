"""Capture one WORK request from the pinned actual prefix; return no model response."""
import ast
import copy
from pathlib import Path
import sys
from unittest.mock import AsyncMock, patch

from core import chatlog, dialog, memory, relation
from test_companion_old_topic_audit import OldTopicRequestAuditTests
from test_companion_sync import ChannelWireTests
import companion_qq_work_baseline as baseline

ROOT=Path(__file__).resolve().parents[1]


class RequestCaptured(BaseException):
    """Abort below actual assembly, before any response, retry or send."""


class WorkBaselineTests(OldTopicRequestAuditTests):
    async def capture_work(self):
        binding=baseline.load(ROOT)
        self.start_case('fixed-A-work-after-addressed-cat')
        # Each independent fixture owns its activity cache; keep the real MIN_INTERVAL check enabled.
        self.stack.enter_context(patch.dict(dialog._ACTIVE,{},clear=True))
        rows=copy.deepcopy(binding['history'])
        chatlog._cache={baseline.QQ:dict(messages=[{k:v for k,v in r.items() if k!='position'} for r in rows],
            summary='',updated=rows[-1]['ts'],user_turns=2)}
        restored=self.histories()[baseline.QQ]
        chatlog.flush();chatlog._save_now();chatlog.reload()
        reloaded=self.histories()[baseline.QQ]
        self.assertEqual(restored,rows);self.assertEqual(reloaded,rows)
        self.text=baseline.WORK
        ctx=ChannelWireTests.context(self,False)
        ctx.event.message_id=79110801
        ctx.send=AsyncMock(side_effect=AssertionError('No work reply or QQ delivery is allowed'))
        self.active_operation=dict(projectionEvents=[])
        captures=[]
        relation_before=relation.get(baseline.QQ,self.state['persona']['name'],'12345')
        async def stop_at_http(url,**kwargs):
            self.assertEqual(url,'https://fixture.invalid/chat/completions')
            frames=[];frame=sys._getframe();options=None
            while frame:
                filename=Path(frame.f_code.co_filename).name
                if filename in {'deepseek_chat.py','chat_service.py','llm.py'}:
                    frames.append(dict(file=filename,function=frame.f_code.co_name))
                if filename=='llm.py' and frame.f_code.co_name=='_post':
                    kw=frame.f_locals['kw']
                    options=dict(retry_limit=kw.get('retry_limit'),naturalMemoryPolicyPresent=kw.get('natural_memory_policy') is not None)
                frame=frame.f_back
            captures.append(dict(request=copy.deepcopy(kwargs['json']),frames=frames,transport=options))
            raise RequestCaptured()
        self.http.post.side_effect=stop_at_http
        with self.assertRaises(RequestCaptured):await self.qq.handle_chat(ctx)
        self.assertEqual(len(captures),1)
        self.assertEqual(captures[0]['transport'],dict(retry_limit=None,naturalMemoryPolicyPresent=False))
        self.assertTrue({'handle_chat','_handle_chat_turn','generate','chat_with_history','_post'}<={f['function'] for f in captures[0]['frames']})
        ctx.send.assert_not_awaited();ctx.finish.assert_not_awaited();self.bot.call_api.assert_not_awaited();self.mutate.assert_not_called()
        self.assertEqual(memory.facts(baseline.QQ,self.state['persona']['id']),[])
        self.assertEqual(relation_before,relation.get(baseline.QQ,self.state['persona']['name'],'12345'))
        capture=dict(**captures[0],restoredHistory=restored,reloadedHistory=reloaded,
            historyAtCapture=self.histories()[baseline.QQ],projectionEvents=self.active_operation['projectionEvents'],
            relationBefore=relation_before,relationAtCapture=relation.get(baseline.QQ,self.state['persona']['name'],'12345'),
            actualHandler='QQ private handle_chat, batch_done synthetic envelope',
            modelResponsesReturned=0,assistantReply=None,realApiCalls=0,qqSends=0,
            stopReason='offline_capture_before_response_not_a_model_failure',
            configuredProductionRetryLimit=None,futureAuthorizedTransportRetriesNotYetBound=True)
        return binding,capture

    async def test_capture_full_request_and_exact_original_reload(self):
        binding,capture=await self.capture_work()
        self.binding,self.capture=binding,capture
        baseline.validate(binding,capture)

    async def test_nonhistory_rules_protocol_and_result_mutations_rejected(self):
        binding,capture=await self.capture_work()
        edits=[lambda c:c['request'].update(thinking={'type':'disabled'}),
            lambda c:c['request'].update(max_tokens=1536),lambda c:c['request'].update(response_format={'type':'json_object'}),
            lambda c:c['request']['messages'][0].update(content=c['request']['messages'][0]['content']+baseline.previous.STATUS),
            lambda c:c['request']['messages'][-1].update(content='altered work'),lambda c:c.update(assistantReply='ideal answer'),
            lambda c:c.update(modelResponsesReturned=1)]
        for edit in edits:
            c=copy.deepcopy(capture);edit(c)
            with self.assertRaises(ValueError):baseline.validate(binding,c)

    async def test_prefix_body_timestamp_source_order_and_paragraph_mutations_rejected(self):
        binding,capture=await self.capture_work()
        for edit in [lambda c:c['reloadedHistory'][2].update(content=c['reloadedHistory'][2]['content'].replace('\n',' ')),
            lambda c:c['reloadedHistory'][0].update(ts=0),lambda c:c['reloadedHistory'][0]['meta'].update(persona_id='other'),
            lambda c:c['request']['messages'].reverse(),lambda c:c['request']['messages'][3].update(content='OFFLINE_REPLACEMENT')]:
            c=copy.deepcopy(capture);edit(c)
            with self.assertRaises(ValueError):baseline.validate(binding,c)

    def test_old_authorizations_private_material_and_review_reads_denied(self):
        for path in [ROOT/baseline.PREFIX/'approval.json',ROOT/baseline.PREFIX/'cost-review.json',
            ROOT/baseline.PREFIX/'review/preliminary-review.json',ROOT/'engine/.env',
            ROOT/'.runtime-cache/companion-continuous-review/r18-new-topics-20261108/review-only/work-checks.json']:
            with self.assertRaises(RuntimeError):sys.audit('open',str(path),'r',0)
        with self.assertRaises(RuntimeError):sys.audit('open',str(ROOT/baseline.PREFIX/'prefix.messages.json'),'w',0)

    def test_material_module_has_no_sender_or_credential_entry(self):
        tree=ast.parse((ROOT/'scripts/lib/companion_qq_work_baseline.py').read_text(encoding='utf-8'))
        self.assertFalse({'run','live','post_once','read_approved_credential'}&{n.name for n in tree.body if isinstance(n,(ast.FunctionDef,ast.AsyncFunctionDef))})
        self.assertEqual(self.original_rules,self.state['productionExpressionRules'])
        self.assertEqual(self.original_examples,self.state['continuousExamples'])
        binding=baseline.load(ROOT)
        self.assertNotIn('thinking',binding['parameters']);self.assertNotIn('response_format',binding['parameters'])
