"""Synthetic R47 natural proposal capture and task-receipt counterexample."""
import json
from unittest.mock import patch
from test_r34_reply_protocol import ActualChainChecks, envelope
from test_shared_dsh_records import ReadonlyRecordChecks
from test_desktop_relation import A


class NaturalProposalChecks(ActualChainChecks):
    async def test_actual_http_plain_chat_and_three_kinds_only_propose(self):
        from core import r24_dsh
        self.host()
        captures=[]
        for kind,text in [(None,'今天看见云影慢慢挪过窗台。'),('qq_process','帮我确认一下企鹅客户端是否还在后台。'),
                          ('directory_count','我想知道一个文件夹当前层有多少普通文件。'),('directory_list','能让我看看一个文件夹当前层的清单吗？')]:
            before=len(r24_dsh.TASKS)
            result,client,payload=await self.http_turn(text,envelope('合成模型提案，不代表执行。',action={'tool':'dsh.inspect','args':{'kind':kind}} if kind else None))
            client.post.assert_awaited_once()
            self.assertEqual(len(r24_dsh.TASKS),before)
            self.assertEqual(result.get('dsh_proposal'),{'kind':kind} if kind else None)
            current=json.loads(payload['messages'][-1]['content'])
            self.assertEqual(current['current_request'],text)
            self.assertNotIn('凭据',text)
            captures.append({'input':{'text':text,'persona_id':A,'request_id':'owned-http-'+str(self.http_count-1)},'payload':payload,'result':result})
        file=self.directory.parent/'r47-natural-captures.json';file.write_text(json.dumps(captures,ensure_ascii=False),encoding='utf-8')
        print('R47 natural capture:',file)

    async def test_model_paths_commands_and_approval_fields_cannot_become_proposals(self):
        from core import r24_dsh
        self.host()
        for extra in ({'path':'D:\\invented-by-model'},{'command':'dir'},{'approved':True},{'kind':'shell'}):
            before=len(r24_dsh.TASKS)
            action={'tool':'dsh.inspect','args':{'kind':'directory_list',**extra}}
            result,client,_=await self.http_turn('我想核对一个目录。',envelope('模型自称已经批准完成。',action=action))
            client.post.assert_awaited_once()
            self.assertNotIn('dsh_proposal',result)
            self.assertEqual(len(r24_dsh.TASKS),before)
            self.assertNotEqual(result.get('reply_protocol',{}).get('code'),'ok')


class StorageReceiptCheck(ReadonlyRecordChecks):
    async def test_task_record_storage_failure_is_not_reported_as_completed(self):
        from core import jsonstore
        client=await self.api()
        started=(await client.post('/app/api/dsh-readonly/begin',json=self.body())).json()
        self.assertTrue(started['ok'])
        with patch.object(jsonstore,'dump',side_effect=OSError('owned synthetic storage failure')):
            response=await client.post('/app/api/dsh-readonly/finish',json={'token':started['token'],'facts':{'count':3}})
        result=response.json()
        file=self.directory.parent/'r47-storage-failure.json'
        file.write_text(json.dumps({'response_status':response.status_code,'response':result,'store_error':self.manager._store_error,
                                    'record':next(iter(self.manager.tasks.values()))},ensure_ascii=False),encoding='utf-8')
        print('R47 storage counterexample:',file)
        self.assertFalse(result.get('ok'),result)
        self.assertEqual(response.status_code,400)
        self.assertEqual(result.get('error'),'task_record_unconfirmed')
        from core import shared_dsh_tasks
        token=started['token']
        self.assertTrue(self.manager._store_error)
        self.assertIn(token,shared_dsh_tasks._readonly)
        self.assertIn(token,self.r24.TASKS)
        self.assertIn(token,self.r24.CONTEXTS)
        self.assertTrue(self.r24.TASKS[token][0].closed)
        self.assertIn(self.body()['task_id'],self.r24.SEEN)
        row=next(iter(self.manager.tasks.values()))
        # Original manager keeps the tool fact in RAM. Failed persistence is
        # separately unknown; cleanup must not silently replace it or retry.
        self.assertEqual(row['status'],'completed')
        self.assertEqual((await self.manager.external_finish(row['id'],'unknown'))['status'],'not_current')
        again=await client.post('/app/api/dsh-readonly/finish',json={'token':token,'facts':{'count':3}})
        self.assertFalse(again.json().get('ok'))
        duplicate=await client.post('/app/api/dsh-readonly/begin',json=self.body())
        self.assertFalse(duplicate.json().get('ok'))
        self.assertEqual(len(self.manager.tasks),1)

