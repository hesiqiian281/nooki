"""Offline full-workbench trial bootstrap; no model/QQ/child-process execution."""
import os
import runpy
import sys
from pathlib import Path
import socket
import threading
_pair = threading.local()
_native_pair = socket.socketpair
def guarded_socketpair(*args, **kwargs):
    _pair.active = True
    _pair.listener = None
    try:
        return _native_pair(*args, **kwargs)
    finally:
        _pair.active = False
        _pair.listener = None
socket.socketpair = guarded_socketpair


def audit(event, args):
    if getattr(_pair, 'active', False):
        if event == 'socket.bind' and args[1][0] in {'127.0.0.1', '::1'}:
            _pair.listener = args[0]
        if event == 'socket.connect' and getattr(_pair, 'listener', None) is not None:
            if args[1] == _pair.listener.getsockname():
                return
    if event == "socket.connect" and args[1] in {("127.0.0.1", 18293), ("::1", 18293)}:
        return
    if event in {"socket.connect", "socket.sendto", "subprocess.Popen", "os.system", "os.posix_spawn", "os.spawn"}:
        raise PermissionError("full_workbench_trial_offline: outbound/process execution disabled")
    if event == "socket.bind":
        address = args[1]
        if not isinstance(address, tuple) or address[0] not in {"127.0.0.1", "::1"}:
            raise PermissionError("full_workbench_trial_loopback_only")


def main():
    if os.environ.get("WHALE_FULL_WORKBENCH_TRIAL") != "1":
        raise RuntimeError("trial_bootstrap_requires_dedicated_launcher")
    if os.environ.get("PORT") != "18293":
        raise RuntimeError("trial_port_mismatch")
    os.environ["DESKTOP_QQ_ENABLED"] = "0"
    # Audit restrictions are process-local and do not change OS/network settings.
    sys.addaudithook(audit)
    import nonebot
    original_init = nonebot.init
    def guarded_init(*args, **kwargs):
        original_init(*args, **kwargs)
        app = nonebot.get_driver().server_app
        from starlette.responses import JSONResponse
        allowed_get = {
            "/app/api/status", "/app/api/history", "/app/api/chat/status",
            "/app/api/personas", "/app/api/persona/stage", "/app/api/persona/stage/example",
            "/app/api/memory", "/app/api/relation/events",
        }
        @app.middleware("http")
        async def trial_http_gate(request, call_next):
            if request.method == "GET" and request.url.path in allowed_get:
                return await call_next(request)
            return JSONResponse({"ok": False, "error": "离线试用：此接口尚未开放；真实聊天等待单独验收，电脑只读任务请在聊天窗口发起审批。", "code": "trial_http_blocked"}, status_code=403)
    nonebot.init = guarded_init
    runpy.run_path(str(Path(__file__).with_name("bot.py")), run_name="__main__")


if __name__ == "__main__":
    main()