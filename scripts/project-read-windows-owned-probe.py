"""Serial PR2 native probes; only fresh fixed fixtures, no arbitrary root input.

Run with the installed project Python. Each case owns an exact child process;
no process/window/port scanning or installed application interaction occurs.
"""
import argparse
import ctypes
from ctypes import wintypes as w
import gc
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'engine'))
from core import project_read_owned_fixture as fixture_api
from core import project_read_windows as api

CASES = {
    'normal': ('small', 'owned_capture'), 'empty': ('empty', 'owned_capture'),
    'file-max': ('file-max', 'owned_capture'), 'file-over': ('file-over', 'file_limit'),
    'total-max': ('total-max', 'owned_capture'), 'total-over': ('total-over', 'capture_limit'),
    'files-max': ('files-max', 'owned_capture'), 'files-over': ('files-over', 'file_limit'),
    'depth-max': ('depth-max', 'owned_capture'), 'depth-over': ('depth-over', 'path_denied'),
    'bad-utf8': ('bad-utf8', 'encoding_denied'), 'nul': ('nul', 'encoding_denied'),
    'secret-marker': ('secret-marker', 'content_withheld'), 'denied-path': ('denied-path', 'path_denied'),
    'existing-hardlink': ('small', 'object_unsupported'), 'late-hardlink': ('small', 'object_unsupported'),
    'late-hardlink-after-read': ('small', 'conditional'), 'parent-junction': ('small', 'enumeration_changed'),
    'root-junction': ('small', 'object_unsupported'), 'active-writer': ('small', 'open_denied'),
    'offline-attribute': ('small', 'enumeration_changed'), 'replace-before-body': ('small', 'conditional'),
    'readonly-write-denied': ('small', 'owned_capture'), 'initial-info-failure': ('small', 'metadata_unavailable'),
    'partial-read-failure': ('small', 'read_count_unknown'), 'read-ack-lost': ('small', 'read_count_unknown'),
    'short-read-budget': ('file-max', 'read_limit'), 'cancel-after-read': ('small', 'cancelled'),
    'expire-after-read': ('small', 'expired'), 'held-read-cancel': ('small', 'cancelled'),
    'close-ack-lost': ('small', 'close_unknown'), 'close-before-native-failure': ('small', 'close_unknown'),
    'resource-curve': ('small', 'owned_capture'),
}


def kernel():
    return ctypes.WinDLL('kernel32', use_last_error=True, winmode=0x800)


def handle_count():
    dll = kernel()
    get = dll.GetProcessHandleCount
    get.argtypes = [w.HANDLE, ctypes.POINTER(w.DWORD)]
    get.restype = w.BOOL
    count = w.DWORD()
    if not get(w.HANDLE(-1), ctypes.byref(count)):
        raise RuntimeError('own_process_handle_count_unavailable')
    return count.value


def junction(link, target):
    # Creation only; no string-built deletion/moving across shells.
    result = subprocess.run(['cmd.exe', '/d', '/c', 'mklink', '/J', str(link), str(target)],
                            capture_output=True, timeout=10)
    if result.returncode:
        raise RuntimeError('owned_junction_setup_failed')


def attributes(path, flag):
    dll = kernel()
    get, set_ = dll.GetFileAttributesW, dll.SetFileAttributesW
    get.argtypes, get.restype = [w.LPCWSTR], w.DWORD
    set_.argtypes, set_.restype = [w.LPCWSTR, w.DWORD], w.BOOL
    old = get(str(path))
    if old == 0xffffffff or not set_(str(path), old | flag) or not get(str(path)) & flag:
        raise RuntimeError('owned_attribute_setup_failed')


def summary(result):
    return {'ok': result['ok'], 'code': result['code'],
            'files': [{'relative': row['relative'], 'bytes': len(row['bytes']),
                       'sha256': hashlib.sha256(row['bytes']).hexdigest()} for row in result['files'] or []]}


