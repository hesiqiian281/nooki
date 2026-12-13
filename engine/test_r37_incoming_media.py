"""Sealed R37 incoming media boundary regressions; owned data/fake HTTP only."""
import base64
import copy
import io
import json
import asyncio
import hashlib
import os
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock,Mock,patch
from PIL import Image
import httpx
from nonebot.adapters.onebot.v11 import PrivateMessageEvent,Message,MessageSegment
from nonebot.exception import FinishedException
from core import chatlog,personas,feature,mode_policy,runtime
from test_r35_shared_settings import SettingsChecks
from test_r34_reply_protocol import envelope
import test_r34_reply_protocol as desktop_fixture
from test_companion_media_feedback import MediaWireTests,IMAGE
from test_desktop_relation import A,Request
ARTIFACTS=Path(os.environ['BOT_DATA_DIR']).parent/'media-results'
ARTIFACTS.mkdir(exist_ok=True)
CANDIDATE=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r37-natural-background/bundle/win-unpacked/resources/engine'

def text_of(message):
    content=message['content']
    return content if isinstance(content,str) else '\n'.join(p['text'] for p in content if p.get('type')=='text')

class DesktopMediaChecks(SettingsChecks):
    @classmethod
    def setUpClass(cls):
        super().setUpClass();assert Path(cls.app.__file__).resolve().is_relative_to(CANDIDATE)
    def setUp(self):
        super().setUp();self.media_evidence=[]
    def tearDown(self):
        (ARTIFACTS/(self._testMethodName+'.json')).write_text(json.dumps(self.media_evidence,ensure_ascii=False,default=str),encoding='utf-8')
    async def media_turn(self,text,*,image=True,number=1):
        out=io.BytesIO();Image.new('RGB',(3,3),'blue').save(out,'PNG')
        body_image={'data_url':'data:image/png;base64,'+base64.b64encode(out.getvalue()).decode()}
        def request(body):return Request({**body,**({'attachments':[body_image]} if image else {})})
        with patch.object(desktop_fixture,'Request',side_effect=request):
            result,client,wire=await self.http_turn(text,lambda p:envelope('嗯。') if p.get('response_format')=={'type':'json_object'} else '嗯。',request_id='owned-media-'+str(number))
        self.media_evidence.append({'userText':text,'image':image,'wire':wire,'result':result})
        self.assertTrue(result['ok'],result);client.post.assert_awaited_once()
        return result,wire
    def current_text(self,wire):
        words=text_of(wire['messages'][-1])
        return json.loads(words)['current_request'] if words.lstrip().startswith('{') else words
    async def test_image_only_short_reply_is_accepted_without_invented_user_text(self):
        result,wire=await self.media_turn('')
        self.assertEqual(result['text'],'嗯。');self.assertEqual(len(result['attachments']),1)
        self.assertEqual(len([p for p in wire['messages'][-1]['content'] if p.get('type')=='image_url']),1)
        (self.directory/'image-only.json').write_text(json.dumps({'wire':wire,'result':result},ensure_ascii=False),encoding='utf-8')
    async def test_image_with_substantive_text_keeps_current_user_verbatim(self):
        text='图里是我随手画的两条曲线，我觉得右边那条更顺眼。'
        result,wire=await self.media_turn(text)
        self.assertEqual(self.current_text(wire),text);self.assertEqual(len(result['attachments']),1)
        user=[r for r in self.app._history_messages(self.identity.scope) if r['role']=='user']
        self.assertEqual(user[-1]['content'],text)
    async def test_later_independent_text_remains_new_message_after_flush_reload(self):
        first,_=await self.media_turn('',number=11);chatlog.flush();chatlog.reload()
        initial=copy.deepcopy(self.app._history_messages(self.identity.scope))
        text='补充一句，我刚才说的是右边那条曲线。'
        second,wire=await self.media_turn(text,image=False,number=12);chatlog.flush();chatlog.reload()
        rows=self.app._history_messages(self.identity.scope)
        self.assertEqual(rows[:len(initial)],initial);self.assertEqual(self.current_text(wire),text)
        users=[r for r in rows if r['role']=='user'];self.assertEqual(len(users),2)
        self.assertNotEqual(users[0]['message_id'],users[1]['message_id'])
        self.assertNotEqual(first['user_message_id'],second['user_message_id']);self.assertEqual(users[-1]['content'],text)
        self.assertEqual(second['attachments'],[])
        self.media_evidence.append({'historyBefore':initial,'historyAfter':rows})
        (self.directory/'desktop-sequence.json').write_text(json.dumps({'historyBefore':initial,'historyAfter':rows,'secondWire':wire},ensure_ascii=False),encoding='utf-8')

