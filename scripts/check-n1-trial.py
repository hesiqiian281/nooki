"""Run N1-only offline tests with fresh synthetic paths and denied network."""
import os
import faulthandler
from pathlib import Path
import socket
import sys
import tempfile
import unittest

root = Path(__file__).resolve().parents[1]
stage = Path(tempfile.mkdtemp(prefix='n1-offline-', dir=root / '.runtime-cache'))
os.environ.update(BOT_DATA_DIR=str(stage / 'data'), BOT_ENV_FILE=str(stage / 'unused.env'),
                  USERPROFILE=str(stage / 'home'), HOME=str(stage / 'home'),
                  TEMP=str(stage / 'temp'), TMP=str(stage / 'temp'))
(stage / 'temp').mkdir()
tempfile.tempdir = None
for key in list(os.environ):
    if any(part in key.upper() for part in ('API_KEY', 'TOKEN', 'PROXY')):
        os.environ.pop(key, None)
target_engine = root / 'engine'
if len(sys.argv) != 1:
    if len(sys.argv) != 3 or sys.argv[1] != '--engine-dir':
        raise ValueError('explicit_packaged_engine_required')
    target_engine = Path(sys.argv[2]).resolve()
    if target_engine != root / '.runtime-cache/companion-ph1/candidate-ph1-r20-n1-max/bundle/win-unpacked/resources/engine':
        raise ValueError('unlisted_packaged_engine')
sys.path.insert(0, str(root / 'engine'))
sys.path.insert(0, str(target_engine))
def guard(event, args):
    if event == 'socket.connect':
        frame = sys._getframe(1)
        while frame:
            if frame.f_code is getattr(socket.socketpair, '__code__', None):
                listener = frame.f_locals.get('lsock')
                if listener is not None and listener.getsockname()[:2] == args[1][:2]:
                    return
            frame = frame.f_back
        raise RuntimeError('n1_offline_external_denied')
    if event in ('socket.getaddrinfo', 'subprocess.Popen', 'os.system'):
        raise RuntimeError('n1_offline_external_denied')
    if event == 'open' and isinstance(args[0], (str, bytes, os.PathLike)):
        path = Path(os.fsdecode(args[0])).resolve()
        mode = args[1] if isinstance(args[1], str) else ''
        flags = args[2] if isinstance(args[2], int) else 0
        write = any(c in mode for c in 'wax+') or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC | os.O_APPEND)
        if path.is_relative_to(stage):
            return
        if write:
            raise RuntimeError('n1_offline_write_denied')
        if path == Path(__file__).resolve():
            return  # asyncio debug traceback reads its own runner source.
        if path == root / '.runtime-cache/companion-dsh-prompt-review/n1-draft-20261110-430c1c5815/鲸鱼娘-N1-自然相处-审阅稿.txt':
            return
        if path == root / '.runtime-cache/companion-scale-review/on1-three-modes-20261110/templates.frozen.json':
            return
        if target_engine != root / 'engine' and path.is_relative_to(target_engine):
            return
        if path.is_relative_to(root / 'engine') and not any(p.lower() in ('data', 'logs', '.env') for p in path.relative_to(root / 'engine').parts):
            return
        if any(path.is_relative_to(Path(p).resolve()) for p in (sys.prefix, sys.base_prefix)):
            return
        raise RuntimeError('n1_offline_private_read_denied')


# Reuse the existing review runner's exact socketpair self-pipe exception;
# never change the event-loop policy or permit a user's loopback service.
sys.addaudithook(guard)
print('N1 isolated offline imports; no model or credential path.', flush=True)
faulthandler.dump_traceback_later(25)
import test_n1_trial  # noqa: E402
import core.n1_trial_session  # noqa: E402
assert Path(core.n1_trial_session.__file__).resolve().parent.parent == target_engine
print('Actual core: ' + str(core.n1_trial_session.__file__), flush=True)

result = unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromModule(test_n1_trial))
faulthandler.cancel_dump_traceback_later()
print('N1 offline stage: ' + str(stage))
if result.wasSuccessful():
    import json
    (stage / 'final-requests.synthetic.json').write_text(json.dumps(test_n1_trial.TrialTests.captures,
        ensure_ascii=False, indent=2), encoding='utf-8')
    (stage / 'frozen-comparison.json').write_text(json.dumps(test_n1_trial.TrialTests.comparison,
        ensure_ascii=False, indent=2), encoding='utf-8')
raise SystemExit(0 if result.wasSuccessful() else 1)
