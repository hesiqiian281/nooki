"""Default-off, one-shot DeepSeek text exchange for exact MockTransport ONLY.

This component freezes the real text schema, not the OWN1 byte-token protocol.
No production meter, parent permit, billing receipt or network authority is
created. The real input bound is unavailable: assess_text_input always blocks
production. No tokenizer download, config/secret reader or ordinary app import.
"""
import asyncio
import hashlib
import json
import math
import weakref

from . import llm_deepseek_text as codec

CONTRACT = 'ds-text-mock-attempt-v1'
_URL = 'https://owned-ds-text-attempt.invalid/chat/completions'
_OWNED = weakref.WeakSet()
_MISSING = (
    'version_matched_complete_message_token_bound',
    'server_revision_or_enforceable_model_change_policy',
    'original_parent_meter_and_receipt_integration',
)


class DeepSeekAttemptError(ValueError):
    pass


def _enabled(value):
    if type(value) is not bool:
        raise DeepSeekAttemptError('enablement_invalid')
    return value


def _freeze(body):
    try:
        return codec.encode_text_request(enabled=True, body=body)
    except codec.DeepSeekTextError:
        raise DeepSeekAttemptError('ds_attempt_request_denied') from None


def _metadata(raw):
    return dict(bodyHash=hashlib.sha256(raw).hexdigest(), serializedBytes=len(raw),
                model=codec.MODEL, outputCap=json.loads(raw)['max_tokens'])


def assess_text_input(*, enabled=False, body=None):
    """Read-only request assessment. Bytes/characters/context size are NOT tokens.

    No caller-supplied number, successful usage sample or copied source metadata
    can mint the missing bound. Material intake needs a separately reviewed
    version-matched implementation; this function does not load artifacts.
    """
    if not _enabled(enabled):
        return None
    raw = _freeze(body)
    return dict(**_metadata(raw), decision='blocked', reason='ds_input_bound_unavailable',
                inputTokenUpperBound=None, missing=list(_MISSING),
                runtimeAuthorizationIssued=False, billingReceiptIssued=False,
                productionReady=False)


def create_offline_text_attempt(*, enabled=False, body=None, transport=None, deadline=None):
    """Freeze synchronously; one start() task; only installed HTTPX MockTransport.

    deadline is an absolute running-loop time (at most 30s), a fixture limit,
    NOT an original parent budget or permission. There is no production mode.
    """
    if not _enabled(enabled):
        return None
    import httpx
    if type(transport) is not httpx.MockTransport:
        raise DeepSeekAttemptError('ds_attempt_mock_transport_required')
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        raise DeepSeekAttemptError('ds_attempt_loop_unavailable') from None
    if (type(deadline) not in (int, float) or not loop.time() < deadline <= loop.time()+30
            or not math.isfinite(deadline)):
        raise DeepSeekAttemptError('ds_attempt_deadline_denied')
    instance = _Attempt(_freeze(body), transport, loop, deadline, httpx)
    _OWNED.add(instance)
    return instance


