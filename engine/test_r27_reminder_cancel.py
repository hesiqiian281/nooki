import unittest
from types import SimpleNamespace
from unittest.mock import Mock
from fastapi import FastAPI
from starlette.testclient import TestClient
from core.r27_reminder_cancel import register_routes

PATH = '/app/api/r27/reminders/cancel'
BODY = {'personaId': 'p_12345678', 'source': 'r_local'}


class CancelRouteTests(unittest.TestCase):
    def test_real_inbox_http_cancel_is_scoped_durable_and_not_replayed(self):
        import tempfile
        from pathlib import Path
        from core.desktop_daily_delivery import DesktopInbox, Principal
        with tempfile.TemporaryDirectory() as tmp:
            inbox=DesktopInbox(Path(tmp)/'inbox.json')
            owner=Principal('local-user','p_12345678','desktop:local-user:persona:p_12345678')
            now=1800000000
            made=inbox.create_reminder(owner,'十分钟后','synthetic reminder','confirmed-op',now=now)
            app=FastAPI()
            register_routes(app,authorized=lambda r:True,enabled=lambda:True,
                resolve_identity=lambda pid:SimpleNamespace(persona_id=pid,scope='desktop:local-user:persona:'+pid),
                cancel_provider=inbox.cancel_reminder)
            with TestClient(app,client=('127.0.0.1',1234)) as client:
                before=(Path(tmp)/'inbox.json').read_bytes()
                wrong=client.post(PATH,json={'personaId':'p_87654321','source':made['source']})
                self.assertEqual(wrong.json(),{'ok':True,'status':'not_found'})
                self.assertEqual(before,(Path(tmp)/'inbox.json').read_bytes())
                body={'personaId':owner.persona,'source':made['source']}
                self.assertEqual(client.post(PATH,json=body).json(),{'ok':True,'status':'cancelled'})
                committed=(Path(tmp)/'inbox.json').read_bytes()
                self.assertEqual(client.post(PATH,json=body).json(),{'ok':True,'status':'not_found'})
                self.assertEqual(committed,(Path(tmp)/'inbox.json').read_bytes())
                self.assertEqual(DesktopInbox(Path(tmp)/'inbox.json').poll_due(owner,now=made['due_at']+1),[])

    def client(self, *, host='127.0.0.1', auth=True, enabled=True, identity=None):
        app = FastAPI()
        self.provider = Mock(return_value={'status': 'cancelled'})
        self.resolve = Mock(return_value=identity or SimpleNamespace(
            persona_id='p_12345678', scope='desktop:local-user:persona:p_12345678'))
        register_routes(app, authorized=lambda r: auth, enabled=lambda: enabled,
                        resolve_identity=self.resolve, cancel_provider=self.provider)
        return TestClient(app, client=(host, 1234))

    def test_loopback_auth_enabled_before_identity_or_provider(self):
        for opts in ({'host': '192.0.2.1'}, {'auth': False}, {'enabled': False}):
            with self.client(**opts) as c:
                self.assertEqual(c.post(PATH, json=BODY).status_code, 401)
                self.resolve.assert_not_called(); self.provider.assert_not_called()

    def test_strict_body_and_no_query(self):
        with self.client() as c:
            for body in ({}, [], {**BODY, 'scope': 'private:12345'},
                         {**BODY, 'source': '../file'}, {**BODY, 'source': 'a'*81},
                         {**BODY, 'source': 1}, {**BODY, 'personaId': 'nickname'}):
                self.assertEqual(c.post(PATH, json=body).status_code, 400)
            for raw in ('{', '{"personaId":"p_12345678","source":"a","source":"b"}', ' '*513):
                self.assertEqual(c.post(PATH, content=raw).status_code, 400)
            self.assertEqual(c.post(PATH+'?qq=1', json=BODY).status_code, 400)
            self.provider.assert_not_called()

    def test_only_canonical_desktop_identity(self):
        for identity in (SimpleNamespace(persona_id='p_87654321', scope='desktop:local-user:persona:p_87654321'),
                         SimpleNamespace(persona_id='p_12345678', scope='private:12345')):
            with self.client(identity=identity) as c:
                self.assertEqual(c.post(PATH, json=BODY).status_code, 409)
                self.provider.assert_not_called()

    def test_scoped_provider_and_finite_receipt(self):
        with self.client() as c:
            for state in ('cancelled', 'not_found'):
                self.provider.return_value = {'status': state, 'secret': 'never return'}
                self.assertEqual(c.post(PATH, json=BODY).json(), {'ok': True, 'status': state})
            principal, source = self.provider.call_args.args
            self.assertEqual(principal.key(), 'desktop:local-user:persona:p_12345678')
            self.assertEqual(source, 'r_local')

    def test_failure_after_side_effect_is_uncertain_and_not_retried(self):
        with self.client() as c:
            acted = []
            def fail(p, s):
                acted.append(s)
                raise OSError('C:/private/sk-secret')
            self.provider.side_effect = fail
            response = c.post(PATH, json=BODY)
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.json(), {'ok': False, 'error': 'unavailable'})
            self.assertEqual(acted, ['r_local'])

    def test_invalid_receipt_not_claimed_as_success(self):
        with self.client() as c:
            for result in (None, {'status': 'deleted'}, {'status': 'presented'}):
                self.provider.return_value = result
                self.assertEqual(c.post(PATH, json=BODY).status_code, 409)

    def test_no_get_mutation(self):
        with self.client() as c:
            self.assertEqual(c.get(PATH).status_code, 405)
            self.provider.assert_not_called()
