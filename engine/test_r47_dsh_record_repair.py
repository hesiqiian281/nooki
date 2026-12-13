"""Owned native chatlog + original gateway regressions; no DSH or real model."""
import copy
import hashlib
import unittest
from unittest.mock import patch
from test_desktop_relation import Fixture,A,B,SCOPE
from test_shared_dsh_records import ReadonlyRecordChecks
from core import chatlog,config,desktop_chat_input as received,desktop_relation as dr
from core import desktop_chat_recall,jsonstore,personas,relation,memory,r24_work_history as work

TEXT='帮我确认一下企鹅客户端是否还在后台。\n保留这一行原话。'
SUMMARY='检查完成：没有发现 QQ 正在运行。'


class CommittedHistory:
    def seed(self,rid='source-1',text=TEXT,pid=A,source_proof=True,user_meta_extra=None):
        scope='desktop:local-user:persona:'+pid
        if pid!=A and personas.binding_of(scope).get('id')!=pid:
            personas.bind(scope,pid,drop_history=False)
        identity=dr.capture(scope)
        uid=received.message_id(scope,rid)
        aid=hashlib.sha256(('owned-assistant\0'+scope+'\0'+rid).encode()).hexdigest()[:32]
        digest=hashlib.sha256((rid+'\0'+text).encode()).hexdigest()
        received.receive(scope,uid,digest,text)
        reply='这项检查需要你在电脑上批准。'
        result={'ok':True,'text':reply,'mode':'hybrid','message_id':aid,'user_message_id':uid}
        user_meta={'desktop_message_id':uid}
        if source_proof is True:user_meta['desktop_memory_source']='eligible:'+rid
        elif isinstance(source_proof,str):user_meta['desktop_memory_source']=source_proof
        user_meta.update(user_meta_extra or {})
        dr.commit(identity,'hybrid',reply,rid,digest,result,valid_reply=True,user_text=text,history_turn=[
            {'role':'user','content':text,'meta':user_meta},
            {'role':'assistant','content':reply,'meta':{'desktop_message_id':aid}}])
        dr.recover_history(scope,rid,digest)
        return uid

    def rows(self,scope=SCOPE):
        return chatlog._load()[scope]['messages']

    def append_natural(self,rid='source-1',text=TEXT,summary=SUMMARY,pid=A):
        return work.append_verified(pid,text,summary,rid,natural_source_required=True)


