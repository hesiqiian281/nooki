"""Synthetic only: no core.config, app startup, credential or data imports."""
import copy
import ast
import json
from pathlib import Path
from types import SimpleNamespace
import unittest

from fastapi import FastAPI

from core import runtime_status_export as export


FIXTURE = {
    "DESKTOP_MEMORY_INTENT_ENABLED": False, "PROVIDER": "deepseek",
    "MODEL": "deepseek-flash", "BASE_URL": "https://api.deepseek.com",
    "TEMPERATURE": .7, "SAMPLING_EXTRAS": True, "TOP_P": .9,
    "FREQUENCY_PENALTY": .2, "PRESENCE_PENALTY": .1,
    "MAX_TOKENS": 1536, "LLM_RETRIES": 0,
}
SECRET = "synthetic-secret-never-export-777"
HOST_SOURCE = Path(__file__).parent / "plugins/desktop_app.py"


class LoadedFields:
    def __init__(self, values=None):
        self.values = copy.deepcopy(FIXTURE if values is None else values)
        self.reads = []

    def read(self, name):
        if name not in FIXTURE:
            raise AssertionError("non_whitelist_read")
        self.reads.append(name)
        value = self.values[name]
        if isinstance(value, Exception):
            raise value
        return value


class ProjectionTests(unittest.TestCase):
    def test_reads_only_explicit_fields_and_does_not_mutate(self):
        fields = LoadedFields()
        original = copy.deepcopy(fields.values)
        result = export.snapshot(fields.read)
        self.assertTrue(result["complete"])
        self.assertEqual(fields.reads, list(FIXTURE))
        self.assertEqual(fields.values, original)
        self.assertEqual(set(result), {"schema", "scope", "complete", "values", "unavailable"})
        self.assertEqual(set(result["values"]), {p for _, p in export.FIELDS})
        self.assertIs(result["values"]["desktop_memory_intent_enabled"], False)
        self.assertEqual(result["values"]["max_output_tokens"], 1536)

    def test_loaded_changes_are_observed_without_defaults_or_cache(self):
        fields = LoadedFields()
        export.snapshot(fields.read)
        fields.values.update(DESKTOP_MEMORY_INTENT_ENABLED=True, MODEL="deepseek-v4-flash",
                             TEMPERATURE=1.05, MAX_TOKENS=1200)
        actual = export.snapshot(fields.read)["values"]
        self.assertIs(actual["desktop_memory_intent_enabled"], True)
        self.assertEqual((actual["model"], actual["temperature"], actual["max_output_tokens"]),
                         ("deepseek-v4-flash", 1.05, 1200))

    def test_unreadable_field_is_unknown_and_exception_never_leaks(self):
        fields = LoadedFields()
        fields.values["MODEL"] = RuntimeError(SECRET)
        result = export.snapshot(fields.read)
        self.assertIsNone(result["values"]["model"])
        self.assertEqual(result["unavailable"], ["model"])
        self.assertNotIn(SECRET, json.dumps(result))
        self.assertEqual(fields.reads.count("MODEL"), 1)

    def test_only_official_public_bases_survive(self):
        for value in ("https://api.deepseek.com", "https://api.deepseek.com/v1/"):
            fields = LoadedFields({**FIXTURE, "BASE_URL": value})
            self.assertEqual(export.snapshot(fields.read)["values"]["public_base_url"], value.rstrip("/"))
        for value in ("https://user:" + SECRET + "@api.deepseek.com",
                      "https://api.deepseek.com?key=" + SECRET,
                      "https://api.deepseek.com/#" + SECRET,
                      "https://api.deepseek.com/" + SECRET,
                      "https://private.example/v1", "http://127.0.0.1:18281",
                      "https://api.deepseek.com.evil.example", "https://api.deepseek.com:443"):
            with self.subTest(value=value):
                result = export.snapshot(LoadedFields({**FIXTURE, "BASE_URL": value}).read)
                self.assertIsNone(result["values"]["public_base_url"])
                self.assertNotIn(value, json.dumps(result))
                self.assertNotIn(SECRET, json.dumps(result))

    def test_custom_identifiers_are_withheld_not_echoed_or_hashed(self):
        for model in (SECRET, "deepseek-" + SECRET, "deepseek-flash?key=" + SECRET):
            result = export.snapshot(LoadedFields({**FIXTURE, "MODEL": model}).read)
            self.assertIsNone(result["values"]["model"])
            self.assertNotIn(SECRET, json.dumps(result))
        result = export.snapshot(LoadedFields({**FIXTURE, "PROVIDER": SECRET}).read)
        self.assertIsNone(result["values"]["provider"])
        self.assertIsNone(result["values"]["model"])
        self.assertIsNone(result["values"]["public_base_url"])
        self.assertNotIn(SECRET, json.dumps(result))

    def test_invalid_types_nonfinite_and_ranges_are_not_coerced(self):
        cases = {
            "DESKTOP_MEMORY_INTENT_ENABLED": ["true", 1, None],
            "SAMPLING_EXTRAS": ["false", 0, None],
            "TEMPERATURE": [True, "0.7", float("nan"), float("inf"), -1, 3],
            "TOP_P": [True, -1, 2], "FREQUENCY_PENALTY": [-1, 1],
            "PRESENCE_PENALTY": [-1, 1], "MAX_TOKENS": [True, 0, 1_048_577, 1.5],
            "LLM_RETRIES": [True, -1, 4, "0"],
        }
        names = dict(export.FIELDS)
        for key, values in cases.items():
            for value in values:
                with self.subTest(key=key, value=value):
                    result = export.snapshot(LoadedFields({**FIXTURE, key: value}).read)
                    self.assertIsNone(result["values"][names[key]])
                    self.assertIn(names[key], result["unavailable"])

    def test_default_off_does_not_register_or_read_anything(self):
        class Forbidden:
            def __getattribute__(self, name):
                raise AssertionError("must_not_touch_disabled_ports")
        self.assertFalse(export.register_routes(Forbidden(), read_loaded_field=Forbidden()))
        self.assertFalse(export.register_routes(Forbidden(), enabled=1))
        with self.assertRaisesRegex(ValueError, "ports_required"):
            export.register_routes(Forbidden(), enabled=True)