class _Attempt:
    def __init__(self, raw, transport, loop, deadline, httpx):
        self._raw, self._transport, self._loop = raw, transport, loop
        self._deadline, self._httpx = deadline, httpx
        self._metadata = _metadata(raw)
        self._task, self._spent, self._closed = None, False, False
        self._sent, self._settled, self._unknown = False, False, False
        self._cleanup_pending, self._cleanup_failed, self._reason = False, False, ''

    def __repr__(self):
        return '<private offline text attempt>'

    def _live(self):
        if type(self) is not _Attempt or self not in _OWNED:
            raise DeepSeekAttemptError('ds_attempt_unowned')
        if asyncio.get_running_loop() is not self._loop:
            raise DeepSeekAttemptError('ds_attempt_loop_changed')
        if self._closed:
            raise DeepSeekAttemptError('ds_attempt_closed')
        if self._loop.time() >= self._deadline:
            raise DeepSeekAttemptError('ds_attempt_expired')

    def start(self):
        self._live()
        if self._spent:
            raise DeepSeekAttemptError('ds_attempt_reused')
        self._spent = True  # before task scheduling or any transport callback
        self._task = self._loop.create_task(self._exchange())
        def done(task):
            self._settled = True  # includes cancellation before coroutine entry
            if task.cancelled():
                self._unknown = self._sent
                self._reason = self._reason or 'ds_attempt_cancelled'
            else:
                task.exception()  # observe failure even if the caller stops awaiting
        self._task.add_done_callback(done)
        return self._task  # actual I/O task, never a detached timeout proxy

    async def _exchange(self):
        client = None
        try:
            self._live()
            async with asyncio.timeout_at(self._deadline):
                client = self._httpx.AsyncClient(transport=self._transport, trust_env=False,
                    follow_redirects=False, timeout=max(.001, self._deadline-self._loop.time()))
                self._live()
                self._sent = True  # attempted I/O, not proof the server accepted it
                async with client.stream('POST', _URL, content=self._raw,
                        headers={'Content-Type': 'application/json'}) as response:
                    data = bytearray()
                    async for chunk in response.aiter_bytes():
                        if len(data)+len(chunk) > codec.MAX_RESPONSE_BYTES:
                            raise DeepSeekAttemptError('ds_attempt_response_limit')
                        data.extend(chunk)
                    status = response.status_code
                self._live()
                result = codec.decode_text_response(enabled=True, request=self._raw,
                    response=bytes(data), status_code=status)
                self._live()
                return result  # data-only usage/content; never billing or goal evidence
        except asyncio.CancelledError:
            self._unknown = self._sent
            self._reason = self._reason or 'ds_attempt_cancelled'
            raise
        except Exception as error:
            self._unknown = self._sent
            self._reason = (str(error) if type(error) is DeepSeekAttemptError else
                'ds_attempt_response_unproven' if type(error) is codec.DeepSeekTextError else
                'ds_attempt_expired' if type(error) is TimeoutError else 'ds_attempt_response_unknown')
            raise DeepSeekAttemptError(self._reason) from None
        finally:
            if client is not None:
                self._cleanup_pending = True
                try:
                    await client.aclose()
                except BaseException:
                    self._cleanup_failed = True
                    self._unknown = self._sent
                    self._reason = 'ds_attempt_cleanup_failed'
                    raise DeepSeekAttemptError(self._reason) from None
                finally:
                    self._cleanup_pending = False
                if not client.is_closed:
                    self._cleanup_failed = True
                    self._unknown = self._sent
                    self._reason = 'ds_attempt_cleanup_unproven'
                    raise DeepSeekAttemptError(self._reason)
            self._settled = True

    def close(self):
        if type(self) is not _Attempt or self not in _OWNED:
            raise DeepSeekAttemptError('ds_attempt_unowned')
        if asyncio.get_running_loop() is not self._loop:
            raise DeepSeekAttemptError('ds_attempt_loop_changed')
        self._closed = True
        self._reason = self._reason or 'ds_attempt_closed'
        if self._task is not None and not self._task.done() and not self._task.cancelling():
            self._task.cancel()
        return self.snapshot()  # cleanup pending is never final success

    def snapshot(self):
        return dict(contract=CONTRACT, bodyHash=self._metadata['bodyHash'],
            serializedBytes=self._metadata['serializedBytes'], model=self._metadata['model'],
            outputCap=self._metadata['outputCap'], spent=self._spent, closed=self._closed,
            sent=self._sent, ioSettled=self._settled, responseUnknown=self._unknown,
            pending=self._task is not None and not self._task.done(), reason=self._reason,
            cleanupPending=self._cleanup_pending, cleanupFailed=self._cleanup_failed,
            parentBudgetBound=False, providerAuthenticated=False, billingSettled=False,
            productionReady=False, runtimeAuthorizationIssued=False)


def contract_status():
    return dict(contract=CONTRACT, mockSingleAttemptImplemented=True,
        trustedInputBoundAvailable=False, productionHttpDispatchImplemented=False,
        parentBudgetBound=False, productionReady=False, formalAgentConnected=False,
        globalHardLimitGuaranteed=False, runtimeAuthorizationIssued=False, billingReceiptIssued=False)