class ProbeNative(api._Native):
    def __init__(self, *, mode, root, cancel, now, entered, release):
        super().__init__()
        self.mode, self.root, self.cancel, self.now = mode, root, cancel, now
        self.entered, self.release = entered, release
        self.opened, self.close_calls, self.closed, self.paths, self.roles = [], [], [], {}, {}
        self.observations = {}
        self.actual_bytes = self.actual_read_calls = 0
        self.peak_process_handles = handle_count()
        self.used = False

    def open(self, name, *, root=None, directory=False, body=False, enumerate_dir=False):
        path = str(self.root.drive) if root is None else self.paths[root.value] + '\\' + name
        if self.mode == 'replace-before-body' and body and not self.used:
            self.used = True
            old, moved = Path(path), self.root.parent / 'moved-original.txt'
            try:
                old.rename(moved)
                old.write_bytes(b'unapproved replacement')
                self.observations['replacementBlocked'] = False
            except OSError as error:
                self.observations['replacementBlocked'] = True
                self.observations['replacementWinerror'] = error.winerror
        handle = super().open(name, root=root, directory=directory, body=body, enumerate_dir=enumerate_dir)
        self.opened.append({'metadataOnly': not body and not enumerate_dir, 'body': body, 'directoryQuery': enumerate_dir,
                            'noFollow': True, 'noRecall': True, 'existingOnly': True})
        self.paths[handle.value], self.roles[handle.value] = path, (directory, body, enumerate_dir)
        self.peak_process_handles = max(self.peak_process_handles, handle_count())
        if self.mode == 'readonly-write-denied' and body and not self.used:
            self.used = True
            dll = kernel()
            write = dll.WriteFile
            write.argtypes = [w.HANDLE, w.LPCVOID, w.DWORD, ctypes.POINTER(w.DWORD), w.LPVOID]
            write.restype = w.BOOL
            count = w.DWORD()
            result = write(handle, b'BAD', 3, ctypes.byref(count), None)
            self.observations.update(writeDenied=not bool(result), writeWinerror=ctypes.get_last_error(), writeBytes=count.value)
        return handle

    def metadata(self, handle):
        info = super().metadata(handle)
        path = self.paths[handle.value]
        if path == str(self.root / 'src' / 'a.txt') and not self.used:
            if self.mode == 'initial-info-failure':
                self.used = True
                raise api.ReadError('metadata_unavailable')
            if self.mode == 'late-hardlink':
                self.used = True
                try:
                    os.link(path, self.root.parent / 'late-alias.txt')
                    self.observations['lateLinkCreated'] = True
                except OSError as error:
                    self.observations.update(lateLinkCreated=False, lateLinkWinerror=error.winerror)
        self.observations.setdefault('fileMetadata', [])
        if not info.directory and len(self.observations['fileMetadata']) < 12:
            self.observations['fileMetadata'].append({'attributes': info.attributes, 'reparseTag': info.tag,
                'links': info.links, 'volume': info.volume, 'fileId128': info.file_id.hex(), 'size': info.size})
        return info

    def read(self, handle, count):
        if self.mode == 'partial-read-failure' and self.actual_read_calls:
            raise api.ReadError('read_count_unknown')
        requested = min(count, 7) if self.mode == 'partial-read-failure' else 1 if self.mode == 'short-read-budget' else count
        data = super().read(handle, requested)
        self.actual_read_calls += 1
        self.actual_bytes += len(data)
        if self.mode == 'read-ack-lost' and not self.used:
            self.used = True
            raise api.ReadError('read_count_unknown')
        if self.mode == 'cancel-after-read':
            self.cancel.set()
        if self.mode == 'expire-after-read':
            self.now[0] = 9000
        if self.mode == 'held-read-cancel' and not self.used:
            self.used = True
            self.entered.set()
            if not self.release.wait(5):
                raise api.ReadError('read_count_unknown')
        if self.mode == 'late-hardlink-after-read' and not self.used:
            self.used = True
            try:
                os.link(self.paths[handle.value], self.root.parent / 'late-after-read-alias.txt')
                self.observations['lateAfterReadLinkCreated'] = True
            except OSError as error:
                self.observations.update(lateAfterReadLinkCreated=False, lateAfterReadLinkWinerror=error.winerror)
        return data

    def close(self, handle):
        self.close_calls.append(handle.value)
        # A failed-before-native simulation is NOT kernel CloseHandle failure.
        # The worker exit below is the only final release proof for that case.
        if self.mode == 'close-before-native-failure' and not self.used:
            self.used = True
            raise api.ReadError('close_unknown')
        super().close(handle)
        self.closed.append(handle.value)
        if self.mode == 'close-ack-lost' and not self.used:
            self.used = True
            raise api.ReadError('close_unknown')


