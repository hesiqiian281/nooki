"""Explicit synthetic parent factory; same original ComputerRunBudget reaches the old pipe.

No provider/config/user data. UI is local read-only; parent/worker use one original
deadline. Native PID exit witnesses are retained by the original Python owner.
"""
import asyncio
import json
from pathlib import Path
import secrets
import sys
import time
import threading

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'engine'))
from core.computer_run_budget import ComputerRunBudget
from core.local_code_pipe import create_owned_copy_selection_pipe_for_test
from core import local_code_channel as wire


async def main():
    if sys.argv[1:] != ['--owned-copy-select-parent-only']:
        return 2
    loop = asyncio.get_running_loop()
    # Node's inherited Windows stdin handle is synchronous, not an IOCP pipe.
    # Keep the original asyncio loop and subprocess transport; bound only this
    # outer stdio ingestion through one owned daemon thread.
    frames = asyncio.Queue(maxsize=4)
    def offer(raw):
        if frames.full():
            while not frames.empty():
                frames.get_nowait()
            frames.put_nowait(None)
        else:
            frames.put_nowait(raw)
    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(65538)
                loop.call_soon_threadsafe(offer, raw if raw and len(raw) <= 65537 and raw.endswith(b'\n') else None)
                if not raw or len(raw) > 65537 or not raw.endswith(b'\n'):
                    return
        except Exception:
            if not loop.is_closed():
                loop.call_soon_threadsafe(offer, None)
    input_thread = threading.Thread(target=ingest, daemon=True)
    input_thread.start()
    pipe = None
    sequence = 0
    pending = None
    selection_wait = None
    try:
        raw = await frames.get()
        boot = json.loads(raw)
        if (type(boot) is not dict or set(boot) != {'expiresAtMs', 'maxActions', 'readBytes', 'fault'}
                or type(boot['expiresAtMs']) is not int or not time.time_ns() // 1000000 < boot['expiresAtMs'] <= time.time_ns() // 1000000 + 120000):
            return 2
        deadline = time.monotonic() + (boot['expiresAtMs'] - time.time_ns() // 1000000) / 1000
        binding = {'runId': secrets.token_hex(24), 'parentRef': secrets.token_hex(24), 'rootRef': secrets.token_hex(24),
                   'rootVersion': 'owned-copy-v1', 'recipientVersion': 'local-only-v1', 'generation': 1}
        budget = ComputerRunBudget(30, clock=time.monotonic)  # original parent fixture issuer, not native helper
        async def select_owned(request):
            nonlocal selection_wait
            if selection_wait is not None:
                raise ValueError('selection_replayed')
            future = loop.create_future()
            selection_wait = (request['selectionRef'], future)
            print(json.dumps({'selectionRequest': {k: request[k] for k in ('selectionRef', 'rootPath', 'relativeFiles', 'expiresAtMs')}}), flush=True)
            try:
                return await future
            finally:
                selection_wait = None
        pipe = create_owned_copy_selection_pipe_for_test(enabled=True, binding=binding, budget=budget, current=lambda: binding, on_copy_selection=select_owned,
            deadline=deadline, expires_at_ms=boot['expiresAtMs'], max_actions=boot['maxActions'],
            source={'variant': 'normal', 'fault': boot['fault'], 'readBytes': boot['readBytes'], 'ackDelayMs': 0})
        await pipe.start(); pipe.claim(binding, deadline, boot['expiresAtMs'], budget=budget)
        print(json.dumps({'ready': True, 'budget': budget.snapshot()}), flush=True)
        async def respond(message):
            nonlocal sequence
            sequence += 1
            sent = {'version': wire.VERSION, 'binding': binding, 'requestId': secrets.token_hex(24), 'sequence': sequence,
                    'operation': 'query', 'arguments': message}
            try:
                value = wire.decode(await pipe.exchange(wire.encode(sent)))
                print(json.dumps({'reply': value, 'budget': budget.snapshot()}), flush=True)
            except Exception:
                print(json.dumps({'error': 'parent_stopped', 'budget': budget.snapshot()}), flush=True)
        while True:
            raw = await frames.get()
            if not raw or len(raw) > 65537:
                break
            message = json.loads(raw)
            if type(message) is dict and set(message) == {'selectionReply', 'result'}:
                if selection_wait is None or message['selectionReply'] != selection_wait[0] or selection_wait[1].done():
                    pipe.cancel(); break
                selection_wait[1].set_result(message['result'])
                continue
            if message == {'cancel': True}:
                pipe.cancel(); break
            if type(message) is not dict or set(message) != {'kind', 'data'} or pending and not pending.done():
                print(json.dumps({'error': 'request_invalid'}), flush=True); continue
            pending = asyncio.create_task(respond(message))
    finally:
        if selection_wait and not selection_wait[1].done():
            selection_wait[1].cancel()
        if pipe:
            pipe.cancel()
            await pipe.aclose(1)
            if pending:
                await asyncio.gather(pending, return_exceptions=True)
            for _ in range(3):
                if pipe.status()['cleanup'] != 'pending':
                    break
                await pipe.aclose(1)
            input_thread.join(.2)
            print(json.dumps({'closed': pipe.status(), 'receipt': pipe.receipt, 'inputThreadExited': not input_thread.is_alive()}), file=sys.stderr, flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
