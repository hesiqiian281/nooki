"""Fixed synthetic offline verification; optional fixed R18 package, never live data."""
import hashlib
import json
import os
from pathlib import Path
import platform
import socket
import sys
import tempfile
import unittest


def main():
    packaged = sys.argv[1:] == ["--candidate-r18"]
    if sys.argv[1:] and not packaged:
        raise SystemExit("only_fixed_candidate_r18_supported")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    root = Path(__file__).resolve().parents[1]
    resources = root / ".runtime-cache/companion-ph1/candidate-ph1-r18/bundle/win-unpacked/resources"
    engine = resources / "engine" if packaged else root / "engine"
    if packaged:
        if Path(sys.executable).resolve() != (resources / "runtime/python.exe").resolve():
            raise SystemExit("packaged_python_required")
        manifest = json.loads((resources.parents[2] / "manifest.json").read_text(encoding="utf-8"))
        for name in ("core/runtime_status_export.py", "plugins/desktop_app.py"):
            digest = hashlib.sha256((engine / name).read_bytes()).hexdigest()
            if digest != manifest["resources/engine/" + name]:
                raise SystemExit("packaged_export_hash_mismatch")
    allowed = {"systemroot", "windir", "path", "comspec", "pathext", "programfiles",
               "programfiles(x86)", "programw6432", "os", "processor_architecture",
               "number_of_processors"}
    for key in list(os.environ):
        if key.lower() not in allowed:
            del os.environ[key]
    parent = root / ".runtime-cache/companion-runtime-status-export"
    parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix="verify-", dir=parent))
    os.environ["TEMP"] = os.environ["TMP"] = str(stage)
    sys.dont_write_bytecode = True
    sys.path[:0] = [str(engine), str(root / "engine")]
    platform.uname()  # Warm stdlib OS metadata before the child-process guard.
    banned = {"core.config", "core.chatlog", "core.memory", "core.personas", "core.relation",
              "core.runtime", "core.llm", "nonebot", "plugins"}

    def audit(event, args):
        if event == "import" and any(args[0] == n or args[0].startswith(n + ".") for n in banned):
            raise RuntimeError("runtime_export_application_import_denied")
        if event in {"socket.getaddrinfo", "socket.sendto", "subprocess.Popen", "os.system"}:
            raise RuntimeError("runtime_export_external_action_denied")
        if event == "socket.connect":
            # Only Windows asyncio's private socketpair; never the workbench.
            frame = sys._getframe(1)
            while frame:
                if frame.f_code is socket.socketpair.__code__:
                    listener = frame.f_locals.get("lsock")
                    if listener is not None and listener.getsockname()[:2] == args[1][:2]:
                        return
                frame = frame.f_back
            raise RuntimeError("runtime_export_network_denied")
        if event in {"open", "os.listdir", "os.scandir"} and args and isinstance(args[0], (str, bytes, os.PathLike)):
            path = Path(os.fsdecode(args[0])).resolve()
            parts = {part.lower() for part in path.parts}
            if (path.name == ".env" or path.name.startswith(".env.")
                    or path == root / "engine/core/config.py"
                    or path == engine / "core/config.py"
                    or path == engine / "data" or engine / "data" in path.parents
                    or path == root / "engine/data" or root / "engine/data" in path.parents
                    or {"userdata", "profile", "profiles"} & parts):
                raise RuntimeError("runtime_export_private_read_denied")

    sys.addaudithook(audit)
    probes = {}
    for name, event, args in (
        ("public_dns", "socket.getaddrinfo", ("example.invalid", 443)),
        ("workbench_loopback", "socket.connect", (None, ("127.0.0.1", 18281))),
        ("env_file", "open", (str(root / "engine/.env"), "r", 0)),
        ("whole_config", "open", (str(root / "engine/core/config.py"), "r", 0)),
        ("private_history", "open", (str(root / "engine/data/chatlog.json"), "r", 0)),
        ("app_import", "import", ("core.config", None)),
        ("child", "subprocess.Popen", ("never-executed",)),
    ):
        try:
            sys.audit(event, *args)  # Synthetic audit events; no I/O performed.
        except RuntimeError:
            probes[name] = True
        else:
            raise RuntimeError("runtime_export_guard_probe_failed")
    import test_runtime_status_export as tests
    from core.runtime_status_export import snapshot
    from core import runtime_status_export
    tests.HOST_SOURCE = engine / "plugins/desktop_app.py"
    if Path(runtime_status_export.__file__).resolve() != (engine / "core/runtime_status_export.py").resolve():
        raise RuntimeError("wrong_export_module_loaded")

    with (stage / "tests.log").open("w", encoding="utf-8") as log:
        suite = unittest.defaultTestLoader.loadTestsFromModule(tests)
        result = unittest.TextTestRunner(stream=log, verbosity=2).run(suite)
    if any(n in sys.modules for n in banned):
        raise RuntimeError("runtime_export_application_imported")
    fixture = tests.LoadedFields()
    (stage / "synthetic-export.json").write_text(json.dumps(snapshot(fixture.read), ensure_ascii=False, indent=2), encoding="utf-8")
    summary = {"stage": str(stage), "tests": result.testsRun, "failures": len(result.failures),
               "errors": len(result.errors), "skipped": len(result.skipped), "guards": probes,
               "live_config_read": False, "credential_read": False, "http_requests": 0,
               "application_imports": False, "production_registered": False}
    summary.update(packaged=packaged, engine=str(engine), executable=sys.executable,
                   host_hook_source=str(tests.HOST_SOURCE))
    (stage / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    raise SystemExit(main())
