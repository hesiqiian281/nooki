"""Serial T2-B native checks: fresh own copies only, no caller roots or app scans.

No args runs the fixed suite in exact owned child processes and saves new cache
evidence. --owned-case is an internal fixed case selector, not a root selector.
"""
import argparse
import ctypes
from ctypes import wintypes as w
import gc
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import threading
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT/'engine'))
from core import project_read_copy_source as sources
from core import project_read_copy_windows as api
from core import project_read_windows as abi

CASES = {
    'normal': ('normal', 'owned_copy_capture'), 'empty': ('empty', 'owned_copy_capture'),
    'file-max': ('file-max', 'owned_copy_capture'), 'file-over': ('file-over', 'file_limit'),
    'total-max': ('total-max', 'owned_copy_capture'), 'total-over': ('total-over', 'capture_limit'),
    'files-max': ('files-max', 'owned_copy_capture'), 'files-over': ('files-over', 'selection_invalid'),
    'bad-utf8': ('bad-utf8', 'encoding_denied'), 'nul': ('nul', 'encoding_denied'),
    'secret-marker': ('secret-marker', 'content_withheld'),
    'no-approval': ('normal', 'approval_required'), 'json-approval': ('normal', 'approval_required'),
    'wrong-digest': ('normal', 'approval_invalid'), 'metadata-changed': ('normal', 'identity_changed'),
    'existing-hardlink': ('normal', 'object_unsupported'), 'late-hardlink': ('normal', 'object_unsupported'),
    'root-junction': ('normal', 'object_unsupported'), 'parent-junction': ('normal', 'object_unsupported'),
    'offline-attribute': ('normal', 'object_unsupported'), 'active-writer': ('normal', 'open_denied'),
    'late-hardlink-after-read': ('normal', 'object_unsupported'), 'replace-before-body': ('normal', 'identity_changed'),
    'read-ack-lost': ('normal', 'read_count_unknown'), 'short-read-budget': ('file-max', 'read_limit'),
    'cancel-after-read': ('normal', 'cancelled'), 'expire-after-read': ('normal', 'expired'),
    'parent-after-read': ('normal', 'parent_denied'), 'held-read-cancel': ('normal', 'cancelled'),
    'close-ack-lost': ('normal', 'close_unknown'), 'close-before-native-failure': ('normal', 'close_unknown'),
    'resource-curve': ('normal', 'owned_copy_capture'),
}


def handles():
    dll = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
    get = dll.GetProcessHandleCount
    get.argtypes, get.restype = [w.HANDLE, ctypes.POINTER(w.DWORD)], w.BOOL
    value = w.DWORD()
    if not get(w.HANDLE(-1), ctypes.byref(value)):
        raise RuntimeError('own_handle_count_unavailable')
    return value.value


def node_digest(metadata, selected, limits):
    node = shutil.which('node.exe')
    if not node:
        raise RuntimeError('installed_node_missing')
    child = subprocess.run([node, str(ROOT/'scripts/project-read-copy-contract-check.cjs')],
                           input=json.dumps({'metadata': metadata, 'selected': selected, 'limits': limits}).encode(),
                           capture_output=True, timeout=10, cwd=ROOT)
    if child.returncode or child.stderr:
        raise RuntimeError('node_contract_check_failed')
    result = json.loads(child.stdout)
    assert result['inventoryComplete'] is False and result['nativeReadAuthorized'] is False
    return result


def own_junction(link, target, stage):
    assert link.resolve().is_relative_to(stage.resolve()) and target.resolve().is_relative_to(stage.resolve())
    result = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(link), str(target)],
                            capture_output=True, timeout=10)
    assert result.returncode == 0, 'own_junction_setup_failed'


def own_offline_attribute(path):
    dll = ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)
    get, put = dll.GetFileAttributesW, dll.SetFileAttributesW
    get.argtypes, get.restype = [w.LPCWSTR], w.DWORD
    put.argtypes, put.restype = [w.LPCWSTR, w.DWORD], w.BOOL
    old = get(str(path))
    assert old != 0xffffffff and put(str(path), old | 0x1000)
    assert get(str(path)) & 0x1000  # own ordinary local bit only, not a real cloud provider


