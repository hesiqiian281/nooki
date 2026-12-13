"""Loopback fixture: actual route functions/service/adapter; synthetic provider.

Does not import desktop_app/NoneBot or real config/usage storage. No model network,
user data, screenshots, native input or file persistence capabilities.
"""
import ast
import hmac
import json
from pathlib import Path
import socket
import sys
from types import ModuleType

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "engine"))
config = ModuleType("core.config")
config.BASE_URL = "https://fixture.invalid/v1"
config.MODEL = "synthetic-text"
config.API_KEY = "synthetic-only"
config.OWNED_DRAFT_CONFIG_EPOCH = 1
usage = ModuleType("core.usage")
usage.over_budget = lambda: False
usage.record = lambda *args, **kwargs: None
sys.modules["core.config"] = config
sys.modules["core.usage"] = usage

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
import uvicorn
from core import owned_draft_model as model, owned_draft_service as service

calls = 0
locked = False


class SyntheticResponse:
    status_code = 200

    def __init__(self, version):
        self.version = version

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False

    async def aiter_bytes(self):
        name = "owned_draft_append" if self.version == 0 else "owned_draft_finish"
        args = {"expectedVersion": self.version}
        if self.version == 0:
            args["text"] = "合成HTTP文稿"
        yield model._encode({"choices": [{"finish_reason": "tool_calls", "message": {
            "role": "assistant", "content": None, "tool_calls": [{"id": "synthetic-call", "type": "function",
            "function": {"name": name, "arguments": json.dumps(args)}}]}}]})


class SyntheticClient:
    def __init__(self, **kwargs):
        assert kwargs["trust_env"] is False and kwargs["follow_redirects"] is False

    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False

    def stream(self, method, url, *, json, headers):
        global calls
        assert method == "POST" and url == "https://fixture.invalid/v1/chat/completions"
        assert headers == {"Authorization": "Bearer synthetic-only"}
        draft = __import__("json").loads(json["messages"][1]["content"])["draft"]
        assert draft["text"] == ("" if draft["version"] == 0 else "合成HTTP文稿")
        calls += 1
        return SyntheticResponse(draft["version"])


model.httpx.AsyncClient = SyntheticClient  # All provider I/O replaced before serving.


def acquire():
    global locked
    if locked:
        return False
    locked = True
    return True


def release():
    global locked
    locked = False


gate = service.OwnedDraftService(acquire=acquire, release=release)
source = ROOT / "engine/plugins/desktop_app.py"
names = {"_authorized", "_error", "_owned_draft_recipient", "_owned_draft_turn", "_owned_draft_control"}
functions = [node for node in ast.parse(source.read_text(encoding="utf-8")).body
             if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and node.name in names]
assert len(functions) == len(names)
scope = {"Request": Request, "JSONResponse": JSONResponse, "hmac": hmac, "_APP_TOKEN": "fixture-token",
         "owned_draft_model": model, "owned_draft_service": service, "_OWNED_DRAFT_SERVICE": gate}
exec(compile(ast.Module(body=functions, type_ignores=[]), str(source), "exec"), scope)
app = FastAPI()
for suffix, method in [("recipient", "GET"), ("turn", "POST"), ("control", "POST")]:
    app.add_api_route("/app/api/owned-draft/" + suffix, scope["_owned_draft_" + suffix], methods=[method])


@app.get("/fixture-status")
async def fixture_status():
    return {"providerCalls": calls, "locked": locked, "retired": len(gate.retired)}


sock = socket.socket()
sock.bind(("127.0.0.1", 0))
sock.listen(16)
print(json.dumps({"port": sock.getsockname()[1], "kind": "synthetic-owned-draft-http"}), flush=True)
uvicorn.Server(uvicorn.Config(app, log_level="critical", access_log=False)).run(sockets=[sock])
