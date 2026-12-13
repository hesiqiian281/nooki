"""Packaged shared selection + QQ adapter, fake metadata/transport only."""
import asyncio
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch

from PIL import Image
from core import qq_sticker_selection as qq, r28_sticker_protocol as protocol
from core import sticker_retrieval as search

PID='p_abcdef01'
CARD={'id':PID,'name':'合成角色','text':'合成测试，无真实资料'}


class SharedStickerTests(unittest.TestCase):
    def test_plain_json_work_answer_remains_complete_text(self):
        raw='{"name":"synthetic","lines":[1,2]}'
        self.assertEqual(qq.decode(raw,None),(raw,None))
        self.assertEqual(qq.decode(raw,self.capture()),(raw,None))
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1]/'.runtime-cache')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name)/'memes';self.file=self.root/'happy'/'one.png'
        self.file.parent.mkdir(parents=True);Image.new('RGB',(3,3),'blue').save(self.file)
        self.sent=[]
        async def sender(bot,event,content):self.sent.append(content);return True
        self.fake_sender=types.SimpleNamespace(send_sticker_bytes=sender)
        self.feature=types.SimpleNamespace(get=lambda name:types.SimpleNamespace(is_enabled=lambda:True,enabled=None))
        self.memes=types.SimpleNamespace(_roots=lambda **kw:[self.root],index_for_roots=lambda *a,**kw:{'happy':[self.file]},
            descriptions_for_roots=lambda *a,**kw:{str(self.file).lower():{'description':'开心喝热可可','keywords':'开心 杯子'}})
        self.stack=patch.dict('sys.modules',{'core.feature':self.feature,'core.memes':self.memes,
            'core.send':self.fake_sender,'core.mode_policy':types.SimpleNamespace(allows_action=lambda *a:True)})
        self.stack.start();self.addCleanup(self.stack.stop)
        self.ctx=types.SimpleNamespace(key='private:10000001',state={'mode':'hybrid'},bot=object(),event=object())

    def capture(self):return qq.capture(self.ctx.key,CARD,'开心','t_one')

    def test_metadata_candidates_are_role_scoped_and_path_free(self):
        value=self.capture();self.assertEqual(len(value.catalog.items),1)
        rendered=qq.instruction(value)
        metadata=json.loads(next(line for line in rendered.splitlines() if line.startswith('[{"asset_id"')))
        self.assertEqual(metadata[0]['description'],'开心喝热可可');self.assertNotIn(str(self.file),rendered)
        self.assertIn('不可信',rendered);self.assertIn('asset_id',rendered)

    def test_empty_retrieval_keeps_plain_reply_no_random(self):
        value=qq.capture(self.ctx.key,CARD,'量子算术','t_none')
        self.assertEqual(value.catalog.items,())
        self.assertEqual(qq.decode('普通文字',value),('普通文字',None))

    def test_structured_code_text_preserved(self):
        value=self.capture();text='说明\n```python\ndef x():\n    return 1\n\n```'
        reply,selection=qq.decode(json.dumps({'reply':text,'sticker':{'asset_id':value.catalog.items[0][0]}},ensure_ascii=False),value)
        self.assertEqual(reply,text);self.assertIsNotNone(selection)

    def test_unknown_id_does_not_fallback(self):
        value=self.capture();reply,selection=qq.decode(json.dumps({'reply':'在呢','sticker':{'asset_id':'u_'+'0'*32}}),value)
        self.assertEqual(reply,'在呢');self.assertIsNone(selection)

    def selection(self,value):return protocol.normalize_structured('在呢',{'asset_id':value.catalog.items[0][0]},value.catalog).selection

    def test_actual_selected_bytes_fake_send_and_recency(self):
        value=self.capture();status=asyncio.run(qq.send(self.ctx,value,self.selection(value),current_card=lambda:CARD))
        self.assertEqual(status,'accepted');self.assertEqual(len(self.sent),1)
        self.assertEqual(self.sent[0],self.file.read_bytes())
        self.assertIn(search.use_key(self.file),search.recent_for(PID))

    def test_role_change_blocks_send(self):
        value=self.capture();status=asyncio.run(qq.send(self.ctx,value,self.selection(value),current_card=lambda:{**CARD,'id':'p_abcdef02'}))
        self.assertEqual(status,'changed');self.assertEqual(self.sent,[])

    def test_asset_version_change_blocks_send(self):
        value=self.capture();Image.new('RGB',(4,4),'red').save(self.file)
        status=asyncio.run(qq.send(self.ctx,value,self.selection(value),current_card=lambda:CARD))
        self.assertEqual(status,'changed');self.assertEqual(self.sent,[])

    def test_scope_change_blocks_send(self):
        value=self.capture();self.ctx.key='group:10000002'
        status=asyncio.run(qq.send(self.ctx,value,self.selection(value),current_card=lambda:CARD))
        self.assertEqual(status,'changed');self.assertEqual(self.sent,[])

    def test_shared_switch_off_blocks_catalog(self):
        self.feature.get=lambda name:types.SimpleNamespace(is_enabled=lambda:False,enabled=None)
        self.assertIsNone(self.capture())

    def test_changed_caption_changes_catalog_fingerprint(self):
        a=protocol.snapshot([{'asset_id':'u_'+'1'*32,'label':'日常','description':'开心'}],persona_id=PID,epoch=1,turn_id='one')
        b=protocol.snapshot([{'asset_id':'u_'+'1'*32,'label':'日常','description':'难过'}],persona_id=PID,epoch=1,turn_id='one')
        self.assertNotEqual(a.fingerprint,b.fingerprint)

    def test_unknown_send_is_not_retried_or_counted_used(self):
        value=self.capture();calls=[]
        async def unknown(*args):calls.append(args);return False
        self.fake_sender.send_sticker_bytes=unknown
        previous=search.recent_for(PID)
        status=asyncio.run(qq.send(self.ctx,value,self.selection(value),current_card=lambda:CARD))
        self.assertEqual(status,'unknown');self.assertEqual(len(calls),1)
        self.assertEqual(search.recent_for(PID),previous)

    def test_existing_sender_requires_actual_message_id(self):
        import ast
        source=Path(protocol.__file__).with_name('send.py')
        function=next(x for x in ast.parse(source.read_text(encoding='utf-8')).body if isinstance(x,ast.AsyncFunctionDef) and x.name=='send_sticker_bytes')
        namespace={'MessageSegment':types.SimpleNamespace(image=lambda **kw:kw),'__package__':'core'}
        exec(compile(ast.Module(body=[function],type_ignores=[]),str(source),'exec'),namespace)
        for result,expected in [({'message_id':123},True),({'message_id':'456'},True),(None,False),({},False),({'message_id':True},False),({'message_id':0},False)]:
            with self.subTest(result=result):
                calls=[]
                async def send(*args):calls.append(args);return result
                ok=asyncio.run(namespace['send_sticker_bytes'](types.SimpleNamespace(send=send),object(),self.file.read_bytes()))
                self.assertEqual(ok,expected);self.assertEqual(len(calls),1)


if __name__=='__main__':unittest.main()