def one(case):
    variant, expected = CASES[case]
    try:
        source = sources.create_owned_copy_source_for_test(enabled=True, variant=variant)
    except ValueError as error:
        assert case == 'files-over' and str(error) == expected
        return {'case': case, 'expected': expected, 'actual': str(error), 'pid': os.getpid(),
                'passed': True, 'noNativeFactory': True, 'physicalBytes': 0, 'files': None}
    evidence = sources.owned_copy_evidence_for_test(source)
    root, stage = Path(evidence['root']), Path(evidence['stage'])
    target = root/'src/a.js'
    alias = stage/'own-alias.js'
    if case == 'existing-hardlink':
        os.link(target, alias)
    if case in ('root-junction', 'parent-junction'):
        original = root if case == 'root-junction' else root/'src'
        moved = stage/'own-moved-dir'
        assert original.resolve().is_relative_to(stage.resolve()) and moved.resolve().is_relative_to(stage.resolve())
        original.rename(moved)
        own_junction(original, moved, stage)
    if case == 'offline-attribute':
        own_offline_attribute(target)
    blocker = target.open('r+b') if case == 'active-writer' else None
    cancel, entered, release = threading.Event(), threading.Event(), threading.Event()
    wall, allowed = [1000], [True]

    class Trace(abi._Native):
        def __init__(self):
            super().__init__()
            self.actual_bytes = self.enum_calls = self.body_opens = 0
            self.close_attempts, self.native_closed, self.open_names = [], [], []
            self.fault_fired = False

        def open(self, name, *, root=None, directory=False, body=False, enumerate_dir=False):
            self.open_names.append(name)
            assert not enumerate_dir
            if body:
                self.body_opens += 1
                if case == 'replace-before-body' and not self.fault_fired:
                    # New unselected own file + replacement under the owned stage only.
                    old = Path(evidence['root']).joinpath(*evidence['selected'][0].split('/'))
                    moved = stage/'moved-original.txt'
                    assert old.resolve().is_relative_to(stage.resolve()) and moved.resolve().is_relative_to(stage.resolve())
                    old.rename(moved)
                    old.write_bytes(b'not the approved object\n')
                    self.fault_fired = True
            return super().open(name, root=root, directory=directory, body=body, enumerate_dir=enumerate_dir)

        def enumerate(self, handle, *, restart):
            self.enum_calls += 1
            raise RuntimeError('enumeration_forbidden')

        def read(self, handle, count):
            block = super().read(handle, 1 if case == 'short-read-budget' else count)
            self.actual_bytes += len(block)
            if not self.fault_fired and case in ('read-ack-lost', 'late-hardlink-after-read', 'cancel-after-read',
                                                'expire-after-read', 'parent-after-read', 'held-read-cancel'):
                self.fault_fired = True
                if case == 'read-ack-lost':
                    raise OSError('synthetic ACK loss after actual ReadFile')
                if case == 'late-hardlink-after-read':
                    os.link(target, alias)
                if case == 'cancel-after-read':
                    cancel.set()
                if case == 'expire-after-read':
                    wall[0] = 9000
                if case == 'parent-after-read':
                    allowed[0] = False
                if case == 'held-read-cancel':
                    entered.set()
                    if not release.wait(5):
                        raise RuntimeError('owned_test_release_timeout')
            return block

        def close(self, handle):
            assert handle not in self.close_attempts
            self.close_attempts.append(handle)
            if case == 'close-before-native-failure' and not self.fault_fired:
                self.fault_fired = True
                raise OSError('synthetic before CloseHandle')
            result = super().close(handle)
            self.native_closed.append(handle)
            if case == 'close-ack-lost' and not self.fault_fired:
                self.fault_fired = True
                raise OSError('synthetic ACK loss after CloseHandle')
            return result

    native = Trace()
    limits = {'physicalBytes': 65536} if case == 'short-read-budget' else {}
    with patch.object(abi, '_Native', return_value=native):
        reader = api.create_owned_copy_reader_for_test(enabled=True, source=source, cancelled=cancel,
                expires_at_ms=9000, deadline=9, now=lambda: wall[0], clock=lambda: 1,
                parent_guard=lambda: allowed[0], limits=limits)
    preparation = reader.prepare()
    assert native.actual_bytes == 0 and native.body_opens == 0 and native.enum_calls == 0
    bridge = None
    if preparation['ok']:
        if case == 'normal':
            bridge = node_digest(preparation['metadata'], evidence['selected'], dict(reader._limits))
            assert bridge['digest'] == reader.status()['metadataDigest']
        if case == 'metadata-changed':
            # Explicit own test metadata mutation, not touching a user file.
            stat = target.stat()
            os.utime(target, ns=(stat.st_atime_ns, stat.st_mtime_ns+10000000))
        grant = None if case == 'no-approval' else {'accepted': True} if case == 'json-approval' else \
            api.approve_owned_copy_capture_for_test(enabled=True, reader=reader,
                metadata_digest='0'*64 if case == 'wrong-digest' else reader.status()['metadataDigest'])
        if case == 'late-hardlink':
            os.link(target, alias)
        if case == 'held-read-cancel':
            result_box = []
            thread = threading.Thread(target=lambda: result_box.append(reader.capture(grant)))
            thread.start()
            try:
                assert entered.wait(3)
                assert reader.close() is False
                assert reader.status()['cleanup'] == 'pending'
                assert not native.close_attempts
            finally:
                release.set()
                thread.join(6)
            assert not thread.is_alive()
            result = result_box[0]
        else:
            result = reader.capture(grant)
    else:
        result = {'ok': False, 'code': preparation['code'], 'files': None}
    status = reader.status()
    if blocker:
        blocker.close()
    assert result['code'] == expected, (case, expected, result['code'], status)
    assert result['ok'] is (expected == 'owned_copy_capture')
    summary = None
    if result['ok']:
        summary = {f['relative']: {'bytes': len(f['bytes']), 'sha256': hashlib.sha256(f['bytes']).hexdigest()} for f in result['files']}
        assert summary == evidence['seedFiles']
        assert status['cleanup'] == 'complete' and status['ownedHandles'] == 0
        attempts = native.body_opens
        assert reader.capture(grant)['code'] == 'request_replayed'
        assert native.body_opens == attempts
    else:
        assert result['files'] is None
        if case.startswith('close-'):
            assert status['cleanup'] == 'unknown'
            attempts = len(native.close_attempts)
            assert reader.close() is False and len(native.close_attempts) == attempts
        else:
            assert status['cleanup'] == 'complete' and status['ownedHandles'] == 0
    assert native.enum_calls == 0 and all('omitted' not in n and n != 'unselected' for n in native.open_names)
    if case in ('file-over', 'total-over', 'no-approval', 'json-approval', 'wrong-digest', 'metadata-changed',
                'existing-hardlink', 'late-hardlink', 'replace-before-body', 'root-junction', 'parent-junction',
                'offline-attribute', 'active-writer'):
        assert native.actual_bytes == 0
    if case in ('late-hardlink-after-read', 'read-ack-lost', 'cancel-after-read', 'expire-after-read', 'parent-after-read', 'held-read-cancel'):
        assert native.actual_bytes > 0
    if case == 'read-ack-lost':
        assert status['readBytesUnknown'] and status['readBytes'] == 0
    return {'case': case, 'expected': expected, 'actual': result['code'], 'pid': os.getpid(), 'passed': True,
            'status': status, 'physicalBytes': native.actual_bytes, 'bodyOpens': native.body_opens,
            'enumerations': native.enum_calls, 'nativeClosed': len(native.native_closed), 'closeAttempts': len(native.close_attempts),
            'files': summary, 'nodeMetadataBridge': bridge, 'ownedStage': evidence['stage']}


