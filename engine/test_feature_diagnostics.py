"""Offline synthetic diagnostics tests. No config, history, credentials or bots."""
import asyncio
import ast
from pathlib import Path
import json
import unittest
from fastapi import FastAPI
from starlette.requests import Request
from core import feature_diagnostics as diag


class Feature:
    name = "reminder"
    title = "定时提醒"
    def __init__(self, switch=True):
        self.switch = switch
    def is_enabled(self):
        if isinstance(self.switch, Exception):
            raise self.switch
        return self.switch
    def enabled(self):
        raise AssertionError("must_not_call_plugin_guard")
    guard = enabled
    state_fn = enabled


class DiagnosticsTests(unittest.TestCase):
    def test_source_mounts_fixed_ports_without_config_or_secret_reader(self):
        source = (Path(__file__).parent / "plugins/desktop_app.py").read_text(encoding="utf-8-sig")
        tree = ast.parse(source)
        calls = [n for n in ast.walk(tree) if isinstance(n, ast.Call)
                 and isinstance(n.func, ast.Attribute) and n.func.attr == "register_routes"
                 and isinstance(n.func.value, ast.Name) and n.func.value.id == "feature_diagnostics"]
        self.assertEqual(len(calls), 1)
        self.assertEqual({kw.arg for kw in calls[0].keywords},
                         {"is_authorized", "get_features", "get_qq_enabled", "get_bots"})

    def test_registered_never_means_execution_verified(self):
        feature = Feature(); feature.name = 'unintegrated_fixture'
        s = diag.snapshot(features=[feature], qq_enabled=True, qq_connected=True)
        self.assertEqual(s['features'][0]['qq'], 'unverified')
        self.assertEqual(s['features'][0]['desktop'], 'not_integrated')
        self.assertTrue(s['features'][0]['switch'])

    def test_switch_connection_priority(self):
        for enabled, connected, switch, expected in [
            (True, False, True, 'offline'), (False, True, True, 'disabled'),
            (True, True, False, 'disabled'), (None, None, True, 'unverified'),
            (True, True, 'yes', 'failed'), (True, True, ValueError('private-secret'), 'failed')]:
            result = diag.snapshot(features=[Feature(switch)], qq_enabled=enabled, qq_connected=connected)
            self.assertEqual(result['features'][0]['qq'], expected)
            self.assertNotIn('private-secret', json.dumps(result))

    def test_invalid_names_dropped_and_independent_memory(self):
        memory = Feature(); memory.name = 'memory'
        bad = Feature(); bad.name = '../../secret'
        result = diag.snapshot(features=[memory, bad], qq_enabled=True, qq_connected=True)
        self.assertEqual(len(result['features']), 1)
        self.assertEqual(result['features'][0]['desktop'], 'separate')

    def test_collect_does_not_read_or_emit_bot_ids(self):
        result = diag.collect(get_features=lambda: [Feature()], get_qq_enabled=lambda: True,
                              get_bots=lambda: {'private-account-id': object()})
        self.assertTrue(result['qq_connected'])
        self.assertNotIn('private-account-id', json.dumps(result))

    def test_collect_failure_is_sanitized(self):
        def fail(): raise ValueError('private-secret')
        result = diag.collect(get_features=fail, get_qq_enabled=fail, get_bots=fail)
        self.assertEqual(result['backend'], 'failed')
        self.assertNotIn('private-secret', json.dumps(result))

    def test_auth_loopback_no_query_no_side_effects(self):
        calls = []
        app = FastAPI()
        diag.register_routes(app, is_authorized=lambda req: req.headers.get('x-test') == 'yes',
                             get_features=lambda: calls.append('read') or [Feature()],
                             get_qq_enabled=lambda: True, get_bots=lambda: {})
        route = next(r for r in app.routes if getattr(r, 'path', '') == diag.ROUTE)
        def call(host='127.0.0.1', auth=True, query=b''):
            req = Request({'type': 'http', 'method': 'GET', 'path': diag.ROUTE,
                           'client': (host, 1), 'query_string': query,
                           'headers': [(b'x-test', b'yes' if auth else b'no')]})
            return asyncio.run(route.endpoint(req))
        self.assertEqual(call(host='8.8.8.8').status_code, 403)
        self.assertEqual(call(auth=False).status_code, 401)
        self.assertEqual(call(query=b'field=API_KEY').status_code, 400)
        self.assertEqual(calls, [])
        response = call()
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers['cache-control'], 'no-store')
        self.assertEqual(calls, ['read'])


if __name__ == '__main__':
    unittest.main()
