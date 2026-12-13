"""Owned R35 regressions: shared existing settings/store, never live QQ/API."""
import copy
import os
from datetime import datetime
from unittest.mock import patch
from test_r34_reply_protocol import ActualChainChecks, envelope
from test_desktop_relation import A,B


class SettingsChecks(ActualChainChecks):
    def setUp(self):
        super().setUp()
        from core import reminders
        self.stack.enter_context(patch.object(reminders,'FILE',self.directory/'reminders.json'))
        self.stack.enter_context(patch.object(reminders,'_cache',None))
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_SHARED_SETTINGS':'1'}))

    async def test_actual_desktop_creation_uses_original_shared_reminders_service(self):
        from core import reminders,r26_capability_host
        host=self.host()
        result,client,_=await self.http_turn('两分钟提醒我去喝水',envelope('核对本机请求',action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        self.assertEqual(result.get('capability',{}).get('status'),'completed',result)
        rid=result['capability']['reminderSource'];row=reminders.get(rid)
        self.assertIsNotNone(row,'desktop schedule must enter original reminders.json service')
        self.assertEqual(row['scope'],self.identity.scope);self.assertEqual(row['delivery_channel'],'desktop')
        self.assertEqual(host.inbox.coordinator.list_tasks(host.inbox.context(r26_capability_host.principal(self.identity))),[])
        self.assertEqual(len(reminders.all_items()),1);client.post.assert_awaited_once()

    def test_one_pair_settings_operation_preserves_both_old_numeric_records(self):
        from core import desktop_relation as dr,relation,personas,memory,persona_memory_link
        personas._cache['bindings']['private:12345678']=A
        persona_memory_link.change(memory._cache.setdefault('desktop_memory',{'version':1}),self.identity,'12345678',unified=True)
        relation._cache['records']=[{'conv':self.identity.scope,'persona':A,'user':'local-user','affection':19,'trust':20},
            {'conv':'private:12345678','persona':'小鲸','user':'12345678','affection':39,'trust':30}]
        before=copy.deepcopy(relation._cache['records'])
        state=dr.shared_settings(self.identity)
        self.assertEqual(state['value_state'],'separate_values_preserved')
        out=dr.set_shared_settings(self.identity,'hybrid',True,state['revision'])
        self.assertEqual(out['status'],'updated');self.assertEqual(relation.mode_of('private:12345678','小鲸'),'hybrid')
        self.assertEqual(dr._configured_mode(self.identity,relation._load()),'hybrid')
        self.assertEqual(relation._load()['records'],before)

    def test_qq_unknown_occurrence_is_not_silently_retried(self):
        from core import reminders
        now=datetime.now().replace(second=0,microsecond=0)
        row=reminders.add('private:12345678','合成QQ事项',{'kind':'once','at':now.strftime('%Y-%m-%dT%H:%M')})
        due=reminders.due(now)[0]
        self.assertTrue(reminders.claim_occurrence(row['id'],due['occurrence']))
        self.assertFalse(reminders.claim_occurrence(row['id'],due['occurrence']))
        reminders.reload()
        self.assertEqual(reminders.due(now),[],'a persisted sending/unknown attempt must not send twice')

    def test_original_management_lists_both_channels_without_migrating(self):
        from core import reminders,r26_capability_host
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        legacy=host.inbox.coordinator
        proposal=legacy.prepare(host.inbox.context(p),'synthetic-old','a'*64,{'when':'五分钟后','text':'合成旧本机'},now=now)
        old=legacy.approve(proposal,host.inbox.context(p),now=now)
        qq=reminders.add('private:12345678','合成QQ',{'kind':'daily','time':'23:00'})
        before=legacy.list_tasks(host.inbox.context(p))
        rows=reminders.management_items()
        self.assertTrue(any(r['id']==old['source'] and r['store']=='legacy_desktop' for r in rows))
        self.assertTrue(any(r['id']==qq['id'] and r['store']=='reminders' for r in rows))
        self.assertEqual(legacy.list_tasks(host.inbox.context(p)),before)

    def link(self):
        from core import personas,memory,persona_memory_link,desktop_memory
        personas._cache['bindings']['private:12345678']=A
        persona_memory_link.change(desktop_memory._state(memory._cache),self.identity,'12345678',unified=True)

    async def test_shared_local_due_flush_reload_ack_restart_does_not_duplicate(self):
        from core import reminders,r26_capability_host,r28_runtime,chatlog
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        created=host.inbox.create_reminder(p,'两分钟后','合成本机','shared-one',now=now)
        host.clock=lambda:now+180
        first=host.poll_reminders(self.identity)[0];chatlog.flush();chatlog.reload()
        self.assertEqual(host.poll_reminders(self.identity)[0]['messageId'],first['messageId'])
        self.assertEqual(host.ack_reminder(self.identity,first['event_id'])['status'],'presented')
        reminders.reload();restarted=r28_runtime.CapabilityHost(host.root,clock=host.clock)
        self.assertEqual(restarted.poll_reminders(self.identity),[])
        self.assertEqual(len(self.app._history_messages(self.identity.scope)),1)
        self.assertEqual(reminders.get(created['source'])['delivery_state'],'presented')

    async def test_history_failure_keeps_local_schedule_and_outbox_unpresented(self):
        from core import reminders,r26_capability_host,r28_runtime
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        receipt=host.inbox.create_reminder(p,'两分钟后','合成写盘失败','shared-failure',now=now)
        host.clock=lambda:now+180
        with patch.object(r28_runtime,'record_presented_history',side_effect=OSError('owned failure')):
            with self.assertRaises(OSError):host.poll_reminders(self.identity)
        self.assertTrue(reminders.get(receipt['source'])['enabled'])
        self.assertTrue(all(r['status']=='queued' for r in host.inbox.shared_inbox._load()['events'].values()))

    def test_one_manager_edits_current_and_old_tasks_in_place_and_guards_stale_revision(self):
        from core import reminders,r26_capability_host
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        created=host.inbox.create_reminder(p,'十分钟后','合成待改','shared-edit',now=now)
        row=reminders.get(created['source']);qq=reminders.add('private:12345678','合成QQ隔离',{'kind':'daily','time':'23:00'})
        before=copy.deepcopy(qq);revision=reminders._revision(row)
        when={'kind':'once','at':datetime.fromtimestamp(now+900).replace(second=0,microsecond=0).strftime('%Y-%m-%dT%H:%M')}
        result=reminders.manage('update',row['id'],revision=revision,text='合成改后',when=when)
        self.assertEqual(result['status'],'updated');self.assertEqual(len(reminders.all_items()),2)
        self.assertEqual(reminders.manage('update',row['id'],revision=revision,text='不得重写',when=when)['status'],'not_current')
        revision=reminders._revision(reminders.get(row['id']))
        self.assertEqual(reminders.manage('toggle',row['id'],revision=revision,enabled=False)['status'],'cancelled')
        self.assertEqual(reminders.get(qq['id']),before)
        self.assertEqual(host.inbox.list_reminders(p)[0]['status'],'cancelled')

    def test_shared_configuration_refuses_stale_rebind_group_and_other_role(self):
        from core import desktop_relation as dr,memory,persona_memory_link,relation
        self.link();state=dr.shared_settings(self.identity);before=copy.deepcopy(relation._load())
        persona_memory_link.change(memory._cache['desktop_memory'],self.identity,'87654321',unified=True)
        self.assertEqual(dr.set_shared_settings(self.identity,'work',False,state['revision'])['status'],'not_current')
        self.assertEqual(relation._load(),before)
        other=dr.capture('desktop:local-user:persona:'+B)
        self.assertEqual(dr.shared_settings(other)['status'],'not_linked')
        self.assertIsNone(persona_memory_link.for_qq('group:12345678',A))
        self.assertIsNone(persona_memory_link.for_qq('private:87654321',B))

    def test_explicit_shared_config_and_qq_legacy_controls_reuse_same_settings(self):
        from core import desktop_relation as dr,relation,memory
        self.link();before=copy.deepcopy(memory._load());state=dr.shared_settings(self.identity)
        self.assertFalse(state.get('configured',False))
        self.assertEqual(dr.set_shared_settings(self.identity,'hybrid',True,state['revision'])['status'],'updated')
        self.assertEqual(dr.set_shared_settings(self.identity,'hybrid',True,state['revision'])['status'],'not_current')
        relation.set_mode('private:12345678','小鲸','work')
        self.assertEqual(dr.shared_settings(self.identity)['desktop_mode'],'work')
        relation.set_off('private:12345678','12345678',True)
        state=dr.shared_settings(self.identity)
        self.assertFalse(state['desktop_enabled']);self.assertFalse(state['qq_enabled'])
        self.assertEqual(memory._load(),before,'settings must never rewrite binding or memory')

    async def test_current_desktop_request_uses_explicit_common_mode_not_stale_picker(self):
        from core import desktop_relation as dr
        self.link();state=dr.shared_settings(self.identity)
        dr.set_shared_settings(self.identity,'work',True,state['revision']);self.host()
        result,client,payload=await self.http_turn('合成当前明确工作问题',envelope('合成工作回答'))
        self.assertEqual(result['relationship']['mode'],'work',result)
        self.assertIn('合成当前明确工作问题',payload['messages'][-1]['content']);client.post.assert_awaited_once()

    def test_strict_common_store_failure_preserves_qq_and_desktop_records(self):
        from core import reminders,jsonstore,r26_capability_host
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        qq=reminders.add('private:12345678','合成旧事项',{'kind':'daily','time':'23:00'})
        before=copy.deepcopy(reminders._load())
        with patch.object(jsonstore,'dump',side_effect=OSError('owned write failure')):
            with self.assertRaises(OSError):reminders.update(qq['id'],text='不得假成功')
            with self.assertRaises(OSError):host.inbox.create_reminder(p,'两分钟后','不得假登记','no-publish',now=now)
        self.assertEqual(reminders._load(),before)

    async def test_qq_scheduler_never_sends_desktop_items_and_does_not_retry_unknown(self):
        from unittest.mock import AsyncMock
        from core import reminders,r26_capability_host
        from plugins import reminder_cmd
        now=datetime.now().replace(second=0,microsecond=0)
        host=self.host();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'两分钟后','本机不可跨发','local-only',now=now.timestamp()-180)
        reminders.add('private:12345678','合成QQ失败',{'kind':'once','at':now.strftime('%Y-%m-%dT%H:%M')})
        bot=type('FakeBot',(),{})();bot.send_private_msg=AsyncMock(side_effect=TimeoutError('owned unknown'));bot.send_group_msg=AsyncMock()
        with patch.object(reminder_cmd,'get_bots',return_value={'owned':bot}):
            await reminder_cmd.check_due();reminders.reload();await reminder_cmd.check_due()
        bot.send_private_msg.assert_awaited_once();bot.send_group_msg.assert_not_awaited()
        self.assertTrue(reminders.items(self.identity.scope))

    async def test_only_host_receipt_source_is_saved_for_history_context_menu(self):
        from core import chatlog
        self.host()
        result,_,_=await self.http_turn('两分钟提醒我去喝水',envelope('合成提案',action={'tool':'reminder.create','args':{'when':'两分钟','text':'去喝水'}}))
        chatlog.flush();chatlog.reload()
        row=self.app._history_messages(self.identity.scope)[-1]
        self.assertEqual(row.get('reminder'),{'source':result['capability']['reminderSource'],'personaId':A})

    async def test_old_sql_task_and_new_shared_task_keep_distinct_original_identity(self):
        from core import reminders,r26_capability_host
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        context=host.inbox.context(p);coordinator=host.inbox.coordinator
        pending=coordinator.prepare(context,'old-before-shared','b'*64,{'when':'两分钟后','text':'合成旧SQL'},now=now)
        old=coordinator.approve(pending,context,now=now)
        new=host.inbox.create_reminder(p,'两分钟后','合成新共享','new-after-shared',now=now)
        before=copy.deepcopy(coordinator.list_tasks(context));self.assertEqual(len(before),1)
        rows=reminders.management_items();self.assertEqual(len(rows),2)
        self.assertEqual(coordinator.list_tasks(context),before)
        host.clock=lambda:now+180;events=host.poll_reminders(self.identity)
        self.assertEqual({e['source'] for e in events},{old['source'],new['source']})
        for event in events:self.assertEqual(host.ack_reminder(self.identity,event['event_id'])['status'],'presented')
        self.assertEqual(host.poll_reminders(self.identity),[])

    async def test_original_authenticated_console_routes_manage_shared_and_old_tasks(self):
        import httpx
        from fastapi import FastAPI
        from types import SimpleNamespace
        from core import reminders,r26_capability_host,adminauth,desktop_relation as dr
        from plugins import console
        self.link();host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        created=host.inbox.create_reminder(p,'十分钟后','原控制台合成任务','console-local',now=now)
        context=host.inbox.context(p);pending=host.inbox.coordinator.prepare(context,'old-console','c'*64,{'when':'十分钟后','text':'旧SQL待改'},now=now)
        old=host.inbox.coordinator.approve(pending,context,now=now)
        app=FastAPI()
        with patch.object(console,'driver',SimpleNamespace(server_app=app)):console._mount()
        app.middleware('http')(console._console_auth)
        with (patch.object(adminauth,'has_admin',return_value=True),patch.object(adminauth,'check',return_value=False),
              patch.object(adminauth,'desktop_authorized',side_effect=lambda header:header=='Bearer owned-console')):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://owned') as client:
                denied=await client.post('/console/api/reminder',json={'action':'list'})
                self.assertEqual(denied.status_code,401)
                client.headers['authorization']='Bearer owned-console'
                response=await client.post('/console/api/reminder',json={'action':'list'});self.assertTrue(response.json()['ok'],response.text)
                rows=response.json()['items'];self.assertEqual(len(rows),2)
                self.assertFalse(any('request_hash' in row for row in rows))
                for source,store in ((created['source'],'reminders'),(old['source'],'legacy_desktop')):
                    row=next(r for r in rows if r['id']==source)
                    result=await client.post('/console/api/reminder',json={'action':'update','store':store,'id':source,'revision':row['revision'],
                        'text':'同一管理页改后','when':{'kind':'once','at':datetime.fromtimestamp(now+1200).replace(second=0,microsecond=0).strftime('%Y-%m-%dT%H:%M')}})
                    self.assertTrue(result.json()['ok'],result.text)
                self.assertEqual(len(reminders.all_items()),1);self.assertEqual(len(host.inbox.coordinator.list_tasks(context)),1)
                state=dr.shared_settings(self.identity)
                bad=await client.post('/console/api/relation',json={'action':'shared_save','persona_id':A,'mode':'work','enabled':True,'revision':state['revision'],'affection':99})
                self.assertEqual(bad.status_code,409)
                saved=await client.post('/console/api/relation',json={'action':'shared_save','persona_id':A,'mode':'hybrid','enabled':True,'revision':state['revision']})
                self.assertTrue(saved.json()['ok'],saved.text)
                self.assertTrue(dr.shared_settings(self.identity)['configured'])

    async def test_qq_positive_business_receipt_consumes_only_that_occurrence(self):
        from unittest.mock import AsyncMock
        from core import reminders
        from plugins import reminder_cmd
        now=datetime.now().replace(second=0,microsecond=0)
        row=reminders.add('private:12345678','合成送达核对',{'kind':'once','at':now.strftime('%Y-%m-%dT%H:%M')})
        bot=type('OwnedBot',(),{})();bot.send_private_msg=AsyncMock(return_value={'message_id':321});bot.send_group_msg=AsyncMock()
        with patch.object(reminder_cmd,'get_bots',return_value={'owned':bot}):
            await reminder_cmd.check_due();reminders.reload();await reminder_cmd.check_due()
        bot.send_private_msg.assert_awaited_once();self.assertEqual(bot.send_private_msg.call_args.kwargs['user_id'],12345678)
        self.assertEqual(reminders.get(row['id'])['delivery_state'],'accepted')
        self.assertTrue(reminders.get(row['id'])['lastFiredOccurrence']);bot.send_group_msg.assert_not_awaited()

    async def test_qq_missing_business_receipt_stays_uncertain_without_a_second_send(self):
        from unittest.mock import AsyncMock
        from core import reminders
        from plugins import reminder_cmd
        now=datetime.now().replace(second=0,microsecond=0)
        row=reminders.add('private:12345678','合成未知回执',{'kind':'once','at':now.strftime('%Y-%m-%dT%H:%M')})
        bot=type('OwnedBot',(),{})();bot.send_private_msg=AsyncMock(return_value={});bot.send_group_msg=AsyncMock()
        with patch.object(reminder_cmd,'get_bots',return_value={'owned':bot}):
            await reminder_cmd.check_due();reminders.reload();await reminder_cmd.check_due()
        bot.send_private_msg.assert_awaited_once();self.assertNotIn('lastFiredOccurrence',reminders.get(row['id']))
        self.assertEqual(reminders.get(row['id'])['delivery_state'],'sending')

    async def test_the_original_reminder_switch_controls_both_actual_adapters(self):
        from unittest.mock import AsyncMock
        from core import reminders,r26_capability_host,runtime
        from plugins import reminder_cmd
        now=datetime.now().replace(second=0,microsecond=0);host=self.host();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'两分钟后','合成本机总开关','one-switch',now=now.timestamp()-180)
        host.clock=lambda:now.timestamp()
        reminders.add('private:12345678','合成QQ总开关',{'kind':'once','at':now.strftime('%Y-%m-%dT%H:%M')})
        bot=type('OwnedBot',(),{})();bot.send_private_msg=AsyncMock(return_value={'message_id':654});bot.send_group_msg=AsyncMock()
        runtime._cache['feature.reminder']=False
        self.assertEqual(host.poll_reminders(self.identity),[])
        with self.assertRaises(ValueError):host.inbox.create_reminder(p,'两分钟后','关闭时不能登记','off-reject',now=now.timestamp())
        with patch.object(reminder_cmd,'get_bots',return_value={'owned':bot}):await reminder_cmd.check_due()
        bot.send_private_msg.assert_not_awaited()
        runtime._cache['feature.reminder']=True
        with patch.object(reminder_cmd,'get_bots',return_value={'owned':bot}):await reminder_cmd.check_due()
        bot.send_private_msg.assert_awaited_once();self.assertEqual(len(host.poll_reminders(self.identity)),1)


ChatRepairs=SettingsChecks
