"""Explicit isolated candidate entry; default is a read-only plan."""
from pathlib import Path
import runpy
runpy.run_path(str(Path(__file__).resolve().parents[1]/'.runtime-cache/r47-dsh-offline-repair-20261116/candidate-source/operator/run-one-audit.py'),run_name='__main__')
