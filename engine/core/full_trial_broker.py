"""Shared-budget broker core. No credential discovery or network implementation."""
import asyncio
import json
import os
import time
import uuid
from decimal import Decimal
from pathlib import Path


class BrokerDenied(RuntimeError):
    pass


class SharedBroker:
    def __init__(self, ledger: Path, *, clock=time.time):
        self.ledger = Path(ledger)
        self.clock = clock
        self.key = ""
        self.permit = None
        self.rows = []
        self.lock = asyncio.Lock()
        self.stopped = False
        self.closed = False
        self.pending = set()
        # Existing ledgers are evidence, never implicitly resumed or cleared.
        if self.ledger.exists():
            raise BrokerDenied("existing_ledger_requires_new_review")

    def authorize(self, *, approval_id, calls, ceiling_cny, expires_at, provider, model):
        if self.permit is not None or self.closed:
            raise BrokerDenied("already_bound")
        ceiling = Decimal(str(ceiling_cny))
        if (not isinstance(approval_id, str) or not approval_id.strip()
                or type(calls) is not int or not 1 <= calls <= 1000
                or not ceiling.is_finite() or ceiling <= 0
                or type(expires_at) not in (int, float)
                or not self.clock() < expires_at <= self.clock() + 3600
                or provider != "https://api.deepseek.com" or model != "deepseek-flash"):
            raise BrokerDenied("invalid_approval")
        self.permit = dict(id=approval_id, calls=calls, ceiling=str(ceiling),
                           expires=expires_at, provider=provider, model=model)
        self._save()

    def set_key(self, key):
        if self.lock.locked() or self.closed or self.stopped:
            raise BrokerDenied("credential_change_blocked")
        if not isinstance(key, str) or not key.strip() or len(key) > 4096:
            raise BrokerDenied("invalid_credential")
        self.key = key

    def _save(self):
        data = dict(permit=self.permit, rows=self.rows, stopped=self.stopped)
        self.ledger.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.ledger.with_name(self.ledger.name + "." + uuid.uuid4().hex)
        with temporary.open("x", encoding="utf-8") as file:
            json.dump(data, file, ensure_ascii=False)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, self.ledger)

    async def send(self, kind, payload, *, reserve_cny, transport=None):
        # Only trusted host code supplies transport/reservation. No default network.
        if transport is None:
            raise BrokerDenied("real_transport_not_enabled")
        async with self.lock:
            permit = self.permit
            reserve = Decimal(str(reserve_cny))
            if (kind not in {"chat", "work"} or not permit or not self.key
                    or self.closed or self.stopped or self.clock() >= permit["expires"]
                    or len(self.rows) >= permit["calls"] or not reserve.is_finite() or reserve <= 0):
                raise BrokerDenied("permit_exhausted_or_invalid")
            if payload.get("thinking", {}).get("type") not in {"disabled", "enabled"}:
                raise BrokerDenied("thinking_invalid")
            if payload.get('thinking', {}).get('type') == 'enabled' and payload.get('reasoning_effort') != 'max':
                raise BrokerDenied('reasoning_configuration_invalid')
            if payload.get("model") != permit["model"]:
                raise BrokerDenied("model_mismatch")
            exposure = sum(Decimal(row["risk"]) for row in self.rows)
            if exposure + reserve > Decimal(permit["ceiling"]):
                raise BrokerDenied("budget_exhausted")
            row = dict(kind=kind, index=len(self.rows)+1, status="reserved", risk=str(reserve))
            self.rows.append(row)
            try:
                self._save()  # Must persist before a request can leave.
            except BaseException:
                self.stopped = True
                raise
            try:
                # Cancellation does not release reservation or authorize retry.
                actual = asyncio.create_task(transport(payload, self.key))
                self.pending.add(actual)
                actual.add_done_callback(self.pending.discard)
                actual.add_done_callback(lambda task: task.exception() if not task.cancelled() else None)
                result = await asyncio.wait_for(asyncio.shield(actual), timeout=max(0.001, permit["expires"] - self.clock()))
                cost = Decimal(str(result["cost_cny"]))
                if not cost.is_finite() or cost < 0 or cost > reserve:
                    raise BrokerDenied("usage_cost_outside_reservation")
                if self.closed or self.stopped or self.clock() >= permit["expires"]:
                    raise BrokerDenied("cancelled_during_request")
                row.update(status="settled", risk=str(cost))
                self._save()
                return result["response"]
            except BaseException:
                row.update(status="unknown", risk=str(reserve))
                self.stopped = True
                self._save()
                raise

    def close(self):
        self.closed = True
        self.stopped = True
        self.key = ""
        if self.permit:
            self._save()
    async def settle_close(self):
        self.close()
        while self.pending:
            await asyncio.gather(*tuple(self.pending), return_exceptions=True)
        async with self.lock:
            pass
        return {"closed": True, "inflight": 0, "unknown_preserved": any(r['status'] == 'unknown' for r in self.rows)}
