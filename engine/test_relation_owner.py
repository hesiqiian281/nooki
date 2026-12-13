"""Canonical relation adoption/actual updates/rollback in owned synthetic storage."""
import copy
import importlib
import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import patch
from test_desktop_relation import Fixture,A,B,SCOPE
from core import relation,desktop_relation as dr,relation_owner as owner,personas,memory,jsonstore

UID='12345678';PRIVATE='private:'+UID
class OwnerRelationChecks(Fixture,unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.plugin=importlib.import_module('plugins.relation_cmd')
    def setUp(self):
        Fixture.setUp(self)
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_R28_UNIFIED':'1'}))
        personas._cache['bindings'][PRIVATE]=A
        personas._cache['bindings']['desktop:local-user:persona:'+B]=B
        memory._cache['desktop_memory']={'version':1,'qq_links':{SCOPE:{
            'persona_id':A,'qq_user':UID,'pool_mode':'unified-v1','history_since':0}}}
        self.desktop={'conv':SCOPE,'persona':A,'user':'local-user','affection':0,'trust':0,'mood':0,'arousal':25,'history':[]}
        self.qq={'conv':PRIVATE,'persona':self.identity.name,'user':UID,'affection':31,'trust':27,'mood':0,'arousal':25,'history':[]}
        self.group={'conv':'group:13579','persona':self.identity.name,'user':UID,'affection':19,'trust':8,'mood':0,'arousal':25,'history':[]}
        relation._cache['records']=[copy.deepcopy(r) for r in (self.desktop,self.qq,self.group)]
        jsonstore.dump(relation.FILE,relation._cache)
    def activate(self,baseline='desktop'):
        return owner.activate(self.identity,baseline,owner.preview(self.identity)['revision'])
    def values(self):
        a=dr.snapshot(self.identity,'hybrid')
        b=relation.get(PRIVATE,self.identity.name,UID)
        self.assertEqual(tuple(a[k] for k in owner.AXES),tuple(b[k] for k in owner.AXES))
        return a
    def test_read_does_not_adopt_or_guess_missing_qq(self):
        before=relation.FILE.read_bytes()
        self.assertEqual(dr.snapshot(self.identity,'hybrid')['affection'],0)
        self.assertEqual(relation.get(PRIVATE,self.identity.name,UID)['affection'],31)
        self.assertEqual(relation.FILE.read_bytes(),before)
        relation._cache['records'].remove(relation._cache['records'][1])
        state=owner.preview(self.identity)
        self.assertEqual(state['sources']['qq'],{'present':False,'values':None,'history_count':0,'from_genesis_complete':False})
        with self.assertRaises(ValueError):owner.activate(self.identity,'qq',state['revision'])
    def test_explicit_one_baseline_no_sum_max_average_and_originals_archived(self):
        self.activate()
        state=self.values()
        self.assertEqual((state['affection'],state['trust']),(0,0))
        data=relation._load();entry=data['owner_relations'][SCOPE]
        self.assertEqual(entry['backup']['qq'],self.qq)
        self.assertIn(self.qq,data['records']);self.assertIn(self.desktop,data['records'])
        self.assertEqual(len(relation.records()),2) # One owner view + untouched group.
        self.assertEqual(relation.records(PRIVATE)[0]['affection'],0)
    def test_actual_qq_marker_axes_share_desktop_policy_and_dedup_independently(self):
        self.activate()
        ctx=SimpleNamespace(key=PRIVATE,user_id=UID,is_group=False,state={},event=SimpleNamespace(message_id=-123))
        self.plugin._push(ctx,affection=3);self.plugin._push(ctx,trust=2)
        first=self.values()
        self.assertEqual((first['affection'],first['trust']),(3,2))
        self.plugin._push(ctx,affection=3);self.plugin._push(ctx,trust=2)
        self.assertEqual((self.values()['affection'],self.values()['trust']),(3,2))
        ctx.event.message_id=124
        self.plugin._push(ctx,affection=-3);self.plugin._push(ctx,trust=-3)
        self.assertEqual((self.values()['affection'],self.values()['trust']),(3,2))
        events=relation._load()['owner_relations'][SCOPE]['events']
        self.assertEqual(len(events),4)
        self.assertEqual(len({e['turn'] for e in events}),2)
    def test_desktop_and_qq_daily_cap_is_one_shared_counter(self):
        self.activate()
        self.commit('合成有效回复<好感变化:+3><信任变化:+3>',req='desktop-turn-1')
        relation.apply_model_delta(PRIVATE,self.identity.name,UID,affection=3,trust=3,event_id='101:both')
        self.commit('合成有效回复<好感变化:+3><信任变化:+3>',req='desktop-turn-2')
        self.assertEqual((self.values()['affection'],self.values()['trust']),(6,6))
        self.assertEqual(relation._load()['owner_relations'][SCOPE]['revision'],3)
    def test_duplicate_desktop_after_receipt_eviction_cannot_grow_again(self):
        self.activate();self.commit(req='desktop-one')
        relation._cache['desktop_receipts']={}
        with self.assertRaises(dr.RequestConflict):self.commit(req='desktop-one')
        self.assertEqual(self.values()['affection'],1)
    def test_user_manual_values_reset_and_history_use_the_same_record(self):
        self.activate()
        relation.set_values(PRIVATE,self.identity.name,UID,affection=12,trust=7)
        self.assertEqual((self.values()['affection'],self.values()['trust']),(12,7))
        self.assertTrue(relation.reset(PRIVATE,self.identity.name,UID))
        self.assertEqual((self.values()['affection'],self.values()['trust']),(0,0))
        self.assertTrue(relation.history(PRIVATE,self.identity.name,UID))
        with self.assertRaises(ValueError):relation.reset_conv(PRIVATE)
        self.assertEqual(relation._load()['owner_relations'][SCOPE]['backup']['qq'],self.qq)
    def test_rollback_keeps_new_events_and_values_once_on_chosen_old_target(self):
        self.activate();self.commit(req='desktop-post')
        relation.apply_model_delta(PRIVATE,self.identity.name,UID,trust=2,event_id='201:trust')
        before=self.values();node=copy.deepcopy(relation._load()['owner_relations'][SCOPE])
        result=owner.rollback(self.identity,'desktop',node['revision'])
        self.assertEqual(result['retained_events'],2)
        after=dr.snapshot(self.identity,'hybrid')
        self.assertEqual((after['affection'],after['trust']),(before['affection'],before['trust']))
        self.assertEqual(relation.get(PRIVATE,self.identity.name,UID)['affection'],31)
        archived=relation._load()['owner_relations'][SCOPE]
        self.assertEqual(archived['backup'],node['backup']);self.assertEqual(archived['events'],node['events'])
        with self.assertRaises(ValueError):owner.rollback(self.identity,'desktop',node['revision'])
        with self.assertRaises(ValueError):self.activate()
    def test_stale_revision_ambiguous_binding_and_write_failure_do_not_migrate(self):
        revision=owner.preview(self.identity)['revision'];relation._cache['records'][0]['affection']=1
        with self.assertRaises(ValueError):owner.activate(self.identity,'desktop',revision)
        revision=owner.preview(self.identity)['revision']
        jsonstore.dump(relation.FILE,relation._cache)
        before=relation.FILE.read_bytes()
        with patch.object(jsonstore,'dump',side_effect=OSError('owned-disk-failure')):
            with self.assertRaises(OSError):owner.activate(self.identity,'desktop',revision)
        self.assertEqual(relation.FILE.read_bytes(),before);self.assertNotIn('owner_relations',relation._cache)
        memory._cache['desktop_memory']['qq_links'][SCOPE]['qq_user']='87654321'
        with self.assertRaises(ValueError):owner.activate(self.identity,'desktop',revision)
    def test_other_roles_groups_and_no_reply_do_not_change_authority_or_punish(self):
        self.activate()
        relation.get('group:13579',self.identity.name,UID)
        other=dr.capture('desktop:local-user:persona:'+B)
        self.assertIsNone(owner.canonical(relation._load(),other))
        row=owner.canonical(relation._load(),self.identity)
        row.update(affection=12,trust=8,last_seen=time.time()-30*86400,updated=time.time()-30*86400)
        relation._save()
        relation.decay()
        self.assertEqual((self.values()['affection'],self.values()['trust']),(12,8))
        # Group's existing independent legacy decay is not merged into the owner.
        self.assertEqual(relation._load()['owner_relations'][SCOPE]['backup']['qq'],self.qq)
    def test_turn_record_failure_is_atomic_and_does_not_return_success(self):
        self.activate();before=relation.FILE.read_bytes()
        with patch.object(jsonstore,'dump',side_effect=OSError('owned-disk-failure')):
            with self.assertRaises(OSError):self.commit(req='post-with-failed-commit')
        self.assertEqual(relation.FILE.read_bytes(),before)
        self.assertEqual(self.values()['affection'],0)
    def test_late_qq_marker_cannot_change_newly_selected_other_role(self):
        self.activate()
        ctx=SimpleNamespace(key=PRIVATE,user_id=UID,is_group=False,state={'chat_persona_id':A},
            event=SimpleNamespace(message_id=991))
        personas._cache['bindings'][PRIVATE]=B
        self.plugin._push(ctx,affection=3)
        self.assertFalse(any(r.get('conv')==PRIVATE and r.get('persona')=='小猫' for r in relation._load()['records']))
        # One changed binding cannot block an unrelated original group update.
        before=relation.get('group:13579',self.identity.name,UID)['affection']
        relation.adjust('group:13579',self.identity.name,UID,affection=1)
        self.assertEqual(relation.get('group:13579',self.identity.name,UID)['affection'],before+1)
        # Explicit local rollback can still retain new events after a QQ unbind.
        node=relation._load()['owner_relations'][SCOPE]
        self.assertEqual(owner.rollback(self.identity,'desktop',node['revision'])['status'],'rolled_back')

class OwnerManagementChecks(Fixture,unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        import nonebot
        nonebot.init(_env_file=())
        cls.console=importlib.import_module('plugins.console')
    def setUp(self):
        OwnerRelationChecks.setUp(self)
        self.stack.enter_context(patch.dict(os.environ,{'WHALE_SHARED_SETTINGS':'1'}))
        auth=self.console.adminauth
        self.stack.enter_context(patch.object(auth,'has_admin',return_value=True))
        self.stack.enter_context(patch.object(auth,'check',return_value=None))
        self.stack.enter_context(patch.object(auth,'desktop_authorized',side_effect=lambda header:header=='Bearer owned-desktop'))
    async def client(self):
        import httpx
        from fastapi import FastAPI
        app=FastAPI();app.middleware('http')(self.console._console_auth)
        app.add_api_route('/console/api/relation',self.console.api_relation,methods=['POST'])
        client=httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url='http://owned.local')
        self.addAsyncCleanup(client.aclose);return client
    async def test_existing_console_auth_origin_confirmation_and_frozen_preview_guard(self):
        client=await self.client();body={'action':'shared_get','persona_id':A}
        self.assertEqual((await client.post('/console/api/relation',json=body)).status_code,401)
        headers={'authorization':'Bearer owned-desktop'}
        self.assertEqual((await client.post('/console/api/relation',json=body,headers={**headers,'origin':'https://other.invalid'})).status_code,403)
        response=(await client.post('/console/api/relation',json=body,headers=headers)).json()
        numbers=response['settings']['numeric'];self.assertEqual(numbers['status'],'separate')
        self.assertEqual(numbers['sources']['desktop']['values']['affection'],0)
        adopt={'action':'shared_adopt','persona_id':A,'baseline':'desktop','revision':numbers['revision'],'confirmed':False}
        before=relation.FILE.read_bytes()
        self.assertEqual((await client.post('/console/api/relation',json=adopt,headers=headers)).status_code,409)
        self.assertEqual(relation.FILE.read_bytes(),before)
        adopt.update(confirmed=True,baseline='qq')
        self.assertEqual((await client.post('/console/api/relation',json=adopt,headers=headers)).status_code,409)
        self.assertEqual(relation.FILE.read_bytes(),before)
        adopt['baseline']='desktop'
        result=(await client.post('/console/api/relation',json=adopt,headers=headers)).json()
        self.assertTrue(result['ok'],result);self.assertEqual(result['settings']['numeric']['status'],'active')
    async def test_same_original_management_entry_rolls_back_retaining_post_events(self):
        OwnerRelationChecks.activate(self)
        self.commit(req='managed-post')
        client=await self.client();headers={'authorization':'Bearer owned-desktop'}
        info=(await client.post('/console/api/relation',json={'action':'shared_get','persona_id':A},headers=headers)).json()
        row=info['settings']['numeric']
        payload={'action':'shared_rollback','persona_id':A,'target':'desktop','revision':row['revision'],'confirmed':True}
        result=(await client.post('/console/api/relation',json=payload,headers=headers)).json()
        self.assertTrue(result['ok'],result)
        self.assertEqual(result['retained_events'],1)
        self.assertEqual(dr.snapshot(self.identity,'hybrid')['affection'],1)
        self.assertEqual(result['settings']['numeric']['status'],'rolled_back')
