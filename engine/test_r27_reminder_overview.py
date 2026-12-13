"""Pure synthetic provider tests; no stores, models, QQ or config imports."""
import copy
import json
import unittest
from types import SimpleNamespace
from unittest.mock import Mock
from core.r27_reminder_overview import build_overview, MAX_ITEMS, MAX_SCAN, MAX_TEXT


class OverviewTests(unittest.TestCase):
    def setUp(self):
        self.p=SimpleNamespace(actor='local-user',persona='p_12345678',scope='desktop:local-user:persona:p_12345678')
        self.binding={'qq_user':'12345','persona_id':self.p.persona,'pool_mode':'unified-v1','history_since':100}
        self.local=[{'source':'r_local','text':'本机上课','due_at':123456,'status':'presented'}]
        self.qq=[{'id':'old_qq','scope':'private:12345','text':'旧提醒','kind':'once','at':'2026-11-13T08:00','enabled':True}]

    def read(self,**kw):
        return build_overview(self.p,desktop_provider=lambda p:self.local,**kw)

    def test_default_never_reads_binding_or_qq(self):
        binding=Mock(side_effect=AssertionError('must not read'))
        qq=Mock(side_effect=AssertionError('must not read'))
        value=self.read(binding_provider=binding,legacy_qq_provider=qq)
        self.assertEqual(value['status']['legacy_qq'],'not_requested')
        self.assertEqual(value['desktop'][0]['status'],'presented')
        self.assertEqual(value['desktop'][0]['delivery_claim'],'local_record_only')
        binding.assert_not_called();qq.assert_not_called()

    def test_explicit_bound_private_only_legacy_not_assigned_persona(self):
        qq=Mock(return_value=self.qq)
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=qq)
        qq.assert_called_once_with('private:12345')
        item=value['legacy_qq'][0]
        self.assertIsNone(item['persona_id'])
        self.assertEqual(item['role_assignment'],'unassigned_legacy')
        self.assertNotIn('scope',item)

    def test_missing_legacy_mode_wrong_role_or_non_private_binding_never_reads(self):
        for changes in ({'pool_mode':'legacy'},{'persona_id':'p_87654321'},{'qq_user':'group:12345'},{'qq_user':''}):
            qq=Mock()
            value=self.read(include_legacy_qq=True,binding_provider=lambda p:{**self.binding,**changes},legacy_qq_provider=qq)
            self.assertEqual(value['status']['legacy_qq'],'not_linked');qq.assert_not_called()

    def test_provider_cannot_mix_other_accounts_groups_or_missing_scope(self):
        rows=self.qq+[dict(self.qq[0],id='other',scope='private:23456'),dict(self.qq[0],id='group',scope='group:12345'),{'id':'noscope','text':'不得展示'}]
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=lambda s:rows)
        self.assertEqual([r['id'] for r in value['legacy_qq']],['old_qq'])

    def test_wrong_desktop_scope_or_role_rejected_even_if_provider_mixes(self):
        self.local+=[dict(self.local[0],source='other',scope='desktop:local-user:persona:p_87654321'),dict(self.local[0],source='wrongrole',persona_id='p_87654321')]
        self.assertEqual([r['id'] for r in self.read()['desktop']],['r_local'])

    def test_provider_failures_are_sanitized_and_sources_independent(self):
        def broken(*args):raise OSError('C:/secret/key.txt sk-secret')
        value=build_overview(self.p,desktop_provider=broken,include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=lambda s:self.qq)
        self.assertEqual(value['status']['desktop'],'failed')
        self.assertEqual(value['status']['legacy_qq'],'available')
        self.assertNotIn('secret',json.dumps(value))

    def test_unbind_during_read_discards_previously_read_rows(self):
        calls=[dict(self.binding),None]
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:calls.pop(0),legacy_qq_provider=lambda s:self.qq)
        self.assertEqual(value['status']['legacy_qq'],'binding_changed')
        self.assertEqual(value['legacy_qq'],[])

    def test_inplace_rebind_is_detected_using_frozen_values(self):
        def qq(scope):
            self.binding['qq_user']='23456'
            return self.qq
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=qq)
        self.assertEqual(value['status']['legacy_qq'],'binding_changed')
        self.assertEqual(value['legacy_qq'],[])

    def test_scope_identity_validation_and_strict_opt_in(self):
        for change in ({'actor':'someone'},{'scope':'group:12345'},{'persona':'nickname'}):
            p=SimpleNamespace(**{**self.p.__dict__,**change})
            with self.assertRaises(ValueError):build_overview(p,desktop_provider=lambda p:[])
        with self.assertRaises(ValueError):self.read(include_legacy_qq=1)

    def test_bounded_scan_text_count_and_nonmutation(self):
        original=copy.deepcopy(self.qq)
        counter=[]
        def rows(scope):
            for i in range(10000):
                counter.append(i)
                yield dict(self.qq[0],id=str(i),text='长'*500)
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=rows)
        self.assertEqual(len(counter),MAX_SCAN)
        self.assertEqual(len(value['legacy_qq']),MAX_ITEMS)
        self.assertTrue(all(len(r['text'])<=MAX_TEXT and r['text_limited'] for r in value['legacy_qq']))
        self.assertEqual(original,self.qq)

    def test_paths_keys_extra_fields_not_exposed(self):
        self.local=[dict(self.local[0],text='请打开 C:\\private\\a.txt',api_key='do-not-copy',path='C:/private')]
        self.qq=[dict(self.qq[0],text='api_key=very_secret')]
        value=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=lambda s:self.qq)
        encoded=json.dumps(value,ensure_ascii=False)
        for secret in ('very_secret','do-not-copy','C:', 'api_key'):
            self.assertNotIn(secret,encoded)
        self.assertIn('已隐藏',encoded)

    def test_legacy_success_marker_not_converted_to_verified_delivery(self):
        self.qq=[dict(self.qq[0],enabled=False,lastFiredOccurrence='2026-11-13T08:00')]
        item=self.read(include_legacy_qq=True,binding_provider=lambda p:self.binding,legacy_qq_provider=lambda s:self.qq)['legacy_qq'][0]
        self.assertEqual(item['status'],'legacy_fired_marker')
        self.assertEqual(item['delivery_claim'],'legacy_record_only_not_verified_delivery')

    def test_invalid_times_and_status_are_unknown_not_success(self):
        self.local=[dict(self.local[0],due_at=float('nan'),status='sent_to_qq')]
        value=self.read()['desktop'][0]
        self.assertIsNone(value['due_at']);self.assertEqual(value['status'],'unknown')


