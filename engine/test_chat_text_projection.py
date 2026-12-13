"""Synthetic DTOs only; no app, configuration, history store, API or budget."""
import ast
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

from core import chat_service as chat
from core import llm_deepseek_text as codec


def request():
    return chat.ChatRequest(channel='desktop', conversation_id='owned-scope', actor_id='owned-actor',
        text='当前🐳e\u0301\r\n"问题"', system='自有系统',
        history=[{'role':'user','content':'旧问题'},{'role':'assistant','content':'旧答复'}])


def parameters():
    return dict(model='deepseek-flash', max_tokens=64, temperature=.7, top_p=1,
                frequency_penalty=.1, presence_penalty=-.1)


class ProjectionTests(unittest.TestCase):
    def freeze(self, dto=None, options=None):
        return chat._freeze_desktop_text_request(enabled=True, request=request() if dto is None else dto,
            parameters=parameters() if options is None else options)

    def test_disabled_does_not_inspect_ports_or_import_codec(self):
        with patch.object(codec,'encode_text_request',side_effect=AssertionError('must not encode')):
            self.assertIsNone(chat._freeze_desktop_text_request(request=object(), parameters=object()))
        for enabled in (0,1,None,'true'):
            with self.assertRaisesRegex(ValueError,'^enablement_invalid$'):
                chat._freeze_desktop_text_request(enabled=enabled)

    def test_complete_system_history_user_and_settings_use_original_codec(self):
        dto=request();opts=parameters();raw=self.freeze(dto,opts)
        body=opts|dict(messages=[dict(role='system',content=dto.system),*dto.history,
            dict(role='user',content=dto.text)],thinking={'type':'disabled'},stream=False)
        self.assertEqual(raw,codec.encode_text_request(enabled=True,body=body))
        self.assertEqual(json.loads(raw)['messages'][1:3],dto.history)
        self.assertIn('🐳',raw.decode());self.assertEqual(json.loads(raw)['thinking'],{'type':'disabled'})

    def test_top_p_zero_denied_without_mutating_options_or_original_dto(self):
        dto=request();history=[dict(row) for row in dto.history]
        for value in (0,0.0,-0.0,True,1.0000000000000002):
            options=parameters()|{'top_p':value};before=dict(options)
            with self.subTest(value=value),self.assertRaisesRegex(ValueError,'^desktop_text_projection_denied$'):
                self.freeze(dto,options)
            self.assertEqual(options,before)
            self.assertEqual(dto.history,history)

    def test_top_p_positive_or_absent_stays_exact_in_desktop_projection(self):
        for value in (5e-324,.25,1,None):
            options=parameters()
            if value is None:options.pop('top_p')
            else:options['top_p']=value
            before=dict(options)
            with self.subTest(value=value):
                raw=self.freeze(options=options);sample=json.loads(raw)
                if value is None:self.assertNotIn('top_p',sample)
                else:self.assertEqual(sample['top_p'],value)
                self.assertEqual(sample['thinking'],{'type':'disabled'})
                self.assertEqual(options,before)

    def test_mutable_history_and_options_cannot_change_already_frozen_bytes(self):
        dto=request();opts=parameters();raw=self.freeze(dto,opts);digest=hashlib.sha256(raw).hexdigest()
        dto.history[0]['content']='later';dto.history.append({'role':'user','content':'later row'});opts['max_tokens']=1
        self.assertEqual(hashlib.sha256(raw).hexdigest(),digest);self.assertNotIn(b'later',raw)
        self.assertEqual(json.loads(raw)['max_tokens'],64)

    def test_empty_system_and_user_are_preserved_without_prompt_fallback(self):
        dto=replace(request(),system='',text='',history=())
        self.assertEqual(json.loads(self.freeze(dto))['messages'],[
            dict(role='system',content=''),dict(role='user',content='')])

    def test_qq_foreign_channels_duck_types_and_subclasses_not_projected(self):
        class Child(chat.ChatRequest): pass
        for value in (replace(request(),channel='qq_group'),replace(request(),channel='qq_private'),
                      request().__dict__ if hasattr(request(),'__dict__') else {},object(),
                      Child(channel='desktop',conversation_id='x',actor_id='x',text='x')):
            with self.subTest(type=type(value).__name__), self.assertRaisesRegex(ValueError,'^desktop_text_projection_denied$'):
                self.freeze(value)

    def test_images_or_unknown_image_containers_rejected_without_dropping_them(self):
        for images in (('https://owned.invalid/x',),[],iter(()),None,'',{'image':'x'}):
            dto=replace(request(),image_urls=images)
            if images==[]: self.freeze(dto)
            else:
                with self.assertRaisesRegex(ValueError,'projection_denied'): self.freeze(dto)

    def test_tool_multimodal_or_injected_system_history_is_not_silently_filtered(self):
        for row in ({'role':'tool','content':'x'},{'role':'system','content':'injected'},
                    {'role':'assistant','content':'x','tool_calls':[]},
                    {'role':'user','content':[{'type':'text','text':'x'}]},
                    {'role':'assistant','content':None},{'role':True,'content':'x'}):
            with self.subTest(row=row),self.assertRaisesRegex(ValueError,'projection_denied'):
                self.freeze(replace(request(),history=[row]))

    def test_history_count_and_utf8_size_limits_apply_to_complete_request(self):
        valid=[{'role':'user','content':'x'}]*30
        self.assertEqual(len(json.loads(self.freeze(replace(request(),history=valid)))['messages']),32)
        for dto in (replace(request(),history=valid+[valid[0]]),replace(request(),history=iter(valid)),
                    replace(request(),system='x'*16384),replace(request(),text='\ud800'),
                    replace(request(),history=[{'role':'user','content':'x'*16384}])):
            with self.assertRaisesRegex(ValueError,'projection_denied'):self.freeze(dto)

    def test_required_parameters_and_model_mode_output_are_strict(self):
        for options in ({},{'model':'deepseek-flash'},parameters()|{'model':'owned-byte-model-v1'},
                        parameters()|{'max_tokens':True},parameters()|{'max_tokens':32769},
                        parameters()|{'temperature':float('nan')},parameters()|{'top_p':False}):
            with self.subTest(options=options),self.assertRaisesRegex(ValueError,'projection_denied'):
                self.freeze(options=options)

    def test_host_permissions_credentials_and_http_mode_cannot_be_parameter_overrides(self):
        for name in ('messages','thinking','stream','tools','tool_choice','headers','api_key','base_url',
                     'retry_limit','approved','permit','parent','usageDay'):
            with self.subTest(name=name),self.assertRaisesRegex(ValueError,'projection_denied'):
                self.freeze(options=parameters()|{name:'OWNED_PRIVATE_DETAIL'})

    def test_business_identity_is_not_http_content_or_runtime_authority(self):
        dto=request();raw=self.freeze(dto)
        other=replace(dto,conversation_id='other',actor_id='other',mode='companion')
        self.assertEqual(raw,self.freeze(other))
        for value in (b'owned-scope',b'owned-actor'):
            self.assertNotIn(value,raw)
        self.assertFalse({'conversation_id','actor_id','mode'} & set(json.loads(raw)))
        self.assertFalse(codec.contract_status()['trustedInputBoundAvailable'])
        self.assertFalse(codec.contract_status()['runtimeAuthorizationIssued'])

    def test_invalid_system_text_or_mode_does_not_coerce_to_safe_defaults(self):
        for name,value in (('system',None),('text',None),('text',123),('mode','unknown'),('mode',True)):
            with self.subTest(name=name,value=value),self.assertRaisesRegex(ValueError,'projection_denied'):
                self.freeze(replace(request(),**{name:value}))

    def test_fresh_import_and_disabled_call_load_no_app_config_http_or_model(self):
        script="""import json,sys
from core.chat_service import _freeze_desktop_text_request
assert _freeze_desktop_text_request(request=object(),parameters=object()) is None
for name in ('core.config','core.llm','core.deepseek','core.usage','core.llm_deepseek_text','httpx'):
    assert name not in sys.modules,name
print(json.dumps({'defaultOff':True,'appOrHttpLoaded':False}))
"""
        result=subprocess.run([sys.executable,'-c',script],cwd=Path(__file__).parent,capture_output=True,text=True,
            timeout=10,env={'SystemRoot':os.environ.get('SystemRoot','C:\\Windows'),'PYTHONIOENCODING':'utf-8'})
        self.assertEqual(result.returncode,0,result.stderr);self.assertEqual(result.stderr,'')
        self.assertFalse(json.loads(result.stdout)['appOrHttpLoaded'])

    def test_projection_body_has_no_transport_model_budget_or_storage_call(self):
        tree=ast.parse((Path(__file__).parent/'core/chat_service.py').read_text('utf-8'))
        fn=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='_freeze_desktop_text_request')
        imports=[n.module for n in ast.walk(fn) if isinstance(n,ast.ImportFrom)]
        self.assertEqual(imports,['llm_deepseek_text'])
        self.assertFalse(any(isinstance(n,(ast.Await,ast.AsyncFunctionDef)) for n in ast.walk(fn)))


class LegacyCompatibilityTests(unittest.IsolatedAsyncioTestCase):
    async def test_ordinary_qq_and_desktop_generations_do_not_invoke_projection(self):
        calls=[]
        async def model(*args,**kwargs): calls.append((args,kwargs));return '原样。[表情: 开心]'
        with patch.object(chat,'_freeze_desktop_text_request',side_effect=AssertionError('ordinary path changed')):
            for channel in ('qq_group','qq_private','desktop'):
                dto=replace(request(),channel=channel)
                result=await chat.ChatService(model).generate(dto)
                self.assertEqual(result.channel,channel);self.assertEqual(result.content,'原样。[表情: 开心]')
                self.assertEqual(calls[-1],((list(dto.history),dto.text,None),{'system':dto.system}))

    async def test_ordinary_images_keep_their_existing_call_shape(self):
        calls=[]
        async def model(*args,**kwargs):calls.append((args,kwargs));return 'image'
        dto=replace(request(),image_urls=('https://owned.invalid/image',))
        with patch.object(chat,'_freeze_desktop_text_request',side_effect=AssertionError('must not project image')):
            await chat.ChatService(model).generate(dto)
        self.assertEqual(calls[0][0][2],list(dto.image_urls))


if __name__=='__main__':unittest.main()