class RouteTests(unittest.IsolatedAsyncioTestCase):
    async def request(self, *, enabled=True, auth=True, client="127.0.0.1", method="GET", query=b"", mount=None):
        fields = LoadedFields()
        auth_calls = []

        def authorize(request):
            auth_calls.append(request.method)
            if isinstance(auth, Exception):
                raise auth
            return auth

        app = FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
        if mount is None:
            export.register_routes(app, enabled=enabled, is_authorized=authorize, read_loaded_field=fields.read)
        else:
            mount(app, fields, authorize)
        scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1",
                 "method": method, "scheme": "http", "path": export.ROUTE, "root_path": "",
                 "raw_path": export.ROUTE.encode(), "query_string": query, "headers": [],
                 "client": (client, 12345) if client else None, "server": ("127.0.0.1", 0)}
        messages = []

        async def receive():
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            messages.append(message)

        await app(scope, receive, send)
        start = next(m for m in messages if m["type"] == "http.response.start")
        body = b"".join(m.get("body", b"") for m in messages if m["type"] == "http.response.body")
        return start["status"], json.loads(body), dict(start["headers"]), fields, auth_calls

    async def test_actual_asgi_route_exports_only_synthetic_whitelist_no_cache(self):
        status, body, headers, fields, calls = await self.request()
        self.assertEqual(status, 200)
        self.assertTrue(body["complete"])
        self.assertEqual(fields.reads, list(FIXTURE))
        self.assertEqual(calls, ["GET"])
        self.assertEqual(headers[b"cache-control"], b"no-store")
        self.assertEqual(headers[b"pragma"], b"no-cache")
        self.assertEqual(headers[b"x-content-type-options"], b"nosniff")

    async def test_disabled_route_is_absent_without_touching_ports(self):
        status, _, _, fields, calls = await self.request(enabled=False)
        self.assertEqual(status, 404)
        self.assertEqual((fields.reads, calls), ([], []))

    async def test_auth_must_be_exact_true_and_errors_never_leak(self):
        for auth in (False, 1, "yes", None, RuntimeError(SECRET)):
            status, body, _, fields, calls = await self.request(auth=auth)
            self.assertEqual(status, 401)
            self.assertEqual(fields.reads, [])
            self.assertEqual(calls, ["GET"])
            self.assertNotIn(SECRET, json.dumps(body))

    async def test_nonlocal_or_missing_client_never_reads_config_or_auth(self):
        for client in ("192.0.2.1", "example.invalid", None):
            status, _, _, fields, calls = await self.request(client=client)
            self.assertEqual(status, 403)
            self.assertEqual((fields.reads, calls), ([], []))
        self.assertEqual((await self.request(client="::1"))[0], 200)

    async def test_mutation_methods_and_field_selectors_are_rejected(self):
        for method in ("POST", "PUT", "PATCH", "DELETE", "HEAD"):
            status, _, _, fields, calls = await self.request(method=method)
            self.assertEqual(status, 405)
            self.assertEqual((fields.reads, calls), ([], []))
        status, _, _, fields, _ = await self.request(query=b"fields=API_KEY")
        self.assertEqual(status, 400)
        self.assertEqual(fields.reads, [])

    async def test_actual_host_hook_is_off_without_exact_candidate_marker(self):
        for marker in (None, "", "1", "r18-v0"):
            status, _, _, fields, calls = await self.request(mount=self.host_mount(marker))
            self.assertEqual(status, 404)
            self.assertEqual((fields.reads, calls), ([], []))

    async def test_actual_host_hook_uses_only_loaded_attributes_and_host_auth(self):
        status, body, _, fields, calls = await self.request(mount=self.host_mount("r18-v1"))
        self.assertEqual(status, 200)
        self.assertTrue(body["complete"])
        self.assertEqual(fields.reads, list(FIXTURE))
        self.assertEqual(calls, ["GET"])
        status, _, _, fields, _ = await self.request(mount=self.host_mount("r18-v1"), auth=False)
        self.assertEqual(status, 401)
        self.assertEqual(fields.reads, [])

    def host_mount(self, marker):
        # Execute only the actual wiring function AST, not its app/config imports.
        tree = ast.parse(HOST_SOURCE.read_text(encoding="utf-8"))
        node = next(n for n in tree.body if isinstance(n, ast.FunctionDef)
                    and n.name == "_mount_runtime_status_export")
        startup = next(n for n in tree.body if isinstance(n, ast.AsyncFunctionDef)
                       and n.name == "_mount_desktop_api")
        self.assertEqual(sum(isinstance(n, ast.Call) and isinstance(n.func, ast.Name)
                             and n.func.id == node.name for n in ast.walk(startup)), 1)

        def mount(app, fields, authorize):
            class ConfigView:
                def __getattribute__(self, name):
                    return fields.read(name)

            def getenv(name):
                self.assertEqual(name, "DESKTOP_RUNTIME_STATUS_EXPORT")
                return marker

            namespace = dict(os=SimpleNamespace(getenv=getenv), config=ConfigView(), _authorized=authorize)
            exec(compile(ast.Module(body=[node], type_ignores=[]), str(HOST_SOURCE), "exec"), namespace)
            namespace[node.name](app)
        return mount


if __name__ == "__main__":
    unittest.main()
