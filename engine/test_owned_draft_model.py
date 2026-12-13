"""Offline transport fixtures only: never call a provider or read user windows."""
import asyncio
import copy
import json
from pathlib import Path
import shutil
import subprocess
import time
import unittest
from contextlib import ExitStack
from unittest.mock import patch

from core import config, owned_draft_model as adapter


class Response:
    status_code = 200

    def __init__(self, body, changed=None):
        self.body, self.changed = body, changed

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False

    async def aiter_bytes(self):
        if self.changed:
            self.changed()
        yield self.body


class Client:
    def __init__(self, response):
        self.response, self.calls = response, []

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False

    def stream(self, *args, **kwargs):
        self.calls.append((args, kwargs))
        return self.response


def output(name="owned_draft_append", arguments=None, **choice_extra):
    return {"choices": [{"finish_reason": "tool_calls", "message": {
        "role": "assistant", "content": None, "tool_calls": [{"id": "fixture-call", "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments or {"expectedVersion": 2, "text": "新段落"})}}]},
        **choice_extra}], "usage": {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15}}


class OwnedDraftAdapterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        for key, value in {"BASE_URL": "https://fixture.example/v1", "MODEL": "text-model",
                           "VISION_MODEL": "not-approved-vision", "API_KEY": "fixture-secret"}.items():
            self.stack.enter_context(patch.object(config, key, value))
        self.record = self.stack.enter_context(patch.object(adapter.usage, "record"))
        self.stack.enter_context(patch.object(adapter.usage, "over_budget", return_value=False))

    def request(self):
        public = adapter.summary()
        return {"protocol": "owned-draft-model/v1", "requestId": "a" * 48,
                "recipient": {k: public[k] for k in ("recipient", "model", "revision")},
                "task": "写一段说明", "draft": {"version": 2, "text": "原始草稿"},
                "tools": copy.deepcopy(adapter.TOOLS), "maxOutputTokens": 512}

    async def invoke(self, request=None, response=None, deadline=None):
        response = response or Response(adapter._encode(output()))
        self.client = Client(response)
        with patch.object(adapter.httpx, "AsyncClient", return_value=self.client) as factory:
            self.factory = factory
            return await adapter.run_turn(request or self.request(), expires_at_ms=deadline or time.time() * 1000 + 20000)

    async def test_one_attempt_text_model_only_and_no_private_refs(self):
        action = await self.invoke()
        self.assertEqual(action, {"tool": "owned_draft_append", "arguments": {"expectedVersion": 2, "text": "新段落"}})
        self.assertEqual(len(self.client.calls), 1)
        args, kwargs = self.client.calls[0]
        self.assertEqual(args, ("POST", "https://fixture.example/v1/chat/completions"))
        payload = kwargs["json"]
        self.assertEqual(payload["model"], "text-model")
        self.assertEqual(payload["tool_choice"], "required")
        self.assertIs(payload["parallel_tool_calls"], False)
        self.assertNotIn("fixture-secret", str(payload))
        self.assertNotIn("requestId", str(payload))
        self.assertNotIn("revision", str(payload))
        self.assertEqual(self.factory.call_args.kwargs["trust_env"], False)
        self.record.assert_called_once_with("text-model", {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15})

    async def test_finish_is_not_save(self):
        result = await self.invoke(response=Response(adapter._encode(output("owned_draft_finish", {"expectedVersion": 2}))))
        self.assertEqual(result["tool"], "owned_draft_finish")

    async def test_invalid_request_stops_before_client(self):
        for change in [lambda r: r.update(approved=True), lambda r: r["recipient"].update(revision="0" * 64),
                       lambda r: r.update(maxOutputTokens=True), lambda r: r["draft"].update(version=True),
                       lambda r: r["draft"].update(text="\ud800"), lambda r: r.update(task=""),
                       lambda r: r["tools"][0]["function"].update(name="save_file"),
                       lambda r: r["draft"].update(text="字" * 22000)]:
            request = self.request(); change(request)
            with self.assertRaises(adapter.DraftModelError):
                await self.invoke(request=request)
            self.factory.assert_not_called()

    async def test_expired_and_overlong_deadlines(self):
        for offset in [-1, 31000]:
            with self.assertRaisesRegex(adapter.DraftModelError, "expired"):
                await self.invoke(deadline=time.time() * 1000 + offset)
            self.factory.assert_not_called()

    async def test_provider_errors_never_retry_or_echo_body(self):
        for status in [302, 400, 401, 429, 503]:
            response = Response(b"fixture-secret private draft")
            response.status_code = status
            with self.assertRaisesRegex(adapter.DraftModelError, "^provider_failed$"):
                await self.invoke(response=response)
            self.assertEqual(len(self.client.calls), 1)

    async def test_response_size_cap(self):
        with self.assertRaisesRegex(adapter.DraftModelError, "response_limit"):
            await self.invoke(response=Response(b" " * (adapter.RESPONSE_BYTES + 1)))

    async def test_config_change_after_send_discards_result(self):
        response = Response(adapter._encode(output()), changed=lambda: setattr(config, "API_KEY", "changed"))
        with self.assertRaisesRegex(adapter.DraftModelError, "recipient_changed"):
            await self.invoke(response=response)
        self.record.assert_not_called()

    async def test_invalid_tools_and_versions(self):
        for name, arguments in [("save_file", {"expectedVersion": 2}),
                                ("owned_draft_append", {"expectedVersion": 2, "text": "x", "path": "x"}),
                                ("owned_draft_append", {"expectedVersion": 1, "text": "x"}),
                                ("owned_draft_append", {"expectedVersion": True, "text": "x"}),
                                ("owned_draft_append", {"expectedVersion": 2, "text": "😀" * 141}),
                                ("owned_draft_append", {"expectedVersion": 2, "text": "\x00"}),
                                ("owned_draft_finish", {"expectedVersion": 2, "approved": True})]:
            with self.assertRaises(adapter.DraftModelError):
                await self.invoke(response=Response(adapter._encode(output(name, arguments))))

    async def test_utf16_boundary(self):
        action = await self.invoke(response=Response(adapter._encode(output(arguments={"expectedVersion": 2, "text": "😀" * 140}))))
        self.assertEqual(len(action["arguments"]["text"]), 140)

    async def test_parallel_free_text_truncation_and_duplicate_json_refused(self):
        for mode in ["parallel", "text", "length", "duplicate"]:
            value = output(); message = value["choices"][0]["message"]
            if mode == "parallel": message["tool_calls"] *= 2
            if mode == "text": message["content"] = "save it"
            if mode == "length": value["choices"][0]["finish_reason"] = "length"
            if mode == "duplicate":
                message["tool_calls"][0]["function"]["arguments"] = '{"expectedVersion":2,"expectedVersion":3,"text":"x"}'
            with self.assertRaises(adapter.DraftModelError):
                await self.invoke(response=Response(adapter._encode(value)))

    async def test_cancellation_propagates_no_retry(self):
        class Cancelled(Response):
            async def aiter_bytes(self):
                raise asyncio.CancelledError()
                yield b""
        with self.assertRaises(asyncio.CancelledError):
            await self.invoke(response=Cancelled(b""))
        self.assertEqual(len(self.client.calls), 1)

    async def test_outer_timeout_includes_stream(self):
        streaming = []
        class Slow(Response):
            async def aiter_bytes(self):
                streaming.append('entered')
                try:
                    await asyncio.sleep(1)
                    yield b""
                finally:
                    streaming.append('closed')
        # Pin wall-clock admission so a loaded host cannot consume the 30ms
        # fixture window before entering the stream. The real asyncio timeout
        # and cancellation still run, with the original 30ms remaining budget.
        now = time.time()
        with patch.object(adapter.time, 'time', return_value=now):
            with self.assertRaisesRegex(adapter.DraftModelError, "timeout"):
                await self.invoke(response=Slow(b""), deadline=now * 1000 + 30)
        self.assertEqual(streaming, ['entered', 'closed'])
        self.assertEqual(len(self.client.calls), 1)
        self.record.assert_not_called()

    async def test_budget_denial_before_post(self):
        with patch.object(adapter.usage, "over_budget", return_value=True):
            with self.assertRaisesRegex(adapter.DraftModelError, "budget_exhausted"):
                await self.invoke()
        self.assertEqual(self.client.calls, [])

    def test_tools_match_actual_main_protocol(self):
        root = Path(__file__).resolve().parents[1]
        result = subprocess.run([shutil.which("node") or "node", "-e",
            "process.stdout.write(JSON.stringify(require('./desktop/computer-owned-draft-model-protocol').OWNED_DRAFT_MODEL_TOOLS))"],
            cwd=root, capture_output=True, text=True, timeout=10, check=True)
        self.assertEqual(json.loads(result.stdout), adapter.TOOLS)

    async def test_changed_config_before_post_and_mutable_request_are_fenced(self):
        request = self.request()
        class ChangedClient(Client):
            async def __aenter__(inner):
                config.MODEL = "not-approved"
                return inner
        client = ChangedClient(Response(adapter._encode(output())))
        with patch.object(adapter.httpx, "AsyncClient", return_value=client):
            with self.assertRaisesRegex(adapter.DraftModelError, "recipient_changed"):
                await adapter.run_turn(request, expires_at_ms=time.time() * 1000 + 20000)
        self.assertEqual(client.calls, [])
        config.MODEL = "text-model"
        class MutatingClient(Client):
            async def __aenter__(inner):
                request["draft"]["text"] = "unapproved change"
                return inner
        client = MutatingClient(Response(adapter._encode(output())))
        with patch.object(adapter.httpx, "AsyncClient", return_value=client):
            await adapter.run_turn(request, expires_at_ms=time.time() * 1000 + 20000)
        self.assertNotIn("unapproved change", str(client.calls[0][1]["json"]))

    def test_summary_does_not_reuse_vision_revision_or_leak_key(self):
        before = adapter.summary()
        self.assertEqual(before["model"], "text-model")
        self.assertNotIn("fixture-secret", str(before))
        with patch.object(config, "VISION_MODEL", "other"):
            self.assertEqual(before, adapter.summary())
        with patch.object(config, "MODEL", "other"):
            self.assertNotEqual(before["revision"], adapter.summary()["revision"])
        for base in ["file:///tmp", "https://user:secret@example.com/v1", "https://example.com/v1?key=secret"]:
            with patch.object(config, "BASE_URL", base):
                self.assertFalse(adapter.summary()["configured"])

    async def test_reload_epoch_change_then_restore_config_cannot_resurrect_approved_request(self):
        before = adapter.summary()
        request = self.request()
        with patch.object(config, "OWNED_DRAFT_CONFIG_EPOCH", config.OWNED_DRAFT_CONFIG_EPOCH + 2):
            self.assertNotEqual(before["revision"], adapter.summary()["revision"])
            with self.assertRaisesRegex(adapter.DraftModelError, "invalid_request"):
                await self.invoke(request=request)
            self.factory.assert_not_called()