class QQMediaChecks(MediaWireTests):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        for module in (cls.qq,cls.app,cls.sticker,feature):assert Path(module.__file__).resolve().is_relative_to(CANDIDATE)
    def setUp(self):
        super().setUp();self.sent=[];self.traces=[];self.number=8100;self.fake_reply=None
        self.http.post.side_effect=self.fake_post
        from core import culture,known,access,trace,health,state,dialog
        from core.chat_session_guard import ChatSessionGate
        self.stack.enter_context(patch.object(dialog,'_ACTIVE',{}))
        self.stack.enter_context(patch.object(self.qq,'_CHAT_SESSION_GATE',ChatSessionGate()))
        self.clock=1800000000.
        self.stack.enter_context(patch.object(self.qq.time,'time',lambda:self.clock))
        async def send(ctx,text,quote=False):
            self.sent.append({'id':ctx.event.message_id,'text':str(text)});return SimpleNamespace(delivered_text=str(text),complete=True)
        self.stack.enter_context(patch.object(feature.Ctx,'send',send))
        self.stack.enter_context(patch.object(feature.Ctx,'send_sticker',AsyncMock(side_effect=AssertionError('image send forbidden'))))
        for obj,name,value in [(culture,'observe',Mock()),(known,'touch',Mock(return_value={'is_new':False})),
            (known,'needs_name',Mock(return_value=False)),(known,'needs_members',Mock(return_value=False)),
            (access,'allowed',Mock(return_value=True)),(trace,'record',Mock(side_effect=lambda *a,**kw:self.traces.append(copy.deepcopy(kw)))),
            (health,'record_ok',Mock()),(state,'attachment_waiting_owner',Mock(return_value=False))]:
            self.stack.enter_context(patch.object(obj,name,value))
        self.stack.enter_context(patch.object(self.sticker.dsh,'session_for',return_value=SimpleNamespace(busy=False)))
        self.stack.enter_context(patch.object(mode_policy,'resolve',return_value=('hybrid','','小鲸')))
        self.stack.enter_context(patch.object(feature,'by_order',return_value=sorted([self.sticker.FEATURE,self.qq.FEATURE],key=lambda f:f.order)))
        self.stack.enter_context(patch.object(self.sticker.FEATURE,'is_enabled',return_value=True))
        self.stack.enter_context(patch.object(self.qq.FEATURE,'is_enabled',return_value=True))
        self.settings={'batch_wait':0,'sticker_chance':0,'sticker_share':0,'sticker_vision_enabled':False,'sticker_vision_in_chat':False}
        self.stack.enter_context(patch.object(runtime,'get_setting',side_effect=lambda key,default=None:self.settings.get(key,default)))
        self.dispatcher=feature.install();calls=[h.call for h in self.dispatcher.handlers if getattr(h.call,'__name__','')=='_dispatch']
        self.assertEqual(len(calls),1);self.dispatch=calls[0]
        personas.bind('private:12345',A,drop_history=False)
    def tearDown(self):
        (ARTIFACTS/(self._testMethodName+'.json')).write_text(json.dumps({'traces':self.traces,'wires':self.captured,'fakeDeliveries':self.sent},ensure_ascii=False,default=str),encoding='utf-8')
    async def fake_post(self,url,**kw):
        self.captured.append(copy.deepcopy(kw['json']))
        reply=self.fake_reply if self.fake_reply is not None else 'fixture-'+hashlib.sha256((self._testMethodName+str(len(self.captured))).encode()).hexdigest()[:20]
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':reply}}],
            'usage':{'prompt_tokens':40,'completion_tokens':8,'total_tokens':48}},request=httpx.Request('POST',url))
    def event(self,segments):
        from core import config
        self.number+=1;self.clock+=max(1,float(config.MIN_INTERVAL))+1;message=Message(segments)
        return PrivateMessageEvent(time=int(self.clock),self_id=99999,post_type='message',sub_type='friend',user_id=12345,
            message_type='private',message_id=self.number,message=message,original_message=message,
            raw_message=str(message),font=0,sender={'user_id':12345,'nickname':'合成人','sex':'unknown','age':18},to_me=True)
    async def route(self,event,*,batch_done=True):
        state={'batch_done':batch_done}
        try:await self.dispatch(self.bot,event,state,SimpleNamespace(stop_propagation=Mock()))
        except FinishedException:pass
        return state
    def image(self,subtype):return MessageSegment('image',{'file':IMAGE,'url':IMAGE,'sub_type':subtype})
    async def test_explicit_sticker_silence_shortcircuits_only_its_own_message(self):
        event=self.event([self.image(1)])
        with patch.object(self.sticker.stickers.random,'random',return_value=.5):await self.route(event)
        self.assertEqual(self.captured,[]);self.assertEqual(self.sent,[])
        self.assertTrue(any(t.get('feature')=='sticker' and t.get('status')=='finished' for t in self.traces))
    async def test_explicit_mface_short_reply_uses_existing_handler_without_model(self):
        self.settings.update(sticker_chance=1,sticker_share=0)
        event=self.event([MessageSegment('mface',{'url':IMAGE,'summary':'[合成表情]'})])
        with patch.object(self.sticker.stickers.random,'random',return_value=.9),patch.object(self.sticker.stickers.random,'choice',side_effect=lambda seq:seq[0]):await self.route(event)
        self.assertEqual(self.captured,[]);self.assertEqual(len(self.sent),1);self.assertLessEqual(len(self.sent[0]['text']),10)
    async def test_images_or_mface_with_meaningful_text_reach_main_http_unchanged(self):
        for kind in [0,1,11,'mface']:
            text='图里是我随手画的两条曲线，我觉得右边那条更顺眼。' if kind!=1 else '改成蓝色'
            segment=self.image(kind) if isinstance(kind,int) else MessageSegment('mface',{'url':IMAGE,'summary':'[合成表情]'})
            event=self.event([segment,MessageSegment.text(text)])
            self.assertFalse(self.sticker._claims(event));before=len(self.captured)
            await self.route(event);self.assertEqual(len(self.captured),before+1)
            self.assertIn(text,text_of(self.captured[-1]['messages'][-1]));self.assertEqual(event.get_plaintext(),text)
        self.bot.call_api.assert_not_awaited()
    async def test_plain_photo_alone_is_not_silenced_as_a_sticker(self):
        for subtype in [0,11]:
            event=self.event([self.image(subtype)]);self.assertFalse(self.sticker._claims(event));before=len(self.captured)
            await self.route(event);self.assertEqual(len(self.captured),before+1)
    async def test_repeated_fake_reply_keeps_current_media_text_on_existing_rephrase(self):
        self.fake_reply='合成运输回复'
        await self.route(self.event([self.image(0),MessageSegment.text('图里有我画的曲线。')]))
        self.assertEqual(len(self.captured),1)
        text='改成蓝色';await self.route(self.event([self.image(1),MessageSegment.text(text)]))
        self.assertEqual(len(self.captured),3)
        self.assertTrue(all(text_of(w['messages'][-1]).startswith(text+'\n\n') for w in self.captured[1:]))
    async def test_sticker_then_independent_text_has_new_id_and_real_batch_reload(self):
        from core import batch
        first=self.event([self.image(1)])
        with patch.object(self.sticker.stickers.random,'random',return_value=.5):await self.route(first)
        self.assertEqual(self.captured,[])
        self.settings['batch_wait']=.05
        text='补充一句，我刚才说的是右边那条曲线。';second=self.event([MessageSegment.text(text)])
        self.assertNotEqual(first.message_id,second.message_id)
        state=await self.route(second,batch_done=False);self.assertTrue(state.get('queued_for_batch'))
        pending=batch._pend['private:12345']
        self.assertEqual([item['message_id'] for item in pending['items']],[str(second.message_id)])
        task=pending['task'];await asyncio.wait_for(task,3)
        self.assertEqual(len(self.captured),1);self.assertEqual(text_of(self.captured[-1]['messages'][-1]),text)
        chatlog.flush();chatlog.reload();rows=chatlog.recent('private:12345',for_model=False,include_meta=True)
        users=[r for r in rows if r['role']=='user'];self.assertEqual(len(users),1);self.assertEqual(users[0]['content'],text)
        self.assertEqual(users[0].get('meta',{}),{'persona_id':A})
        (ARTIFACTS/'qq-sticker-then-text-history.json').write_text(json.dumps({'firstId':first.message_id,'secondId':second.message_id,
            'trace':self.traces,'wire':self.captured[-1],'history':rows,'fakeDeliveries':self.sent},ensure_ascii=False,default=str),encoding='utf-8')
    async def test_plain_photo_then_independent_text_retains_both_history_messages(self):
        from core import batch
        first=self.event([self.image(0)]);await self.route(first)
        self.assertEqual(len(self.captured),1);chatlog.flush();chatlog.reload()
        initial=copy.deepcopy(chatlog.recent('private:12345',for_model=False,include_meta=True))
        self.settings['batch_wait']=.05
        text='补充一句，我刚才说的是右边那条曲线。';second=self.event([MessageSegment.text(text)])
        state=await self.route(second,batch_done=False);self.assertTrue(state.get('queued_for_batch'))
        pending=batch._pend['private:12345'];self.assertEqual([i['message_id'] for i in pending['items']],[str(second.message_id)])
        await asyncio.wait_for(pending['task'],3);self.assertEqual(len(self.captured),2)
        self.assertEqual(text_of(self.captured[-1]['messages'][-1]),text)
        chatlog.flush();chatlog.reload();rows=chatlog.recent('private:12345',for_model=False,include_meta=True)
        self.assertEqual(rows[:len(initial)],initial)
        users=[r for r in rows if r['role']=='user'];self.assertEqual(len(users),2);self.assertEqual(users[-1]['content'],text)
        self.assertNotEqual(first.message_id,second.message_id)
        (ARTIFACTS/'qq-plain-photo-then-text-history.json').write_text(json.dumps({'firstId':first.message_id,'secondId':second.message_id,'before':initial,'after':rows},ensure_ascii=False,default=str),encoding='utf-8')
    async def test_two_pending_platform_messages_preserve_original_history_boundaries(self):
        from core import batch
        self.settings['batch_wait']=.5
        one='图里是我画的曲线。\n左边那条是第一版。';two='补充一句，右边那条才是我更喜欢的。'
        first=self.event([self.image(0),MessageSegment.text(one)]);await self.route(first,batch_done=False)
        second=self.event([MessageSegment.text(two)]);await self.route(second,batch_done=False)
        pending=batch._pend['private:12345'];ids=[r['message_id'] for r in pending['items']]
        self.assertEqual(ids,[str(first.message_id),str(second.message_id)])
        await asyncio.wait_for(pending['task'],3);self.assertEqual(len(self.captured),1)
        self.assertTrue(text_of(self.captured[0]['messages'][-1]).startswith(one+'\n'+two))
        chatlog.flush();chatlog.reload();rows=chatlog.recent('private:12345',for_model=False,include_meta=True)
        users=[r for r in rows if r['role']=='user']
        (ARTIFACTS/'qq-two-platform-messages-boundary.json').write_text(json.dumps({'sourceMessages':[{'id':first.message_id,'text':one,'image':True},{'id':second.message_id,'text':two,'image':False}],
            'queuedOriginalIds':ids,'wire':self.captured[0],'history':rows,'userRows':len(users)},ensure_ascii=False,default=str),encoding='utf-8')
        self.assertEqual(len(users),2,'两个原始平台消息必须可按原边界恢复；不能只保存一条换行拼接正文而没有原分条元数据')
