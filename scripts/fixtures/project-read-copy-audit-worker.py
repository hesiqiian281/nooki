"""R2-B own audit child, explicit only; no source files/config/model imports."""
import os
from pathlib import Path
import queue
import re
import sys
import threading
import time
import json

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'engine'))
from core import project_read_copy_audit as api
from core.project_read_process import OwnedExitWitness

VERSION = 'local-copy-audit-pipe-v1'
ID = re.compile(r'[a-f0-9]{48}')


def main():
    global VERSION
    body = sys.argv[1:] == ['--private-copy-body-audit']
    view = sys.argv[1:] == ['--private-copy-view-audit']
    if not body and not view and sys.argv[1:] != ['--private-copy-audit'] or os.name != 'nt':
        return 2
    if view:
        VERSION = 'local-copy-view-audit-pipe-v1'
    elif body:
        VERSION = 'local-copy-body-audit-pipe-v1'
    frames, ended = queue.Queue(maxsize=4), threading.Event()
    store = nonce = None
    sequence, expires = -1, time.time_ns()//1000000+5000
    alive = threading.Event()
    alive.set()

    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(65538)
                if len(raw) > 65537 or not raw.endswith(b'\n'):
                    break
                value = json.loads(raw)
                if api.canonical(value) != raw[:-1]:
                    break
                frames.put_nowait(value)
        except Exception:
            pass
        finally:
            ended.set()

    input_thread = threading.Thread(target=ingest, daemon=True)
    input_thread.start()
    watcher = None
    try:
        while True:
            try:
                msg = frames.get(timeout=.025)
            except queue.Empty:
                if ended.is_set() or time.time_ns()//1000000 >= expires+1000:
                    return 0
                continue
            ok, code, ack = False, 'audit_failed', None
            try:
                base = ['version', 'nonce', 'requestId', 'sequence', 'op']
                keys = base+(['hostPath', 'ownerPid'] if nonce is None else ['record'] if msg.get('op') == 'append' else [])
                if (not api.exact(msg, keys) or msg['version'] != VERSION or type(msg['requestId']) is not str
                        or not ID.fullmatch(msg['requestId']) or type(msg['sequence']) is not int
                        or msg['sequence'] != sequence+1 or not 0 <= msg['sequence'] <= 93):
                    raise ValueError()
                sequence = msg['sequence']
                if nonce is None:
                    if (msg['op'] != 'init' or type(msg['nonce']) is not str or not ID.fullmatch(msg['nonce'])
                            or type(msg['ownerPid']) is not int or msg['ownerPid'] != os.getppid()):
                        raise ValueError()
                    parent = Path(msg['hostPath'])
                    if parent.parent != ROOT/'.runtime-cache' or not re.fullmatch(r'project-copy-audit-[A-Za-z0-9_-]+', parent.name):
                        raise ValueError()
                    nonce = msg['nonce']
                    witness = OwnedExitWitness(msg['ownerPid'])

                    def watchdog():
                        while alive.is_set() and not witness.poll():
                            if time.time_ns()//1000000 >= expires+1000:
                                os._exit(4)
                            time.sleep(.025)
                        if alive.is_set():
                            os._exit(4)

                    watcher = threading.Thread(target=watchdog, daemon=True)
                    watcher.start()
                    factory = api.capture_copy_view_audit if view else api.capture_copy_body_audit if body else api.capture_copy_audit
                    store = factory(enabled=True, host_path=str(parent))
                    ok, code = True, 'ready'
                elif msg['nonce'] != nonce:
                    raise ValueError()
                elif msg['op'] == 'append':
                    if store.status()['records'] == 0:
                        end = msg['record'].get('expiresAtMs')
                        now = time.time_ns()//1000000
                        if view:
                            try:
                                expires = api.initial_view_expiry(end, now)
                            except Exception:
                                if type(end) is int:
                                    sys.stderr.write(json.dumps({'code': 'initial_deadline_invalid', 'remainingMs': end-now})+'\n')
                                    sys.stderr.flush()
                                raise
                            if expires != end:
                                sys.stderr.write(json.dumps({'code': 'initial_deadline_clamped', 'remainingMs': end-now})+'\n')
                                sys.stderr.flush()
                        else:
                            if type(end) is not int or not now < end <= now+60000:
                                raise ValueError()
                            expires = end
                    elif time.time_ns()//1000000 >= expires and msg['record'].get('stage') not in ('closing', 'withheld'):
                        raise ValueError()
                    ack = store.append(msg['record'])
                    ok, code = True, 'committed'
                elif msg['op'] == 'close':
                    ok = store.close()
                    code = 'closed' if ok else 'close_unknown'
                else:
                    raise ValueError()
            except Exception:
                pass
            response = {'version': VERSION, 'nonce': nonce, 'requestId': msg.get('requestId'), 'sequence': msg.get('sequence'),
                        'pid': os.getpid(), 'ok': ok, 'code': code, 'ack': ack, 'status': store.status() if store else None}
            sys.stdout.buffer.write(api.canonical(response)+b'\n')
            sys.stdout.buffer.flush()
            if not ok and store is None or msg.get('op') == 'close':
                return 0 if ok else 2
    finally:
        alive.clear()
        if store:
            store.close()
        # The owner ends stdin only AFTER it receives close ACK. Returning before
        # that EOF leaves a daemon holding BufferedReader's lock at shutdown.
        input_thread.join(.75)
        if watcher:
            watcher.join(.1)
        if input_thread.is_alive() or watcher is not None and watcher.is_alive():
            os._exit(4)  # bounded uncertain cleanup, never fake a clean exit


if __name__ == '__main__':
    sys.exit(main())
