"""Fixed MR8 private pipe. Only own compiled fixture; never app startup/API."""
import asyncio
import os
from pathlib import Path
import queue
import sys
import threading
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[2]/'engine'))
from core import model_read_private_session as session
from core.computer_run_budget import ComputerRunBudget


async def main():
    # The sole original ledger exists before the first host confirmation or init reply.
    boot = time.monotonic()
    budget = ComputerRunBudget(3, max_output_tokens=128, reported_total_limit=256, clock=time.monotonic, started_at=boot)
    prior = budget.reserve([dict(role='user', content='MR8 owned prior')], semantic=True)
    budget.report_usage(prior, dict(prompt_tokens=2, completion_tokens=1, total_tokens=3))
    budget.complete_request(prior)
    incoming = queue.Queue(maxsize=4)
    ingress = dict(eof=False, invalid=False)

    def ingest():
        while True:
            raw = sys.stdin.buffer.readline(session.MAX_FRAME + 1)
            if not raw:
                ingress['eof'] = True
            if len(raw) > session.MAX_FRAME:
                ingress['invalid'] = True
            try:
                incoming.put(raw, timeout=.5)
            except queue.Full:
                ingress['invalid'] = True
                return
            if not raw or len(raw) > session.MAX_FRAME:
                return

    reader = threading.Thread(target=ingest, daemon=True)
    reader.start()
    owner = None
    binding = None
    dispatch_sequence = None
    settlement_sent = False

    def emit(number, reply):
        output = {k: binding[k] for k in ('ownerRef', 'runId', 'nonce', 'generation')}
        output.update(protocol=session.PROTOCOL, sequence=number, pid=os.getpid(), **reply)
        line = session.canonical(output) + b'\n'
        if len(line) > session.MAX_FRAME:
            raise session.PrivateReadError('reply_limit')
        sys.stdout.buffer.write(line)
        sys.stdout.buffer.flush()

    def emit_settlement():
        nonlocal settlement_sent
        if dispatch_sequence is not None and not settlement_sent and owner._task is not None and owner._task.done():
            emit(dispatch_sequence, dict(ok=True, code='work_settled', payload=owner.status()))
            settlement_sent = True

    try:
        while time.monotonic() < boot + 65:
            if owner:
                emit_settlement()
            if owner and (owner.status()['reason'] == 'expired' or time.time()*1000 >= owner._expires):
                await owner.close()
                return 1
            try:
                raw = incoming.get_nowait()
            except queue.Empty:
                await asyncio.sleep(.005)
                continue
            if not raw:
                if owner:
                    await owner.close()
                return 0 if owner and owner.status()['closed'] else 2
            frame = session.decode_frame(raw)
            if owner is None:
                keys = {'protocol', 'ownerRef', 'runId', 'nonce', 'generation', 'sequence', 'operation', 'payload'}
                p = frame.get('payload')
                if (set(frame) != keys or frame['protocol'] != session.PROTOCOL or type(frame['sequence']) is not int or frame['sequence'] != 0
                        or frame['operation'] != 'init' or type(p) is not dict or set(p) != {'parentPid', 'revision', 'remainingMs', 'expiresAtMs', 'case'}
                        or type(p['parentPid']) is not int or p['parentPid'] != os.getppid()
                        or type(p['remainingMs']) is not int or not 0 < p['remainingMs'] <= 60000 or type(p['expiresAtMs']) is not int):
                    raise session.PrivateReadError('init_denied')
                binding = {k: frame[k] for k in ('ownerRef', 'runId', 'nonce', 'generation')}
                binding['revision'] = p['revision']
                deadline = min(boot + 60, time.monotonic() + p['remainingMs']/1000, time.monotonic() + p['expiresAtMs']/1000-time.time())
                owner = session.create_private_read_session_for_test(enabled=True, budget=budget, shared_lock=asyncio.Lock(), binding=binding,
                    deadline=deadline, expires_at_ms=min(p['expiresAtMs'], int((time.time()+60)*1000)), case=p['case'])
                reply = dict(ok=True, code='ready', payload=await owner.start())
            else:
                reply = await owner.handle(frame)
            if frame['operation'] == 'close':
                # Node writes close and then EOF without waiting for our ACK.
                # Join the actual reader before allowing interpreter teardown.
                reader.join(.5)
                if reader.is_alive() or not ingress['eof'] or ingress['invalid']:
                    return 3
                reply['payload']['inputReaderJoined'] = True
            if frame['operation'] == 'dispatch' and reply['ok']:
                dispatch_sequence = frame['sequence']
                if owner._case == 'exit-during-held':
                    await owner._flow._model.started.wait()
                    reply['payload'] = owner.status()
                    emit(frame['sequence'], reply)
                    # Explicit OWN fault: no formatter/child IO has begun.
                    # The host must reject its still-original settlement Promise.
                    os._exit(7)
            # Closing waits the SAME task; its completion event precedes close ACK.
            emit_settlement()
            if owner._case == 'drop-dispatch-reply' and frame['operation'] == 'dispatch':
                continue
            if owner._case == 'close-ack-missing' and frame['operation'] == 'close':
                return 1
            emit(frame['sequence'], reply)
            if frame['operation'] == 'close':
                return 1 if owner._case == 'exit-after-close-ack' else 0 if reply['payload']['closed'] else 1
        return 1
    except Exception:
        return 2
    finally:
        if owner:
            await owner.close()
        reader.join(.5)
        if reader.is_alive():
            # Fail-only emergency exit of this owned child, never claim clean
            # interpreter shutdown with a thread blocked in buffered stdin.
            os._exit(3)


if __name__ == '__main__':
    if sys.argv[1:] != ['--mr8-private-fixture']:
        raise SystemExit(2)
    raise SystemExit(asyncio.run(main()))
