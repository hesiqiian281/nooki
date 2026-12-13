"""DS-TEXT data codec + exact MockTransport only; no real provider/config."""
import ast
import asyncio
import hashlib
import json
from pathlib import Path
import unittest
from unittest.mock import patch

import httpx
from core import llm_deepseek_text as text
from core import llm_frozen_send as frozen
from core import local_agent_request_meter as meter
from test_local_agent_root_tasks import RootHarness


def body():
    return dict(model='deepseek-flash',messages=[{'role':'system','content':'own synthetic system'},
        {'role':'user','content':'鲸鱼娘🐳e\u0301\r\n"合成输入"'}],max_tokens=64,stream=False,
        thinking={'type':'disabled'},temperature=.7,top_p=.9,frequency_penalty=.1,presence_penalty=-.2)


def response():
    return dict(id='owned-response-1',object='chat.completion',created=1700000000,model='deepseek-flash',
        system_fingerprint='owned-observation-not-version-proof',choices=[dict(index=0,finish_reason='stop',
            message=dict(role='assistant',content='合成回复🐳'),logprobs=None)],
        usage=dict(prompt_tokens=10,completion_tokens=2,total_tokens=12,
            prompt_cache_hit_tokens=4,prompt_cache_miss_tokens=6,
            prompt_tokens_details={'cached_tokens':4},completion_tokens_details={'reasoning_tokens':0}))


def dump(value):return json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()


