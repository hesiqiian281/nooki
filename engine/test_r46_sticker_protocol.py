"""R46 protocol regressions: original handlers, owned gallery, fake HTTP/OneBot."""
import base64
import copy
import json
import os
from pathlib import Path
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

from core import feature, prompt, reply, qq_sticker_selection as qq, r28_sticker_protocol as protocol
from core import chatlog, memes, send
from test_r34_reply_protocol import envelope
from test_desktop_relation import A
from test_r35_shared_settings import SettingsChecks
import test_r37_incoming_media as incoming

OLD = '[表情:无语]'
CODE = '说明\n```python\nvalue = "[表情:无语]"\n\n\nprint(value)\n```'
PID = 'p_12345678'
ASSET = 'u_' + 'a' * 32


class ProtocolChecks(unittest.TestCase):
    def catalog(self):
        catalog=protocol.snapshot([{'asset_id': ASSET, 'label': '无语'}], persona_id=PID,
                                  epoch=0, turn_id='owned-turn', channel='qq_private')
        return qq.Captured('private:12345',PID,'owned-card','',catalog,{})

    def test_actual_builtin_prompts_never_teach_legacy_sticker_controls(self):
        with patch.object(memes, 'tags', return_value=['无语']):
            for mode in ('work', 'hybrid', 'companion'):
                for group in (False, True):
                    text = prompt.system_prompt('', '', scope='group:12345' if group else 'private:12345',
                        mode=mode, is_group=group, persona_snapshot={'id':PID, 'name':'合成鲸', 'text':'自有合成人设'},
                        persona_text='自有合成人设',structured_stickers=True)
                    self.assertNotIn('[表情:', text)

    def test_legacy_care_and_nonshared_proactive_consumers_keep_their_matching_protocol(self):
        with patch.object(memes,'tags',return_value=['无语']):
            for mode in ('work','hybrid','companion'):
                text=prompt.system_prompt('', '',scope='private:12345',mode=mode,
                    persona_text='自有合成人设',structured_stickers=False)
                self.assertIn('[表情:',text)
                self.assertNotIn('asset_id',text)

    def test_code_literals_survive_both_existing_marker_parsers(self):
        with patch.object(feature, 'marker_kinds', return_value={'表情':'sticker', '提醒':'remind'}):
            self.assertEqual(reply.parse(CODE), (CODE, []))
            self.assertEqual(reply.strip_for_display(CODE), CODE)
            self.assertEqual(reply.parse('示例 `'+OLD+'`'), ('示例 `'+OLD+'`', []))

    def test_real_action_after_code_keeps_code_blank_lines_and_original_action(self):
        with patch.object(feature, 'marker_kinds', return_value={'表情':'sticker', '提醒':'remind'}):
            self.assertEqual(reply.parse(CODE+'\n[提醒: 明天检查]'), (CODE, [('remind','明天检查')]))

    def test_structured_envelope_is_decoded_without_catalog_and_forbids_random_fallback(self):
        self.assertEqual(qq.decode(json.dumps({'reply':'没有候选也保留正文', 'sticker':None}), None),
                         ('没有候选也保留正文', None))
        text, selection = qq.decode(json.dumps({'reply':'正文仍在', 'sticker':{'asset_id':ASSET}}), None)
        self.assertEqual(text, '正文仍在')
        self.assertIsNone(selection)

    def test_structured_code_and_valid_choice_keep_original_body(self):
        text, selected = qq.decode(json.dumps({'reply':CODE, 'sticker':{'asset_id':ASSET}}), self.catalog())
        self.assertEqual(text,CODE)
        self.assertIsNotNone(selected)

    def test_normal_json_answer_is_not_interpreted_as_an_image_action(self):
        text='{"name":"synthetic","values":[1,2]}'
        self.assertEqual(qq.decode(text,self.catalog()),(text,None))

    def test_literal_marker_in_a_complete_json_example_is_data(self):
        text='{"label":"[表情:无语]","value":1}'
        self.assertEqual(qq.decode(text,self.catalog()),(text,None))
        self.assertEqual(reply.parse(text),(text,[]))
        self.assertEqual(reply.strip_for_display(text),text)


