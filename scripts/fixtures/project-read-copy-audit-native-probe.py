"""Own-stage Windows audit probes. Faults exist ONLY in this test program."""
import hashlib
import json
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'engine'))
from core import project_read_copy_audit as api

CASES = ('normal', 'capacity', 'short-write', 'flush', 'readback', 'close-unknown', 'collision', 'root-replace')


def main():
    if len(sys.argv) != 3 or sys.argv[1] != '--probe' or sys.argv[2] not in CASES or os.name != 'nt':
        return 2
    scenario = sys.argv[2]
    cache = ROOT/'.runtime-cache'
    cache.mkdir(exist_ok=True)
    if cache.is_symlink() or cache.resolve() != cache:
        return 2
    stage = Path(tempfile.mkdtemp(prefix='project-copy-audit-native-', dir=cache))
    root = stage/'audit'
    root.mkdir()
    store = api.capture_copy_audit(enabled=True, host_path=str(root))
    run_id, expiry, checks = secrets.token_hex(24), time.time_ns()//1000000+60000, []

    def record(seq=1, action='accepted', op='begin', used=0, digest=None):
        return {'version': 'local-copy-parent-audit-v1', 'runId': run_id, 'sequence': seq, 'stage': action,
                'operation': op, 'actionsUsed': used, 'expiresAtMs': expiry, 'scopeDigest': digest,
                'io': {'readBytes': 0, 'physicalReadUpperBound': 0, 'readCalls': 0, 'openAttempts': 0, 'readBytesUnknown': False}}

    denied = False
    actual_fault = False
    try:
        if scenario == 'short-write':
            actual = store._native.write
            store._native.write = lambda h, data: actual(h, data[:-1])
            actual_fault = True
        if scenario == 'flush':
            def broken_flush(handle):
                raise api.abi.AuditError('injected_flush_failure')
            store._native.flush = broken_flush
            actual_fault = True
        if scenario == 'readback':
            actual = store._native.readback
            store._native.readback = lambda h, count: b'X'+actual(h, count)[1:]
            actual_fault = True
        if scenario == 'collision':
            target = root/'own-marker.txt'
            target.write_bytes(b'owned collision marker')
            os.link(target, root/(run_id+'.jsonl'))
        if scenario == 'root-replace':
            moved = stage/'original'
            root.rename(moved)
            root.mkdir()
        try:
            ack = store.append(record())
        except api.abi.AuditError:
            denied = True
        expected_denied = scenario in ('short-write', 'flush', 'readback', 'collision')
        assert denied == expected_denied
        checks.append('expected-ack-or-refusal')
        if expected_denied:
            assert store.status()['records'] == 0 and store.status()['committedBytes'] == 0 and store.status()['failed']
            checks.append('uncertain-write-not-acknowledged')
        else:
            assert ack['digest'] == hashlib.sha256(api.canonical(record())).hexdigest()
            seq, used, digest = 1, 0, None
            if scenario == 'capacity':
                for used in range(1, 31):
                    op = 'select_scope' if used == 1 else 'metadata'
                    seq += 1
                    store.append(record(seq, 'reserved', op, used, digest))
                    digest = 'b'*64
                    seq += 1
                    store.append(record(seq, 'settled', op, used, digest))
            store.append(record(seq+1, 'closing', 'lifecycle', used, digest))
            assert store.status()['terminal']
            checks.append('terminal-record-committed')
        if scenario == 'close-unknown':
            actual = store._native.close
            once = []

            def uncertain_close(handle):
                actual(handle)
                if not once:
                    once.append(True)
                    raise api.abi.AuditError('injected_close_ack_loss')

            store._native.close = uncertain_close
            actual_fault = True
        closed = store.close()
        if scenario == 'close-unknown':
            assert not closed and store.status()['cleanup'] == 'unknown' and store.status()['ownedHandles'] > 0
            checks.append('unknown-close-not-cleared')
        else:
            assert closed and store.status()['ownedHandles'] == 0
            checks.append('actual-handles-closed')
        if scenario == 'collision':
            assert (root/'own-marker.txt').read_bytes() == b'owned collision marker'
            checks.append('collision-does-not-overwrite')
        if scenario == 'root-replace':
            assert (stage/'original'/(run_id+'.jsonl')).is_file() and not (root/(run_id+'.jsonl')).exists()
            checks.append('retained-root-not-redirected')
        if not expected_denied:
            written = (stage/'original' if scenario == 'root-replace' else root)/(run_id+'.jsonl')
            data = written.read_bytes()
            assert len(data) == store.status()['committedBytes'] and hashlib.sha256(data).hexdigest() == store.status()['sha256']
            checks.append('own-audit-readback-matches-committed-hash')
            if scenario == 'capacity':
                assert len(data) > 8192 and len(data) <= 94208 and store.status()['records'] == 62
                checks.append('new-capacity-old-limit-not-expanded')
        report = {'passed': True, 'scenario': scenario, 'checks': checks, 'runId': run_id, 'state': store.status(),
                  'faultInjectionOnActualNative': actual_fault, 'realUserDirectoryRead': False, 'productionReady': False}
        (stage/'report.json').write_text(json.dumps(report, ensure_ascii=True, indent=2)+'\n', encoding='utf-8')
        print(json.dumps({'stage': str(stage.relative_to(ROOT)), 'scenario': scenario, 'checks': len(checks), 'exitCode': 0}))
        return 0
    finally:
        store.close()


if __name__ == '__main__':
    sys.exit(main())
