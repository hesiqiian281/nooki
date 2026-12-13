"""Default-off private text configuration pin; no config loader or provider.

The source is a trusted backend-only port. Public metadata is never authority;
the opaque pin must also be held by the accepting task. No credential is returned.
"""
import copy
import secrets

from . import local_agent_runtime_contract as wire


def create_authority(*, enabled=False, source=None):
    if type(enabled) is not bool:
        raise wire.PortError("enablement_invalid")
    if not enabled:
        return None
    if not callable(source):
        raise wire.PortError("configuration_source_invalid")
    return _TextAuthority(source)


class _TextAuthority:
    def __init__(self, source):
        self._source = source
        self._pin = None
        self._private = None
        self._public = None
        self._revoked = False

    def __repr__(self):
        return "<local text configuration authority>"

    def _read(self):
        try:
            value = self._source()
            keys = {"endpoint", "model", "credential", "epoch", "policyRevision", "networkRevision", "dailyLimit", "maxOutputTokens"}
            if not wire.exact(value, keys) or type(value["credential"]) is not str or not value["credential"]:
                raise ValueError()
            # Copy only this explicitly fixed shape; do not serialize, print or return the credential.
            return dict(value)
        except Exception:
            raise wire.PortError("configuration_unavailable") from None

    def prepare(self):
        if self._pin is not None and not self._revoked:
            raise wire.PortError("configuration_busy")
        private = self._read()
        public = {key: value for key, value in private.items() if key != "credential"}
        public["credentialRevision"] = secrets.token_hex(32)
        try:
            recipient = wire.configuration(public)
        except Exception:
            raise wire.PortError("configuration_invalid") from None
        pin = object()
        self._pin, self._private, self._public, self._revoked = pin, private, public, False
        return pin, copy.deepcopy(public), copy.deepcopy(recipient)

    def configuration(self, pin):
        if pin is not self._pin or self._pin is None or self._revoked:
            raise wire.PortError("configuration_pin_invalid")
        try:
            live = self._read()
            if live != self._private:
                self._revoked = True
                raise wire.PortError("configuration_changed")
        except wire.PortError:
            self._revoked = True
            self._private = None
            raise
        return copy.deepcopy(self._public)

    def revoke(self, pin):
        if pin is not self._pin or self._pin is None:
            raise wire.PortError("configuration_pin_invalid")
        self._revoked = True
        self._private = None

