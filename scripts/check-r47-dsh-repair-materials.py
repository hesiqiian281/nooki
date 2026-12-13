"""Cold public-source validation only; no event loop, process, auth or network."""
from pathlib import Path
import runpy
import sys
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'.runtime-cache/r47-dsh-offline-repair-20261116'
def audit(event,args):
    if event in {'socket.__new__','socket.bind','socket.connect','subprocess.Popen','os.system'}:raise RuntimeError('material_check_real_io_denied')
sys.addaudithook(audit)
entry=runpy.run_path(str(OUT/'candidate-source/operator/run-one-audit.py'),run_name='material_check')
entry['verify_reviewed']()
from core.dsh_ws_client import SingleOriginConnect
print('sources:',entry['validate_source_manifest'](),'cwd-independent; SDK reviewed; no grant issued')
