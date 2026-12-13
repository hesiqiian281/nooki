"""Actual R38 QQ handlers and storage; synthetic media, actors and fake HTTP only."""
import asyncio
import copy
import json
import os
import sys
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch
from nonebot.adapters.onebot.v11 import MessageSegment
from core import batch,chatlog,personas
from test_desktop_relation import A,B
import test_r37_incoming_media as media

name='candidate-ph1-r37-natural-background' if any(a in sys.argv for a in ('--baseline','--rollback-compat')) else 'candidate-ph1-r38-qq-message-boundaries'
media.CANDIDATE=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1'/name/'bundle/win-unpacked/resources/engine'
DesktopMediaChecks=media.DesktopMediaChecks


class QQMediaChecks(media.QQMediaChecks):
    async def test_sticker_then_independent_text_has_new_id_and_real_batch_reload(self):
        first=self.event([self.image(1)])
        with patch.object(self.sticker.stickers.random,'random',return_value=.5):await self.route(first)
        self.assertEqual(self.captured,[])
        self.settings['batch_wait']=.03
        text='补充一句，我刚才说的是右边那条曲线。';second=self.event([MessageSegment.text(text)])
        state=await self.route(second,batch_done=False);self.assertTrue(state.get('queued_for_batch'))
        self.assertEqual([i['message_id'] for i in batch._pend['private:12345']['items']],[str(second.message_id)])
        await asyncio.wait_for(batch._pend['private:12345']['task'],3)
        chatlog.flush();chatlog.reload();users=self.users()
        self.assertEqual(len(self.captured),1);self.assertEqual(len(users),1);self.assertEqual(users[0]['content'],text)
        self.assertEqual(users[0]['meta']['persona_id'],A)
        self.assertEqual(users[0]['meta']['qq_message_id'],str(second.message_id))
        self.assertNotEqual(first.message_id,second.message_id)

    def users(self,scope='private:12345'):
        return [r for r in chatlog.recent(scope,limit=100,for_model=False,include_meta=True) if r['role']=='user']


# Preserve the previous regression assertions, except its exact old metadata
# shape: R38 now explicitly requires the additional original source fields.
for _name,_method in media.QQMediaChecks.__dict__.items():
    if _name.startswith('test_') and _name not in QQMediaChecks.__dict__:
        setattr(QQMediaChecks,_name,_method)
if '--baseline' in sys.argv:
    QQMediaChecks=media.QQMediaChecks


