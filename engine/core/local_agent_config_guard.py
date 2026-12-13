"""Default-off snapshot/reload guard for a trusted, explicitly routed source.

The guard is only sound if every mutation of the underlying source goes through
reload(). It does not import or modify the application's real config module.
"""
import threading

from . import local_agent_runtime_contract as wire


def create_guard(*, enabled=False, reader=None, reloader=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if not callable(reader) or not callable(reloader):
        raise wire.PortError("configuration_source_invalid")
    return _Guard(reader, reloader)


class _Guard:
    def __init__(self, reader, reloader):
        self._reader = reader
        self._reloader = reloader
        self._lock = threading.Lock()
        self._epoch = 1
        self._available = True

    def __repr__(self):
        return "<local text configuration guard>"

    def snapshot(self):
        if not self._lock.acquire(blocking=False):
            raise wire.PortError("configuration_busy")
        try:
            if not self._available:
                raise wire.PortError("configuration_unavailable")
            try:
                value = self._reader()
            except Exception:
                raise wire.PortError("configuration_unavailable") from None
            expected = {"endpoint", "model", "credential", "policyRevision", "networkRevision", "dailyLimit", "maxOutputTokens"}
            if not wire.exact(value, expected):
                raise wire.PortError("configuration_invalid")
            return {**value, "epoch": self._epoch}
        except wire.PortError:
            raise
        except Exception:
            raise wire.PortError("configuration_unavailable") from None
        finally:
            self._lock.release()

    def reload(self):
        if not self._lock.acquire(blocking=False):
            raise wire.PortError("configuration_busy")
        try:
            if self._epoch >= 1000000:
                self._available = False
                raise wire.PortError("configuration_epoch_exhausted")
            # Even a failed or partially applied reload permanently changes the epoch.
            self._epoch += 1
            self._available = False
            try:
                self._reloader()
            except Exception:
                raise wire.PortError("configuration_reload_failed") from None
            self._available = True
        except wire.PortError:
            raise
        except Exception:
            raise wire.PortError("configuration_reload_failed") from None
        finally:
            self._lock.release()