class TextCodecTests(unittest.TestCase):
    def encode(self,value=None):return text.encode_text_request(enabled=True,body=body() if value is None else value)
    def decode(self,value=None,**kw):
        return text.decode_text_response(enabled=True,request=self.encode(),response=dump(response() if value is None else value),status_code=200,**kw)

    def test_default_off_does_not_read_body_response_or_status(self):
        poison=object()
        self.assertIsNone(text.encode_text_request(body=poison))
        self.assertIsNone(text.decode_text_response(request=poison,response=poison,status_code=poison))
        for value in (None,0,1,'true'):
            for function in (text.encode_text_request,text.decode_text_response):
                with self.subTest(function=function.__name__,value=value):
                    with self.assertRaises(text.DeepSeekTextError):function(enabled=value)

    def test_unicode_sampling_full_history_same_original_serializer_bytes(self):
        value=body();raw=self.encode(value)
        self.assertEqual(raw,json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode())
        self.assertEqual(raw,frozen._bounded_json_bytes(value))
        value['messages'][0]['content']='mutated';value['thinking']['type']='enabled';value['max_tokens']=1
        self.assertNotIn(b'mutated',raw);self.assertEqual(json.loads(raw)['thinking'],{'type':'disabled'})
        self.assertEqual(json.loads(raw)['max_tokens'],64)

    def test_selected_model_mode_and_no_implicit_defaults(self):
        for key in ('thinking','max_tokens','stream','model','messages'):
            value=body();value.pop(key)
            with self.subTest(missing=key),self.assertRaisesRegex(text.DeepSeekTextError,'ds_text_request_denied'):self.encode(value)
        for change in ({'model':'deepseek-v4-flash'},{'model':'deepseek-v4-pro'},
                       {'thinking':{'type':'enabled'}},{'thinking':{'type':'disabled','effort':'high'}},
                       {'thinking':None},{'stream':True},{'stream':0},{'max_tokens':True},{'max_tokens':'64'},
                       {'max_tokens':0},{'max_tokens':32769}):
            with self.subTest(change=change),self.assertRaises(text.DeepSeekTextError):self.encode(body()|change)

    def test_sampling_range_bool_nan_infinity_and_unknown_fields(self):
        for field,values in {'temperature':[True,-.1,2.1,float('nan'),float('inf')],
                             'top_p':[-.1,1.1,False],'frequency_penalty':[-2.1,2.1],
                             'presence_penalty':[-2.1,2.1]}.items():
            for value in values:
                with self.subTest(field=field,value=value),self.assertRaises(text.DeepSeekTextError):self.encode(body()|{field:value})
        for field in ('tools','tool_choice','parallel_tool_calls','headers','retry_limit','base_url','reasoning_effort','extra_body'):
            with self.subTest(field=field),self.assertRaises(text.DeepSeekTextError):self.encode(body()|{field:None})

    def test_top_p_open_lower_bound_rejects_zero_and_invalid_values(self):
        for value in (0,0.0,-0.0,-1e-300,-1,1.0000000000000002,True,False,None,'0.9',
                      [],{},float('nan'),float('inf'),float('-inf'),10**1000):
            with self.subTest(value=value),self.assertRaisesRegex(text.DeepSeekTextError,'^ds_text_request_denied$'):
                self.encode(body()|{'top_p':value})

    def test_positive_top_p_preserves_exact_value_type_and_nonthinking_request(self):
        for value in (5e-324,1e-300,.1,.95,1,1.0):
            sample=body()|{'top_p':value};before=frozen._bounded_json_bytes(sample)
            with self.subTest(value=value):
                raw=self.encode(sample);parsed=json.loads(raw)
                self.assertEqual(raw,before)
                self.assertEqual(parsed['top_p'],value)
                self.assertIs(type(parsed['top_p']),type(value))
                self.assertEqual(parsed['thinking'],{'type':'disabled'})
                self.assertEqual(frozen._bounded_json_bytes(sample),before)

    def test_omitted_top_p_stays_absent_and_other_sampling_zero_bounds_remain_valid(self):
        sample=body();sample.pop('top_p')
        for field in ('temperature','frequency_penalty','presence_penalty'):sample[field]=0
        raw=self.encode(sample)
        self.assertEqual(raw,frozen._bounded_json_bytes(sample))
        self.assertNotIn('top_p',json.loads(raw))
        for field in ('temperature','frequency_penalty','presence_penalty'):
            self.assertEqual(json.loads(raw)[field],0)

    def test_messages_are_plain_text_only_and_bounded(self):
        for messages in ([],[{'role':'tool','content':'x'}],[{'role':'user','content':[{'type':'text','text':'x'}]}],
                         [{'role':'assistant','content':None}],[{'role':'assistant','content':'x','reasoning_content':'secret'}],
                         [{'role':'user','content':'x','name':'extra'}],[{'role':'user','content':'\ud800'}],
                         [{'role':'user','content':'x'}]*33,[{'role':'user','content':'x'*16384}]):
            with self.subTest(count=len(messages)),self.assertRaises(text.DeepSeekTextError):self.encode(body()|{'messages':messages})

    def test_response_cache_is_prompt_breakdown_not_extra_charge(self):
        result=self.decode()
        self.assertEqual(result['usage'],dict(prompt_tokens=10,completion_tokens=2,total_tokens=12))
        self.assertEqual((result['cacheHitTokens'],result['cacheMissTokens']),(4,6))
        self.assertEqual(result['content'],'合成回复🐳');self.assertEqual(result['finishReason'],'stop')
        self.assertFalse(result['truncated'])
        for key in ('providerAuthenticated','billingSettled','goalVerified'):self.assertIs(result[key],False)
        self.assertEqual(result['requestHash'],hashlib.sha256(self.encode()).hexdigest())
        self.assertEqual(result['responseHash'],hashlib.sha256(dump(response())).hexdigest())

    def test_optional_cache_absence_is_unknown_breakdown_not_zero(self):
        value=response();value['usage']={k:value['usage'][k] for k in ('prompt_tokens','completion_tokens','total_tokens')}
        result=self.decode(value)
        self.assertIsNone(result['cacheHitTokens']);self.assertIsNone(result['cacheMissTokens'])
        self.assertEqual(result['usage']['total_tokens'],12)

    def test_empty_nonreasoning_fields_and_text_are_accepted_without_success_claim(self):
        value=response();value['choices'][0]['message'].update(content='',reasoning_content=None,tool_calls=[])
        result=self.decode(value);self.assertEqual(result['content'],'');self.assertFalse(result['goalVerified'])

    def test_length_returns_truncated_text_and_valid_usage_without_auto_continue(self):
        value=response();value['choices'][0]['finish_reason']='length'
        result=self.decode(value);self.assertTrue(result['truncated']);self.assertFalse(result['goalVerified'])
        self.assertFalse(result['billingSettled']);self.assertEqual(result['usage']['total_tokens'],12)

    def test_response_shape_model_role_choices_finish_and_unknown_fields_rejected(self):
        changes=[{'model':'deepseek-v4-pro'},{'object':'chat.completion.chunk'},{'choices':[]},
                 {'choices':response()['choices']*2},{'id':''},{'id':'bad\nidentifier'},{'created':True},
                 {'system_fingerprint':{}},{'debug':'PRIVATE_RESPONSE'}]
        for change in changes:
            with self.subTest(change=list(change)),self.assertRaises(text.DeepSeekTextError):self.decode(response()|change)
        for field,value in [('index',True),('index',1),('finish_reason','tool_calls'),('finish_reason','content_filter'),('logprobs',{})]:
            sample=response();sample['choices'][0][field]=value
            with self.subTest(field=field),self.assertRaises(text.DeepSeekTextError):self.decode(sample)
        for change in ({'role':'user'},{'content':None},{'content':[]},{'reasoning_content':'hidden reasoning'},
                       {'tool_calls':[{'id':'owned'}]},{'refusal':'x'}):
            sample=response();sample['choices'][0]['message'].update(change)
            with self.subTest(change=list(change)),self.assertRaises(text.DeepSeekTextError):self.decode(sample)

    def test_bad_usage_never_becomes_zero_or_a_settlement_receipt(self):
        variants=[None,{},dict(prompt_tokens=True,completion_tokens=2,total_tokens=3),
            dict(prompt_tokens=10,completion_tokens=-1,total_tokens=9),
            dict(prompt_tokens=10,completion_tokens=2,total_tokens=11),
            dict(prompt_tokens=10,completion_tokens=65,total_tokens=75),
            response()['usage']|{'prompt_cache_miss_tokens':7},response()['usage']|{'prompt_cache_hit_tokens':True},
            response()['usage']|{'prompt_tokens_details':{'cached_tokens':3}},
            response()['usage']|{'completion_tokens_details':{'reasoning_tokens':1}}]
        one=response()['usage'];one.pop('prompt_cache_miss_tokens');variants.append(one)
        for usage in variants:
            with self.subTest(usage=usage),self.assertRaisesRegex(text.DeepSeekTextError,'ds_text_response_unproven'):
                self.decode(response()|{'usage':usage})

    def test_strict_json_duplicate_keys_bad_unicode_nonfinite_and_response_size(self):
        valid=dump(response())
        samples=[valid.replace(b'"owned-response-1"',b'"one","id":"two"'),
            valid.replace(b'"created":1700000000',b'"created":NaN'),
            valid.replace(b'"created":1700000000',b'"created":1e999'),b'\xff',b'',
            valid.replace(b'"owned-response-1"',b'"\\ud800"'),b'{"error":"PRIVATE_RESPONSE"}',
            b'['*1500+b']'*1500,dump(response()).replace(b'"total_tokens":12',b'"total_tokens":12,"total_tokens":12')]
        for raw in samples:
            with self.subTest(size=len(raw)),self.assertRaisesRegex(text.DeepSeekTextError,'^ds_text_response_unproven$'):
                text.decode_text_response(enabled=True,request=self.encode(),response=raw,status_code=200)

    def test_valid_request_and_response_exact_byte_caps_and_one_over(self):
        value=body();value['messages'][1]['content']=''
        value['messages'][1]['content']='x'*(16384-len(self.encode(value)))
        self.assertEqual(len(self.encode(value)),16384)
        value['messages'][1]['content']+='x'
        with self.assertRaises(text.DeepSeekTextError):self.encode(value)
        sample=response();sample['choices'][0]['message']['content']=''
        sample['choices'][0]['message']['content']='x'*(32768-len(dump(sample)))
        self.assertEqual(len(dump(sample)),32768);self.assertEqual(len(self.decode(sample)['content']),len(sample['choices'][0]['message']['content']))
        sample['choices'][0]['message']['content']+='x'
        self.assertEqual(len(dump(sample)),32769)
        with self.assertRaises(text.DeepSeekTextError):self.decode(sample)

    def test_request_correlation_rejects_noncanonical_or_mutable_request_bytes(self):
        for request in (bytearray(self.encode()),self.encode()+b' ',dump(body()),b'{}',b'[]'):
            with self.subTest(kind=type(request).__name__),self.assertRaises(text.DeepSeekTextError):
                text.decode_text_response(enabled=True,request=request,response=dump(response()),status_code=200)

    def test_http_errors_rejected_even_with_success_shaped_json(self):
        for status in (None,True,'200',201,302,400,429,500):
            with self.subTest(status=status),self.assertRaises(text.DeepSeekTextError):
                text.decode_text_response(enabled=True,request=self.encode(),response=dump(response()),status_code=status)

    def test_old_freezer_and_meter_still_refuse_real_thinking_request(self):
        with self.assertRaises(frozen.FrozenSendError):frozen.freeze_request(enabled=True,body=body())
        with self.assertRaises(meter.RequestMeterError):meter._measure(body())
        self.assertFalse(text.contract_status()['trustedInputBoundAvailable'])
        self.assertFalse(text.contract_status()['httpDispatchImplemented'])

    def test_codec_has_no_io_sender_budget_configuration_or_statistics_imports(self):
        tree=ast.parse((Path(__file__).parent/'core/llm_deepseek_text.py').read_text('utf-8'))
        imports=[n.module or '' for n in ast.walk(tree) if isinstance(n,ast.ImportFrom)]
        imports += [a.name for n in ast.walk(tree) if isinstance(n,ast.Import) for a in n.names]
        self.assertEqual(set(imports),{'hashlib','json','math','llm_frozen_send'})

    def test_parse_replay_and_different_request_hash_never_issue_authority(self):
        first=self.decode();second=self.decode();other=body();other['messages'][1]['content']='different owned request'
        other_raw=self.encode(other)
        third=text.decode_text_response(enabled=True,request=other_raw,response=dump(response()),status_code=200)
        self.assertEqual(first,second);self.assertNotEqual(first['requestHash'],third['requestHash'])
        for result in (first,second,third):
            self.assertFalse(result['providerAuthenticated']);self.assertFalse(result['billingSettled'])

    def test_zero_usage_is_only_shape_valid_not_proven_zero_billing(self):
        value=response();value['usage']=dict(prompt_tokens=0,completion_tokens=0,total_tokens=0)
        result=self.decode(value);self.assertEqual(result['usage']['total_tokens'],0)
        self.assertFalse(result['billingSettled']);self.assertFalse(result['providerAuthenticated'])


