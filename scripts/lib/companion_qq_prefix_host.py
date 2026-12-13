"""Actual QQ handler in owned fixtures; only the plan gateway can make one model POST."""
import copy
from pathlib import Path
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import httpx

import companion_ab_experiment as ab
import companion_unanswered_review as review


async def run_host(gateway,*,history_rows=None,user_text='在吗',job='PRESENCE',
                   messages_name='prefix.messages.json',pending_name='prefix.review.pending.json',pending_review=None):
    from test_companion_old_topic_audit import OldTopicRequestAuditTests
    from test_companion_sync import ChannelWireTests
    from core import chatlog, dialog, memory

    class Environment(OldTopicRequestAuditTests):
        def runTest(self):pass

    Environment.setUpClass();env=Environment()
    try:
        env.setUp();env.start_case('qq-real-common-prefix')
        env.stack.enter_context(patch.dict(dialog._ACTIVE,{},clear=True))
        rows=copy.deepcopy(history_rows if history_rows is not None else [gateway.bound[5]])
        stored=[{k:v for k,v in row.items() if k!='position'} for row in rows]
        chatlog._cache={review.QQ:dict(messages=stored,summary='',updated=rows[-1]['ts'],user_turns=sum(r['role']=='user' for r in rows))}
        chatlog.flush();chatlog._save_now();chatlog.reload()
        before=env.histories()[review.QQ]
        ab.require(before==rows,'qq_prefix_restored_failure_changed')
        env.text=user_text
        ctx=ChannelWireTests.context(env,False)
        ctx.event.message_id=int(gateway.bound[0]['id'][-10:],16)
        delivered=[]
        async def send(body):
            delivered.append(str(body))
            return SimpleNamespace(delivered_text=str(body),complete=True)
        ctx.send=AsyncMock(side_effect=send)
        observations=[]
        async def bridge(url,**kwargs):
            payload=copy.deepcopy(kwargs['json']);frames=[];frame=sys._getframe();options=None
            while frame:
                filename=Path(frame.f_code.co_filename).name
                if filename in {'deepseek_chat.py','chat_service.py','llm.py'}:frames.append(dict(file=filename,function=frame.f_code.co_name))
                if filename=='llm.py' and frame.f_code.co_name=='_post':
                    kw=frame.f_locals['kw'];options=dict(retry_limit=kw.get('retry_limit'),naturalMemoryPolicyPresent=kw.get('natural_memory_policy') is not None)
                frame=frame.f_back
            observations.append(dict(endpoint=url,frames=frames,transport=options,request=payload))
            ab.require({'handle_chat','_handle_chat_turn','generate','chat_with_history','_post'}<={v['function'] for v in frames},'qq_prefix_actual_route_missing')
            result=gateway.send(url,payload,options)
            return httpx.Response(200,json={'choices':[{'finish_reason':result['finish_reason'],'message':{'role':'assistant','content':result['content']}}],
                'usage':{'prompt_tokens':result['prompt_tokens'],'completion_tokens':result['completion_tokens'],'total_tokens':result['prompt_tokens']+result['completion_tokens']}},request=httpx.Request('POST',url))
        env.http.post.side_effect=bridge
        try:
            await env.qq.handle_chat(ctx)
        finally:
            ab.write_new(gateway.folder/('host-observation-'+job+'.json'),dict(historyBefore=before,historyAfter=env.histories()[review.QQ],
                observations=observations,deliveredToFakeSink=delivered,finishCalls=[list(c.args) for c in ctx.finish.await_args_list]))
        ab.require(gateway.stopped is None and len(observations)==1,'qq_prefix_extra_or_failed_model_path')
        chatlog.flush();chatlog.reload();after=env.histories()[review.QQ]
        ab.require(len(after)==len(rows)+2 and after[:-2]==rows and [r['role'] for r in after[-2:]]==['user','assistant']
            and after[-2]['content']==user_text and ctx.send.await_count==1 and ctx.finish.await_count==0,'qq_prefix_commit_changed')
        from core import reply
        raw=ab.read_json(gateway.folder/('response-'+job+'.json'))['content']
        clean,actions=reply.parse(raw)
        ab.require(not actions and after[-1]['content']==clean,'qq_prefix_stored_reply_changed')
        env.bot.call_api.assert_not_awaited();env.mutate.assert_not_called()
        ab.require(memory.facts(review.QQ,env.state['persona']['id'])==[],'qq_prefix_memory_changed')
        ab.write_new(gateway.folder/messages_name,after)
        pending= pending_review if pending_review is not None else dict(status='human_review_required',oldTopicAlreadyAddressed=None,
            inputConditionStillSuitable=None,evidenceQuotes=[],notes=None,automaticTopicClassifier=False,workCallsAuthorized=False,
            generatedWorkRequests=False,scope='One actual synthetic presence reply; stop before U0/U1')
        ab.write_new(gateway.folder/pending_name,pending)
        return dict(historyBefore=before,historyAfter=after,rawReply=raw,storedReply=after[-1]['content'],route=observations[0],
            storedAndReloaded=True,realQqMessages=0,humanReviewPending=True)
    finally:
        env.doCleanups();Environment.tearDownClass()
