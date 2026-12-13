"""Private, default-off config guard bootstrap; no task, route or model sender."""
from . import local_agent_runtime_contract as wire


def start(*, enabled=False, config_module=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    # Loading is behind explicit enablement; only a trusted backend boot caller
    # can supply the actual config module, before plugins/requests are started.
    from threading import Lock
    from .local_agent_real_config_source import install_at_boot
    from .local_agent_policy_epoch import is_authority
    state = {"provider": None}
    state_lock = Lock()

    def policy():
        if not state_lock.acquire(blocking=False):
            raise wire.PortError("policy_unavailable")
        try:
            provider = state["provider"]
        finally:
            state_lock.release()
        if provider is None:
            raise wire.PortError("policy_unavailable")
        return provider.snapshot()

    guard = install_at_boot(enabled=True, config_module=config_module, policy=policy)

    class Boot:
        def bind_policy(self, provider):
            if not state_lock.acquire(blocking=False):
                raise wire.PortError("policy_binding_invalid")
            try:
                if state["provider"] is not None or not is_authority(provider):
                    raise wire.PortError("policy_binding_invalid")
                state["provider"] = provider
            finally:
                state_lock.release()

        def snapshot(self):
            # Internal backend port only; it is not registered with an app route.
            return guard.snapshot()

        def __repr__(self):
            return "<local agent backend bootstrap>"

    return Boot()
