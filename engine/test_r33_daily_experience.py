"""Owned R33 host/handler regressions. No real supplier, QQ or user store."""
import json
import unittest
from unittest.mock import patch
from test_r30_daily_integration import ActualDailyChecks


class ChatRepairs(ActualDailyChecks):
    async def test_explicit_self_local_once_has_one_receipt_without_second_confirmation(self):
        from core import r26_capability_host
        host = self.host()
        marker = '<whale_action>{"tool":"reminder.create","args":{"when":"两分钟","text":"去喝水"}}</whale_action>'
        result = await self.send('两分钟提醒我去喝水', raw=self.reply(marker))
        self.assertEqual(result['capability']['status'], 'completed', result)
        self.assertNotIn('proposalId', result['capability'])
        self.assertTrue(result['capability']['reminderSource'].startswith('r_'))
        self.assertEqual(len(host.inbox.list_reminders(r26_capability_host.principal(self.identity))), 1)
        self.assertEqual(host.pending, {})
        self.generated.assert_awaited_once()

    async def test_due_reminder_is_durable_before_ack_and_survives_reload_without_duplicates(self):
        from core import r26_capability_host, r28_runtime, chatlog
        host = self.host(); now = host.clock()
        principal = r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(principal, '两分钟后', '合成喝水', 'owned-event', now=now)
        host.clock = lambda: now + 180
        first = host.poll_reminders(self.identity)
        self.assertEqual(len(first), 1)
        self.assertEqual(first[0]['historyStatus'], 'recorded')
        chatlog.reload()
        rows = self.app._history_messages(self.identity.scope)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]['message_id'], first[0]['messageId'])
        self.assertIn('合成喝水', rows[0]['content'])
        self.assertEqual(host.poll_reminders(self.identity)[0]['messageId'], first[0]['messageId'])
        self.assertEqual(len(self.app._history_messages(self.identity.scope)), 1)
        ack = host.ack_reminder(self.identity, first[0]['event_id'])
        self.assertEqual(ack['status'], 'presented')
        restarted = r28_runtime.CapabilityHost(host.root)
        restarted.clock = host.clock
        self.assertEqual(restarted.poll_reminders(self.identity), [])
        chatlog.reload(); self.assertEqual(len(self.app._history_messages(self.identity.scope)), 1)

    async def test_restart_between_history_and_ack_recovers_same_local_event_without_resending(self):
        from core import r26_capability_host, r28_runtime, chatlog
        host=self.host();now=host.clock();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'两分钟后','合成到期','restart-event',now=now)
        host.clock=lambda:now+180
        first=host.poll_reminders(self.identity)[0]
        restarted=r28_runtime.CapabilityHost(host.root);restarted.clock=host.clock
        again=restarted.poll_reminders(self.identity)[0]
        self.assertEqual(again['messageId'],first['messageId'])
        self.assertEqual(restarted.ack_reminder(self.identity,again['event_id'])['status'],'presented')
        chatlog.reload();self.assertEqual(len(self.app._history_messages(self.identity.scope)),1)

    async def test_history_write_failure_never_claims_or_marks_presented(self):
        from core import r26_capability_host,r28_runtime
        host=self.host();now=host.clock();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'两分钟后','合成失败保护','write-failure',now=now)
        host.clock=lambda:now+180
        with patch.object(r28_runtime,'record_presented_history',side_effect=OSError('owned write denial')):
            with self.assertRaises(OSError):host.poll_reminders(self.identity)
        row=host.inbox.list_reminders(p)[0]
        self.assertEqual(row['deliveries'][0]['state'],'queued')
        self.assertEqual(row['status'],'scheduled')

    async def test_edit_same_task_is_atomic_revision_bound_and_cancel_does_not_touch_qq(self):
        from core import r26_capability_host
        host=self.host();now=host.clock();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'五分钟后','合成初始','edit-once',now=now)
        old=host.inbox.list_reminders(p)[0];coordinator=host.inbox.coordinator
        updated=coordinator.edit(host.inbox.context(p),old['source'],'十分钟后','合成新事项',old['revision'],now=now)
        self.assertEqual(updated['status'],'updated')
        self.assertEqual(coordinator.edit(host.inbox.context(p),old['source'],'十分钟后','合成新事项',old['revision'],now=now)['status'],'not_current')
        rows=host.inbox.list_reminders(p);self.assertEqual(len(rows),1)
        self.assertEqual(rows[0]['source'],old['source']);self.assertEqual(rows[0]['text'],'合成新事项')
        self.assertNotEqual(rows[0]['revision'],old['revision'])
        self.assertEqual(host.inbox.cancel_reminder(p,old['source'])['status'],'cancelled')
        self.assertFalse((self.directory/'reminders.json').exists())

    async def test_quoted_or_cross_channel_source_cannot_auto_create(self):
        from core import r26_capability_host
        host=self.host()
        marker='<whale_action>{"tool":"reminder.create","args":{"when":"两分钟后","text":"去喝水"}}</whale_action>'
        for source in ('朋友说：两分钟后提醒我去喝水','两分钟后在QQ提醒我去喝水'):
            result=await self.send(source,raw=self.reply(marker))
            self.assertNotEqual(result.get('capability',{}).get('status'),'completed')
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)),[])

    async def test_bad_json_does_not_fall_back_to_time_parsing_or_create(self):
        from core import r26_capability_host
        host = self.host()
        result = await self.send('两分钟提醒我去喝水', raw='not JSON<whale_action>{')
        self.assertIn('未登记提醒', result['text'])
        self.assertEqual(host.inbox.list_reminders(r26_capability_host.principal(self.identity)), [])
        self.generated.assert_awaited_once()

    async def test_missing_sticker_marker_has_explicit_host_result_and_history_receipt(self):
        result=await self.send('合成分享：这张画很逗',raw=self.reply('给你发个表情。'))
        self.assertNotIn('sticker_id',result)
        self.assertEqual(result['sticker_notice'],'not_selected')
        shown=self.app._history_messages(self.identity.scope)
        self.assertEqual(shown[-1]['sticker_notice'],'not_selected')
        self.generated.assert_awaited_once()

    async def test_history_disk_failure_rolls_back_cached_reminder_and_preserves_queued_state(self):
        from core import r26_capability_host,chatlog,jsonstore
        host=self.host();now=host.clock();p=r26_capability_host.principal(self.identity)
        host.inbox.create_reminder(p,'两分钟后','合成磁盘失败','disk-failure',now=now)
        host.clock=lambda:now+180
        with patch.object(jsonstore,'dump',side_effect=OSError('owned disk failure')):
            with self.assertRaises(OSError):host.poll_reminders(self.identity)
        self.assertEqual(chatlog.recent(self.identity.scope,for_model=False),[])
        self.assertEqual(host.inbox.list_reminders(p)[0]['deliveries'][0]['state'],'queued')

    async def test_actual_routes_project_durable_history_and_edit_exact_local_task(self):
        import httpx
        from fastapi import FastAPI
        from core import r26_capability_host,r27_reminder_cancel
        host=self.host();app=FastAPI();resolve=lambda pid:self.identity if pid==self.identity.persona_id else (_ for _ in ()).throw(ValueError())
        r26_capability_host.register_routes(app,authorized=lambda request:request.headers.get('x-owned')=='yes',read_json=self.app._read_json_body,resolve_identity=resolve)
        r27_reminder_cancel.register_edit_route(app,authorized=lambda request:request.headers.get('x-owned')=='yes',resolve_identity=resolve,
            enabled=lambda:True,edit_provider=lambda p,source,when,text,rev:host.inbox.coordinator.edit(host.inbox.context(p),source,when,text,rev))
        p=r26_capability_host.principal(self.identity);now=host.clock()
        host.inbox.create_reminder(p,'五分钟后','合成路由','route-reminder',now=now)
        row=host.inbox.list_reminders(p)[0]
        transport=httpx.ASGITransport(app=app,client=('127.0.0.1',12001))
        body={'personaId':self.identity.persona_id,'source':row['source'],'when':'两分钟后','text':'合成新事项','revision':row['revision']}
        async with httpx.AsyncClient(transport=transport,base_url='http://owned') as client:
            self.assertEqual((await client.post('/app/api/r27/reminders/edit',json=body)).status_code,401)
            client.headers['x-owned']='yes'
            for bad in ({**body,'confirmed':True},{**body,'personaId':'p_87654321'},{**body,'revision':'bad'}):
                self.assertIn((await client.post('/app/api/r27/reminders/edit',json=bad)).status_code,(400,409))
            self.assertEqual((await client.post('/app/api/r27/reminders/edit',json=body)).json()['status'],'updated')
            self.assertEqual((await client.post('/app/api/r27/reminders/edit',json=body)).json()['status'],'not_current')
            host.clock=lambda:now+180
            inbox=(await client.get('/app/api/daily-inbox',params={'persona_id':self.identity.persona_id})).json()
            self.assertEqual(inbox['items'][0]['historyStatus'],'recorded')
            ack=await client.post('/app/api/daily-inbox/ack',json={'personaId':self.identity.persona_id,'id':inbox['items'][0]['id']})
            self.assertTrue(ack.json()['acknowledged'])
            self.assertEqual((await client.get('/app/api/daily-inbox',params={'persona_id':self.identity.persona_id})).json()['items'],[])

    async def test_overview_combines_only_current_desktop_and_verified_bound_qq_without_writes(self):
        from core import r26_capability_host,r27_reminder_overview
        host=self.host();p=r26_capability_host.principal(self.identity);now=host.clock()
        host.inbox.create_reminder(p,'五分钟后','合成桌面','overview-reminder',now=now)
        legacy=[{'id':'old-one','scope':'private:12345678','kind':'once','at':'2026-11-13T12:00','text':'合成QQ','enabled':True}]
        frozen=json.dumps(legacy,sort_keys=True)
        result=r27_reminder_overview.build_overview(p,desktop_provider=host.inbox.list_reminders,
            binding_provider=lambda _:{'persona_id':p.persona,'pool_mode':'unified-v1','qq_user':'12345678'},
            legacy_qq_provider=lambda scope:legacy,include_legacy_qq=True)
        self.assertEqual(len(result['desktop']),1);self.assertEqual(len(result['legacy_qq']),1)
        self.assertRegex(result['desktop'][0]['revision'],r'^[a-f0-9]{32}$')
        self.assertEqual(result['legacy_qq'][0]['role_assignment'],'unassigned_legacy')
        self.assertEqual(json.dumps(legacy,sort_keys=True),frozen)


