"""Isolated synthetic subprocess for the optional real-module reload hook."""
import json
import os
import pathlib
import subprocess
import sys
import threading
import types
import unittest

from core import local_agent_real_config_source as source
from core import local_agent_backend_bootstrap as bootstrap
from core import local_agent_policy_epoch as policy_epoch


class RealConfigSourceTests(unittest.TestCase):
    def test_disabled_does_not_touch_ports(self):
        class Bomb:
            def __getattribute__(self, _name):
                raise AssertionError("disabled port accessed")
        self.assertIsNone(source.install_at_boot(config_module=Bomb(), policy=Bomb()))
        self.assertIsNone(bootstrap.start(config_module=Bomb()))

    def test_boot_hook_is_disabled_and_precedes_plugin_imports(self):
        text = (pathlib.Path(__file__).resolve().parent / "bot.py").read_text(encoding="utf-8")
        boot = text.index("_LOCAL_AGENT_BACKEND_BOOT_ENABLED = False")
        self.assertLess(text.index("load_dotenv(ENV_FILE)"), boot)
        self.assertLess(boot, text.index("import nonebot"))
        self.assertLess(boot, text.index("nonebot.load_plugins("))

    def test_private_policy_binding_is_single_use_under_concurrency(self):
        fake = types.ModuleType("core.config")
        fake._reload_without_local_agent_guard = lambda: None
        boot = bootstrap.start(enabled=True, config_module=fake)
        first, _ = policy_epoch.create(enabled=True, daily_limit=None, max_output_tokens=64)
        second, _ = policy_epoch.create(enabled=True, daily_limit=None, max_output_tokens=64)
        barrier = threading.Barrier(3)
        outcomes = []
        def bind(authority):
            barrier.wait()
            try:
                boot.bind_policy(authority)
                outcomes.append("bound")
            except ValueError:
                outcomes.append("denied")
        threads = [threading.Thread(target=bind, args=(authority,)) for authority in (first, second)]
        for thread in threads:
            thread.start()
        barrier.wait()
        for thread in threads:
            thread.join(2)
        self.assertTrue(all(not thread.is_alive() for thread in threads))
        self.assertEqual(sorted(outcomes), ["bound", "denied"])

    def test_actual_config_reload_is_guarded_in_isolated_synthetic_process(self):
        script = r'''
import json, os, pathlib, sys, threading, types
os.environ.clear()
os.environ.update({"DEEPSEEK_BASE_URL": "https://old.invalid", "DEEPSEEK_MODEL": "old-model", "DEEPSEEK_API_KEY": "synthetic-old"})
pathlib.Path.home = classmethod(lambda cls: cls.cwd())
from core import config
assert getattr(config, "_LOCAL_AGENT_RELOAD_GUARD", None) is None
fake = types.ModuleType("dotenv")
desired = {"DEEPSEEK_BASE_URL": "https://new.invalid", "DEEPSEEK_MODEL": "new-model", "DEEPSEEK_API_KEY": "synthetic-new"}
def load(*args, **kwargs):
    os.environ.update(desired)
fake.load_dotenv = load
sys.modules["dotenv"] = fake
config.reload()
assert config.BASE_URL == "https://new.invalid" and config.MODEL == "new-model"
desired.update({"DEEPSEEK_BASE_URL": "https://old.invalid", "DEEPSEEK_MODEL": "old-model", "DEEPSEEK_API_KEY": "synthetic-old"})
config.reload()
assert config.BASE_URL == "https://old.invalid" and config.MODEL == "old-model"
desired.update({"DEEPSEEK_BASE_URL": "https://new.invalid", "DEEPSEEK_MODEL": "new-model", "DEEPSEEK_API_KEY": "synthetic-new"})
from core import local_agent_backend_bootstrap, local_agent_text_config, local_agent_policy_epoch
from core.local_agent_runtime_contract import PortError
boot = local_agent_backend_bootstrap.start(enabled=True, config_module=config)
try: boot.snapshot(); raise AssertionError("unbound policy admitted")
except PortError as error: assert str(error) == "configuration_unavailable"
policy, controller = local_agent_policy_epoch.create(enabled=True, daily_limit=None, max_output_tokens=64)
boot.bind_policy(policy)
try: boot.bind_policy(policy); raise AssertionError("policy rebound")
except PortError as error: assert str(error) == "policy_binding_invalid"
guard = config._LOCAL_AGENT_RELOAD_GUARD
authority = local_agent_text_config.create_authority(enabled=True, source=boot.snapshot)
pin, public, _ = authority.prepare()
assert "synthetic-old" not in json.dumps(public)
source_file = pathlib.Path(config.__file__).resolve()
lines = source_file.read_text(encoding="utf-8").splitlines()
stop_line = next(i for i, line in enumerate(lines, 1) if 'MODEL = _str_or_default("DEEPSEEK_MODEL"' in line)
entered, release = threading.Event(), threading.Event()
errors = []
def trace(frame, event, arg):
    # importlib.reload preserves the target module dictionary. Filter at call
    # entry; resolving a path on every stdlib line made thread cleanup depend
    # on unrelated filesystem latency under the full suite.
    if frame.f_globals is not config.__dict__:
        return None
    if event == "line" and frame.f_lineno == stop_line and not entered.is_set():
        entered.set()
        if not release.wait(5): raise RuntimeError("timeout")
    return trace
def worker():
    sys.settrace(trace)
    try: config.reload()
    except Exception as error: errors.append(type(error).__name__)
    finally: sys.settrace(None)
t = threading.Thread(target=worker)
t.start()
try:
    assert entered.wait(5)
    try: authority.configuration(pin); raise AssertionError("mixed snapshot admitted")
    except PortError as error: assert str(error) == "configuration_unavailable"
finally:
    release.set(); t.join(5)
assert not t.is_alive(), "reload_worker_unsettled"
assert errors == [], ("reload_worker_errors", errors)
assert config._LOCAL_AGENT_RELOAD_GUARD is guard
assert guard.snapshot()["epoch"] == 2 and config.MODEL == "new-model"
try: authority.configuration(pin); raise AssertionError("old pin revived")
except PortError as error: assert str(error) == "configuration_pin_invalid"
config.reload()
assert config._LOCAL_AGENT_RELOAD_GUARD is guard and guard.snapshot()["epoch"] == 3
print(json.dumps({"partial_snapshot_rejected": True, "old_pin_revoked": True, "guard_survives_reload": True, "no_real_env_or_dotenv": True}))
'''
        root = pathlib.Path(__file__).resolve().parent
        env = {"SystemRoot": os.environ.get("SystemRoot", r"C:\Windows"), "PYTHONIOENCODING": "utf-8"}
        child = subprocess.run([sys.executable, "-c", script], cwd=root, env=env, capture_output=True, text=True, timeout=20)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(json.loads(child.stdout), {"partial_snapshot_rejected": True, "old_pin_revoked": True,
                                                   "guard_survives_reload": True, "no_real_env_or_dotenv": True})
