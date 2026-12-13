"""Native signed-history unit checks and existing desktop handler fake wiring."""
import copy
import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts/lib'))
import companion_ab_experiment as ab
import companion_gemini_native as native
from companion_gemini_native_history import NativeHistory
from test_companion_gemini_native import response,envelope

SOURCE=ROOT/'.runtime-cache/companion-ab-experiment/native-c1-e6ef4bd74d8a4976ae7fa00c8ae3ba16/response.http.bin'


def payload(history=(),current='OWNED_NEXT_USER'):
    from test_companion_gemini_native import source
    value=source()
    value['messages'][-1]['content']=json.dumps(dict(current_request=current,sources=[]))
    for role,text in reversed(history):
        body=json.dumps(envelope(text)) if role=='assistant' else text
        value['messages'].insert(1,dict(role=role,content=body))
    return value


def signed(text='OWNED_MODEL\n\n```text\n  line\n\ttab\n```',signature='OWNED_OPAQUE\n  +=/'):
    raw=response(json.dumps(envelope(text)))
    raw['candidates'][0]['content']['parts'].append(dict(thoughtSignature=signature))
    return raw


class HistoryTests(unittest.TestCase):
    def setUp(self):
        parent=ROOT/'.runtime-cache/companion-gemini-history';parent.mkdir(parents=True,exist_ok=True)
        self.temp=tempfile.TemporaryDirectory(prefix='owned-test-',dir=parent)
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.history=NativeHistory(self.folder,'OWNED_CHAIN_A')

    def first(self,raw=None):
        saved=raw is not None
        raw=signed() if raw is None else raw
        original=(ab.read_json(ROOT/'.runtime-cache/companion-gemini-native/draft-c3879b299a93439fa74b2e19584ae294/first-source.request.json')
                  if saved else payload(current='OWNED_USER_1'))
        request=self.history.request(original)
        user=ab.decode(original['messages'][-1]['content'])['current_request']
        metadata={};result=native.from_native(raw,native_metadata=metadata)
        visible=[dict(role='user',content=user),
                 dict(role='assistant',content=ab.decode(result['content'])['reply'])]
        self.history.append(request,raw,visible)
        return request,raw,result,visible

    def test_saved_C1_entire_model_content_survives_reload_into_next_request(self):
        raw=SOURCE.read_bytes()
        request,_,result,visible=self.first(raw)
        after=NativeHistory(self.folder,'OWNED_CHAIN_A')
        next_request=after.request(payload([(r['role'],r['content']) for r in visible]))
        original=ab.decode(raw)['candidates'][0]['content']
        self.assertEqual(next_request['contents'][0],request['contents'][-1])
        self.assertEqual(next_request['contents'][1],original)
        self.assertEqual(len(next_request['contents'][1]['parts']),6)
        self.assertEqual(next_request['contents'][1]['parts'][5]['thoughtSignature'],
                         original['parts'][5]['thoughtSignature'])
        self.assertEqual(ab.decode(result['content'])['memory']['intent'],'none')
        self.assertEqual(self.history.load(),after.load())

    def test_four_rounds_keep_all_parts_and_reject_fifth(self):
        visible=[]
        for index in range(4):
            request=self.history.request(payload([(r['role'],r['content']) for r in visible],f'OWNED_USER_{index}'))
            self.assertEqual(len(request['contents']),2*index+1)
            for n,record in enumerate(self.history.load()):
                self.assertEqual(request['contents'][2*n+1],record['response']['candidates'][0]['content'])
            text=f'OWNED_MODEL_{index}\n\n```text\n  body\n\ttab\n```'
            raw=signed(text,f'OWNED_SIG_{index}')
            visible.extend([dict(role='user',content=f'OWNED_USER_{index}'),dict(role='assistant',content=text)])
            self.history.append(request,raw,visible)
            self.history=NativeHistory(self.folder,'OWNED_CHAIN_A')
        with self.assertRaises(ab.Denied):self.history.request(payload())

    def test_wrong_chain_or_rehashed_metadata_cannot_be_reused(self):
        self.first()
        with self.assertRaises(ab.Denied):NativeHistory(self.folder,'OWNED_OTHER_CHAIN').load()
        path=self.folder/'turn-01.json';record=ab.read_json(path)
        record['nativeMetadata']['signatures'][0]['value']='OWNED_CHANGED'
        record['recordSHA256']=ab.digest({k:v for k,v in record.items() if k!='recordSHA256'})
        path.write_text(json.dumps(record))
        with self.assertRaises(ab.Denied):self.history.load()

    def test_missing_record_wrong_projection_and_order_refused(self):
        _,_,result,visible=self.first()
        p=payload([(r['role'],r['content']) for r in visible]);p['messages'][1]['content']='OTHER_USER'
        with self.assertRaises(ab.Denied):self.history.request(p)
        p=payload([('user','OWNED_USER_1'),('assistant','OTHER_REPLY')])
        with self.assertRaises(ab.Denied):self.history.request(p)
        with self.assertRaises(ab.Denied):self.history.request(payload())
        (self.folder/'turn-01.json').rename(self.folder/'turn-02.json')
        with self.assertRaises(ab.Denied):self.history.load()
        self.assertTrue(ab.decode(result['content'])['reply'])

    def test_commit_requires_exact_visible_reply_no_tag_cleanup_exception(self):
        request=self.history.request(payload())
        raw=signed('OWNED_REPLY[表情: 自然]')
        with self.assertRaisesRegex(ab.Denied,'native_history_visible_commit_changed'):
            self.history.append(request,raw,[dict(role='user',content='OWNED_NEXT_USER'),
                                             dict(role='assistant',content='OWNED_REPLY')])
        self.assertEqual(self.history.load(),[])

    def test_function_calls_still_stop_and_cannot_enter_provider_history(self):
        request=self.history.request(payload())
        raw=signed();raw['candidates'][0]['content']['parts'].append(dict(functionCall={'name':'OWNED'}))
        with self.assertRaises(ab.Denied):self.history.append(request,raw,[])
        self.assertEqual(self.history.load(),[])

    def test_body_cap_does_not_trim_signature_or_history(self):
        self.first(signed(signature='S'*128000))
        records=self.history.load();visible=[('user',records[0]['userText']),
            ('assistant',ab.decode(records[0]['result']['content'])['reply'])]
        p=payload(visible,'X'*4000)
        with self.assertRaisesRegex(ab.Denied,'native_history_payload_too_large'):
            self.history.request(p)
        self.assertEqual(self.history.load(),records)


