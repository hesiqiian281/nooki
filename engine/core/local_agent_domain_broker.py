"""Default-off owned-loopback broker candidate, pre-admitted parents only.

No provider, child creation, DB opener, account discovery, publication or
takeover. Only this host's enrolled directory clients/requests become refs.
"""
import asyncio
import secrets
import threading
from .local_agent_domain_broker_wire import BrokerError, Codec, MAX_FRAME, VERSION, identifier
from .local_agent_domain_directory import _Client, DomainDirectoryError, check_transport_client, mark_transport_unknown

_BOUND, _BIND_LOCK = set(), threading.Lock()
MAX_CLIENTS, MAX_ADMISSIONS = 16, 128


def create_domain_broker(*, enabled=False, clock_ms=None):
    if type(enabled) is not bool:
        raise BrokerError("enablement_invalid")
    if not enabled:
        return None
    if not callable(clock_ms):
        raise BrokerError("broker_ports_invalid")
    return _Broker(clock_ms)


class _Broker:
    def __init__(self, clock):
        self._clock, self._last = clock, 0
        self._rows, self._tasks, self._writers = {}, set(), set()
        self._server = self._loop = None
        self._closed = self._started = False
        self._accepted = self._connections = 0

    def _same_loop(self):
        loop = asyncio.get_running_loop()
        if self._loop is None:
            self._loop = loop
        if loop is not self._loop:
            raise BrokerError("broker_loop_denied")

    def _now(self):
        try:
            now = self._clock()
            if type(now) is not int or not self._last <= now <= 9_007_199_254_740_991:
                raise ValueError()
            self._last = now
            return now
        except Exception:
            raise BrokerError("broker_clock_denied") from None

    def enroll(self, admission, requests, *, caller_guard):
        self._same_loop()
        if self._closed or self._started or len(self._rows) >= MAX_CLIENTS:
            raise BrokerError("broker_enrollment_closed")
        if (type(admission) is not _Client or admission in _BOUND
                or admission._directory._clients.get(admission) is not admission._row
                or type(requests) is not tuple or not 1 <= len(requests) <= 8
                or any(type(r) is not object for r in requests) or len(set(requests)) != len(requests)
                or not callable(caller_guard)):
            raise BrokerError("broker_admission_denied")
        with _BIND_LOCK:
            if admission in _BOUND or len(_BOUND)>=MAX_ADMISSIONS:
                raise BrokerError("broker_admission_denied")
            _BOUND.add(admission)  # failed/lost bootstrap cannot re-enroll original parent
        expiry = admission._row["parent"]["expiresAtMs"]
        session, key = secrets.token_hex(24), secrets.token_bytes(32)
        row = dict(admission=admission, requests={secrets.token_hex(24):r for r in requests}, tickets={},
            attempted=set(), used=set(), expiry=expiry, guard=caller_guard, key=key,
            codec=Codec(key, session, "broker"), claimed=False, stop="", cleanupPending=False, cleanupAttempted=False)
        self._rows[session] = row
        self._guard(row)
        return session  # private host ref; no wire registration endpoint

    def _guard(self, row):
        if self._closed or row["stop"]:
            raise BrokerError("broker_channel_closed")
        try:
            if self._now() >= row["expiry"]:
                raise BrokerError("broker_expired")
            if row["guard"]() is not True:
                raise BrokerError("broker_peer_denied")
            # Wire replies are not allowed to outlive the original parent/domain.
            # Reuse the exact directory guard, without a new admission or budget.
            check_transport_client(row["admission"])
            if self._now() >= row["expiry"]:
                raise BrokerError("broker_expired")
        except BrokerError as error:
            row["stop"]=str(error)
            raise
        except Exception:
            row["stop"]="broker_peer_denied"
            raise BrokerError("broker_peer_denied") from None

    async def start(self):
        self._same_loop()
        if self._started or self._closed or not self._rows:
            raise BrokerError("broker_start_denied")
        self._started = True
        try:
            for row in self._rows.values():
                self._guard(row)
            self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0, limit=MAX_FRAME+1,
                backlog=MAX_CLIENTS)
        except Exception:
            self._closed = True
            raise BrokerError("broker_start_denied") from None

    def bootstrap(self, session):
        self._same_loop()
        if not self._server or self._closed or not identifier(session) or session not in self._rows:
            raise BrokerError("broker_bootstrap_denied")
        row = self._rows[session]
        self._guard(row)
        if row["claimed"]:
            raise BrokerError("broker_bootstrap_denied")
        return dict(version=VERSION, host="127.0.0.1", port=self._server.sockets[0].getsockname()[1],
            session=session, key=row["key"].hex(), requests=list(row["requests"]), expiresAtMs=row["expiry"])

    async def _read(self, reader, timeout):
        raw = await asyncio.wait_for(reader.readline(), timeout=timeout)
        if not raw or len(raw)>MAX_FRAME+1 or not raw.endswith(b"\n"):
            raise BrokerError("broker_frame_denied")
        try:
            return raw[:-1].decode("utf-8", errors="strict")
        except UnicodeError:
            raise BrokerError("broker_frame_denied") from None

    async def _write(self, writer, row, kind, payload):
        self._guard(row)
        writer.write((row["codec"].encode(kind,payload)+"\n").encode())
        await asyncio.wait_for(writer.drain(), timeout=min(1, max(.001,(row["expiry"]-self._now())/1000)))

    def _request(self, row, payload):
        if type(payload) is not dict or set(payload)!={"op","ref"} or not identifier(payload["ref"]):
            raise BrokerError("broker_request_denied")
        op, ref = payload["op"], payload["ref"]
        if op == "reserve":
            if ref not in row["requests"] or ref in row["used"]:
                raise BrokerError("broker_request_denied")
            row["used"].add(ref)
            ticket = row["admission"].reserve(row["requests"][ref])
            ticket_ref = secrets.token_hex(24)
            row["tickets"][ticket_ref] = ticket
            return dict(code="reserved", ticketRef=ticket_ref)
        if op not in ("dispatch","cancel") or ref not in row["tickets"]:
            raise BrokerError("broker_request_denied")
        ticket = row["tickets"][ref]
        if op == "dispatch":
            row["attempted"].add(ref)  # retained even when ACK/last action guard is lost
        return getattr(row["admission"],op)(ticket)

    def _stop_row(self, row):
        if not row["stop"]:
            row["stop"] = "broker_connection_closed"
        if row["cleanupAttempted"]:
            return
        row["cleanupAttempted"]=True
        for ref in row["attempted"]:
            try:
                mark_transport_unknown(row["admission"],row["tickets"][ref])
            except Exception:
                row["cleanupPending"] = True
        row["key"] = None  # revoke bootstrap; Python cannot guarantee memory zeroization

    async def _serve(self, reader, writer):
        task=asyncio.current_task()
        self._tasks.add(task)
        self._writers.add(writer)
        row=None
        self._connections+=1
        try:
            # Lifetime connection cap as well as concurrent cap. No attacker retry loop.
            if self._closed or self._connections>MAX_CLIENTS*2 or len(self._writers)>MAX_CLIENTS:
                raise BrokerError("broker_capacity")
            raw=await self._read(reader,1)
            from .local_agent_domain_broker_wire import peek_session
            session=peek_session(raw)
            row=self._rows.get(session)
            if row is None or row["claimed"]:
                row=None
                raise BrokerError("broker_auth_denied")
            row["claimed"]=True  # bad/lost handshake never reuses bootstrap
            frame=row["codec"].decode(raw)
            if frame["kind"]!="hello" or frame["payload"]!={}:
                raise BrokerError("broker_auth_denied")
            self._guard(row)
            await self._write(writer,row,"ready",dict(code="ready"))
            self._accepted+=1
            while True:
                self._guard(row)
                raw=await self._read(reader,min(1,max(.001,(row["expiry"]-self._now())/1000)))
                frame=row["codec"].decode(raw)
                if frame["kind"]!="request":
                    raise BrokerError("broker_request_denied")
                self._guard(row)
                try:
                    reply=self._request(row,frame["payload"])
                except DomainDirectoryError as error:
                    allowed={"journal_exhausted","journal_usage_unknown","journal_dispatch_denied","journal_expired","journal_capacity"}
                    if str(error) not in allowed:
                        raise BrokerError("broker_action_denied") from None
                    reply=dict(code=str(error))
                self._guard(row)
                await self._write(writer,row,"reply",reply)
        except (Exception, asyncio.CancelledError):
            pass  # no raw errors or unauthenticated replies to wire callers
        finally:
            if row is not None:
                self._stop_row(row)
            writer.close()
            try:
                await asyncio.wait_for(writer.wait_closed(),.2)
            except Exception:
                pass
            self._writers.discard(writer)
            self._tasks.discard(task)

    async def close(self):
        self._same_loop()
        self._closed=True
        if self._server:
            self._server.close()
            await self._server.wait_closed()
        for writer in tuple(self._writers):
            writer.close()
        for task in tuple(self._tasks):
            task.cancel()
        if self._tasks:
            await asyncio.wait_for(asyncio.gather(*tuple(self._tasks),return_exceptions=True),2)
        for row in self._rows.values():
            self._stop_row(row)
        return not self._tasks and not self._writers and not any(r["cleanupPending"] for r in self._rows.values())

    def snapshot(self):
        return dict(scope="owned_loopback_broker_candidate", enrolled=len(self._rows),authenticated=self._accepted,
            sockets=len(self._writers), tasks=len(self._tasks), closed=self._closed,
            cleanupPending=any(r["cleanupPending"] for r in self._rows.values()),
            productionDiscoveryImplemented=False,globalHardLimitGuaranteed=False)
