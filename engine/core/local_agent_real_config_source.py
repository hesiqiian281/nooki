"""Private boot-time integration of the opt-in config guard.

This module is not imported by normal app startup. The caller must install it
before plugins, routes, threads or other code can call config.reload().
"""
from . import local_agent_config_guard
from . import local_agent_runtime_contract as wire


def install_at_boot(*, enabled=False, config_module=None, policy=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if (getattr(config_module, "__name__", None) != "core.config"
            or not callable(getattr(config_module, "_reload_without_local_agent_guard", None))
            or not callable(policy) or getattr(config_module, "_LOCAL_AGENT_RELOAD_GUARD", None) is not None):
        raise wire.PortError("configuration_source_invalid")

    def read():
        limits = policy()
        if not wire.exact(limits, {"policyRevision", "networkRevision", "dailyLimit", "maxOutputTokens"}):
            raise wire.PortError("configuration_invalid")
        return {"endpoint": config_module.BASE_URL, "model": config_module.MODEL,
                "credential": config_module.API_KEY, **limits}

    guard = local_agent_config_guard.create_guard(enabled=True, reader=read,
                                                  reloader=config_module._reload_without_local_agent_guard)
    config_module._LOCAL_AGENT_RELOAD_GUARD = guard
    return guard
