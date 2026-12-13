"""Process-level transport policy; model/persona settings stay shared.

The desktop host sets these flags explicitly before starting the backend.
Standalone bot.py keeps its original QQ transport unless it is desktop mode.
No renderer or request payload can change this policy at runtime.
"""
import os
from collections.abc import Mapping


def qq_channel_enabled(environ: Mapping[str, str] | None = None) -> bool:
    env = os.environ if environ is None else environ
    return env.get("DESKTOP_APP_MODE") != "1" or env.get("DESKTOP_QQ_ENABLED") == "1"


def summary() -> dict:
    return {"chat_channel": "desktop-direct", "requires_napcat": False,
            "qq_enabled": qq_channel_enabled()}
