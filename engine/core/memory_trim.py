"""Lightweight idle memory reclamation for the local Python engine.

Runs Python cyclic GC, asks active SQLite connections to release cached pages
(`PRAGMA shrink_memory`), and on Windows politely hints the OS to trim cold
startup working-set pages without disrupting hot request handling.
"""
from __future__ import annotations

import ctypes
import gc
import sys
from typing import Any


def trim_engine_memory(*, trim_working_set: bool = True) -> dict[str, Any]:
    """Reclaim idle Python/SQLite memory safely; never raises."""
    collected = 0
    try:
        collected = gc.collect()
    except Exception:
        collected = 0

    sqlite_shrunk = 0
    # Shrink life_world SQLite connection cache only if already loaded.
    lw_mod = sys.modules.get("core.life_world")
    if lw_mod is not None:
        store = getattr(lw_mod, "_store", None) or getattr(lw_mod, "_SERVICE", None)
        shrink_fn = getattr(store, "shrink_memory", None)
        if callable(shrink_fn):
            try:
                if shrink_fn():
                    sqlite_shrunk += 1
            except Exception:
                pass

    # Also check core.memes if already loaded and holding a connection.
    memes_mod = sys.modules.get("core.memes")
    if memes_mod is not None:
        conn = getattr(memes_mod, "_CONN", None)
        if conn is not None:
            try:
                conn.execute("PRAGMA shrink_memory")
                sqlite_shrunk += 1
            except Exception:
                pass

    win_trimmed = False
    if trim_working_set and sys.platform == "win32":
        try:
            k32 = ctypes.windll.kernel32
            k32.GetCurrentProcess.restype = ctypes.c_void_p
            k32.SetProcessWorkingSetSize.argtypes = [
                ctypes.c_void_p,
                ctypes.c_size_t,
                ctypes.c_size_t,
            ]
            k32.SetProcessWorkingSetSize.restype = ctypes.c_int
            handle = k32.GetCurrentProcess()
            if handle:
                minus_one = ctypes.c_size_t(-1).value
                win_trimmed = bool(k32.SetProcessWorkingSetSize(handle, minus_one, minus_one))
        except Exception:
            win_trimmed = False

    return {
        "ok": True,
        "collected": int(collected),
        "sqlite_shrunk": int(sqlite_shrunk),
        "win_trimmed": win_trimmed,
    }
