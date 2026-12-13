"""Allowlisted console adapters. No separate score engine or client-visible token."""
from starlette.datastructures import Headers
from fastapi.responses import JSONResponse

# Only management, never model calls, files, computer input or tool dispatch.
OPERATIONS = {
    ("GET", "personas"): "_personas",
    ("GET", "history"): "_history",
    ("POST", "tracking"): "_set_relation",
    ("GET", "events"): "_relation_events",
    ("POST", "event"): "_relation_event",
    ("POST", "milestone-delete"): "_relation_milestone_delete",
    ("POST", "friction-clear"): "_relation_friction_clear",
    ("GET", "stage"): "_stage_profile",
    ("POST", "stage"): "_save_stage_profile",
    ("POST", "stage-preview"): "_preview_stage_profile",
    ("POST", "stage-import"): "_import_stage_profile",
    ("GET", "stage-export"): "_export_stage_profile",
    ("GET", "stage-example"): "_example_stage_profile",
}


class _AuthorizedRequest:
    def __init__(self, request, token):
        self._request = request
        headers = {k: v for k, v in request.headers.items() if k.lower() != "authorization"}
        headers["authorization"] = "Bearer " + token
        self.headers = Headers(headers)

    def __getattr__(self, name):
        return getattr(self._request, name)


async def dispatch(request, backend, *, authorized):
    if not authorized:
        return JSONResponse({"ok": False, "error": "请先登录控制台"}, status_code=401)
    handler = OPERATIONS.get((request.method, request.path_params.get("operation", "")))
    if not handler:
        return JSONResponse({"ok": False, "error": "不支持的管理操作"}, status_code=404)
    if not backend._APP_TOKEN:
        return JSONResponse({"ok": False, "error": "请在桌面应用后台中管理桌面关系"}, status_code=409)
    # The original handlers enforce body bounds, roles, revisions, evidence and locks.
    return await getattr(backend, handler)(_AuthorizedRequest(request, backend._APP_TOKEN))
