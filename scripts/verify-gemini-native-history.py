"""Offline signed-history wiring through the existing guarded desktop fixture."""
import importlib.util
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('native_history_existing_guard',ROOT/'scripts/companion-controlled-review.py')
guard=importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class Offline:
    @staticmethod
    def network_allowed(_event,_args):
        return False

    async def run(self,stage):
        from test_companion_gemini_native_history import verify
        return await verify(stage)


if __name__=='__main__':
    raise SystemExit(guard.main(argv=['--scope','continuous-w1-w3-runtime'],entry_callback=Offline()))