class RouteTests(unittest.TestCase):
    def client(self,*,host='127.0.0.1',auth=True,enabled=True):
        from fastapi import FastAPI
        from starlette.testclient import TestClient
        from core.r27_reminder_overview import register_routes
        app=FastAPI();self.desktop=Mock(return_value=[]);self.qq=Mock(return_value=[]);self.binding=Mock(return_value={'qq_user':'12345','persona_id':'p_12345678','pool_mode':'unified-v1'})
        register_routes(app,authorized=lambda r:auth,enabled=lambda:enabled,
            resolve_identity=lambda pid:SimpleNamespace(persona_id=pid,scope='desktop:local-user:persona:'+pid),
            desktop_provider=self.desktop,binding_provider=self.binding,legacy_qq_provider=self.qq)
        return TestClient(app,client=(host,1234))

    def test_requires_loopback_auth_and_opt_in(self):
        for kw in ({'host':'192.0.2.1'},{'auth':False},{'enabled':False}):
            with self.client(**kw) as client:
                self.assertEqual(client.get('/app/api/r27/reminders?persona_id=p_12345678').status_code,401)
                self.desktop.assert_not_called();self.qq.assert_not_called()

    def test_rejects_scope_extra_duplicate_and_bad_legacy_flag(self):
        with self.client() as client:
            for query in ('persona_id=p_12345678&scope=private:12345','persona_id=p_12345678&persona_id=p_87654321','persona_id=p_12345678&include_legacy_qq=true','persona_id=nickname'):
                self.assertEqual(client.get('/app/api/r27/reminders?'+query).status_code,400)
            self.desktop.assert_not_called();self.qq.assert_not_called()

    def test_default_desktop_only_then_explicit_legacy(self):
        with self.client() as client:
            value=client.get('/app/api/r27/reminders?persona_id=p_12345678').json()
            self.assertTrue(value['ok']);self.qq.assert_not_called();self.binding.assert_not_called()
            value=client.get('/app/api/r27/reminders?persona_id=p_12345678&include_legacy_qq=1').json()
            self.assertTrue(value['ok']);self.qq.assert_called_once_with('private:12345')
            self.assertEqual(self.binding.call_count,2)

    def test_no_mutation_endpoint(self):
        with self.client() as client:
            self.assertEqual(client.post('/app/api/r27/reminders',json={'cancel':True}).status_code,405)
            self.desktop.assert_not_called();self.qq.assert_not_called()
