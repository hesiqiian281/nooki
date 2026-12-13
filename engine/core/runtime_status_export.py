"""Explicit, read-only projection of already-loaded nonsecret DeepSeek fields.

No config/application imports, environment access, files, network or store reads.
The host supplies a field reader; this module never enumerates that object.
Registration is default-off and is NOT called by production startup.
"""
import math


ROUTE = "/app/api/runtime-status-export"
FIELDS = (
    ("DESKTOP_MEMORY_INTENT_ENABLED", "desktop_memory_intent_enabled"),
    ("PROVIDER", "provider"),
    ("MODEL", "model"),
    ("BASE_URL", "public_base_url"),
    ("TEMPERATURE", "temperature"),
    ("SAMPLING_EXTRAS", "sampling_extras"),
    ("TOP_P", "top_p"),
    ("FREQUENCY_PENALTY", "frequency_penalty"),
    ("PRESENCE_PENALTY", "presence_penalty"),
    ("MAX_TOKENS", "max_output_tokens"),
    ("LLM_RETRIES", "transport_retries"),
)
# Closed public identifiers, not a claim about provider availability/prices.
# Unknown/custom identifiers are withheld, never echoed or hash-exported.
_MODELS = frozenset({
    "deepseek-flash", "deepseek-pro", "deepseek-v4-flash", "deepseek-v4-pro",
    "deepseek-chat", "deepseek-reasoner",
})
_BASES = frozenset({"https://api.deepseek.com", "https://api.deepseek.com/v1"})
_NUMBERS = {
    "temperature": (0, 2), "top_p": (0, 1),
    "frequency_penalty": (0, .6), "presence_penalty": (0, .4),
}
_BOOLEANS = frozenset({"desktop_memory_intent_enabled", "sampling_extras"})
_HEADERS = {"Cache-Control": "no-store", "Pragma": "no-cache",
            "X-Content-Type-Options": "nosniff"}


def _public_value(name, value):
    if name in _BOOLEANS:
        return value if type(value) is bool else None
    if name == "provider":
        return "deepseek" if type(value) is str and value == "deepseek" else None
    if name == "model":
        return value if type(value) is str and value in _MODELS else None
    if name == "public_base_url":
        if type(value) is str and value.rstrip("/") in _BASES:
            return value.rstrip("/")
        return None
    if name in _NUMBERS:
        low, high = _NUMBERS[name]
        return value if (type(value) in (int, float) and low <= value <= high
                         and math.isfinite(value)) else None
    if name == "max_output_tokens":
        return value if type(value) is int and 1 <= value <= 1_048_576 else None
    if name == "transport_retries":
        return value if type(value) is int and 0 <= value <= 3 else None
    return None


def snapshot(read_loaded_field):
    """Read exactly eleven named attributes once; no defaults or raw errors.

    The injected reader must use an already-loaded object, e.g. getattr(config,
    name), NOT load/reload an env/config file. Values are configured fields,
    not proof of a particular request's overrides or an atomic config revision.
    """
    values = {}
    for source, public in FIELDS:
        try:
            values[public] = _public_value(public, read_loaded_field(source))
        except Exception:
            # Even exception messages may contain credentials or private paths.
            values[public] = None
    if values["provider"] != "deepseek":
        values["model"] = values["public_base_url"] = None
    missing = [public for _, public in FIELDS if values[public] is None]
    return {"schema": 1, "scope": "loaded_configuration_only",
            "complete": not missing, "values": values, "unavailable": missing}


def register_routes(app, *, enabled=False, is_authorized=None, read_loaded_field=None):
    """An explicit future host seam; no production caller/enable switch added.

    Only existing host authentication is accepted. No new token reader, auth
    bypass, CORS permission, general field selector or file-export path exists.
    """
    if enabled is not True:
        return False
    if not callable(is_authorized) or not callable(read_loaded_field):
        raise ValueError("runtime_status_export_ports_required")
    from fastapi import Request
    from fastapi.responses import JSONResponse

    async def export(request: Request):
        if request.client is None or request.client.host not in {"127.0.0.1", "::1"}:
            return JSONResponse({"error": "local_only"}, status_code=403, headers=_HEADERS)
        try:
            allowed = is_authorized(request) is True
        except Exception:
            allowed = False
        if not allowed:
            return JSONResponse({"error": "unauthorized"}, status_code=401, headers=_HEADERS)
        if request.scope.get("query_string", b""):
            return JSONResponse({"error": "no_parameters"}, status_code=400, headers=_HEADERS)
        return JSONResponse(snapshot(read_loaded_field), headers=_HEADERS)

    app.add_api_route(ROUTE, export, methods=["GET"], include_in_schema=False,
                      name="runtime_status_export")
    return True