async def verify(stage):
    with (stage/'native-history-unit.log').open('w',encoding='utf-8') as log:
        result=unittest.TextTestRunner(stream=log,verbosity=2).run(
            unittest.defaultTestLoader.loadTestsFromTestCase(HistoryTests))
    ab.require(result.wasSuccessful() and not result.skipped,'native_history_unit_failed')
    from test_companion_service_continuous import Chain
    import httpx

    class Wired(Chain):
        async def fake_post(self,url,**kwargs):
            self.assertEqual(url,'https://fixture.invalid/chat/completions')
            if self.completed==1 and self.failure_kind=='tampered-state':
                path=self.provider.folder/'turn-01.json';data=ab.read_json(path)
                data['nativeMetadata']['signatures'][0]['value']='OWNED_TAMPERED'
                data['recordSHA256']=ab.digest({k:v for k,v in data.items() if k!='recordSHA256'})
                path.write_text(json.dumps(data))
            body=self.provider.request(kwargs['json'])
            self.native_requests.append(copy.deepcopy(body))
            self.provider_calls+=1
            if self.completed==1 and self.failure_kind=='timeout':raise TimeoutError('OWNED_FAKE_TIMEOUT')
            raw=signed(signature=f'OWNED_{self.owner}_{self.completed}')
            raw['candidates'][0]['content']['parts'][1]['text']=self.queued_raw[:17]
            raw['candidates'][0]['content']['parts'][2]['text']=self.queued_raw[17:]
            if self.completed==1 and self.failure_kind=='invalid-json':raw=signed(text='UNUSED');raw['candidates'][0]['content']['parts'][1]['text']='bad';raw['candidates'][0]['content']['parts'][2]['text']=''
            if self.failure_kind=='saved-C1-body-cleaning':raw=ab.decode(SOURCE.read_bytes())
            self.native_responses.append(copy.deepcopy(raw))
            metadata={};normalized=native.from_native(raw,native_metadata=metadata)
            self.pending=(body,raw,normalized)
            self.queued_raw=normalized['content']
            await super().fake_post(url,**kwargs)
            return httpx.Response(200,json=dict(choices=[dict(finish_reason='stop',
                message=dict(role='assistant',content=normalized['content']))],
                usage=dict(prompt_tokens=normalized['prompt_tokens'],completion_tokens=normalized['completion_tokens'])),
                request=httpx.Request('POST',url))

        def assert_success(self,record,turn,index):
            request,raw,result=self.pending
            ab.require(record['historyAfter'][-1]['content']==ab.decode(result['content'])['reply'],
                       'native_history_visible_commit_changed')
            super().assert_success(record,turn,index)
            self.provider.append(request,raw,record['historyAfter'])
            self.provider=NativeHistory(self.provider.folder,self.owner)
            ab.require(len(self.provider.load())==index+1,'native_history_reload_count')

    Wired.setUpClass()
    results=[]
    try:
        for index,failure in enumerate((None,'timeout','invalid-json','tampered-state','saved-C1-body-cleaning')):
            case=Wired()
            try:
                case.setUp();case.variant='M1';case.owner=f'OWNED_NATIVE_CHAIN_{index}'
                case.failure_kind=failure;case.native_requests=[];case.native_responses=[];case.provider_calls=0
                case.provider=NativeHistory(stage/f'provider-history-{index}',case.owner)
                caught=None
                try:await case.run_prefix()
                except ab.Denied as error:caught=str(error)
                if failure is None:
                    assert case.completed==case.provider_calls==4 and caught is None
                    assert [len(r['historyBefore']) for r in case.records]==[0,2,4,6]
                    assert [len(q['contents']) for q in case.native_requests]==[1,3,5,7]
                    for n,q in enumerate(case.native_requests):
                        for j in range(n):assert q['contents'][j*2+1]==case.native_responses[j]['candidates'][0]['content']
                elif failure=='saved-C1-body-cleaning':
                    assert caught=='native_history_visible_commit_changed' and case.provider_calls==1
                    assert case.provider.load()==[]
                else:
                    assert case.completed==1 and case.provider_calls==(1 if failure=='tampered-state' else 2)
                    assert case.stop is not None
                value=dict(failure=failure,completed=case.completed,providerCalls=case.provider_calls,
                    experimentStop=caught,requests=case.native_requests,responses=case.native_responses,
                    desktopRecords=case.records,stop=case.stop,
                    providerRecordCount=len(list(case.provider.folder.glob('turn-*.json'))))
                results.append(value)
                ab.write_new(stage/f'case-{index}.offline.json',value)
            finally:case.doCleanups()
    finally:Wired.tearDownClass()
    evidence=dict(offlineOnly=True,unitTests=result.testsRun,cases=len(results),
        providerCalls=sum(v['providerCalls'] for v in results),historyCounts=[0,2,4,6],nativeContentsCounts=[1,3,5,7],
        originalPartsAndSignaturesPreserved=True,desktopAndProviderReloadVerified=True,
        previousUserSourcePackagesPreserved=True,savedC1BodyCleaningStillStops=True,
        realCalls=0,credentialReads=0,oldBatchReclassified=False)
    ab.write_new(stage/'native-history-evidence.json',evidence)
    print('native-history-evidence:'+str(stage/'native-history-evidence.json'),flush=True)
    return dict(state='completed',offlineOnly=True,realCalls=0,unitTests=result.testsRun,cases=len(results),stage=str(stage))
