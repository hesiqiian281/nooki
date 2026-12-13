"""Credential-free connection diagnostics; a single native-confirmed local retarget.

Never select a remote client by name, create clients, expose tokens, or retry a write.
"""
from __future__ import annotations

import asyncio
import copy
import hashlib
import json
import os
import secrets
import time
from urllib.parse import urlsplit

from starlette.requests import Request
from starlette.responses import JSONResponse

from core import chat_channels, napcat
from core.network_security import resolve_onebot_access_token

_pending: dict[str, dict] = {}
_lock = asyncio.Lock()


def _port() -> int:
    value = int(os.getenv("PORT") or "18181")
    if not 1 <= value <= 65535:
        raise ValueError("port")
    return value


def _fingerprint(value: dict) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True).encode()).hexdigest()


def _clients(value: dict) -> list:
    network = value.get("network")
    return network.get("websocketClients", []) if isinstance(network, dict) else []


def _local_port(value: object) -> int | None:
    if not isinstance(value, str) or len(value) > 2048:
        return None
    try:
        url = urlsplit(value)
        if (url.scheme != "ws" or url.hostname not in ("127.0.0.1", "localhost", "::1")
                or url.username or url.password or url.query or url.fragment
                or url.path != napcat.REVERSE_PATH):
            return None
        return url.port or 80
    except ValueError:
        return None


def inspect_config(value: dict, port: int, token: str) -> dict:
    clients = _clients(value)
    if not isinstance(clients, list) or len(clients) > 64:
        raise ValueError("clients")
    targets = []
    for index, client in enumerate(clients):
        if not isinstance(client, dict):
            continue
        local_port = _local_port(client.get("url"))
        if local_port is None:
            continue
        actual_token = client.get("token", "")
        matches = isinstance(actual_token, str) and secrets.compare_digest(actual_token.encode(), token.encode())
        targets.append({"index": index, "port": local_port, "enabled": client.get("enable") is True,
                        "token_matches": matches, "address_matches": local_port == port})
    if not targets:
        code = "no_local_client"
    elif len(targets) != 1:
        code = "multiple_local_clients"
    elif not targets[0]["token_matches"]:
        code = "authentication_mismatch"
    elif not targets[0]["address_matches"]:
        code = "target_mismatch"
    elif not targets[0]["enabled"]:
        code = "client_disabled"
    else:
        code = "target_ready"
    return {"code": code, "expected_url": napcat.reverse_ws_url(port), "targets": targets,
            "repairable": code in ("target_mismatch", "client_disabled")}


def _token() -> str:
    return resolve_onebot_access_token(os.getenv("ONEBOT_ACCESS_TOKEN", ""), os.getenv("ONEBOT_V11_ACCESS_TOKEN", ""))


async def diagnose() -> dict:
    if not chat_channels.qq_channel_enabled():
        return {"ok": True, "code": "channel_disabled", "repairable": False}
    async with _lock:
        try:
            config = await asyncio.wait_for(napcat.ob11_config(), 4)
            if not isinstance(config, dict):
                raise ValueError("config")
            result = inspect_config(config, _port(), _token())
            # New probe revokes prior proposals, including those for a changed directory.
            _pending.clear()
            for target in result['targets']:
                if target['address_matches'] and target['enabled'] and target['token_matches']:
                    continue
                nonce = secrets.token_hex(16)
                _pending[nonce] = {"fingerprint": _fingerprint(config), "directory": str(napcat.config_directory()),
                                   "port": _port(), "expires": time.monotonic() + 60,
                                   'index': target['index'], 'from_port': target['port'],
                                   'align_auth': not target['token_matches'],
                                   'host_auth': hashlib.sha256(_token().encode()).hexdigest()}
                target['repair_id'] = nonce
                if result['repairable']:
                    result['repair_id'] = nonce
            return {"ok": True, **result}
        except Exception:
            _pending.clear()
            # Errors may contain transport credentials; never echo provider exceptions.
            return {"ok": False, "code": "diagnostic_unavailable", "error": "无法核对 OneBot 配置；先检查 NapCat 面板、登录与 WebUI 访问权限。"}