class MockProtocolTests(unittest.IsolatedAsyncioTestCase):
    async def test_exact_encoded_bytes_one_owned_http_and_untrusted_response(self):
        original=body();raw=text.encode_text_request(enabled=True,body=original);entries=[]
        async def handle(request):
            entries.append(dict(bodyHash=hashlib.sha256(request.content).hexdigest(),size=len(request.content)))
            self.assertEqual(request.content,raw);self.assertNotIn('authorization',request.headers)
            self.assertEqual(json.loads(request.content)['thinking'],{'type':'disabled'})
            return httpx.Response(200,json=response())
        original['messages'][1]['content']='mutated after freeze'
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle),trust_env=False,follow_redirects=False) as client:
            actual=await client.post('https://owned-ds-protocol.invalid/chat/completions',content=raw)
        result=text.decode_text_response(enabled=True,request=raw,response=actual.content,status_code=actual.status_code)
        self.assertEqual(len(entries),1);self.assertEqual(result['requestHash'],entries[0]['bodyHash'])
        self.assertFalse(result['providerAuthenticated']);self.assertFalse(result['billingSettled'])
        print(json.dumps(dict(ownedDsProtocol=True,mockHttpEntries=len(entries),entries=entries,
            requestHash=result['requestHash'],usage=result['usage'],contentReturned=True,realNetwork=False,
            productionReady=False,httpDispatchImplemented=False)))

    async def test_mock_http_error_and_bad_usage_remain_single_entry_without_retry(self):
        raw=text.encode_text_request(enabled=True,body=body())
        for status,bad in [(302,False),(400,False),(429,False),(500,False),(200,True)]:
            entries=[]
            async def handle(request):
                entries.append(hashlib.sha256(request.content).hexdigest())
                value=response()
                if bad:value['usage']['total_tokens']=999
                return httpx.Response(status,json=value,headers={'location':'https://must-not-follow.invalid'})
            async with httpx.AsyncClient(transport=httpx.MockTransport(handle),trust_env=False,follow_redirects=False) as client:
                actual=await client.post('https://owned-ds-protocol.invalid/chat/completions',content=raw)
            with self.subTest(status=status,bad=bad),self.assertRaises(text.DeepSeekTextError):
                text.decode_text_response(enabled=True,request=raw,response=actual.content,status_code=actual.status_code)
            self.assertEqual(len(entries),1);self.assertTrue(client.is_closed)

    async def test_actual_mock_transport_timeout_loss_and_cancel_close_owned_client(self):
        raw=text.encode_text_request(enabled=True,body=body())
        for error in (httpx.ReadTimeout('OWNED_PRIVATE'),httpx.ConnectError('OWNED_PRIVATE')):
            entries=[]
            async def handle(request):entries.append(request);raise error
            async with httpx.AsyncClient(transport=httpx.MockTransport(handle),trust_env=False,follow_redirects=False) as client:
                with self.assertRaises(type(error)):
                    await client.post('https://owned-ds-protocol.invalid/chat/completions',content=raw)
            self.assertEqual(len(entries),1);self.assertTrue(client.is_closed)
        entered=asyncio.Event();entries=[]
        async def delayed(request):
            entries.append(request);entered.set();await asyncio.Future()
        client=httpx.AsyncClient(transport=httpx.MockTransport(delayed),trust_env=False,follow_redirects=False)
        async def exchange():
            async with client:await client.post('https://owned-ds-protocol.invalid/chat/completions',content=raw)
        task=asyncio.create_task(exchange());await asyncio.wait_for(entered.wait(),1);task.cancel()
        with self.assertRaises(asyncio.CancelledError):await task
        self.assertEqual(len(entries),1);self.assertTrue(client.is_closed)

    async def test_real_profile_refused_before_original_budget_or_sender(self):
        from core import local_agent_acceptance as admission
        with patch.object(admission,'_BOOTS',set()):
            h=RootHarness();self.addAsyncCleanup(h.shutdown);await h.accept();await h.admit()
            payload=h.payload();payload['body']=body()
            try:result=await h.rpc('execute',payload)
            except ValueError:result=None
            self.assertEqual(h.calls,0);self.assertEqual(h.parents[0][0].requests,0)
            self.assertEqual(h.ledger.snapshot()['attempts'],0)
            self.assertFalse(result is not None and result.get('code')=='accepted')
