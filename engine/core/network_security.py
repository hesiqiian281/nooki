"""Small fail-closed checks for network-facing service configuration."""
from __future__ import annotations

import ipaddress


def requires_onebot_token(host: str) -> bool:
    """Require authentication unless the OneBot listener is a loopback literal.

    Hostnames other than ``localhost`` are treated as network-facing: resolving
    them here would introduce a second DNS decision before the actual bind.
    """
    value = str(host or "").strip().lower()
    if value == "localhost":
        return False
    if value.startswith("[") and value.endswith("]"):
        value = value[1:-1]
    try:
        address = ipaddress.ip_address(value)
    except ValueError:
        return True
    return not address.is_loopback


def validate_onebot_bind(host: str, access_token: str) -> None:
    """Refuse an unauthenticated OneBot listener reachable beyond this host."""
    if requires_onebot_token(host) and not str(access_token or "").strip():
        raise ValueError(
            "HOST 不是本机 loopback 地址；为避免未认证的 OneBot 控制连接，"
            "请先在 .env 设置非空 ONEBOT_V11_ACCESS_TOKEN。"
        )


def resolve_onebot_access_token(short_name: str, adapter_name: str) -> str:
    """Resolve the app's legacy alias and NoneBot's canonical env name safely."""
    short = str(short_name or "").strip()
    adapter = str(adapter_name or "").strip()
    if short and adapter and short != adapter:
        raise ValueError(
            "ONEBOT_ACCESS_TOKEN 与 ONEBOT_V11_ACCESS_TOKEN 不一致；"
            "请统一成同一个令牌。"
        )
    return adapter or short
