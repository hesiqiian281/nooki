"""R2-A private main child: seed once, metadata once, close. No body opcode."""
import json
import os
from pathlib import Path
import queue
import re
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'engine'))
from core import project_read_selected_metadata as api
from core.project_read_process import OwnedExitWitness

VERSION = 'selected-copy-metadata-pipe-v1'
ID = re.compile(r'[a-f0-9]{48}')


def main():
    global VERSION
    held = sys.argv[1:] == ['--private-selected-held-metadata']
    if not held and sys.argv[1:] != ['--private-selected-metadata'] or os.name != 'nt':
        return 2
    if held:
        VERSION = 'selected-copy-held-metadata-pipe-v1'
    frames, cancelled, ended = queue.Queue(maxsize=4), threading.Event(), threading.Event()
    nonce = run_id = scope_digest = None
    reader = None
    expires = None
    last_sequence = 0
    alive = threading.Event()
    alive.set()
    watcher = None

    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(65538)
                if len(raw) > 65537 or not raw.endswith(b'\n'):
                    break
                value = json.loads(raw)
                if api.canonical(value) != raw[:-1]:
                    break
                if nonce and value == {'version': VERSION, 'nonce': nonce, 'cancel': True}:
                    cancelled.set()
                else:
                    frames.put_nowait(value)
        except Exception:
            pass
        finally:
            cancelled.set()
            ended.set()

    thread = threading.Thread(target=ingest, daemon=True)
    thread.start()

    def retire():
        alive.clear()
        if reader:
            reader.close()
        thread.join(.75)
        if watcher:
            watcher.join(.1)
        if thread.is_alive() or watcher is not None and watcher.is_alive():
            os._exit(4)

    while True:
        try:
            msg = frames.get(timeout=.025)
        except queue.Empty:
            if ended.is_set() or expires is not None and time.time_ns()//1000000 >= expires:
                retire()
                return 0
            continue
        ok, code, result = False, 'protocol_invalid', None
        request_id = msg.get('requestId') if type(msg) is dict else None
        sequence = msg.get('sequence') if type(msg) is dict else None
        try:
            keys = ['version', 'nonce', 'requestId', 'sequence', 'op']
            if nonce is None:
                keys += ['ownerPid', 'scope', 'remainingMs', 'sentAtMs']
            if (not api.exact(msg, keys) or msg['version'] != VERSION or type(request_id) is not str or not ID.fullmatch(request_id)
                    or type(sequence) is not int or sequence != last_sequence+1 or sequence > (32 if held else 3)):
                raise ValueError()
            last_sequence = sequence
            if nonce is None:
                if msg['op'] != 'seed':
                    raise ValueError()
                channel = api._new_main_channel(enabled=True, parent_pid=msg['ownerPid'], nonce=msg['nonce'], cancelled=cancelled)
                source = api._accept_main_scope(channel, msg['scope'], msg['remainingMs'], msg['sentAtMs'])
                nonce, expires = msg['nonce'], msg['scope']['expiresAtMs']
                run_id, scope_digest = msg['scope']['runId'], msg['scope']['scopeDigest']
                witness = OwnedExitWitness(msg['ownerPid'])

                def watchdog():
                    while alive.is_set() and not witness.poll():
                        if time.time_ns()//1000000 >= expires:
                            cancelled.set()
                            time.sleep(.25)
                            if alive.is_set():
                                os._exit(4)  # this exact child only; no parent/QQ action
                            return
                        time.sleep(.025)
                    if alive.is_set():
                        os._exit(4)

                watcher = threading.Thread(target=watchdog, daemon=True)
                watcher.start()
                reader = api.create_selected_metadata_reader(enabled=True, source=source, channel=channel)
                ok, code = True, 'selected_seed'
            else:
                if msg['nonce'] != nonce:
                    raise ValueError()
                if msg['op'] == 'prepare' and sequence == 2:
                    value = reader.prepare()
                    ok, code, result = value['ok'], value['code'], value['metadata']
                elif held and msg['op'] == 'verify':
                    value = reader.verify()
                    ok, code, result = value['ok'], value['code'], value['metadata']
                elif msg['op'] == 'close':
                    ok = reader.close()
                    code = 'selected_closed' if ok else 'close_unknown'
                else:
                    raise ValueError()
        except Exception:
            code = 'protocol_invalid'
        response = {'version': VERSION, 'nonce': nonce, 'requestId': request_id, 'sequence': sequence,
                    'pid': os.getpid(), 'runId': run_id, 'scopeDigest': scope_digest, 'ok': ok, 'code': code,
                    'result': result, 'state': reader.status() if reader else None}
        data = api.canonical(response)
        if len(data) > 65536:
            return 3
        sys.stdout.buffer.write(data+b'\n')
        sys.stdout.buffer.flush()
        if code == 'protocol_invalid' or msg['op'] == 'close':
            retire()
            return 0 if ok else 2


if __name__ == '__main__':
    sys.exit(main())
