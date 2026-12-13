"""Offline transport/binding proofs. Every key and response here is synthetic."""
import copy
import json
from pathlib import Path
import unittest
from unittest.mock import patch
import uuid

import companion_ab_experiment as ab
import companion_on1_modes_budget as budget
import companion_on1_modes_entry as entry

ROOT=None
OWNED_ROOT=None
KEY='fixture-key-not-a-real-credential'
THOUGHT='FIXTURE_PRIVATE_REASONING_NOT_FOR_EXPORT'


def raw(*,mode='off',p=32768,c=16384):
    message=dict(role='assistant',content='FIXTURE TRANSPORT ONLY\n    preserve indentation\n\nend')
    if mode=='high':message['reasoning_content']=THOUGHT
    return json.dumps(dict(model=budget.MODEL,system_fingerprint='fp_fixture',
        choices=[dict(finish_reason='stop',message=message)],
        usage=dict(prompt_tokens=p,completion_tokens=c,total_tokens=p+c,
                   completion_tokens_details=dict(reasoning_tokens=2 if mode=='high' else 0))))


class EntryTests(unittest.TestCase):
    def setUp(self):
        self.case=Path(OWNED_ROOT)/('entry-'+uuid.uuid4().hex);self.case.mkdir()
        self.folder=self.case/'run';self.jobs=entry.prepare(ROOT,self.folder)
        self.grant=entry.proposed_grant(ROOT,self.folder,fixture=True)
        ab.write_new(self.folder/'grant.json',self.grant)
        self.now=entry.START+1;self.calls=[];self.reads=0;self.gets=0

    def reader(self):
        self.reads+=1
        return KEY,dict(provider='fixture',selectedCredentialField='fixture')

    def currency(self,key):
        self.assertEqual(key,KEY);self.gets+=1
        return json.dumps(dict(balance_infos=[dict(currency='CNY',total_balance='PRIVATE_ASSET_FIXTURE')]))

    def post(self,payload,key):
        self.assertEqual(key,KEY);self.calls.append(copy.deepcopy(payload))
        self.assertTrue(budget.replay(self.folder)['pendingOrStopped'])
        return raw(mode=budget.request_mode(payload,entry.OUTPUT))

    def run_batch(self,**kwargs):
        return entry.run(ROOT,self.folder,fixture=True,reader=self.reader,
                         currency_get=kwargs.pop('currency_get',self.currency),
                         post=kwargs.pop('post',self.post),clock=lambda:self.now,**kwargs)

    def test_projection_changes_only_cap_from_old_8192_and_preserves_order(self):
        old=ab.read_json(Path(ROOT)/entry.SOURCE)
        for new,before in zip(self.jobs,old):
            request=copy.deepcopy(before['request']);request['max_tokens']=16384
            self.assertEqual(new['request'],request)
        self.assertEqual([budget.request_mode(j['request'],16384) for j in self.jobs],['off']*12+['high']*12)
        self.assertEqual(budget.limits(16384),dict(output=16384,good=196608,unknown=2228224,
            mathematical=6750208,ceiling=6760000))
        self.assertEqual(budget.limits()['mathematical'],5177344)

    def test_all_24_single_key_single_currency_complete_visible_only(self):
        receipt=self.run_batch()
        self.assertEqual((receipt['attempts'],receipt['completed'],self.reads,self.gets,len(self.calls)),(24,24,1,1,24))
        self.assertEqual(receipt['budget']['verifiedUpperMicrounits'],4718592)
        items=ab.read_json(self.folder/'review/items.json')
        self.assertEqual(len(items),24)
        self.assertTrue(all(set(x)=={'label','status','currentUserMessage','completeVisibleOutput','assessment'} for x in items))
        self.assertTrue(all('\n    preserve indentation\n\n' in x['completeVisibleOutput'] for x in items))
        for path in self.folder.rglob('*'):
            if path.is_file():
                content=path.read_text(encoding='utf-8')
                self.assertNotIn(KEY,content);self.assertNotIn(THOUGHT,content)
                self.assertNotIn('PRIVATE_ASSET_FIXTURE',content)
        with self.assertRaises(ab.Denied):self.run_batch()
        self.assertEqual((self.reads,len(self.calls)),(1,24))

    def test_missing_or_wrong_grant_never_reads_key(self):
        for field,value in [('approved',False),('ceilingMicrounits',5180000),('outputCap',8192),
            ('endpoint','https://code0.ai/v1'),('maxRequests',25),('expiresAt',entry.EXPIRES+1)]:
            changed=copy.deepcopy(self.grant);changed[field]=value
            with self.assertRaises(ab.Denied):entry.validate(ROOT,self.folder,changed,self.now,fixture=True)
        (self.folder/'grant.json').unlink()
        with self.assertRaises(FileNotFoundError):self.run_batch()
        self.assertEqual((self.reads,self.gets,len(self.calls)),(0,0,0))

    def test_expired_before_start_never_reads_key_or_claims(self):
        self.now=entry.EXPIRES
        with self.assertRaises(ab.Denied):self.run_batch()
        self.assertEqual(self.reads,0);self.assertFalse((self.folder/'journal.jsonl').exists())

    def test_expiry_after_currency_prevents_any_generation(self):
        def check(key):
            result=self.currency(key);self.now=entry.EXPIRES;return result
        receipt=self.run_batch(currency_get=check)
        self.assertEqual((receipt['attempts'],self.reads,self.gets,len(self.calls)),(0,1,1,0))
        self.assertEqual(receipt['state'],'stopped_no_retry')

    def test_currency_unknown_usd_mixed_or_auth_failure_stop_before_post(self):
        bad=[{},dict(balance_infos=[]),dict(balance_infos=[dict(currency='USD')]),
             dict(balance_infos=[dict(currency='CNY'),dict(currency='USD')]),'not json']
        for value in bad:
            with self.subTest(value=value):
                self.setUp()
                receipt=self.run_batch(currency_get=lambda _:json.dumps(value) if not isinstance(value,str) else value)
                self.assertEqual((receipt['attempts'],self.reads,len(self.calls)),(0,1,0))
                self.assertFalse(receipt['currencyVerified'])
                with self.assertRaises(ab.Denied):self.run_batch()
        self.setUp()
        def denied(_):raise ab.HttpStatusDenied(dict(httpStatus=401))
        receipt=self.run_batch(currency_get=denied)
        self.assertEqual((receipt['attempts'],self.reads,len(self.calls)),(0,1,0))

    def test_effective_key_priority_and_route_whitelist(self):
        legacy,info=entry.effective_key(['IGNORE=PRIVATE\n','DEEPSEEK_API_KEY=fixture-legacy-key\n',
            'LLM_API_KEY=fixture-unused-key\n'])
        self.assertEqual((legacy,info['selectedCredentialField']),('fixture-legacy-key','DEEPSEEK_API_KEY'))
        key,info=entry.effective_key(['LLM_PROVIDER=deepseek\n','LLM_API_KEY="fixture-current-key"\n',
            'DEEPSEEK_API_KEY=fixture-legacy-key\n','LLM_BASE_URL=https://api.deepseek.com\n'])
        self.assertEqual((key,info['selectedCredentialField']),('fixture-current-key','LLM_API_KEY'))
        for line in ['LLM_PROVIDER=custom\n','DEEPSEEK_BASE_URL=https://code0.ai/v1\n',
                     'DEEPSEEK_MODEL=other-model\n','DEEPSEEK_API_KEY=$'+'{OTHER_KEY}\n']:
            with self.assertRaises(ab.Denied):entry.effective_key(['DEEPSEEK_API_KEY='+KEY+'\n',line])

    def test_first_http_failure_no_stage2_no_new_claim(self):
        def fail(payload,key):
            self.calls.append(payload);raise ab.HttpStatusDenied(dict(httpStatus=500,requestId='fixture-id'))
        receipt=self.run_batch(post=fail)
        self.assertEqual((receipt['attempts'],receipt['completed'],len(self.calls)),(1,0,1))
        self.assertEqual(receipt['budget']['heldUnknownMicrounits'],2228224)
        self.assertEqual(receipt['failure']['diagnostic']['httpStatus'],500)
        with self.assertRaises(ab.Denied):self.run_batch()
        self.assertEqual(self.reads,1)

    def test_invalid_response_stops_and_keeps_received_visible_text(self):
        for edit in ('truncated','model','usage','too_much_input','off_reasoning','bad_json'):
            self.setUp()
            def respond(payload,key):
                self.calls.append(payload);value=json.loads(raw())
                if edit=='truncated':value['choices'][0]['finish_reason']='length'
                if edit=='model':value['model']='unapproved-model'
                if edit=='usage':value.pop('usage')
                if edit=='too_much_input':value['usage'].update(prompt_tokens=32769,total_tokens=32769+16384)
                if edit=='off_reasoning':value['choices'][0]['message']['reasoning_content']=THOUGHT
                return 'invalid' if edit=='bad_json' else json.dumps(value)
            receipt=self.run_batch(post=respond)
            self.assertEqual((receipt['attempts'],receipt['completed'],len(self.calls)),(1,0,1))
            self.assertEqual(receipt['budget']['heldUnknownMicrounits'],2228224)
            self.assertEqual(sum(x['status']=='received_not_committed' for x in ab.read_json(self.folder/'review/items.json')),1)

    def test_secret_echo_redacted_and_stops_no_raw_persist(self):
        def echo(payload,key):
            self.calls.append(payload);value=json.loads(raw());value['choices'][0]['message']['content']=key
            return json.dumps(value)
        receipt=self.run_batch(post=echo)
        self.assertEqual((receipt['attempts'],receipt['completed']), (1,0))
        for path in self.folder.rglob('*'):
            if path.is_file():self.assertNotIn(KEY,path.read_text(encoding='utf-8'))

    def test_response_persist_failure_holds_unknown(self):
        original=ab.write_new
        def write(path,value):
            if Path(path).name.startswith('response-'):raise OSError('fixture storage failure')
            return original(path,value)
        with patch.object(ab,'write_new',side_effect=write):receipt=self.run_batch()
        self.assertEqual((receipt['attempts'],receipt['completed'],len(self.calls)),(1,0,1))
        self.assertEqual(receipt['budget']['heldUnknownMicrounits'],2228224)

    def test_grant_tampering_after_first_return_blocks_second(self):
        def first(payload,key):
            result=self.post(payload,key)
            changed=copy.deepcopy(self.grant);changed['approved']=False
            (self.folder/'grant.json').write_text(json.dumps(changed),encoding='utf-8')
            return result
        receipt=self.run_batch(post=first)
        self.assertEqual((receipt['attempts'],receipt['completed'],len(self.calls)),(1,1,1))
        self.assertEqual(receipt['state'],'stopped_no_retry')

    def test_16384_exception_at_every_position_uses_one_shared_bound(self):
        for position in range(24):
            folder=self.case/('budget'+str(position))
            ledger=budget.OfflineBudgetLedger(self.case,folder,'scope'+str(position),self.jobs,
                clock=lambda:self.now,expires_at=entry.EXPIRES,output_cap=16384,ceiling=6760000)
            for index,job in enumerate(self.jobs[:position+1]):
                ledger.execute(job,lambda payload:raw(mode=budget.request_mode(payload,16384),
                    p=1048576 if index==position else 32768))
            state=budget.replay(folder)
            self.assertEqual(state['attempts'],position+1)
            self.assertEqual(state['reservedExposureMicrounits'],position*196608+2228224)
            self.assertLessEqual(state['reservedExposureMicrounits'],6750208)
            with self.assertRaises(ab.Denied):ledger.execute(self.jobs[12],lambda _:self.fail('no second phase'))

    def test_timeout_disconnect_interrupt_are_single_attempts(self):
        for error in (TimeoutError('fixture'),ConnectionResetError('fixture'),KeyboardInterrupt()):
            self.setUp()
            def fail(payload,key):self.calls.append(payload);raise error
            receipt=self.run_batch(post=fail)
            self.assertEqual((receipt['attempts'],len(self.calls),self.reads),(1,1,1))
            self.assertEqual(receipt['budget']['heldUnknownMicrounits'],2228224)

    def test_real_transport_fakes_one_post_and_one_currency_get(self):
        sent=[];timeouts=[];closed=[]
        class Socket:
            def settimeout(self,value):timeouts.append(value)
        class Response:
            status=200
            def read(self,count):return b'{"balance_infos":[{"currency":"CNY"}]}'
            def getheader(self,name,default=None):return default
        class Connection:
            def __init__(self,*args,**kwargs):self.sock=Socket()
            def connect(self):pass
            def request(self,*args,**kwargs):sent.append((args,kwargs))
            def getresponse(self):return Response()
            def close(self):closed.append(True)
        addresses=[(2,1,6,'',('8.8.8.8',443))]
        with patch.object(ab.socket,'getaddrinfo',return_value=addresses),patch.object(ab.http.client,'HTTPSConnection',Connection):
            ab.post_bytes_once(entry.ENDPOINT,self.jobs[0]['request'],KEY,connect_timeout=30,read_timeout=180)
            ab.official_currency_bytes_once(KEY)
        self.assertEqual([x[0][0] for x in sent],['POST','GET'])
        self.assertEqual([x[0][1] for x in sent],['/chat/completions','/user/balance'])
        self.assertIsNone(sent[1][1]['body'])
        self.assertEqual(timeouts,[180,30]);self.assertEqual(len(closed),2)

    def test_dns_fake_ip_prevents_single_post(self):
        addresses=[(2,1,6,'',('198.18.0.1',443))]
        with patch.object(ab.socket,'getaddrinfo',return_value=addresses),patch.object(ab.http.client,'HTTPSConnection') as connect:
            with self.assertRaises(ab.Denied):ab.post_bytes_once(entry.ENDPOINT,{},KEY,read_timeout=180)
            connect.assert_not_called()