class HistoryRecordChecks(CommittedHistory,Fixture,unittest.TestCase):
    def setUp(self):
        Fixture.setUp(self)
        self.stack.enter_context(patch.object(config,'CHATLOG_ENABLED',True))

    def test_natural_reuses_committed_user_and_preserves_full_original(self):
        uid=self.seed();before=copy.deepcopy(self.rows())
        result=self.append_natural()
        self.assertEqual(result['user_message_id'],uid)
        self.assertEqual(self.rows()[:2],before)
        self.assertEqual(len(self.rows()),3)
        self.assertEqual(sum(r['role']=='user' for r in self.rows()),1)
        self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)
        chatlog.flush();chatlog.reload()
        self.assertEqual(self.rows()[:2],before)
        self.assertEqual(self.rows()[2]['content'],SUMMARY)
        self.assertEqual(sum(r['role']=='user' for r in chatlog.recent(SCOPE,for_model=True)),1)

    def test_same_request_replay_after_reload_adds_nothing(self):
        self.seed();first=self.append_natural();before=copy.deepcopy(chatlog._load())
        chatlog.reload()
        with patch.object(jsonstore,'dump',wraps=jsonstore.dump) as saved:
            second=self.append_natural()
        self.assertEqual(first,second)
        self.assertEqual(chatlog._load(),before)
        saved.assert_not_called()

    def test_identical_text_with_a_new_request_is_not_deduplicated(self):
        one=self.seed('source-1');self.append_natural('source-1')
        two=self.seed('source-2');self.append_natural('source-2')
        self.assertNotEqual(one,two)
        self.assertEqual([r['content'] for r in self.rows() if r['role']=='user'],[TEXT,TEXT])
        self.assertEqual(chatlog._load()[SCOPE]['user_turns'],2)
        self.assertEqual(len(self.rows()),6)

    def test_exact_request_text_scope_and_binding_are_required(self):
        self.seed();before=copy.deepcopy(chatlog._load())
        for args in ({'text':TEXT+'变更'},{'rid':'different-request'},{'pid':B}):
            with self.subTest(args=args),self.assertRaises(ValueError):self.append_natural(**args)
            self.assertEqual(chatlog._load(),before)
        personas.bind(SCOPE,B,drop_history=False)
        with self.assertRaisesRegex(ValueError,'source_changed'):self.append_natural()
        self.assertEqual(personas.binding_of(SCOPE)['id'],B)
        self.assertEqual(chatlog._load(),before)

    def test_two_roles_keep_same_text_and_request_in_their_own_history(self):
        uid_a=self.seed('same-request',pid=A);uid_b=self.seed('same-request',pid=B)
        result_a=self.append_natural('same-request',pid=A)
        result_b=self.append_natural('same-request',pid=B)
        self.assertEqual(result_a['user_message_id'],uid_a);self.assertEqual(result_b['user_message_id'],uid_b)
        self.assertNotEqual(uid_a,uid_b);self.assertNotEqual(result_a['message_id'],result_b['message_id'])
        for pid in (A,B):
            scope='desktop:local-user:persona:'+pid
            self.assertEqual(chatlog._load()[scope]['user_turns'],1)
            self.assertEqual(len(self.rows(scope)),3)

    def test_actual_recall_and_clear_tombstone_do_not_restore_source(self):
        uid=self.seed()
        desktop_chat_recall.recall(SCOPE,uid,mode='hybrid')
        before=copy.deepcopy(chatlog._load())
        with self.assertRaisesRegex(ValueError,'source_changed'):self.append_natural()
        self.assertEqual(chatlog._load(),before)
        chatlog.clear(SCOPE)
        self.assertIn(uid,chatlog.recall_tombstones(chatlog._load()[SCOPE]))
        with self.assertRaises(ValueError):self.append_natural()
        self.assertEqual(len(self.rows()),0)

    def test_untrusted_pending_quoted_or_attached_source_is_not_reused(self):
        self.seed();before=copy.deepcopy(chatlog._load())
        invalid=[{'desktop_memory_source':'untrusted'},{'desktop_memory_source':'eligible:other'},
            {'desktop_input_pending':'digest'},{'desktop_quote_id':'quoted'},
            {'desktop_media_ids':'media'},{'desktop_attachment_ids':'file'},
            {'desktop_user_parts':'batch'}]
        for extra in invalid:
            chatlog._cache=copy.deepcopy(before)
            self.rows()[0]['meta'].update(extra)
            original=copy.deepcopy(chatlog._load())
            with self.subTest(extra=extra),self.assertRaises(ValueError):self.append_natural()
            self.assertEqual(chatlog._load(),original)

    def test_failed_natural_save_rolls_back_without_losing_original(self):
        self.seed();before=copy.deepcopy(chatlog._load());disk=chatlog.FILE.read_bytes()
        with patch.object(jsonstore,'dump',side_effect=OSError('owned chatlog write failure')):
            with self.assertRaises(OSError):self.append_natural()
        self.assertEqual(chatlog._load(),before)
        self.assertEqual(chatlog.FILE.read_bytes(),disk)
        chatlog.reload();self.assertEqual(chatlog._load(),before)

    def test_legacy_direct_entry_keeps_its_pair_and_request_dedup(self):
        first=work.append_verified(A,TEXT,SUMMARY,'legacy-1')
        self.assertEqual(len(self.rows()),2);self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)
        self.assertEqual(first,work.append_verified(A,TEXT,SUMMARY,'legacy-1'))
        work.append_verified(A,TEXT,SUMMARY,'legacy-2')
        self.assertEqual(len(self.rows()),4);self.assertEqual(chatlog._load()[SCOPE]['user_turns'],2)

    def test_history_disabled_does_not_create_a_fake_natural_source(self):
        self.seed();before=copy.deepcopy(chatlog._load())
        with patch.object(config,'CHATLOG_ENABLED',False):
            with self.assertRaises(ValueError):self.append_natural()
            self.assertIn('history_warning',work.append_verified(A,TEXT,SUMMARY,'legacy-disabled'))
        self.assertEqual(chatlog._load(),before)

    def test_changed_summary_cannot_overwrite_prior_work_receipt(self):
        self.seed();self.append_natural();before=copy.deepcopy(chatlog._load())
        with self.assertRaisesRegex(ValueError,'conflict'):self.append_natural(summary=SUMMARY+'变更')
        self.assertEqual(chatlog._load(),before)

    def test_withdrawn_work_answer_or_its_tombstone_cannot_be_reexposed(self):
        self.seed();answer=self.append_natural();before=copy.deepcopy(chatlog._load())
        self.rows()[-1]['meta']['desktop_recalled']=True
        withdrawn=copy.deepcopy(chatlog._load())
        with self.assertRaises(ValueError):self.append_natural()
        self.assertEqual(chatlog._load(),withdrawn)
        chatlog._cache=copy.deepcopy(before)
        chatlog.record_recall_tombstone(chatlog._load()[SCOPE],answer['message_id'])
        tombstoned=copy.deepcopy(chatlog._load())
        with self.assertRaises(ValueError):self.append_natural()
        self.assertEqual(chatlog._load(),tombstoned)

    def test_natural_memory_off_uses_original_commit_receipt_without_memory_eligibility(self):
        with patch.object(config,'DESKTOP_MEMORY_INTENT_ENABLED',False):
            uid=self.seed(source_proof=False)
            self.assertNotIn('desktop_memory_source',self.rows()[0]['meta'])
            result=self.append_natural()
        self.assertEqual(result['user_message_id'],uid)
        self.assertEqual(len(self.rows()),3);self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)
        self.assertNotIn('desktop_memory_source',self.rows()[0]['meta'])

    def test_missing_or_unconfirmed_commit_receipt_cannot_authorize_row_reuse(self):
        self.seed();before=copy.deepcopy(chatlog._load());journal=copy.deepcopy(relation._load())
        key=dr.request_key(SCOPE,'source-1')
        invalid=[None,{'history_done':False},{'expires':0},{'recoverable':False},{'history_epoch':-1},
            {'result':{'ok':True,'user_message_id':'f'*32}}]
        for change in invalid:
            relation._cache=copy.deepcopy(journal)
            if change is None:relation._cache['desktop_receipts'].pop(key)
            else:relation._cache['desktop_receipts'][key].update(change)
            with self.subTest(change=change),self.assertRaises(ValueError):self.append_natural()
            self.assertEqual(chatlog._load(),before)

    def test_memory_ineligible_or_no_store_does_not_gain_memory_authority_or_block_work_history(self):
        uid=self.seed(source_proof='ineligible',user_meta_extra={
            'desktop_memory_veto':True,'desktop_memory_intent':'no_store'})
        original=copy.deepcopy(self.rows()[0]);facts=copy.deepcopy(memory._load())
        result=self.append_natural()
        self.assertEqual(result['user_message_id'],uid)
        self.assertEqual(self.rows()[0],original)
        self.assertEqual(self.rows()[-1]['meta']['desktop_memory_source'],'ineligible')
        self.assertEqual(memory._load(),facts)
        self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)


