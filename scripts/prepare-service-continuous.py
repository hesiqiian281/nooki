"""Offline-only two-service continuous preparation, reusing the guarded desktop fixture."""
import importlib.util
import faulthandler
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parents[1]
sys.dont_write_bytecode=True
spec=importlib.util.spec_from_file_location('existing_controlled_guard',ROOT/'scripts/companion-controlled-review.py')
guard=importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


class Offline:
    @staticmethod
    def network_allowed(event,args):
        return False

    async def run(self,stage):
        # Existing entry clears inherited credentials, isolates all paths and installs
        # its audit guard BEFORE importing the application test fixture.
        from test_companion_service_continuous import prepare_and_verify
        return await prepare_and_verify(stage)


if __name__=='__main__':
    faulthandler.dump_traceback_later(45)
    raise SystemExit(guard.main(argv=['--scope','continuous-w1-w3-runtime'],entry_callback=Offline()))