class GalleryRepairs(unittest.TestCase):
    def test_direct_creation_eligibility_requires_exact_current_self_once_request(self):
        from core.r28_runtime import direct_local_reminder
        args = {'when': '两分钟', 'text': '去喝水'}
        self.assertTrue(direct_local_reminder('两分钟提醒我去喝水', args))
        for source in ('朋友说：两分钟提醒我去喝水', '如果我说两分钟提醒我去喝水呢',
                       '每天两分钟提醒我去喝水', '两分钟后在QQ提醒我去喝水',
                       '两分钟提醒他去喝水', '不要两分钟提醒我去喝水'):
            self.assertFalse(direct_local_reminder(source, args), source)
        self.assertFalse(direct_local_reminder('两分钟提醒我去喝水', {'when':'两分钟','text':'吃药'}))


class PartsWireChecks(unittest.TestCase):
    def test_missing_sticker_selection_is_not_a_sent_receipt(self):
        from core.r28_sticker_protocol import unreceipted_sticker_claim
        self.assertTrue(unreceipted_sticker_claim('给你发个表情。'))
        self.assertTrue(unreceipted_sticker_claim('我已经把图发给你了。'))
        for text in ('我没有发图。', '这句台词是“给你发个表情”。', '这个表情让我想起一只鸟。',
                     '你刚才发的图挺逗。', '```\n给你发个表情\n```'):
            self.assertFalse(unreceipted_sticker_claim(text), text)