class FinishHistoryChecks(CommittedHistory,ReadonlyRecordChecks):
    def setUp(self):
        real_append=work.append_verified
        super().setUp()
        self.stack.enter_context(patch.object(config,'CHATLOG_ENABLED',True))
        self.stack.enter_context(patch.object(work,'append_verified',real_append))

    def start_source(self):
        body=self.body();context=body['context']
        return self.seed(context['request_id'],context['user_text'])

    async def test_actual_gateway_commits_real_summary_without_duplicate_user(self):
        uid=self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertTrue(result['ok'],result);self.assertEqual(result['user_message_id'],uid)
        self.assertEqual(len(self.rows()),3);self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)
        saved=copy.deepcopy(chatlog._load());chatlog.reload();self.assertEqual(chatlog._load(),saved)
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'completed')

    async def test_original_cancel_cleanup_cannot_later_append_completed_history(self):
        self.start_source();client=await self.api();before=copy.deepcopy(chatlog._load())
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        await client.post('/app/api/dsh-readonly/finish',json={'token':started['token']})
        late=await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})
        self.assertFalse(late.json()['ok']);self.assertEqual(chatlog._load(),before)
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')

    async def test_recall_after_start_refuses_late_summary_without_restoring_text(self):
        uid=self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        desktop_chat_recall.recall(SCOPE,uid,mode='hybrid');before=copy.deepcopy(chatlog._load())
        result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertFalse(result['ok']);self.assertEqual(chatlog._load(),before)
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')

    async def test_host_source_expired_after_start_is_checked_again(self):
        self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        before=copy.deepcopy(chatlog._load());self.known.return_value=False
        with patch.object(work,'append_verified',wraps=work.append_verified) as saved:
            result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertFalse(result['ok']);self.assertEqual(result['error'],'source_changed');saved.assert_not_called()
        self.assertEqual(chatlog._load(),before)

    async def test_role_binding_change_after_start_does_not_rebind_or_append(self):
        self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        before=copy.deepcopy(chatlog._load());personas.bind(SCOPE,B,drop_history=False)
        result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertFalse(result['ok']);self.assertEqual(chatlog._load(),before)
        self.assertEqual(personas.binding_of(SCOPE)['id'],B)

    async def test_gateway_scope_identity_change_after_start_stops_finish(self):
        self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        before=copy.deepcopy(chatlog._load())
        with patch.object(self.r24,'SCOPE_RESOLVER',return_value='private:87654321'):
            result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertFalse(result['ok']);self.assertEqual(result['error'],'source_changed')
        self.assertEqual(chatlog._load(),before)

    async def test_gateway_history_storage_failure_keeps_original_and_unknown(self):
        self.start_source();client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        before=copy.deepcopy(chatlog._load());original=jsonstore.dump
        def save(file,*args,**kwargs):
            if file==chatlog.FILE:raise OSError('owned chatlog storage failure')
            return original(file,*args,**kwargs)
        with patch.object(jsonstore,'dump',side_effect=save):
            result=(await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})).json()
        self.assertFalse(result['ok']);self.assertEqual(chatlog._load(),before)
        self.assertEqual(next(iter(self.manager.tasks.values()))['status'],'unknown')