class QQHandlerChecks(incoming.QQMediaChecks):
    @classmethod
    def setUpClass(cls):
        incoming.MediaWireTests.setUpClass.__func__(cls)
        base=Path(__file__).resolve().parents[1]/'.runtime-cache/companion-ph1/candidate-ph1-r46-shared-settings-dsh/bundle/win-unpacked/resources/engine'
        stage=Path(__file__).resolve().parents[1]/'.runtime-cache/r46-sticker-protocol-20261115/stage-source/engine'
        permitted={stage/n for n in ('core/prompt.py','plugins/deepseek_chat.py','plugins/desktop_app.py')}
        for module in (cls.qq,cls.app,cls.sticker,feature):
            source=Path(module.__file__).resolve()
            assert source.is_relative_to(base) or source in permitted

    def setUp(self):
        super().setUp()
        self.gallery=self.directory/'owned-original-gallery'
        self.image_file=self.gallery/'无语'/'synthetic.png'
        self.image_file.parent.mkdir(parents=True)
        from PIL import Image
        Image.new('RGB',(3,3),'blue').save(self.image_file)
        self.png=self.image_file.read_bytes()
        self.has_candidates=True
        self.transports=[]
        self.sticker_diagnostics=[]
        capture_original=qq.capture
        send_sticker_original=qq.send
        def capture_original_once(*args,**kwargs):
            captured=capture_original(*args,**kwargs)
            self.last_catalog=captured
            return captured
        async def send_sticker_once(ctx,captured,selection,*,current_card):
            from core.desktop_sticker_assets import validate_raster
            diagnostic={'selection':selection is not None,'catalogItems':len(captured.catalog.items) if captured else 0}
            if captured and selection:
                diagnostic['sameScope']=ctx.key==captured.scope
                diagnostic['sameCard']=qq._hash(current_card())==captured.card_hash
                try:validate_raster(self.image_file.read_bytes());diagnostic['rasterValid']=True
                except Exception as error:diagnostic['rasterError']=type(error).__name__+':'+str(error)
            diagnostic['result']=await send_sticker_original(ctx,captured,selection,current_card=current_card)
            self.sticker_diagnostics.append(diagnostic)
            return diagnostic['result']
        self.stack.enter_context(patch.object(qq,'capture',capture_original_once))
        self.stack.enter_context(patch.object(qq,'send',send_sticker_once))
        original_get=feature.get
        self.stack.enter_context(patch.object(feature,'get',side_effect=lambda n:SimpleNamespace(is_enabled=lambda:True,enabled=None) if n=='meme' else original_get(n)))
        self.stack.enter_context(patch.object(memes,'_roots',side_effect=lambda **kw:[self.gallery]))
        self.stack.enter_context(patch.object(memes,'index_for_roots',side_effect=lambda *a,**kw:{'无语':[self.image_file]} if self.has_candidates else {}))
        self.stack.enter_context(patch.object(memes,'descriptions_for_roots',return_value={
            os.path.normcase(str(self.image_file)):{'description':'自有合成场景：这一下实在没料到。','keywords':'无语 没料到'}}))
        self.stack.enter_context(patch.object(self.qq.relation,'footer',return_value=''))
        self.stack.enter_context(patch.object(send,'_human_delay',AsyncMock()))
        async def onebot(event,message):
            self.transports.append({'id':event.message_id,'segments':[{'type':s.type,'data':dict(s.data)} for s in Message(message)]})
            return {'message_id':7000+len(self.transports)}
        from nonebot.adapters.onebot.v11 import Message
        self.bot.send=AsyncMock(side_effect=onebot)
        async def send_original(ctx,text,quote=False):
            self.sent.append({'id':ctx.event.message_id,'text':str(text)})
            return await send.send_text(ctx.bot,ctx.event,text,quote=quote,mode=ctx.state.get('mode','hybrid'))
        self.stack.enter_context(patch.object(feature.Ctx,'send',send_original))
        self.stack.enter_context(patch.object(self.qq,'_reused_reply_phrase',return_value=''))

    async def fake_post(self,url,**kw):
        import httpx
        wire=copy.deepcopy(kw['json']);self.captured.append(wire)
        system=wire['messages'][0]['content']
        rows=[json.loads(line) for line in system.splitlines() if line.startswith('[{"asset_id"')]
        selected=rows[-1][0]['asset_id'] if rows and rows[-1] else None
        content=self.fake_reply(selected) if callable(self.fake_reply) else self.fake_reply
        return httpx.Response(200,json={'choices':[{'finish_reason':'stop','message':{'content':content}}],
            'usage':{'prompt_tokens':40,'completion_tokens':8,'total_tokens':48}},request=httpx.Request('POST',url))

    async def turn(self,raw):
        from nonebot.adapters.onebot.v11 import MessageSegment
        self.fake_reply=raw
        before=len(self.captured)
        await self.route(self.event([MessageSegment.text('自有合成场景：这一下实在没料到。')]))
        self.assertEqual(len(self.captured),before+1,'one fake HTTP only, no expression repair retry')

    def images(self):
        return [s for row in self.transports for s in row['segments'] if s['type']=='image']

    def texts(self):
        return [s['data']['text'] for row in self.transports for s in row['segments'] if s['type']=='text']

    def tearDown(self):
        (incoming.ARTIFACTS/(self._testMethodName+'-transports.json')).write_text(json.dumps(self.transports,ensure_ascii=False),encoding='utf-8')
        (incoming.ARTIFACTS/(self._testMethodName+'-sticker-diagnostic.json')).write_text(json.dumps(self.sticker_diagnostics,ensure_ascii=False),encoding='utf-8')
        super().tearDown()

    async def test_only_legacy_marker_is_reported_and_next_message_still_works(self):
        await self.turn(OLD)
        self.assertTrue(self.texts(),'must not silently finish with no output')
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])
        await self.turn('后续普通回复完整到达。')
        self.assertIn('后续普通回复完整到达。',self.texts())
        chatlog.flush();chatlog.reload()
        rows=chatlog.recent('private:12345',for_model=False,include_meta=True)
        self.assertEqual([r['role'] for r in rows].count('user'),2)
        self.assertEqual([r for r in rows if r['role']=='assistant'][-1]['content'],'后续普通回复完整到达。')

    async def test_text_plus_legacy_marker_keeps_text_and_reports_missing_image(self):
        await self.turn('这一下确实出乎意料。'+OLD)
        self.assertIn('这一下确实出乎意料。',self.texts())
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])

    async def test_current_structured_selection_reaches_original_onebot_sender_once(self):
        await self.turn(lambda asset:json.dumps({'reply':'这个画面我懂了。','sticker':{'asset_id':asset}},ensure_ascii=False))
        self.assertIn('这个画面我懂了。',self.texts())
        self.assertEqual(len(self.images()),1)
        self.assertEqual(base64.b64decode(self.images()[0]['data']['file'].split('base64://')[1]),self.png)
        self.assertIn('sticker',self.captured[0]['messages'][0]['content'])
        self.assertNotIn('[表情:',self.captured[0]['messages'][0]['content'])

    async def test_no_candidates_decode_text_and_never_send_a_random_image(self):
        self.has_candidates=False
        await self.turn(json.dumps({'reply':'没有图片也把这句接住。','sticker':None},ensure_ascii=False))
        self.assertEqual(self.texts(),['没有图片也把这句接住。'])
        self.assertEqual(self.images(),[])

    async def test_invalid_id_keeps_text_and_reports_no_image(self):
        await self.turn(json.dumps({'reply':'有效正文仍须保留。','sticker':{'asset_id':'u_'+'0'*32}},ensure_ascii=False))
        self.assertIn('有效正文仍须保留。',self.texts())
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])

    async def test_code_example_marker_remains_literal_through_parser_and_original_sender(self):
        await self.turn(json.dumps({'reply':CODE,'sticker':None},ensure_ascii=False))
        self.assertEqual(len(self.texts()),1)
        self.assertIn('value = "[表情:无语]"\n\n\nprint(value)',self.texts()[0])
        self.assertEqual(self.images(),[])

    async def test_complete_json_example_survives_original_qq_sender(self):
        text='{"label":"[表情:无语]","value":1}'
        await self.turn(text)
        self.assertEqual(self.texts(),[text])
        self.assertEqual(self.images(),[])

    async def test_marker_only_inside_typed_envelope_cannot_silently_send_or_empty_the_turn(self):
        await self.turn(lambda asset:json.dumps({'reply':OLD,'sticker':{'asset_id':asset}},ensure_ascii=False))
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])

    async def test_bad_envelope_reports_failure_once_and_does_not_retry(self):
        await self.turn('{"reply":"not closed","sticker":')
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])

    async def test_image_send_unknown_does_not_retry_or_poison_the_following_turn(self):
        original_send=self.bot.send.side_effect
        async def unknown(event,message):
            from nonebot.adapters.onebot.v11 import Message
            if any(s.type=='image' for s in Message(message)):
                self.unknown_images=getattr(self,'unknown_images',0)+1
                return {}
            return await original_send(event,message)
        self.bot.send.side_effect=unknown
        await self.turn(lambda asset:json.dumps({'reply':'文字先完整送达。','sticker':{'asset_id':asset}},ensure_ascii=False))
        self.assertEqual(self.unknown_images,1)
        self.assertIn('文字先完整送达。',self.texts())
        self.assertTrue(any('未确认' in t for t in self.texts()))
        await self.turn('下一轮独立消息仍然到达。')
        self.assertIn('下一轮独立消息仍然到达。',self.texts())

    async def test_no_candidates_with_legacy_marker_is_visible_failure_without_random_image(self):
        self.has_candidates=False
        await self.turn(OLD)
        self.assertTrue(any('未发送' in t for t in self.texts()))
        self.assertEqual(self.images(),[])

    async def test_changed_asset_after_capture_cannot_send_or_retry(self):
        async def corrupt(ctx,text,quote=False):
            result=await send.send_text(ctx.bot,ctx.event,text,mode='hybrid')
            self.image_file.write_bytes(b'owned changed bytes')
            return result
        with patch.object(feature.Ctx,'send',corrupt):
            await self.turn(lambda asset:json.dumps({'reply':'原文字保留。','sticker':{'asset_id':asset}},ensure_ascii=False))
        self.assertEqual(self.images(),[])
        self.assertTrue(any('未确认' in t for t in self.texts()))


