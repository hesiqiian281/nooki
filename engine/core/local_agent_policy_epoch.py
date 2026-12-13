"""Default-off private policy epochs, with no configuration or network loader."""
import threading
import weakref

from . import local_agent_runtime_contract as wire

_ISSUED = weakref.WeakSet()


def create(*, enabled=False, daily_limit=None, max_output_tokens=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if not (daily_limit is None or wire.integer(daily_limit, 1000000000)) or not wire.integer(max_output_tokens, 512, 1):
        raise wire.PortError("policy_invalid")
    authority = _Policy(daily_limit, max_output_tokens)
    _ISSUED.add(authority)
    return authority, authority._controller


def is_authority(value):
    try:
        return type(value) is _Policy and value in _ISSUED
    except (TypeError, ValueError):
        return False


class _Policy:
    def __init__(self, daily_limit, max_output_tokens):
        self._lock = threading.Lock()
        self._controller = object()
        self._daily, self._output = daily_limit, max_output_tokens
        self._policy_epoch = self._network_epoch = 1
        self._failed = False

    def __repr__(self):
        return "<local agent policy authority>"

    def snapshot(self):
        if not self._lock.acquire(blocking=False):
            raise wire.PortError("policy_unavailable")
        try:
            if self._failed:
                raise wire.PortError("policy_unavailable")
            return {"policyRevision": "p" + str(self._policy_epoch), "networkRevision": "n" + str(self._network_epoch),
                    "dailyLimit": self._daily, "maxOutputTokens": self._output}
        finally:
            self._lock.release()

    def set_limits(self, controller, *, daily_limit, max_output_tokens):
        if controller is not self._controller:
            raise wire.PortError("policy_denied")
        if not self._lock.acquire(blocking=False):
            self._failed = True
            raise wire.PortError("policy_unavailable")
        try:
            if not (daily_limit is None or wire.integer(daily_limit, 1000000000)) or not wire.integer(max_output_tokens, 512, 1):
                self._failed = True
                raise wire.PortError("policy_invalid")
            if self._failed or self._policy_epoch >= 1000000:
                self._failed = True
                raise wire.PortError("policy_unavailable")
            self._policy_epoch += 1
            self._daily, self._output = daily_limit, max_output_tokens
        finally:
            self._lock.release()

    def network_changed(self, controller):
        if controller is not self._controller:
            raise wire.PortError("policy_denied")
        if not self._lock.acquire(blocking=False):
            self._failed = True
            raise wire.PortError("policy_unavailable")
        try:
            if self._failed or self._network_epoch >= 1000000:
                self._failed = True
                raise wire.PortError("policy_unavailable")
            self._network_epoch += 1
        finally:
            self._lock.release()
