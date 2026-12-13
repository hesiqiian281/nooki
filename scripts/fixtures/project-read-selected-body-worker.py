"""Private selected-body worker; separately versioned, explicit only."""
import base64
import json
import os
from pathlib import Path
import queue
import re
import secrets
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'engine'))
from core import project_read_selected_metadata as meta
from core import project_read_selected_body as body
from core import project_read_windows as abi
from core.project_read_process import OwnedExitWitness

VERSION = 'selected-copy-body-pipe-v1'
ID = re.compile('[a-f0-9]{48}')


def main():
    if sys.argv[1:] != ['--private-selected-body'] or os.name != 'nt':
        return 2
    frames, cancelled, ended, alive = queue.Queue(maxsize=4), threading.Event(), threading.Event(), threading.Event()
    alive.set()
    reader = nonce = run_id = scope_digest = expires = watcher = approval = approval_ref = None
    sequence = 0

    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(65538)
                if len(raw) > 65537 or not raw.endswith(b'\n'):
                    break
                value = json.loads(raw)
                if meta.canonical(value) != raw[:-1]:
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

    input_thread = threading.Thread(target=ingest, daemon=True)
    input_thread.start()
    try:
        while True:
            try:
                msg = frames.get(timeout=.025)
            except queue.Empty:
                if ended.is_set() or expires is not None and time.time_ns()//1000000 >= expires:
                    return 0
                continue
            ok, code, result = False, 'protocol_invalid', None
            try:
                keys = ['version', 'nonce', 'requestId', 'sequence', 'op']
                if nonce is None:
                    keys += ['ownerPid', 'scope', 'remainingMs', 'sentAtMs', 'sourceRef', 'profileVersion']
                elif msg.get('op') == 'authorize':
                    keys += ['grant']
                elif msg.get('op') == 'capture':
                    keys += ['approvalRef']
                if (not meta.exact(msg, keys) or msg['version'] != VERSION or type(msg['requestId']) is not str or not ID.fullmatch(msg['requestId'])
                        or type(msg['sequence']) is not int or msg['sequence'] != sequence+1 or msg['sequence'] > 36):
                    raise ValueError()
                sequence = msg['sequence']
                if nonce is None:
                    if msg['op'] != 'seed' or msg['profileVersion'] != body.VERSION:
                        raise ValueError()
                    channel = meta._new_main_channel(enabled=True, parent_pid=msg['ownerPid'], nonce=msg['nonce'], cancelled=cancelled)
                    source = meta._accept_main_scope(channel, msg['scope'], msg['remainingMs'], msg['sentAtMs'])
                    nonce, expires = msg['nonce'], msg['scope']['expiresAtMs']
                    run_id, scope_digest = msg['scope']['runId'], msg['scope']['scopeDigest']
                    witness = OwnedExitWitness(msg['ownerPid'])

                    def watchdog():
                        while alive.is_set() and not witness.poll():
                            if time.time_ns()//1000000 >= expires:
                                cancelled.set()
                                time.sleep(.25)
                                if alive.is_set():
                                    os._exit(4)
                                return
                            time.sleep(.025)
                        if alive.is_set():
                            os._exit(4)

                    watcher = threading.Thread(target=watchdog, daemon=True)
                    watcher.start()
                    reader = body.create_selected_body_reader(enabled=True, source=source, channel=channel, source_ref=msg['sourceRef'])
                    ok, code = True, 'selected_seed'
                else:
                    if msg['nonce'] != nonce:
                        raise ValueError()
                    if msg['op'] in ('prepare', 'verify'):
                        value = reader.prepare() if msg['op'] == 'prepare' and sequence == 2 else reader.verify() if msg['op'] == 'verify' else None
                        if value is None:
                            raise ValueError()
                        ok, code, result = value['ok'], value['code'], value['metadata']
                    elif msg['op'] == 'authorize':
                        approval = reader.authorize(msg['grant'])
                        approval_ref = secrets.token_hex(24)
                        ok, code, result = True, 'body_authorized', {'approvalRef': approval_ref}
                    elif msg['op'] == 'capture':
                        current = approval
                        matches = approval_ref is not None and msg['approvalRef'] == approval_ref
                        approval = approval_ref = None
                        value = reader.capture(current if matches else None)
                        ok, code = value['ok'], value['code']
                        result = [{'relative': f['relative'], 'data': base64.b64encode(f['bytes']).decode('ascii'), 'sha256': f['sha256']}
                                  for f in value['files']] if ok else None
                    elif msg['op'] == 'close':
                        ok = reader.close()
                        code = 'selected_closed' if ok else 'close_unknown'
                    else:
                        raise ValueError()
            except abi.ReadError as error:
                code = str(error) if str(error) in abi._CODES | {'approval_invalid'} else 'source_unavailable'
            except Exception:
                pass
            response = {'version': VERSION, 'nonce': nonce, 'requestId': msg.get('requestId'), 'sequence': msg.get('sequence'), 'pid': os.getpid(),
                        'runId': run_id, 'scopeDigest': scope_digest, 'ok': ok, 'code': code, 'result': result, 'state': reader.status() if reader else None}
            encoded = meta.canonical(response)
            if len(encoded) > 400000:
                return 3
            sys.stdout.buffer.write(encoded+b'\n')
            sys.stdout.buffer.flush()
            if code == 'protocol_invalid' or msg['op'] == 'close':
                return 0 if ok else 2
    finally:
        alive.clear()
        if reader:
            reader.close()
        input_thread.join(.75)
        if watcher:
            watcher.join(.1)
        if input_thread.is_alive() or watcher is not None and watcher.is_alive():
            os._exit(4)


if __name__ == '__main__':
    sys.exit(main())