class DesktopHandlerChecks(SettingsChecks):
    async def test_desktop_request_has_no_legacy_sticker_instruction(self):
        result,client,wire=await self.http_turn('自有桌面分享。',envelope('普通接话。'))
        self.assertEqual(result['text'],'普通接话。')
        self.assertNotIn('[表情:',wire['messages'][0]['content'])
        client.post.assert_awaited_once()

    async def test_desktop_literal_marker_in_code_preserves_body_history_and_followup(self):
        result,client,_=await self.http_turn('展示字符串示例。',envelope(CODE))
        self.assertEqual(result['text'],CODE)
        client.post.assert_awaited_once()
        chatlog.flush();chatlog.reload()
        self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['content'],CODE)
        second,two,wire=await self.http_turn('另一个独立问题。',envelope('第二条接续正常。'))
        self.assertEqual(second['text'],'第二条接续正常。')
        history=[json.loads(row['content'])['reply'] for row in wire['messages'] if row['role']=='assistant']
        self.assertIn(CODE,history)
        two.post.assert_awaited_once()

    async def test_existing_desktop_structured_selection_and_history_still_work(self):
        import hashlib
        import io
        from PIL import Image
        from unittest.mock import Mock
        from core import r28_runtime,r27_daily_host
        data=io.BytesIO();Image.new('RGB',(3,3),'blue').save(data,'PNG');png=data.getvalue()
        asset='u_'+hashlib.sha256(png).hexdigest()[:32]
        host=Mock();host.view={'personaId':A};host.proactive.status.return_value={'epoch':1}
        catalog={'ok':True,'items':[{'asset_id':asset,'label':'合成小鲸'}]}
        host.assets.return_value=catalog;host.relevant_assets.return_value=catalog
        host.asset.return_value={'asset_id':asset,'mime':'image/png','base64':base64.b64encode(png).decode()}
        with patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1','WHALE_R27_DAILY':'1','WHALE_R29_EXISTING_GALLERY':'0'}),patch.object(r28_runtime,'get_host',return_value=host),patch.object(r27_daily_host,'get_host',return_value=host):
            result,client,_=await self.http_turn('自有合成选图检查。',envelope('合成接话。',sticker={'asset_id':asset}))
        self.assertEqual(result.get('sticker_id'),asset,result)
        self.assertEqual(result['text'],'合成接话。')
        client.post.assert_awaited_once();chatlog.flush();chatlog.reload()
        self.assertEqual(self.app._history_messages(self.identity.scope)[-1]['sticker_id'],asset)

    async def test_desktop_legacy_only_still_has_nonempty_failure_and_no_image(self):
        result,client,_=await self.http_turn('自有桌面纯标记检查。',envelope(OLD))
        self.assertTrue(result['text'].strip())
        self.assertNotIn('sticker_id',result)
        client.post.assert_awaited_once()

