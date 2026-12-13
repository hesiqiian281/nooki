"""Read-only channel inventory. Never reads credentials/history or probes tools.

Availability means a host path exists, not successful model/tool execution.
Plugin guards are deliberately NOT called: they may inspect secrets or do IO.
"""
import re

ROUTE = "/app/api/feature-diagnostics"
HEADERS = {"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"}
# Separate desktop implementations are not a shared QQ feature dispatcher.
SEPARATE = {"chat", "memory", "persona", "voice", "ocr", "web", "web_search", "screen", "relation", "dsh"}
NOTES = {
    "reminder": "QQ 定时投递；桌面聊天尚未接入同一投递器",
    "proactive": "QQ 白名单主动冒泡；桌面投递及跨端免打扰尚未统一",
    "meme": "QQ 表情发送；桌面附件/Live2D 表情不是同一出口",
    "dsh": "QQ 桥接与桌面受控任务各自独立；注册不证明 DSH 执行成功",
    "memory": "两端绑定同一人格和 QQ 私聊身份后才可能共用；本检查不读取绑定/记忆内容",
    "chat": "聊天请求共用部分服务；历史接续需同一身份，不是群聊串流",
}


def snapshot(*, features, qq_enabled, qq_connected):
    rows = []
    for f in list(features)[:200]:
        name = getattr(f, "name", None)
        if not isinstance(name, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", name):
            continue
        # Only the public on/off switch is read. Do not call enabled/guard/state_fn.
        try:
            enabled = f.is_enabled()
            if type(enabled) is not bool:
                raise ValueError("invalid_switch")
            state = ("disabled" if not enabled or qq_enabled is False else
                     "offline" if qq_connected is False else "unverified")
        except Exception:
            enabled, state = None, "failed"
        rows.append({"id": name, "title": str(getattr(f, "title", name))[:80],
                     "switch": enabled, "qq": state,
                     "desktop": "separate" if name in SEPARATE else "not_integrated",
                     "note": NOTES.get(name, "QQ 插件已注册；权限、目标配置和真实执行未验证")})
    return {"schema": 1, "scope": "channel_inventory_only", "backend": "available",
            "qq_enabled": qq_enabled if type(qq_enabled) is bool else None,
            "qq_connected": qq_connected if type(qq_connected) is bool else None,
            "features": rows,
            "limitations": ["只读取通道连接和插件总开关，不触发模型、QQ 发送或电脑操作",
                            "未读取密钥/聊天/记忆内容；未检查凭据有效性、定时任务目标或资源配置",
                            "未验证不等于失败；独立实现不等于两端串通；功能开关不等于运行可用",
                            "跨端近期最多24条消息；阶段摘录从新压缩建立，不是完整全历史同步"]}


def collect(*, get_features, get_qq_enabled, get_bots):
    def safe(fn):
        try:
            value = fn()
            return value if type(value) is bool else None
        except Exception:
            return None
    try:
        features = get_features()
        if not isinstance(features, (list, tuple)):
            raise ValueError("registry_invalid")
    except Exception:
        return {"schema": 1, "scope": "channel_inventory_only", "backend": "failed",
                "qq_enabled": None, "qq_connected": None, "features": [],
                "limitations": ["功能注册表读取失败；未执行操作，没有暴露异常详情"]}
    return snapshot(features=features, qq_enabled=safe(get_qq_enabled),
                    qq_connected=safe(lambda: bool(get_bots())))


def register_routes(app, *, is_authorized, get_features, get_qq_enabled, get_bots):
    from fastapi import Request
    from fastapi.responses import JSONResponse

    async def status(request: Request):
        if request.client is None or request.client.host not in {"127.0.0.1", "::1"}:
            return JSONResponse({"error": "local_only"}, status_code=403, headers=HEADERS)
        try:
            allowed = is_authorized(request) is True
        except Exception:
            allowed = False
        if not allowed:
            return JSONResponse({"error": "unauthorized"}, status_code=401, headers=HEADERS)
        if request.scope.get("query_string", b""):
            return JSONResponse({"error": "no_parameters"}, status_code=400, headers=HEADERS)
        return JSONResponse(collect(get_features=get_features, get_qq_enabled=get_qq_enabled,
                                    get_bots=get_bots), headers=HEADERS)

    app.add_api_route(ROUTE, status, methods=["GET"], include_in_schema=False)