def run_case(mode):
    variant, expected = CASES[mode]
    fixture = fixture_api.create_owned_fixture_for_test(enabled=True, variant=variant)
    evidence = fixture_api.fixture_evidence_for_test(fixture)
    root = Path(evidence['root'])
    before_hashes = evidence['files']
    blocker = None
    if mode == 'existing-hardlink':
        os.link(root / 'src' / 'a.txt', root.parent / 'existing-alias.txt')
    if mode == 'parent-junction':
        target = root.parent / 'owned-target'
        (root / 'src').rename(target)
        junction(root / 'src', target)
    if mode == 'root-junction':
        target = root.parent / 'owned-target'
        root.rename(target)
        junction(root, target)
    if mode == 'active-writer':
        blocker = (root / 'src' / 'a.txt').open('r+b')
    if mode == 'offline-attribute':
        attributes(root / 'src' / 'a.txt', 0x1000)
    cancel, entered, release, now = threading.Event(), threading.Event(), threading.Event(), [1000]
    native = ProbeNative(mode=mode, root=root, cancel=cancel, now=now, entered=entered, release=release)
    before_reader = handle_count()
    clock = (lambda: now[0]) if mode == 'expire-after-read' else (lambda: time.time_ns() // 1000000)
    expires = 9000 if mode == 'expire-after-read' else clock() + 15000
    with patch.object(api, '_Native', return_value=native):
        obj = api.create_owned_windows_reader_for_test(enabled=True, fixture=fixture, cancelled=cancel,
            parent_guard=lambda: True, expires_at_ms=expires, clock=clock)
    results, thread = [], None
    if mode == 'held-read-cancel':
        # Construct the control Thread/Event before the baseline as well; its
        # _started Event owns a Python lock even after join, until object release.
        thread = threading.Thread(target=lambda: results.append(obj.capture()))
    baseline = handle_count()  # includes still-live reader/control locks, not an IO leak
    pending = None
    if mode == 'held-read-cancel':
        thread.start()
        try:
            if not entered.wait(5):
                raise RuntimeError('native_read_not_entered')
            closed_before = len(native.close_calls)
            close_return = obj.close()
            pending = {'closeReturn': close_return, 'state': obj.status(),
                       'noConcurrentClose': len(native.close_calls) == closed_before,
                       'holdIsAfterNativeRead': True}
        finally:
            release.set()
            thread.join(5)
        if thread.is_alive():
            raise RuntimeError('owned_thread_not_settled')
        result = results[0]
    else:
        result = obj.capture()
    status = obj.status()
    count_after = handle_count()
    actual_closes_before = len(native.close_calls)
    obj.close()
    no_close_replay = len(native.close_calls) == actual_closes_before
    if blocker:
        blocker.close()
    if expected == 'conditional':
        if mode == 'replace-before-body':
            expected = 'owned_capture' if native.observations.get('replacementBlocked') else 'identity_changed'
        if mode == 'late-hardlink-after-read':
            expected = 'object_unsupported' if native.observations.get('lateAfterReadLinkCreated') else 'owned_capture'
    if mode == 'late-hardlink' and not native.observations.get('lateLinkCreated'):
        expected = 'owned_capture'
    expected_cleanup = 'unknown' if mode in ('close-ack-lost', 'close-before-native-failure') else 'complete'
    after_hashes = {p: hashlib.sha256((root / p).read_bytes()).hexdigest() for p in before_hashes}
    source_unchanged = all(after_hashes[p] == row['sha256'] for p, row in before_hashes.items())
    intentional_change_verified = False
    if mode == 'replace-before-body' and native.observations.get('replacementBlocked') is False:
        intentional_change_verified = (after_hashes['src/a.txt'] == hashlib.sha256(b'unapproved replacement').hexdigest()
            and hashlib.sha256((root.parent / 'moved-original.txt').read_bytes()).hexdigest() == before_hashes['src/a.txt']['sha256']
            and all(after_hashes[p] == row['sha256'] for p, row in before_hashes.items() if p != 'src/a.txt')
            and native.actual_bytes == 0 and result['code'] == 'identity_changed' and not result['ok'])
    passed = (result['code'] == expected and status['cleanup'] == expected_cleanup and no_close_replay
              and (source_unchanged or intentional_change_verified))
    passed = passed and (result['ok'] is (expected == 'owned_capture'))
    if expected_cleanup == 'complete' or mode == 'close-ack-lost':
        passed = passed and count_after == baseline
    else:
        passed = passed and count_after > baseline  # release is deliberately deferred to OWNED worker exit
    if mode in ('existing-hardlink', 'parent-junction', 'root-junction', 'offline-attribute', 'active-writer') or mode == 'late-hardlink' and native.observations.get('lateLinkCreated'):
        passed = passed and not native.actual_bytes
    if mode == 'readonly-write-denied':
        passed = passed and native.observations.get('writeDenied') and native.observations.get('writeWinerror') == 5
    if mode == 'held-read-cancel':
        passed = passed and pending['state']['cleanup'] == 'pending' and pending['noConcurrentClose'] and pending['closeReturn'] is False
    if mode == 'short-read-budget':
        passed = passed and status['physicalReadUpperBound'] <= api.LIMITS['physicalBytes'] and native.actual_bytes > 0
    return {'case': mode, 'pid': os.getpid(), 'passed': bool(passed), 'expectedCode': expected,
        'result': summary(result), 'state': status, 'nativeActualReadBytes': native.actual_bytes,
        'nativeActualReadCalls': native.actual_read_calls, 'nativeOpenTrace': native.opened,
        'ownProcessHandles': {'beforeReaderCreated': before_reader, 'before': baseline,
                              'peak': native.peak_process_handles, 'after': count_after},
        'noCloseReplay': no_close_replay, 'sourceUnchanged': source_unchanged,
        'intentionalMutatorChangeVerified': intentional_change_verified, 'afterHashes': after_hashes, 'pendingObservation': pending,
        'observations': native.observations, 'fixture': evidence,
        'nativeClosed': len(native.closed), 'nativeCloseAttempts': len(native.close_calls),
        'nativeLastStatus': native.last_status, 'productionReady': False}


def curve():
    gc.collect()  # wrapper/Lock lifetime boundary; actual file closes are checked independently
    cold = handle_count()
    # The first tempfile.mkdtemp initializes process-lifetime fixture-generation
    # resources (+7 on the measured runtime), before ANY reader/native open.
    # Report this explicitly, then require EXACT zero growth over the IO cycles.
    bootstrap = fixture_api.create_owned_fixture_for_test(enabled=True, variant='empty')
    bootstrap_stage = fixture_api.fixture_evidence_for_test(bootstrap)['stage']
    del bootstrap
    gc.collect()
    baseline = handle_count()
    rows = []
    for i in range(20):
        row = run_case('normal')
        rows.append({'cycle': i + 1, 'passed': row['passed'], 'state': row['state'],
                     'ownProcessHandles': row['ownProcessHandles'], 'stage': row['fixture']['stage']})
        del row
        gc.collect()
        rows[-1]['idleAfterWrapperRelease'] = handle_count()
    end = handle_count()
    return {'case': 'resource-curve', 'pid': os.getpid(),
            'passed': all(r['passed'] and r['idleAfterWrapperRelease'] == baseline for r in rows) and end == baseline,
            'coldBeforeFixtureGenerator': cold, 'fixtureGeneratorInitialized': baseline, 'fixtureSetupDelta': baseline - cold,
            'bootstrapStage': bootstrap_stage, 'bootstrapReaderOpens': 0,
            'before': baseline, 'after': end, 'cycles': rows, 'productionReady': False}


def post_exit_owned_root_check(root):
    path = Path(root)
    base = ROOT / '.runtime-cache'
    if (not path.is_absolute() or path.name != 'project' or path.parent.parent != base
            or not path.parent.name.startswith('project-read-pr2-owned-')):
        raise RuntimeError('post_exit_root_denied')
    dll = kernel()
    create, close = dll.CreateFileW, dll.CloseHandle
    create.argtypes = [w.LPCWSTR, w.DWORD, w.DWORD, w.LPVOID, w.DWORD, w.DWORD, w.HANDLE]
    create.restype = w.HANDLE
    close.argtypes, close.restype = [w.HANDLE], w.BOOL
    # Probe-only DELETE access, no deletion or DELETE_ON_CLOSE. A still-held
    # reader directory denies this sharing request. Only our fresh owned root.
    handle = create(str(path), 0x10080, 7, None, 3, 0x2200000, None)
    if handle == ctypes.c_void_p(-1).value or not handle:
        return {'released': False, 'winerror': ctypes.get_last_error()}
    return {'released': bool(close(handle)), 'noBodyReadOrDeletion': True}


def parent(output):
    # No arbitrary output directory: a new stage under this checkout cache only.
    base = ROOT / '.runtime-cache'
    if output.parent.resolve() != base.resolve() or not output.name.startswith('project-read-pr2-native-') or output.exists():
        raise RuntimeError('output_denied')
    output.mkdir()
    results = []
    for name in CASES:
        # On Windows a venv redirector may spawn a second PID. Direct, installed
        # base Python preserves exact Popen PID equality; -I/-S ignore user site.
        child = subprocess.Popen([sys._base_executable, '-I', '-S', '-B', str(Path(__file__).resolve()), '--owned-case', name],
                                 cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        timed_out = False
        try:
            stdout, stderr = child.communicate(timeout=25)
        except subprocess.TimeoutExpired:
            timed_out = True
            child.kill()  # only the exact process created above; no scan, no user app
            stdout, stderr = child.communicate(timeout=5)
        (output / (name + '.stdout.json')).write_bytes(stdout)
        (output / (name + '.stderr.log')).write_bytes(stderr)
        data = None
        try:
            data = json.loads(stdout.decode('utf-8'))
        except (UnicodeError, ValueError):
            pass
        passed = not timed_out and child.returncode == 0 and not stderr and data is not None and data.get('pid') == child.pid and data.get('case') == name and data.get('passed') is True
        post_exit = None
        if passed and name in ('close-ack-lost', 'close-before-native-failure'):
            post_exit = post_exit_owned_root_check(data['fixture']['root'])
            passed = passed and post_exit['released']
        result = {'case': name, 'passed': passed, 'pid': child.pid, 'exit': child.returncode,
                  'timedOut': timed_out, 'ownedProcessExited': child.poll() is not None,
                  'stdoutBytes': len(stdout), 'stderrBytes': len(stderr), 'postExitOwnedRoot': post_exit,
                  'directIsolatedBasePython': True}
        results.append(result)
        print(json.dumps(result), flush=True)
        if not passed:
            # Preserve the first failure; never rerun this case until explained.
            break
    summary_ = {'casesExpected': len(CASES), 'casesRun': len(results), 'pass': sum(r['passed'] for r in results),
                'fail': sum(not r['passed'] for r in results), 'results': results,
                'allPassed': len(results) == len(CASES) and all(r['passed'] for r in results),
                'sourceHashes': {p: hashlib.sha256((ROOT / p).read_bytes()).hexdigest() for p in [
                    'engine/core/project_read_windows.py', 'engine/core/project_read_owned_fixture.py',
                    'engine/test_project_read_windows.py', 'scripts/project-read-windows-owned-probe.py']}}
    (output / 'summary.json').write_text(json.dumps(summary_, ensure_ascii=True, indent=2) + '\n', encoding='utf-8')
    return 0 if summary_['allPassed'] else 1


def main():
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--owned-case', choices=CASES)
    group.add_argument('--output-stage')
    args = parser.parse_args()
    if args.owned_case:
        row = curve() if args.owned_case == 'resource-curve' else run_case(args.owned_case)
        print(json.dumps(row, ensure_ascii=True), flush=True)
        return 0 if row['passed'] else 1
    return parent(Path(args.output_stage))


if __name__ == '__main__':
    sys.exit(main())