from test_r34_reply_protocol import ActualChainChecks,envelope


class ActualNaturalHistoryChecks(ActualChainChecks):
    async def test_actual_handler_source_through_gateway_save_and_cold_reload(self):
        import json,os,time
        from core import r24_dsh,shared_dsh_tasks,desktop_background_tasks as tasks,r26_capability_host
        self.host()
        rid='owned-handler-natural-dsh'
        chat,model,payload=await self.http_turn(TEXT,envelope('合成检查提案。',
            action={'tool':'dsh.inspect','args':{'kind':'directory_count'}}),request_id=rid)
        model.post.assert_awaited_once()
        self.assertEqual(chat.get('dsh_proposal'),{'kind':'directory_count'},chat)
        self.assertTrue(r26_capability_host.validate_known_dsh_source(A,rid,TEXT,require_known=True))
        original=copy.deepcopy(chatlog.recent(SCOPE,for_model=False,include_meta=True))
        self.assertEqual(len(original),2)
        self.assertEqual(original[0]['content'],TEXT)
        uid=chat['user_message_id']
        self.assertEqual(uid,received.message_id(SCOPE,rid))
        self.assertTrue(relation._load()['desktop_receipts'][dr.request_key(SCOPE,rid)]['history_done'])

        class NoDshClient:
            def __getattr__(self,name):raise AssertionError('actual DSH client forbidden: '+name)
        class FakeBroker:
            def __init__(self,path):self.rows=[{'status':'settled'},{'status':'settled'}];self.closed=False
            def authorize(self,**kwargs):
                if kwargs.get('provider')!='https://api.deepseek.com':raise AssertionError('wrong synthetic provider')
            def set_key(self,key):
                if key!='owned-fake-key':raise AssertionError('only synthetic credential allowed')
            async def settle_close(self):self.closed=True;return {'closed':True}
        manager=tasks.DesktopBackgroundTaskManager(self.directory/'owned-handler-tasks.json',NoDshClient())
        self.r24=r24_dsh
        for name,value in (('TASKS',{}),('CONTEXTS',{}),('SEEN',set()),('SCOPE_RESOLVER',None),('SharedBroker',FakeBroker)):
            self.stack.enter_context(patch.object(r24_dsh,name,value))
        self.stack.enter_context(patch.object(shared_dsh_tasks,'_readonly',{}))
        self.stack.enter_context(patch.object(tasks,'manager',manager))
        self.stack.enter_context(patch.multiple(config,PROVIDER='deepseek',MODEL='deepseek-flash',
            BASE_URL='https://api.deepseek.com',API_KEY='owned-fake-key'))
        self.stack.enter_context(patch.dict(os.environ,{'R24_DSH_HOST_TOKEN':'owned-host-secret'}))
        client=await ReadonlyRecordChecks.api(self)
        body={'task_id':'owned-handler-native-check','target_id':'owned-target','operation':'directory_count',
            'expires_at':time.time()+100,'budget_cny':'6',
            'context':{'persona_id':A,'request_id':rid,'user_text':TEXT,'natural_source_required':True}}
        begun=(await client.post('/app/api/dsh-readonly/begin',json=body)).json()
        self.assertTrue(begun['ok'],begun)
        done=(await client.post('/app/api/dsh-readonly/finish',json={'token':begun['token'],'facts':{'count':3}})).json()
        self.assertTrue(done['ok'],done)
        self.assertEqual(done['user_message_id'],uid)
        chatlog.flush();chatlog.reload()
        rows=chatlog.recent(SCOPE,for_model=False,include_meta=True)
        self.assertEqual(rows[:2],original)
        self.assertEqual(len(rows),3)
        self.assertEqual(chatlog._load()[SCOPE]['user_turns'],1)
        self.assertEqual(sum(r['role']=='user' for r in self.app._history_messages(SCOPE)),1)
        cold=tasks.DesktopBackgroundTaskManager(manager.path,NoDshClient())
        await cold.initialize()
        self.assertEqual(cold.tasks,manager.tasks)
        self.assertEqual(next(iter(cold.tasks.values()))['status'],'completed')
        duplicate=(await client.post('/app/api/dsh-readonly/begin',json=body)).json()
        self.assertFalse(duplicate['ok'])
        self.assertEqual(chatlog.recent(SCOPE,for_model=False,include_meta=True),rows)
        evidence={'scope':'actual_handler_fake_http_gateway_fake_settled_broker_no_dsh',
            'input':TEXT,'request_id':rid,'request':payload,'chat':chat,'finish':done,'history':rows,
            'user_turns':1,'tasks':cold.tasks,'duplicate_begin':duplicate,'real_dsh_calls':0}
        file=self.directory.parent/'r47-handler-gateway-history.json'
        file.write_text(json.dumps(evidence,ensure_ascii=False),encoding='utf-8')
        print('R47 actual handler/gateway history:',file)

