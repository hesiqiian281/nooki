"""Exact PIDs from our own Electron app metrics, never enumerate processes."""
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'engine'))
from core.project_read_process import OwnedExitWitness


def main():
    if sys.argv[1:] != ['--owned-ui-exit-witness'] or os.name != 'nt':
        return 2
    witnesses = {}
    failed = False
    started = time.monotonic()
    for raw in iter(lambda: sys.stdin.buffer.readline(2049), b''):
        try:
            if len(raw) > 2048 or time.monotonic()-started > 150:
                raise ValueError()
            msg = json.loads(raw)
            if type(msg) is not dict or set(msg) != {'op', 'pids'} or msg['op'] not in ('add', 'finish'):
                raise ValueError()
            pids = msg['pids']
            if type(pids) is not list or len(pids) > 32 or len(set(pids)) != len(pids) or any(type(p) is not int or not 1 <= p <= 0xffffffff for p in pids):
                raise ValueError()
            if msg['op'] == 'add':
                if len(set(witnesses) | set(pids)) > 32:
                    raise ValueError()
                for pid in pids:
                    if pid not in witnesses:
                        witnesses[pid] = OwnedExitWitness(pid)
                result = {'ok': not failed, 'registered': sorted(witnesses)}
            else:
                if pids:
                    raise ValueError()
                end = time.monotonic()+4
                while time.monotonic() < end and not all(w.poll() for w in witnesses.values()):
                    time.sleep(.01)
                rows = [{'pid': pid, 'exited': witness.poll()} for pid, witness in witnesses.items()]
                result = {'ok': bool(rows) and not failed and all(row['exited'] for row in rows), 'processes': rows,
                          'openWitnessHandles': sum(bool(w._handle) for w in witnesses.values()), 'processEnumerationUsed': False}
            sys.stdout.write(json.dumps(result)+'\n')
            sys.stdout.flush()
            if msg['op'] == 'finish':
                return 0 if result['ok'] else 3
        except Exception as error:
            failed = True
            reason = str(error) if str(error) in ('owned_pid_invalid', 'owned_pid_unavailable', 'owned_pid_close_failed', 'owned_pid_wait_failed') else 'frame_invalid'
            sys.stdout.write(json.dumps({'ok': False, 'code': 'owned_exit_unverified', 'reason': reason})+'\n')
            sys.stdout.flush()
            return 3
    return 3


if __name__ == '__main__':
    sys.exit(main())