class BoundaryChecks(QQMediaChecks):
    async def enqueue(self,event):
        self.settings['batch_wait']=.04
        return await self.route(event,batch_done=False)

    async def finish(self,scope='private:12345'):
        await asyncio.wait_for(batch._pend[scope]['task'],3)
        chatlog.flush();chatlog.reload()

    def save_rows(self,suffix='history',scope='private:12345'):
        rows=chatlog.recent(scope,limit=100,for_model=False,include_meta=True)
        (media.ARTIFACTS/(self._testMethodName+'-'+suffix+'.json')).write_text(json.dumps(rows,ensure_ascii=False),encoding='utf-8')
        return rows

    async def test_original_rows_keep_ids_times_media_and_multiline_body(self):
        one='图里是我画的曲线。\n    左边这一条。\n\n右边是第二版。';two='补充一句，我更喜欢右边那条。'
        first=self.event([self.image(0),MessageSegment.text(one)]);second=self.event([MessageSegment.text(two)])
        await self.enqueue(first);await self.enqueue(second);await self.finish()
        users=self.users();self.assertEqual(len(users),2);self.assertEqual(len(self.captured),1)
        for row,event,text in zip(users,(first,second),(one,two)):
            self.assertIn(text,row['content']);self.assertEqual(row['ts'],event.time)
            self.assertEqual({k:row['meta'][k] for k in ('qq_message_id','qq_self_id','qq_actor_id','qq_scope','persona_id')},
                dict(qq_message_id=str(event.message_id),qq_self_id='99999',qq_actor_id='12345',qq_scope='private:12345',persona_id=A))
        self.assertEqual(users[0]['kind'],'media');self.assertNotEqual(users[1]['kind'],'media')
        self.assertIn(one,media.text_of(self.captured[0]['messages'][-1]));self.assertIn(two,media.text_of(self.captured[0]['messages'][-1]))
        rows=self.save_rows()
        self.assertTrue(all('qq_message_id' not in (row.get('meta') or {}) for row in rows if row['role']=='assistant'))

    async def test_legacy_merged_rows_are_loaded_without_invented_ids_or_splits(self):
        old='旧版合并记录第一段。\n    保留缩进。\n第二段边界原本未知。'
        chatlog.append('private:12345','user',old);chatlog.append('private:12345','assistant','旧合成回复。')
        chatlog.flush();chatlog.reload();before=copy.deepcopy(chatlog.recent('private:12345',limit=100,for_model=False,include_meta=True))
        await self.enqueue(self.event([MessageSegment.text('新消息第一条。')]))
        await self.enqueue(self.event([MessageSegment.text('新消息第二条。')]))
        await self.finish();rows=self.save_rows();self.assertEqual(rows[:2],before)
        self.assertEqual(rows[0]['content'],old);self.assertNotIn('qq_message_id',rows[0].get('meta',{}))
        self.assertEqual(len(self.users()),3);self.assertEqual(len(self.captured),1)

    async def test_duplicate_delivery_and_reloaded_original_append_do_not_duplicate_rows(self):
        event=self.event([MessageSegment.text('同一条消息只登记一次。')])
        await self.enqueue(event);await self.enqueue(event)
        item=batch._pend['private:12345']['items'][0]
        self.assertEqual(len(batch._pend['private:12345']['items']),1)
        await self.finish();await self.enqueue(event)
        self.assertNotIn('private:12345',batch._pend);self.assertEqual(len(self.captured),1)
        self.qq._append_received_chat_input(item['ctx'],item['text'],original=item)
        chatlog.flush();chatlog.reload();self.assertEqual(len(self.users()),1)
        self.assertEqual(chatlog._load()['private:12345']['user_turns'],1);self.save_rows()

    async def test_role_switch_inside_batch_keeps_original_owners_and_one_current_generation(self):
        first=self.event([MessageSegment.text('角色甲专属的合成旧内容。')]);await self.enqueue(first)
        personas.bind('private:12345',B,drop_history=False)
        second=self.event([MessageSegment.text('角色乙当前的新内容。')]);await self.enqueue(second);await self.finish()
        users=self.users();self.assertEqual([r['meta']['persona_id'] for r in users],[A,B])
        self.assertEqual(len(self.captured),1);self.assertNotIn('角色甲专属',str(self.captured[0]['messages']))
        self.assertIn('角色乙当前',media.text_of(self.captured[0]['messages'][-1]))
        self.save_rows()
        personas.bind('private:12345',A,drop_history=False)
        await self.enqueue(self.event([MessageSegment.text('回到甲继续。')]))
        await self.finish();self.assertEqual(len(self.captured),2)
        self.assertIn('角色甲专属',str(self.captured[-1]['messages']));self.assertNotIn('角色乙当前',str(self.captured[-1]['messages']))

    async def test_role_changed_after_enqueue_does_not_replay_old_input_into_new_role(self):
        event=self.event([MessageSegment.text('甲角色排队时收到的原话。')]);await self.enqueue(event)
        personas.bind('private:12345',B,drop_history=False);await self.finish()
        self.assertEqual(self.captured,[]);self.assertEqual(self.users()[0]['meta']['persona_id'],A)
        await self.enqueue(self.event([MessageSegment.text('乙角色后续正常消息。')]))
        await self.finish();self.assertEqual(len(self.captured),1)
        self.assertNotIn('甲角色排队',str(self.captured[-1]['messages']));self.save_rows()

    async def test_equal_platform_ids_on_other_private_actors_stay_in_separate_histories(self):
        first=self.event([MessageSegment.text('合成甲对象原话。')]);await self.enqueue(first)
        second=self.event([MessageSegment.text('合成乙对象原话。')]);second.user_id=54321;second.message_id=first.message_id
        personas.bind('private:54321',A,drop_history=False);await self.enqueue(second)
        tasks=[batch._pend[scope]['task'] for scope in ('private:12345','private:54321')]
        await asyncio.wait_for(asyncio.gather(*tasks),3);chatlog.flush();chatlog.reload()
        self.assertEqual(len(self.captured),2);self.assertEqual(len(self.users()),1);self.assertEqual(len(self.users('private:54321')),1)
        self.assertEqual(self.users('private:54321')[0]['meta']['qq_actor_id'],'54321')
        self.assertNotIn('合成乙对象',self.users()[0]['content']);self.save_rows();self.save_rows('other','private:54321')

    async def test_recalled_pending_image_does_not_attach_to_remaining_text(self):
        first=self.event([self.image(0),MessageSegment.text('已撤回的图片原话。')]);second=self.event([MessageSegment.text('未撤回的独立文字。')])
        await self.enqueue(first);await self.enqueue(second)
        self.assertTrue(batch.cancel_recalled('private:12345',first.message_id));await self.finish()
        self.assertEqual(len(self.captured),1);current=self.captured[0]['messages'][-1]['content']
        self.assertIsInstance(current,str);self.assertEqual(current,'未撤回的独立文字。')
        self.assertEqual(len(self.users()),1);self.assertEqual(self.users()[0]['meta']['qq_message_id'],str(second.message_id));self.save_rows()

    async def test_cancelled_pending_batch_stays_cancelled_and_new_input_still_runs(self):
        event=self.event([MessageSegment.text('取消窗口内的合成原话。')]);await self.enqueue(event)
        task=batch._pend['private:12345']['task'];batch.clear('private:12345');await asyncio.gather(task,return_exceptions=True)
        self.assertEqual(self.captured,[]);self.assertEqual(self.users(),[])
        fresh=self.event([MessageSegment.text('取消之后的新消息。')]);await self.enqueue(fresh);await self.finish()
        self.assertEqual(len(self.captured),1);self.assertEqual(len(self.users()),1);self.assertEqual(self.users()[0]['meta']['qq_message_id'],str(fresh.message_id));self.save_rows()

    async def test_next_message_waits_for_inflight_generation_without_merging_or_losing_rows(self):
        started=asyncio.Event();release=asyncio.Event();count=0
        async def held(url,**kw):
            nonlocal count
            count+=1
            if count==1:
                started.set();await release.wait()
            return await self.fake_post(url,**kw)
        self.http.post.side_effect=held
        first=self.event([MessageSegment.text('第一轮正在等假运输。')]);await self.enqueue(first)
        first_task=batch._pend['private:12345']['task'];await asyncio.wait_for(started.wait(),3)
        second=self.event([MessageSegment.text('第二轮独立到达。')]);next_task=asyncio.create_task(self.enqueue(second))
        await asyncio.sleep(.01);self.assertFalse(next_task.done());release.set()
        await asyncio.wait_for(first_task,3);await asyncio.wait_for(next_task,3);await self.finish()
        self.assertEqual(len(self.captured),2);self.assertEqual([r['meta']['qq_message_id'] for r in self.users()],[str(first.message_id),str(second.message_id)])
        self.assertEqual(media.text_of(self.captured[-1]['messages'][-1]),'第二轮独立到达。');self.save_rows()

    async def test_cancelled_inflight_transport_keeps_both_received_inputs_without_assistant(self):
        started=asyncio.Event()
        async def blocked(url,**kw):
            self.captured.append(copy.deepcopy(kw['json']));started.set();await asyncio.Future()
        self.http.post.side_effect=blocked
        await self.enqueue(self.event([self.image(0),MessageSegment.text('图文第一条。')]))
        await self.enqueue(self.event([MessageSegment.text('文字第二条。')]))
        task=batch._pend['private:12345']['task'];await asyncio.wait_for(started.wait(),3)
        task.cancel();await asyncio.gather(task,return_exceptions=True);chatlog.flush();chatlog.reload()
        self.assertEqual(len(self.users()),2);self.assertFalse(any(r['role']=='assistant' for r in self.save_rows()))
        self.assertEqual(len(self.captured),1)

    async def test_model_batch_limit_does_not_erase_independent_original_history(self):
        one='原消息甲'+('a'*700)+'\n    缩进甲';two='原消息乙'+('b'*700)+'\n\n    缩进乙'
        await self.enqueue(self.event([MessageSegment.text(one)]));await self.enqueue(self.event([MessageSegment.text(two)]));await self.finish()
        self.assertEqual([r['content'] for r in self.users()],[one,two]);self.assertEqual(len(self.captured),1)
        self.assertIn('[连续消息过长，后面的内容已截断]',media.text_of(self.captured[0]['messages'][-1]));self.save_rows()

    async def test_source_dedup_needs_actor_bot_scope_role_and_platform_identity(self):
        source=dict(qq_message_id='8111',qq_self_id='99999',qq_actor_id='12345',qq_scope='private:12345',persona_id=A)
        chatlog.append('private:12345','user','正文一。',meta=source,source_ts=1800000000)
        chatlog.append('private:12345','user','同源不覆盖正文。',meta=source)
        for change in (dict(qq_message_id='8112'),dict(qq_self_id='88888'),dict(persona_id=B)):
            chatlog.append('private:12345','user','相同文字也可以是独立消息。',meta={**source,**change})
        chatlog.append('private:54321','user','另一个对象。',meta={**source,'qq_actor_id':'54321','qq_scope':'private:54321'})
        chatlog.append('private:12345','user','无ID的旧格式。');chatlog.append('private:12345','user','无ID的旧格式。')
        chatlog.flush();chatlog.reload();users=self.users();self.assertEqual(len(users),6)
        self.assertEqual(users[0]['content'],'正文一。');self.assertEqual(users[0]['ts'],1800000000)
        self.assertEqual(len(self.users('private:54321')),1);self.save_rows()

    async def test_memory_source_capture_never_uses_aggregate_as_one_original_message(self):
        from core import persona_memory_link
        with patch.object(persona_memory_link,'capture_source',wraps=persona_memory_link.capture_source) as capture:
            await self.enqueue(self.event([MessageSegment.text('合成偏好甲。')]))
            await self.enqueue(self.event([MessageSegment.text('合成偏好乙。')]))
            await self.finish()
        self.assertEqual([call.args[1] for call in capture.call_args_list],['合成偏好甲。','合成偏好乙。'])
        self.assertEqual(len(self.users()),2);self.assertEqual(len(self.captured),1);self.save_rows()


