"""Actual two-channel assembly audit, then pure single-example material checks."""
import copy
import json
from pathlib import Path
import sys
import unittest
import uuid
from unittest.mock import AsyncMock, patch

from core import behavior, chatlog, dialog, memory, prompt, relation
from test_companion_old_topic_audit import OldTopicRequestAuditTests
from test_companion_sync import ChannelWireTests
from test_desktop_relation import A, SCOPE, Request
import companion_small_trouble as material

ROOT=Path(__file__).resolve().parents[1]
QQ='private:12345'


class Captured(BaseException):pass


def string_values(value):
    if isinstance(value,str):
        try:value=json.loads(value)
        except (ValueError,TypeError):return [value]
    if isinstance(value,dict):return [leaf for child in value.values() for leaf in string_values(child)]
    if isinstance(value,list):return [leaf for child in value for leaf in string_values(child)]
    return [value] if isinstance(value,str) else []


class SmallTroubleAuditTests(OldTopicRequestAuditTests):
    async def capture(self,channel,scene):
        self.start_case('small-trouble/'+channel+'/'+scene['id'])
        scope=SCOPE if channel=='desktop' else QQ
        history=copy.deepcopy(scene['history'])
        chatlog._cache={scope:dict(messages=history,summary='',updated=1794126000.0,user_turns=len(history))}
        chatlog.flush();chatlog._save_now();chatlog.reload()
        before=self.histories()[scope]
        self.active_operation=dict(projectionEvents=[])
        states=[];build_calls=[];captures=[]
        actual_build=behavior.build;actual_block=behavior.prompt_block
        def observe_build(*args,**kwargs):
            value=actual_build(*args,**kwargs);build_calls.append(copy.deepcopy(value));return value
        def observe_block(value):
            states.append(copy.deepcopy(value));return actual_block(value)
        async def stop(url,**kwargs):
            self.assertEqual(url,'https://fixture.invalid/chat/completions')
            frames=[];frame=sys._getframe();transport=None
            while frame:
                name=Path(frame.f_code.co_filename).name
                if name in {'desktop_app.py','deepseek_chat.py','chat_service.py','llm.py'} or name.startswith('desktop_chat'):
                    frames.append(dict(file=name,function=frame.f_code.co_name))
                if name=='llm.py' and frame.f_code.co_name=='_post':
                    opts=frame.f_locals['kw'];transport=dict(retry_limit=opts.get('retry_limit'),naturalMemoryPolicyPresent=opts.get('natural_memory_policy') is not None)
                frame=frame.f_back
            captures.append(dict(request=copy.deepcopy(kwargs['json']),frames=frames,transport=transport,
                taskBoundaryEntry=copy.deepcopy(self.entry.get())))
            raise Captured()
        self.http.post.side_effect=stop
        relation_before=relation.get(scope,self.state['persona']['name'],'local-user' if channel=='desktop' else '12345')
        with patch.dict(dialog._ACTIVE,{},clear=True),patch.object(behavior,'build',side_effect=observe_build),patch.object(behavior,'prompt_block',side_effect=observe_block):
            if channel=='desktop':
                body=dict(persona_id=A,mode='hybrid',text=scene['text'],request_id='small-'+uuid.uuid4().hex)
                with self.assertRaises(Captured):await self.app._send_chat(Request(body))
                channel_meta=dict(requestBody=body)
            else:
                self.text=scene['text'];ctx=ChannelWireTests.context(self,False)
                ctx.event.message_id=int(uuid.uuid4().hex[:10],16)
                ctx.send=AsyncMock(side_effect=AssertionError('No QQ send in request capture'))
                with self.assertRaises(Captured):await self.qq.handle_chat(ctx)
                ctx.send.assert_not_awaited();ctx.finish.assert_not_awaited()
                channel_meta=dict(batchDone=True,syntheticEventId=ctx.event.message_id)
        self.assertEqual(len(captures),1)
        self.bot.call_api.assert_not_awaited();self.mutate.assert_not_called()
        self.assertEqual(memory.facts(scope,A),[])
        request=captures[0]['request']
        self.assertEqual(len(request['messages']),len(history)+2)
        self.assertEqual(request['messages'][0]['role'],'system')
        self.assertEqual(request['messages'][-1]['role'],'user')
        if history:self.assertIn(history[0]['content'],string_values(request['messages'][1]['content']))
        self.assertEqual(relation_before,relation.get(scope,self.state['persona']['name'],'local-user' if channel=='desktop' else '12345'))
        return dict(channel=channel,sceneId=scene['id'],userText=scene['text'],mode='hybrid',
            historyBefore=before,historyAfterCapture=self.histories()[scope],
            historyKind='self-authored user-only context, no known failure and no generated prior assistant' if history else 'empty',
            behaviorStates=states,behaviorBuildCalls=build_calls,relation=relation_before,
            projectionEvents=self.active_operation['projectionEvents'],channelMeta=channel_meta,
            modelResponsesReturned=0,assistantReply=None,realApiCalls=0,**captures[0])

    async def test_capture_and_audit_six_actual_requests(self):
        self.captures=[];self.examples=prompt._SOCIAL_EXAMPLES
        names=('_SOCIAL_CONTRACT','_RESPONSE_PURPOSE','_PRIVATE_CHAT_GATE','_TASK_CONTENT_GUIDE','_PRACTICAL_SAFETY','_KNOWLEDGE_BOUNDARY')
        self.rules={name:getattr(prompt,name) for name in names}
        for channel in ('desktop','qq_private'):
            for scene in material.SCENES:
                self.captures.append(await self.capture(channel,scene))
        self.audits=[material.audit(record,self.examples,self.rules) for record in self.captures]
        self.assertEqual([a['conflicts'] for a in self.audits],[[]]*6)
        self.assertTrue(all(material.current(r)==r['userText'] for r in self.captures))
        self.assertTrue(all(r['transport']==dict(retry_limit=0,naturalMemoryPolicyPresent=True) for r in self.captures if r['channel']=='desktop'))
        self.assertTrue(all(r['transport']==dict(retry_limit=None,naturalMemoryPolicyPresent=False) for r in self.captures if r['channel']=='qq_private'))


