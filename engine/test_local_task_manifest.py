"""出厂清单 engine/core/local_task_contract.json 的真值守卫。

本文件直接读清单文件、不换替身。同一进程里 test_local_task_protocol.py 会在模块级把
protocol.CONTRACT 换成关态替身，所以这里每个用例开跑前都从磁盘重读一次真清单复位，
跑完原样还原：模块谁先谁后，被测对象都还是文件里那一条。

覆盖：清单广告了什么（a）、清单开着时合成作用域仍被拒（b）、非合成作用域构造得通（c）、
派发 local_read 拿到诚实的 capability_unavailable（d）、以及 Python 侧 HANDLERS 仍是空表（e）。
"""

import json
import unittest
from pathlib import Path

from core import local_task_handlers
from core import local_task_protocol as protocol
from core.local_task_protocol import LocalTaskScope

MANIFEST_PATH = Path(__file__).with_name("core") / "local_task_contract.json"
FIXTURE = json.loads((Path(__file__).parents[1] / "scripts" / "fixtures" / "local-task-capability.fixture.json")
                     .read_text(encoding="utf-8"))


def read_manifest():
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


class FactoryManifestTests(unittest.TestCase):
    def setUp(self):
        # 复位到文件真值（不是换清单）：别的测试模块可能把模块全局换成了替身。
        self._previous_contract = protocol.CONTRACT
        protocol.CONTRACT = read_manifest()

    def tearDown(self):
        protocol.CONTRACT = self._previous_contract

    def make_scope(self, *, synthetic_test_only, capabilities=None, handlers=None):
        self.now = 1000
        tokens = iter(f"{index:032x}" for index in range(1, 4))
        return LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1",
                              expires_at_ms=self.now + 60000, call_budget=1,
                              now_ms=lambda: self.now, token_factory=lambda: next(tokens),
                              capabilities=capabilities, handlers=handlers,
                              synthetic_test_only=synthetic_test_only)

    @staticmethod
    def local_read_request(scope, *, request_id="local-read-1"):
        snapshot = scope.snapshot()
        return {"contractVersion": protocol.CONTRACT["contractVersion"],
                "taskRef": snapshot["taskRef"], "scopeRef": snapshot["scopeRef"],
                "rootRef": snapshot["rootRef"], "rootVersion": snapshot["rootVersion"],
                "recipientVersion": snapshot["recipientVersion"], "requestId": request_id,
                "capability": "local_read", "arguments": {}}

    def test_factory_manifest_lists_exactly_one_local_read_capability(self):
        manifest = read_manifest()
        self.assertIs(manifest["enabled"], True)
        self.assertEqual(len(manifest["capabilities"]), 1)
        [capability] = manifest["capabilities"]
        self.assertEqual(capability["name"], "local_read")
        self.assertEqual(capability["domain"], "local")
        self.assertEqual(capability["effect"], "read")
        self.assertEqual(capability["evidence"], "host-observation")
        self.assertEqual(capability["authorization"], "task-scope")
        self.assertEqual(capability["parameters"], {"type": "object", "properties": {},
                                                   "required": [], "additionalProperties": False})

    def test_factory_manifest_refuses_a_synthetic_scope(self):
        # 关态替身下这张表本来能构造成功，两种结局唯一的差别就是清单开着（DP-3-C）。
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(synthetic_test_only=True, capabilities=[FIXTURE["capability"]],
                            handlers={FIXTURE["capability"]["name"]: lambda args: {"recordId": "never"}})

    def test_factory_manifest_allows_a_non_synthetic_scope_on_an_empty_fixed_table(self):
        scope = self.make_scope(synthetic_test_only=False)
        # 广告了、没实现：不对称是单向的，构造照常通过（JS desktop/local-task-scope.contract.js:54）。
        self.assertEqual(scope.advertised_capabilities(), ["local_read"])
        self.assertEqual(scope.snapshot()["usedCalls"], 0)

    def test_dispatching_local_read_returns_capability_unavailable_without_raising(self):
        scope = self.make_scope(synthetic_test_only=False)
        self.assertEqual(scope.dispatch(self.local_read_request(scope)),
                         {"ok": False, "code": "capability_unavailable"})
        self.assertEqual(scope.snapshot()["usedCalls"], 0)

    def test_python_host_still_ships_no_handler_for_the_advertised_capability(self):
        self.assertIsInstance(local_task_handlers.HANDLERS, dict)
        self.assertEqual(local_task_handlers.HANDLERS, {})
        self.assertNotIn("local_read", local_task_handlers.HANDLERS)


if __name__ == "__main__":
    unittest.main()
