"""Explicit owned MR5 audit child; no application startup, config or API."""
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT/'engine'))
from core.model_read_native_audit import run_owned_worker

if __name__ == '__main__':
    raise SystemExit(run_owned_worker())
