"""Private process entry, never imported by ordinary startup or an Agent."""
from pathlib import Path
import sys


def main():
    if len(sys.argv) != 5 or sys.argv[1] != '--owned-audit-worker':
        return 2
    sys.stdin.reconfigure(encoding='utf-8', errors='strict', newline='\n')
    sys.stdout.reconfigure(encoding='utf-8', errors='strict', newline='\n')
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'engine'))
    from core.local_agent_audit_worker import run_worker
    return run_worker(sys.stdin, sys.stdout, enabled=True,
                      host_path=sys.argv[2], run_id=sys.argv[3], nonce=sys.argv[4])


if __name__ == '__main__':
    raise SystemExit(main())
