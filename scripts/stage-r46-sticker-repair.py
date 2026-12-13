"""Reuse the exact source-patch replay tool, limited to five R46 repair files."""
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
code=(ROOT/'scripts/stage-r46-source.py').read_text(encoding='utf-8')
code=code.replace('candidate-ph1-r45-startup-log','candidate-ph1-r46-shared-settings-dsh').replace('r46-shared-proactive-dsh-20261114','r46-sticker-protocol-20261115')
start=code.index('ENGINE = [');end=code.index('\n\ndef main():',start)
code=code[:start]+"ENGINE = ['core/prompt.py','core/reply.py','core/qq_sticker_selection.py','plugins/deepseek_chat.py','plugins/desktop_app.py']\nAPP = []"+code[end:]
code=code.replace('scripts/fixtures/r46-source.patch','scripts/fixtures/r46-sticker-protocol.patch')
code=code.replace("(OUT.parent/'source-manifest.json')","(ROOT/'.runtime-cache/r46-sticker-protocol-20261115/source-manifest.json')")
code=code.replace('Frozen R45 source overlay:','Frozen R46 sticker repair overlay:')
code=code.replace("('--replay','--replay-final')","('--replay','--replay-final','--replay-verified')")
code=code.replace("'replay-final-source' if '--replay-final' in sys.argv", "'replay-verified-source' if '--replay-verified' in sys.argv else 'replay-final-source' if '--replay-final' in sys.argv")
code=code.replace("allowed=set(proof)|{'desktop/dsh-directory-facts.js','desktop/dsh-directory-list.js','desktop/dsh-readonly-errors.js'}",'allowed=set(proof)')
assert "allowed=set(proof)" in code
anchor='\ndef main():'
assert code.count(anchor)==1
code=code.replace(anchor,"\nif REPLAY:\n    import tempfile\n    OUT=Path(tempfile.mkdtemp(prefix='patch-replay-',dir=ROOT/'.runtime-cache/r46-sticker-protocol-20261115'))/'source'\n"+anchor)
exec(compile(code,__file__,'exec'),globals())
if REPLAY:print('Exact repair replay root:',OUT)