def run_case(case):
    if case != 'resource-curve':
        return one(case)
    warm = one('normal')
    del warm
    gc.collect()
    baseline = handles()
    curve = []
    for _ in range(20):
        row = one('resource-curve')
        del row
        gc.collect()
        curve.append(handles())
    assert all(n == baseline for n in curve), (baseline, curve)
    return {'case': case, 'expected': 'owned_copy_capture', 'actual': 'owned_copy_capture', 'pid': os.getpid(),
            'passed': True, 'cycles': 20, 'baselineHandles': baseline, 'afterHandles': curve,
            'allLogicalCleanupComplete': True, 'realKernelReadHangCovered': False}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--owned-case', choices=CASES)
    args = parser.parse_args()
    if args.owned_case:
        print(json.dumps(run_case(args.owned_case), ensure_ascii=True))
        return
    base = ROOT/'.runtime-cache'
    stage = Path(tempfile.mkdtemp(prefix='project-read-t2b-native-', dir=base))
    rows = []
    for case in CASES:  # deliberately serial; no native probe/process inventory
        child = subprocess.Popen([sys._base_executable, '-I', '-S', '-B', str(Path(__file__).resolve()), '--owned-case', case],
                                 cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            stdout, stderr = child.communicate(timeout=50)
        except subprocess.TimeoutExpired:
            child.kill()  # only the exact child we created, never scan/kill an application
            stdout, stderr = child.communicate(timeout=10)
            (stage/f'{case}.timeout').write_bytes(stdout+b'\n'+stderr)
            raise RuntimeError('owned_child_timeout') from None
        (stage/f'{case}.stdout.json').write_bytes(stdout)
        (stage/f'{case}.stderr.log').write_bytes(stderr)
        row = {'case': case, 'exitCode': child.returncode, 'ownedPid': child.pid, 'actualExitObserved': child.poll() is not None}
        if child.returncode == 0 and not stderr:
            row.update(json.loads(stdout))
            assert row['pid'] == child.pid
        else:
            row['passed'] = False
        rows.append(row)
        report = {'suite': 'T2-B fixed owned cooperative copy only', 'allPassed': all(r['passed'] for r in rows),
                  'complete': len(rows) == len(CASES), 'count': len(rows), 'cases': rows, 'stage': str(stage),
                  'realUserRootsRead': False, 'realApiCalled': False, 'qqOperated': False, 'productionReady': False}
        (stage/'report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')
        print(f'{case}: exit={child.returncode}, passed={row["passed"]}', flush=True)
        if not row['passed']:
            print(f'First failure evidence: {stage}', flush=True)
            raise SystemExit(1)
    print(f'Evidence: {stage}', flush=True)


if __name__ == '__main__':
    main()
