"""Public recipient metadata and private configuration pinning for computer tasks."""
import hashlib
import json
from urllib.parse import urlsplit
from . import config


def revision() -> str:
    # Key material never leaves the process; only its configuration digest does.
    return hashlib.sha256(json.dumps([config.BASE_URL, config.VISION_MODEL, config.API_KEY],
                                     ensure_ascii=False).encode("utf-8")).hexdigest()


def summary() -> dict:
    try:
        url = urlsplit(config.BASE_URL)
        host = url.hostname or ""
        origin = f"{url.scheme}://{'[' + host + ']' if ':' in host else host}"
        if url.port:
            origin += f":{url.port}"
        valid = url.scheme in {"http", "https"} and bool(url.hostname) and not url.username and not url.password
    except (ValueError, TypeError):
        origin, valid = "", False
    return {"configured": bool(valid and config.API_KEY and config.VISION_MODEL),
            "recipient": origin if valid else "", "model": str(config.VISION_MODEL or "")[:160],
            "revision": revision(), "vision_tools": "unverified"}
