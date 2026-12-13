"""Fixed PR3 owned native worker, no arbitrary path/content/model/command input."""
import base64
import ctypes
from ctypes import wintypes as w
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
from core import project_read_owned_fixture as fixtures
from core import project_read_windows as native

VERSION = 'project-read-native-v1'
ID = re.compile(r'[a-f0-9]{48}')


def exact(value, keys):
    return type(value) is dict and value.keys() == set(keys)


def main():
    if sys.argv[1:] != ['--owned-native-only']:
        return 2
    cancelled, frames = threading.Event(), queue.Queue(maxsize=4)
    nonce = None
    reader = None
    fixture = None
    seen = set()
    expires = None
    fault = 'none'
    fault_used = False
    def ingest():
        try:
            while True:
                raw = sys.stdin.buffer.readline(65538)
                if len(raw) > 65536 or not raw.endswith(b'\n'):
                    break
                obj = json.loads(raw)
                if nonce and exact(obj, ['version', 'nonce', 'cancel']) and obj == {'version': VERSION, 'nonce': nonce, 'cancel': True}:
                    cancelled.set()
                else:
                    frames.put_nowait(obj)
        except Exception:
            pass
        finally:
            cancelled.set()
    input_thread = threading.Thread(target=ingest, daemon=True)
    input_thread.start()
    while True:
        try:
            msg = frames.get(timeout=.05)
        except queue.Empty:
            if cancelled.is_set() or expires is not None and time.time_ns() // 1000000 >= expires:
                if reader:
                    reader.close()
                return 0
            continue
        request_id = msg.get('requestId') if type(msg) is dict else None
        reply, ok, code = None, False, 'protocol_invalid'
        try:
            if type(request_id) is not str or not ID.fullmatch(request_id) or request_id in seen or len(seen) >= 32:
                raise ValueError()
            seen.add(request_id)
            if nonce is None:
                if (not exact(msg, ['version', 'nonce', 'requestId', 'op', 'expiresAtMs', 'readBytes', 'fault', 'ownerPid'])
                        or msg['version'] != VERSION or msg['op'] != 'seed'
                        or type(msg['nonce']) is not str or not ID.fullmatch(msg['nonce'])
                        or type(msg['expiresAtMs']) is not int or not time.time_ns() // 1000000 < msg['expiresAtMs'] <= time.time_ns() // 1000000 + 120000
                        or type(msg['ownerPid']) is not int or msg['ownerPid'] != os.getppid()
                        or type(msg['readBytes']) is not int or not 1 <= msg['readBytes'] <= 524288
                        or msg['fault'] not in ('none', 'read_ack_lost', 'close_ack_lost', 'hold_read_ack')):
                    raise ValueError()
                nonce, expires, fault = msg['nonce'], msg['expiresAtMs'], msg['fault']
                dll = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
                open_process, wait, close_handle = dll.OpenProcess, dll.WaitForSingleObject, dll.CloseHandle
                open_process.argtypes, open_process.restype = [w.DWORD, w.BOOL, w.DWORD], w.HANDLE
                wait.argtypes, wait.restype = [w.HANDLE, w.DWORD], w.DWORD
                close_handle.argtypes, close_handle.restype = [w.HANDLE], w.BOOL
                owner = open_process(0x100000, False, msg['ownerPid'])
                if not owner:
                    raise ValueError()
                def owner_watchdog():
                    try:
                        while wait(owner, 25) == 0x102:
                            if time.time_ns() // 1000000 >= expires:
                                cancelled.set()
                                # Independent fail-safe for an ACK or kernel operation that never settles.
                                time.sleep(.25)
                                os._exit(4)
                        os._exit(4)  # self-owned worker only, never kill the parent/QQ
                    finally:
                        close_handle(owner)
                threading.Thread(target=owner_watchdog, daemon=True).start()
                fixture = fixtures.create_owned_fixture_for_test(enabled=True)
                reader = native.create_owned_windows_reader_for_test(enabled=True, fixture=fixture, expires_at_ms=expires,
                    cancelled=cancelled, parent_guard=lambda: True, physical_read_limit=msg['readBytes'])
                if fault != 'none':
                    actual_read, actual_close = reader._native.read, reader._native.close
                    def read(handle, count):
                        nonlocal fault_used
                        data = actual_read(handle, count)
                        if not fault_used and fault in ('read_ack_lost', 'hold_read_ack'):
                            fault_used = True
                            if fault == 'read_ack_lost':
                                raise native.ReadError('read_count_unknown')
                            # ACK wait, not a simulated permanently blocked kernel read.
                            cancelled.wait(.1)
                        return data
                    def close(handle):
                        nonlocal fault_used
                        actual_close(handle)
                        if not fault_used and fault == 'close_ack_lost':
                            fault_used = True
                            raise native.ReadError('close_unknown')
                    reader._native.read, reader._native.close = read, close
                reply = {'rootPath': fixtures.fixture_evidence_for_test(fixture)['root']}
                ok, code = True, 'owned_seed'
            else:
                if not exact(msg, ['version', 'nonce', 'requestId', 'op']) or msg['version'] != VERSION or msg['nonce'] != nonce:
                    raise ValueError()
                if msg['op'] != 'close' and (cancelled.is_set() or time.time_ns() // 1000000 >= expires):
                    raise native.ReadError('cancelled' if cancelled.is_set() else 'expired')
                if msg['op'] == 'prepare':
                    prepared = reader.prepare()
                    ok, code, reply = prepared['ok'], prepared['code'], prepared['identity']
                elif msg['op'] == 'verify':
                    reply = reader.verify_prepared()
                    ok, code = reply is not None, 'owned_metadata'
                elif msg['op'] == 'capture':
                    result = reader.capture()
                    ok, code = result['ok'], result['code']
                    reply = [{'relative': f['relative'], 'data': base64.b64encode(f['bytes']).decode('ascii'), 'sha256': f['sha256']}
                             for f in result['files']] if ok else None
                elif msg['op'] == 'close':
                    reader.close()
                    ok, code = True, 'owned_close'
                else:
                    raise ValueError()
        except native.ReadError as error:
            code = str(error) if str(error) in native._CODES else 'source_unavailable'
        except Exception:
            code = 'protocol_invalid'
        value = {'version': VERSION, 'nonce': nonce, 'requestId': request_id, 'pid': os.getpid(),
                 'ok': ok, 'code': code, 'result': reply, 'state': reader.status() if reader else None}
        encoded = json.dumps(value, ensure_ascii=True, separators=(',', ':')).encode()
        if len(encoded) > 65536:
            return 3
        sys.stdout.buffer.write(encoded + b'\n'); sys.stdout.buffer.flush()
        if not ok and code == 'protocol_invalid' or msg.get('op') == 'close':
            input_thread.join(.2)
            return 0 if ok else 2


if __name__ == '__main__':
    sys.exit(main())