class RollbackChecks(TestCase):
    def test_sealed_r37_loads_legacy_and_new_source_rows_without_rewriting_history(self):
        self.assertIn('candidate-ph1-r37-natural-background',str(Path(chatlog.__file__).resolve()))
        owned=Path(os.environ['BOT_DATA_DIR']).parent
        expected=json.loads((owned/'rollback-seed.json').read_text(encoding='utf-8'))
        self.assertEqual(len(expected),5)
        chatlog.FILE.parent.mkdir(parents=True,exist_ok=True)
        before=json.dumps({'private:12345':{'messages':expected,'summary':'','updated':1800000000,'user_turns':3}},ensure_ascii=False).encode('utf-8')
        chatlog.FILE.write_bytes(before);chatlog.reload()
        rows=chatlog.recent('private:12345',limit=100,for_model=False,include_meta=True)
        project=lambda values:[{k:r.get(k) for k in ('role','content','ts','kind','meta')} for r in values]
        self.assertEqual(project(rows),project(expected));self.assertEqual(chatlog.FILE.read_bytes(),before)
        self.assertNotIn('qq_message_id',rows[0].get('meta',{}))
        self.assertEqual(len([r for r in rows if r['role']=='user' and (r.get('meta') or {}).get('qq_message_id')]),2)
        (owned/'rollback-loader.json').write_text(json.dumps({'ok':True,'actualR37Loader':True,'rows':5,'historyBytesUnchanged':True,'realApiCalls':0,'keyReads':0}),encoding='utf-8')
