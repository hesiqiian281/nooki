"""Private root-owned physical lock and one original-parent sublease.

No JSON, routes, lock replacement or budget construction. A copied proof is not
registered. Failed physical acquire/release retains the owner without retry.
"""
import asyncio
import threading
import weakref

from . import local_agent_runtime_contract as wire
from .computer_run_budget import ComputerRunBudget, RUNNING

_ROOTS = weakref.WeakKeyDictionary()
_HELD = {}
_GUARD = threading.Lock()


class _Proof:
    def __repr__(self):
        return "<private root lock>"


def acquire_root(*, lock, budget, binding):
    if (type(budget) is not ComputerRunBudget or budget.outcome != RUNNING or not wire.binding(binding)
            or not all(callable(getattr(lock, name, None)) for name in ("acquire", "release"))):
        raise wire.PortError("root_lock_invalid")
    proof = _Proof()
    row = dict(lock=lock, budget=budget, binding=dict(binding), loop=asyncio.get_running_loop(), stopped=False, finished=False,
               borrowed=False, returned=False, released=False, failed=False, release_attempted=False)
    with _GUARD:
        if id(lock) in _HELD:
            raise wire.PortError("shared_lock_busy")
        _HELD[id(lock)] = proof
        _ROOTS[proof] = row
    try:
        acquired = lock.acquire(blocking=False)
    except Exception:
        row['failed'] = True
        raise wire.PortError("shared_lock_unavailable") from None
    if acquired is False:
        with _GUARD:
            _HELD.pop(id(lock))
        row['released'] = True
        raise wire.PortError("shared_lock_busy")
    if acquired is not True:
        row['failed'] = True
        raise wire.PortError("shared_lock_unavailable")
    return proof


def _row(proof):
    if type(proof) is not _Proof or proof not in _ROOTS:
        raise wire.PortError("root_lock_denied")
    row = _ROOTS[proof]
    if row['loop'] is not asyncio.get_running_loop():
        raise wire.PortError('root_loop_denied')
    return row


def check_root(proof, *, lock, budget, binding):
    row = _row(proof)
    if (row['lock'] is not lock or row['budget'] is not budget or row['binding'] != binding
            or row['stopped'] or row['finished'] or row['released'] or row['failed']
            or budget.outcome != RUNNING):
        raise wire.PortError("root_lock_denied")


def _release(proof, row):
    if (not row['finished'] or row['borrowed'] and not row['returned'] or row['failed']
            or row['release_attempted'] or row['released']):
        return
    if row['budget'].snapshot()['modelCallsOutstanding']:
        return
    row['release_attempted'] = True
    try:
        row['lock'].release()
    except Exception:
        row['failed'] = True
        return
    row['released'] = True
    with _GUARD:
        if _HELD.get(id(row['lock'])) is proof:
            _HELD.pop(id(row['lock']))


def stop_root(proof):
    _row(proof)['stopped'] = True


def finish_root(proof):
    row = _row(proof)
    row['stopped'] = row['finished'] = True
    _release(proof, row)
    return root_snapshot(proof)


def root_snapshot(proof):
    row = _row(proof)
    return dict(closed=row['released'], cleanupFailed=row['failed'],
                borrowed=row['borrowed'], returned=row['returned'], stopped=row['stopped'])


def borrow_root(proof, *, lock, budget, binding):
    check_root(proof, lock=lock, budget=budget, binding=binding)
    row = _row(proof)
    if row['borrowed']:
        raise wire.PortError("root_lock_reused")
    row['borrowed'] = True

    class Borrowed:
        def __init__(self):
            self.acquired = False

        def acquire(self, blocking=False):
            if blocking is not False or self.acquired or row['returned']:
                return False
            check_root(proof, lock=lock, budget=budget, binding=binding)
            self.acquired = True
            return True  # original physical lock is still owned by the root

        def release(self):
            if not self.acquired or row['returned']:
                raise wire.PortError("root_lock_return_denied")
            row['returned'] = True
            _release(proof, row)

    return Borrowed()