class SmallTroubleMaterialTests(unittest.TestCase):
    records=[]
    examples=''

    def test_only_selected_assistant_example_changes_for_all_six_conditions(self):
        self.assertEqual(len(self.records),6)
        for record in self.records:
            base,changed=material.pair(record,self.examples)
            difference=material.validate_pair(record,self.examples,base,changed)
            self.assertTrue(difference['restOfRequestIdentical']);self.assertTrue(difference['userExampleUnchanged'])
            self.assertEqual(base['messages'][1:],changed['messages'][1:])
            self.assertEqual(changed['messages'][0]['content'].count(material.NEW),1)
            self.assertNotIn('饼干',material.NEW);self.assertNotIn('充电线',material.NEW)

    def test_nonfactor_mutations_are_rejected_without_weakening_original_boundaries(self):
        for record in self.records:
            base,changed=material.pair(record,self.examples)
            for edit in (lambda p:p.update(temperature=.1),lambda p:p.update(max_tokens=1536),
                lambda p:p.update(thinking={'type':'disabled'}),lambda p:p['messages'][-1].update(content='altered user'),
                lambda p:p['messages'][0].update(content=p['messages'][0]['content']+'extra advice rule')):
                value=copy.deepcopy(changed);edit(value)
                # QQ omits thinking; desktop already has disabled, so use enabled for that mutation.
                if value==changed:value['thinking']={'type':'enabled'}
                with self.assertRaises(ValueError):material.validate_pair(record,self.examples,base,value)

    def test_no_suitable_single_reply_stops_instead_of_expanding_examples(self):
        with self.assertRaisesRegex(ValueError,'suitable_single_example_not_found'):
            material.variant(self.examples.replace(material.OLD,'different example'))
        self.assertEqual(material.variant(self.examples).replace(material.NEW,material.OLD,1),self.examples)

    def test_review_old_authorization_private_and_network_guards(self):
        for path in (ROOT/'engine/.env',ROOT/'.runtime-cache/companion-ab-experiment/qq-work-cdb7bd328eaf46acaf71f09d2cc9d337/approval.json',
            ROOT/'.runtime-cache/companion-controlled-review/qq-work-baseline-28lurarg/materials/review-only/RUBRIC.md'):
            with self.assertRaises(RuntimeError):sys.audit('open',str(path),'r',0)
        with self.assertRaises(RuntimeError):sys.audit('socket.getaddrinfo','example.invalid',443)
        with self.assertRaises(RuntimeError):sys.audit('socket.connect',None,('127.0.0.1',18281))
        self.assertFalse(any(r['assistantReply'] is not None or r['modelResponsesReturned'] for r in self.records))