def _valid(plan) -> bool:
    return bool(plan and chat_channels.qq_channel_enabled() and time.monotonic() < plan['expires']
                and plan['directory'] == str(napcat.config_directory()) and plan['port'] == _port()
                and plan['host_auth'] == hashlib.sha256(_token().encode()).hexdigest())


async def preview(nonce: str) -> dict:
    async with _lock:
        plan = _pending.get(nonce)
        if not _valid(plan):
            return {'ok': False, 'error': '本次连接核对已失效，请重新检测。'}
        return {'ok': True, 'index': plan['index'], 'from_port': plan['from_port'],
                'align_auth': plan['align_auth'], 'expected_url': napcat.reverse_ws_url(plan['port'])}


async def repair(nonce: str) -> dict:
    async with _lock:
        plan = _pending.pop(nonce, None)
        # One selection invalidates sibling proposals; a lost response is never a write retry.
        _pending.clear()
        if not _valid(plan):
            return {"ok": False, "error": "本次连接核对已失效，请重新检测。"}
        try:
            original = await asyncio.wait_for(napcat.ob11_config(), 4)
            if not isinstance(original, dict) or _fingerprint(original) != plan["fingerprint"]:
                return {"ok": False, "error": "OneBot 配置已变化，没有修改；请重新检测。"}
            result = inspect_config(original, plan["port"], _token())
            target = next((v for v in result['targets'] if v['index'] == plan['index']), None)
            if not target or target['port'] != plan['from_port'] or not _valid(plan):
                return {"ok": False, "error": "已选目标或认证已变化，没有修改，请重新检测。"}
            updated = copy.deepcopy(original)
            client = _clients(updated)[plan['index']]
            client["url"] = result["expected_url"]
            client["enable"] = True
            if plan['align_auth']:
                client['token'] = _token()
            await asyncio.wait_for(napcat.set_ob11_config(updated), 4)
            verified = await asyncio.wait_for(napcat.ob11_config(), 4)
            if _fingerprint(verified) != _fingerprint(updated):
                return {"ok": False, "error": "连接设置已投递，但读回未确认；请检测状态，不会自动重试。"}
            return {"ok": True, "expected_url": result["expected_url"],
                    "message": "地址与启用状态已读回核对；等待 OneBot 实际连接，QQ 登录不变。"}
        except Exception:
            return {"ok": False, "error": "连接设置结果未确认；请重新检测状态，不会自动重试或重启 QQ。"}


def register_routes(app, authorized, read_json_body):
    async def connection(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "应用会话无效"}, status_code=401)
        return await diagnose()

    async def apply(request: Request):
        if not authorized(request):
            return JSONResponse({"ok": False, "error": "应用会话无效"}, status_code=401)
        body, error = await read_json_body(request, 1024)
        if error is not None:
            return error
        nonce = body.get("repair_id") if isinstance(body, dict) else None
        if not isinstance(nonce, str) or len(nonce) != 32 or any(c not in "0123456789abcdef" for c in nonce):
            return JSONResponse({"ok": False, "error": "连接核对标识无效"}, status_code=400)
        return await repair(nonce)

    async def review(request: Request):
        if not authorized(request):
            return JSONResponse({'ok': False, 'error': '应用会话无效'}, status_code=401)
        nonce = request.query_params.get('repair_id', '')
        if len(nonce) != 32 or any(c not in '0123456789abcdef' for c in nonce):
            return JSONResponse({'ok': False, 'error': '连接核对标识无效'}, status_code=400)
        return await preview(nonce)

    app.add_api_route("/app/api/napcat/connection", connection, methods=["GET"])
    app.add_api_route("/app/api/napcat/repair", apply, methods=["POST"])
    app.add_api_route('/app/api/napcat/repair-preview', review, methods=['GET'])
