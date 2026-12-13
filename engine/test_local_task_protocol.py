import json
import unittest
from pathlib import Path

from core import local_task_handlers
from core import local_task_protocol as protocol
from core.local_task_protocol import (CONTRACT as FACTORY_CONTRACT, LocalTaskScope,
                                      get_advertised_capabilities, normalize_capability_descriptor,
                                      validate_arguments)

# 测试清单接缝：出厂清单现在广告一条 local_read，而「清单开着 + 合成作用域」在
# local_task_protocol.py:139-140（DP-3-C）是硬拒 scope_invalid。本文件绝大多数用例靠
# 合成作用域，所以整文件钉在清单的关态替身上：只翻 enabled / capabilities 两个键，
# limits、metadata、contractVersion 仍是出厂值。protocol 的
# get_advertised_capabilities / _fixed_handlers / dispatch / snapshot 都在调用时读
# protocol.CONTRACT，模块级换这一次就覆盖整条路径。
# 出厂清单的真值（enabled=True、local_read、合成作用域被拒）归 test_local_task_manifest.py，
# 那里直接读文件、不用这个替身。
CONTRACT = {**FACTORY_CONTRACT, "enabled": False, "capabilities": []}
protocol.CONTRACT = CONTRACT


FIXTURE = json.loads((Path(__file__).parents[1] / "scripts" / "fixtures" / "local-task-capability.fixture.json")
                     .read_text(encoding="utf-8"))
PARITY = json.loads((Path(__file__).parents[1] / "scripts" / "fixtures" / "local-task-parity.fixture.json")
                   .read_text(encoding="utf-8"))


def parity_value(kind):
    if kind == "throws":
        raise RuntimeError("private clock detail")
    return {"string": "1000", "boolean": True, "null": None, "object": {}, "array": [],
            "nan": float("nan"), "infinity": float("inf"), "negative-infinity": -float("inf")}[kind]


class LocalTaskProtocolTests(unittest.TestCase):
    def make_scope(self, *, budget=4, ttl=60000, handler=None, capabilities=None, handlers=None,
                   synthetic_test_only=True, token_factory=None):
        self.now = 1000
        self.next_token = 0

        def token():
            self.next_token += 1
            return f"{self.next_token:032x}"

        capabilities = [FIXTURE["capability"]] if capabilities is None else capabilities
        if handlers is None:
            handlers = {FIXTURE["capability"]["name"]: handler} if handler else {}
        return LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1",
                              expires_at_ms=self.now + ttl, call_budget=budget,
                              now_ms=lambda: self.now, token_factory=token_factory or token,
                              capabilities=capabilities, handlers=handlers,
                              synthetic_test_only=synthetic_test_only)

    @staticmethod
    def request(scope, *, request_id="call-1", **patch):
        snapshot = scope.snapshot()
        request = {"contractVersion": CONTRACT["contractVersion"], "taskRef": snapshot["taskRef"],
                   "scopeRef": snapshot["scopeRef"], "rootRef": snapshot["rootRef"],
                   "rootVersion": snapshot["rootVersion"], "recipientVersion": snapshot["recipientVersion"],
                   "requestId": request_id, "capability": FIXTURE["capability"]["name"],
                   "arguments": FIXTURE["validArguments"]}
        request.update(patch)
        return request

    def test_test_manifest_is_off_and_empty_and_descriptor_matches_js_fixture(self):
        self.assertIs(CONTRACT["enabled"], False)
        self.assertEqual(CONTRACT["capabilities"], [])
        self.assertEqual(get_advertised_capabilities(), [])
        descriptor = normalize_capability_descriptor(FIXTURE["capability"])
        self.assertIsNotNone(descriptor)
        self.assertTrue(validate_arguments(descriptor, FIXTURE["validArguments"]))
        self.assertFalse(validate_arguments(descriptor, {**FIXTURE["validArguments"], "path": "C:\\Users\\private"}))
        self.assertIsNone(normalize_capability_descriptor({**FIXTURE["capability"], "hidden": True}))
        self.assertFalse(validate_arguments(descriptor, {"text": ""}))

    def test_synthetic_dispatch_binds_scope_and_returns_synthetic_receipt(self):
        scope = self.make_scope(handler=lambda args: {"recordId": "fixture-1", "acceptedText": args["text"]})
        request = self.request(scope)
        result = scope.dispatch(request)
        self.assertEqual(result, {"ok": True, "code": "synthetic_completed",
                                  "evidence": {"kind": "synthetic-record", "reference": "call-1"},
                                  "output": {"recordId": "fixture-1", "acceptedText": "fixture-only"},
                                  "remainingCalls": 3})
        for index, patch in enumerate(({"taskRef": "f" * 32}, {"rootRef": "e" * 32},
                                       {"rootVersion": "root-v2"}, {"recipientVersion": "recipient-v2"})):
            denied = scope.dispatch(self.request(scope, request_id=f"bad-{index}", **patch))
            self.assertEqual(denied["code"], "scope_mismatch")

    def test_unknown_envelope_and_arguments_unavailable_tool_and_budget(self):
        scope = self.make_scope(budget=1, handler=lambda args: {"recordId": "fixture-1"})
        request = self.request(scope, request_id="one")
        self.assertEqual(scope.dispatch({**request, "extra": True})["code"], "request_invalid")
        self.assertEqual(scope.dispatch(self.request(scope, request_id="bad-args", arguments={"text": "x", "extra": True}))["code"], "arguments_invalid")
        self.assertEqual(scope.dispatch(self.request(scope, request_id="unknown", capability="local_not_implemented"))["code"], "capability_unavailable")
        self.assertTrue(scope.dispatch(request)["ok"])
        self.assertEqual(scope.dispatch(self.request(scope, request_id="two"))["code"], "budget_exhausted")

    def test_descriptor_without_implementation_is_not_advertised_or_dispatched(self):
        scope = self.make_scope(handler=None)
        self.assertEqual(scope.advertised_capabilities(), [])
        self.assertEqual(scope.dispatch(self.request(scope, request_id="no-handler"))["code"], "capability_unavailable")

    def test_replay_concurrency_cancel_expiry_and_handler_failure(self):
        scope = self.make_scope(handler=lambda args: {"recordId": "fixture-1"})
        request = self.request(scope, request_id="same")
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(scope.dispatch, [request] * 8))
        self.assertEqual(sorted(item["code"] for item in results), ["request_replayed"] * 7 + ["synthetic_completed"])

        cancelled = self.make_scope(handler=lambda args: {"recordId": "never"})
        cancelled.cancel()
        self.assertEqual(cancelled.dispatch(self.request(cancelled, request_id="cancel"))["code"], "scope_cancelled")

        expired = self.make_scope(ttl=100, handler=lambda args: {"recordId": "never"})
        self.now = 1100
        self.assertEqual(expired.dispatch(self.request(expired, request_id="expired"))["code"], "scope_expired")

        failed = self.make_scope(handler=lambda args: (_ for _ in ()).throw(RuntimeError("private detail")))
        failed_request = self.request(failed, request_id="failed")
        self.assertEqual(failed.dispatch(failed_request)["code"], "host_failed")
        self.assertEqual(failed.dispatch(failed_request)["code"], "request_replayed")

    def test_cancel_during_synthetic_handler_withholds_receipt_and_blocks_replay(self):
        from threading import Event, Thread
        started, release = Event(), Event()

        def slow_handler(_args):
            started.set()
            release.wait(timeout=2)
            return {"recordId": "late"}

        scope = self.make_scope(handler=slow_handler)
        request = self.request(scope, request_id="in-flight")
        result = []
        worker = Thread(target=lambda: result.append(scope.dispatch(request)), daemon=True)
        worker.start()
        self.assertTrue(started.wait(timeout=1))
        scope.cancel()
        release.set()
        worker.join(timeout=2)
        self.assertEqual(result[0]["code"], "scope_cancelled")
        self.assertEqual(scope.dispatch(request)["code"], "scope_cancelled")

    def test_close_during_synthetic_handler_withholds_receipt_and_blocks_replay(self):
        from threading import Event, Thread
        started, release = Event(), Event()

        def slow_handler(_args):
            started.set()
            release.wait(timeout=2)
            return {"recordId": "late"}

        scope = self.make_scope(handler=slow_handler)
        request = self.request(scope, request_id="closing")
        result = []
        worker = Thread(target=lambda: result.append(scope.dispatch(request)), daemon=True)
        worker.start()
        self.assertTrue(started.wait(timeout=1))
        scope.close()
        release.set()
        worker.join(timeout=2)
        self.assertEqual(result[0]["code"], "scope_closed")
        self.assertEqual(scope.dispatch(request)["code"], "scope_closed")

    def test_invalid_or_excessive_scope_is_rejected(self):
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1", expires_at_ms=999, now_ms=lambda: 1000)
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            LocalTaskScope(root_version="C:\\Users\\private", recipient_version="recipient-v1", expires_at_ms=2000, now_ms=lambda: 1000)

    def test_non_synthetic_scope_never_dispatches_planted_capability(self):
        calls = []

        def planted(arguments):
            calls.append(arguments)
            return {"recordId": "should-not-run"}

        # 设计 §2.1 的收紧把「静默忽略」提前成构造期拒绝：植入的处理器连构造都到不了。
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(handler=planted, synthetic_test_only=False)
        scope = self.make_plain_scope()
        self.assertEqual(scope.advertised_capabilities(), [])
        self.assertEqual(scope.dispatch(self.request(scope, request_id="planted")),
                         {"ok": False, "code": "capability_unavailable"})
        self.assertEqual(calls, [])

    def test_envelope_requires_exact_keys_and_current_contract_version(self):
        scope = self.make_scope(handler=lambda args: {"recordId": "fixture-1"})
        base = self.request(scope, request_id="missing-root-version")
        missing = dict(base)
        missing.pop("rootVersion")
        self.assertEqual(scope.dispatch(missing), {"ok": False, "code": "request_invalid"})
        missing_arguments = dict(base)
        missing_arguments.pop("arguments")
        self.assertEqual(scope.dispatch(missing_arguments), {"ok": False, "code": "request_invalid"})
        self.assertEqual(scope.dispatch(self.request(scope, request_id="stale-contract",
                                                     contractVersion="local-task-v9")),
                         {"ok": False, "code": "request_invalid"})

    def test_scope_ref_swap_is_a_scope_mismatch(self):
        scope = self.make_scope(handler=lambda args: {"recordId": "fixture-1"})
        self.assertEqual(scope.dispatch(self.request(scope, request_id="bad-scope", scopeRef="d" * 32)),
                         {"ok": False, "code": "scope_mismatch"})
        self.assertTrue(scope.dispatch(self.request(scope, request_id="good-scope"))["ok"])

    def test_request_id_length_and_charset_are_bounded(self):
        scope = self.make_scope(budget=2, handler=lambda args: {"recordId": "fixture-1"})
        for request_id in ("a" * 81, "call 1", "call-1!"):
            self.assertEqual(scope.dispatch(self.request(scope, request_id=request_id)),
                             {"ok": False, "code": "request_invalid"}, request_id)
        accepted = scope.dispatch(self.request(scope, request_id="a" * 80))
        self.assertTrue(accepted["ok"])
        self.assertEqual(accepted["evidence"]["reference"], "a" * 80)

    def test_scope_lifetime_and_call_budget_stay_inside_contract_limits(self):
        lifetime = CONTRACT["limits"]["maxLifetimeMs"]
        max_calls = CONTRACT["limits"]["maxCalls"]
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(ttl=lifetime + 1, handler=lambda args: {"recordId": "fixture-1"})
        for budget in (0, 1.5, max_calls + 1):
            with self.assertRaisesRegex(ValueError, "scope_invalid"):
                self.make_scope(budget=budget, handler=lambda args: {"recordId": "fixture-1"})
        boundary = self.make_scope(ttl=lifetime, budget=max_calls, handler=lambda args: {"recordId": "fixture-1"})
        self.assertEqual((boundary.call_budget, boundary.expires_at_ms), (max_calls, 1000 + lifetime))

    def test_token_factory_must_yield_three_distinct_hex_refs(self):
        handler = lambda args: {"recordId": "fixture-1"}
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(handler=handler, token_factory=lambda: "a" * 32)
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(handler=handler, token_factory=lambda: "not-hex")

    def test_arguments_must_be_object_and_satisfy_required_and_max_length(self):
        scope = self.make_scope(budget=2, handler=lambda args: {"recordId": "fixture-1"})
        for index, arguments in enumerate(([], None, {}, {"text": "x" * 81})):
            self.assertEqual(scope.dispatch(self.request(scope, request_id=f"bad-arguments-{index}",
                                                        arguments=arguments)),
                             {"ok": False, "code": "arguments_invalid"}, arguments)
        self.assertTrue(scope.dispatch(self.request(scope, request_id="boundary",
                                                    arguments={"text": "x" * 80}))["ok"])

    def test_descriptor_name_regex_is_enforced_at_registration(self):
        self.assertIsNone(normalize_capability_descriptor({**FIXTURE["capability"], "name": "Local_Bad"}))
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(capabilities=[{**FIXTURE["capability"], "name": "Local_Bad"}],
                            handler=lambda args: {"recordId": "fixture-1"})

    def test_duplicate_name_and_foreign_evidence_are_rejected_at_registration(self):
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(capabilities=[FIXTURE["capability"], FIXTURE["capability"]], handlers={})
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(capabilities=[{**FIXTURE["capability"], "evidence": "host-record"}], handlers={})

    def test_handler_registration_requires_a_descriptor_and_a_callable(self):
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(handlers={"local_not_implemented": lambda args: args})
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            self.make_scope(handlers={FIXTURE["capability"]["name"]: "not-callable"})

    def test_handler_exception_reports_host_failed_without_detail(self):
        scope = self.make_scope(handler=lambda args: (_ for _ in ()).throw(RuntimeError("private detail")))
        result = scope.dispatch(self.request(scope, request_id="boom"))
        self.assertEqual(result, {"ok": False, "code": "host_failed"})
        self.assertEqual(set(result), {"ok", "code"})
        self.assertNotIn("private detail", json.dumps(result, ensure_ascii=False))

    def test_nan_host_result_is_rejected_and_consumes_the_call(self):
        scope = self.make_scope(handler=lambda args: {"v": float("nan")})
        request = self.request(scope, request_id="nan")
        self.assertEqual(scope.dispatch(request), {"ok": False, "code": "host_result_invalid"})
        self.assertEqual(scope.snapshot()["usedCalls"], 1)
        self.assertEqual(scope.dispatch(request)["code"], "request_replayed")

    def test_bytes_set_and_oversize_host_results_are_rejected(self):
        byte_limit = CONTRACT["limits"]["maxPayloadBytes"]
        for index, output in enumerate((b"raw-bytes", {1, 2}, {"pad": "x" * (byte_limit + 1)})):
            scope = self.make_scope(handler=lambda args, output=output: output)
            self.assertEqual(scope.dispatch(self.request(scope, request_id=f"bad-result-{index}")),
                             {"ok": False, "code": "host_result_invalid"})
        overhead = len(json.dumps({"pad": ""}, separators=(",", ":")).encode("utf-8"))
        boundary = {"pad": "x" * (byte_limit - overhead)}
        self.assertEqual(len(json.dumps(boundary, separators=(",", ":")).encode("utf-8")), byte_limit)
        scope = self.make_scope(handler=lambda args: boundary)
        self.assertTrue(scope.dispatch(self.request(scope, request_id="boundary-result"))["ok"])

    def test_none_host_result_is_accepted_as_null(self):
        scope = self.make_scope(handler=lambda args: None)
        self.assertEqual(scope.dispatch(self.request(scope, request_id="null")),
                         {"ok": True, "code": "synthetic_completed",
                          "evidence": {"kind": "synthetic-record", "reference": "null"},
                          "output": None, "remainingCalls": 3})

    def test_a_lone_surrogate_result_is_invalid_and_non_ascii_text_still_fits(self):
        broken = self.make_scope(handler=lambda args: {"s": chr(0xD800)})
        self.assertEqual(broken.dispatch(self.request(broken, request_id="lone-surrogate")),
                         {"ok": False, "code": "host_result_invalid"})
        readable = self.make_scope(handler=lambda args: {"s": "中文😀"})
        self.assertTrue(readable.dispatch(self.request(readable, request_id="utf8"))["ok"])

    def test_the_receipt_output_is_the_json_round_trip_not_the_raw_object(self):
        # JS returns JSON.parse(serialized); this side used to return a deepcopy, so
        # {"t": (1, 2)} came out as a tuple here and an Array there - one receipt, two shapes.
        scope = self.make_scope(handler=lambda args: {"t": (1, 2), "n": 3, "s": "ok"})
        receipt = scope.dispatch(self.request(scope, request_id="shape"))
        self.assertTrue(receipt["ok"])
        self.assertEqual(receipt["output"], {"t": [1, 2], "n": 3, "s": "ok"})
        self.assertIsInstance(receipt["output"]["t"], list)

    def test_a_non_json_output_is_refused_before_it_can_reach_the_receipt(self):
        broken = self.make_scope(handler=lambda args: {"t": {1, 2}})
        self.assertEqual(broken.dispatch(self.request(broken, request_id="set-output")),
                         {"ok": False, "code": "host_result_invalid"})

    def test_a_synthetic_scope_is_refused_once_the_manifest_is_enabled(self):
        original = protocol.CONTRACT
        protocol.CONTRACT = {**original, "enabled": True}
        try:
            with self.assertRaisesRegex(ValueError, "scope_invalid"):
                self.make_scope(handler=lambda args: {"recordId": "fixture-1"})
        finally:
            protocol.CONTRACT = original
        self.assertIs(CONTRACT["enabled"], False)
        self.assertTrue(self.make_scope(handler=lambda args: {"recordId": "fixture-1"}).snapshot())

    def parity_scope(self, clock, handler=lambda args: args, **extra):
        refs = iter(f"{index:032x}" for index in range(1, 4))
        options = {"root_version": "root-v1", "recipient_version": "recipient-v1", "expires_at_ms": 5000,
                   "call_budget": 2, "now_ms": clock, "token_factory": lambda: next(refs),
                   "capabilities": [FIXTURE["capability"]], "handlers": {FIXTURE["capability"]["name"]: handler},
                   "synthetic_test_only": True, **extra}
        return LocalTaskScope(**options)

    def test_parity_bad_clock_values_and_exceptions_are_scope_invalid_before_tokens(self):
        for kind in PARITY["badClockKinds"]:
            with self.subTest(kind=kind):
                tokens = []
                with self.assertRaisesRegex(ValueError, "^scope_invalid$"):
                    self.parity_scope(lambda: parity_value(kind), token_factory=lambda: tokens.append("called"))
                self.assertEqual(tokens, [])

    def test_parity_invalid_deadlines_and_single_finite_constructor_clock_sample(self):
        for kind in PARITY["badDeadlineKinds"]:
            with self.subTest(kind=kind), self.assertRaisesRegex(ValueError, "^scope_invalid$"):
                self.parity_scope(lambda: 1000, expires_at_ms=parity_value(kind))
        reads = []
        scope = self.parity_scope(lambda: (reads.append("clock"), 1000.5)[1])
        self.assertEqual(scope.expires_at_ms, 5000)
        self.assertEqual(reads, ["clock"])

    def test_parity_runtime_bad_clock_blocks_calls_and_cannot_revive(self):
        for kind in PARITY["badClockKinds"]:
            with self.subTest(kind=kind):
                state = {"bad": False}
                calls = []
                scope = self.parity_scope(lambda: parity_value(kind) if state["bad"] else 1000,
                                          lambda args: calls.append("called"))
                state["bad"] = True
                self.assertEqual(scope.dispatch(self.request(scope)), {"ok": False, "code": "scope_invalid"})
                self.assertEqual(scope.used_calls, 0)
                state["bad"] = False
                self.assertEqual(scope.dispatch(self.request(scope, request_id="late")), {"ok": False, "code": "scope_invalid"})
                self.assertEqual(calls, [])

    def test_parity_bad_clock_after_handler_withholds_result_and_keeps_used_budget(self):
        for kind in PARITY["badClockKinds"]:
            with self.subTest(kind=kind):
                state = {"bad": False}
                calls = []

                def handler(args):
                    calls.append("called")
                    state["bad"] = True
                    return {"private": "must-not-publish"}

                scope = self.parity_scope(lambda: parity_value(kind) if state["bad"] else 1000, handler)
                self.assertEqual(scope.dispatch(self.request(scope)), {"ok": False, "code": "scope_invalid"})
                self.assertEqual(scope.used_calls, 1)
                state["bad"] = False
                self.assertEqual(scope.dispatch(self.request(scope, request_id="late")), {"ok": False, "code": "scope_invalid"})
                self.assertEqual(calls, ["called"])

    def test_parity_common_json_receipts_keep_shared_shape(self):
        for output in PARITY["jsonOutputs"]:
            with self.subTest(output=output):
                scope = self.parity_scope(lambda: 1000, lambda args, output=output: output)
                receipt = scope.dispatch(self.request(scope))
                self.assertTrue(receipt["ok"])
                self.assertEqual(receipt["code"], "synthetic_completed")
                self.assertEqual(receipt["output"], output)
                if isinstance(output, (dict, list)):
                    self.assertIsNot(receipt["output"], output)

    def test_parity_ascii_identifiers_reject_final_line_terminators(self):
        for suffix in PARITY["lineTerminators"]:
            with self.subTest(suffix=repr(suffix)):
                with self.assertRaisesRegex(ValueError, "scope_invalid"):
                    self.parity_scope(lambda: 1000, root_version="root-v1" + suffix)
                with self.assertRaisesRegex(ValueError, "scope_invalid"):
                    self.parity_scope(lambda: 1000, token_factory=lambda: "a" * 32 + suffix)
                self.assertIsNone(normalize_capability_descriptor({**FIXTURE["capability"], "name": FIXTURE["capability"]["name"] + suffix}))
                name = "text" + suffix
                descriptor = {**FIXTURE["capability"], "parameters": {**FIXTURE["capability"]["parameters"],
                              "properties": {name: FIXTURE["capability"]["parameters"]["properties"]["text"]}, "required": [name]}}
                self.assertIsNone(normalize_capability_descriptor(descriptor))
                scope = self.parity_scope(lambda: 1000)
                self.assertEqual(scope.dispatch(self.request(scope, request_id="call" + suffix))["code"], "request_invalid")
                self.assertEqual(scope.dispatch(self.request(scope, taskRef=scope.task_ref + suffix))["code"], "request_invalid")
                for field, ref in (("taskRef", scope.task_ref), ("scopeRef", scope.scope_ref), ("rootRef", scope.root_ref)):
                    self.assertEqual(scope.dispatch(self.request(scope, **{field: [ref]}))["code"], "request_invalid")
                self.assertEqual(scope.used_calls, 0)

    def test_parity_string_limits_use_utf16_units_and_reject_bad_unicode(self):
        one = {**FIXTURE["capability"], "parameters": {**FIXTURE["capability"]["parameters"],
               "properties": {"text": {"type": "string", "minLength": 1, "maxLength": 1}}}}
        for row in PARITY["stringsAtOneUtf16Unit"]:
            self.assertEqual(validate_arguments(one, {"text": row["text"]}), row["valid"])
        for text in PARITY["badUnicodeStrings"]:
            self.assertFalse(validate_arguments(FIXTURE["capability"], {"text": text}))
        self.assertTrue(validate_arguments(FIXTURE["capability"], {"text": "😀"}))

    def test_parity_integer_descriptor_bounds_are_inside_shared_safe_domain(self):
        def numeric(maximum):
            return {**FIXTURE["capability"], "parameters": {**FIXTURE["capability"]["parameters"],
                    "properties": {"text": {"type": "integer", "minimum": min(-(2**53 - 1), maximum), "maximum": maximum}}}}
        for bound in PARITY["unsafeIntegerBounds"]:
            self.assertIsNone(normalize_capability_descriptor(numeric(bound)))
        self.assertIsNotNone(normalize_capability_descriptor(numeric(2**53 - 1)))

    def test_parity_bad_unicode_host_keys_and_strings_are_not_published(self):
        for text in PARITY["badUnicodeStrings"]:
            for output in ({"text": text}, {text: "value"}):
                scope = self.parity_scope(lambda: 1000, lambda args, output=output: output)
                self.assertEqual(scope.dispatch(self.request(scope))["code"], "host_result_invalid")

    # --- 非合成 handler 注入点（docs/L0_非合成handler注入点最小设计_2026-10-23.md §2 / §2.1 / §4） ---

    def make_plain_scope(self, *, budget=4, ttl=60000):
        # 非合成作用域不接受调用方的两张表，所以这里一个都不传。
        self.now = 1000
        self.next_token = 0

        def token():
            self.next_token += 1
            return f"{self.next_token:032x}"

        return LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1",
                              expires_at_ms=self.now + ttl, call_budget=budget,
                              now_ms=lambda: self.now, token_factory=token)

    def test_matrix_row1_disabled_manifest_plus_synthetic_uses_the_caller_tables(self):
        scope = self.make_scope(handler=lambda args: {"recordId": "row1"})
        self.assertIs(CONTRACT["enabled"], False)
        self.assertEqual(scope.advertised_capabilities(), [FIXTURE["capability"]["name"]])
        self.assertEqual(scope.dispatch(self.request(scope, request_id="row1"))["code"], "synthetic_completed")

    def test_matrix_row2_disabled_manifest_plus_non_synthetic_advertises_nothing(self):
        scope = self.make_plain_scope()
        self.assertEqual(scope.advertised_capabilities(), [])
        self.assertEqual(scope.dispatch(self.request(scope, request_id="row2")),
                         {"ok": False, "code": "capability_unavailable"})
        # enabled 是唯一的开关：清单关着时，即便 capabilities 里列了东西也一条都不广告。
        original = protocol.CONTRACT
        protocol.CONTRACT = {**original, "capabilities": [FIXTURE["capability"]]}
        try:
            self.assertEqual(self.make_plain_scope().advertised_capabilities(), [])
        finally:
            protocol.CONTRACT = original

    def test_matrix_row3_enabled_manifest_plus_synthetic_is_scope_invalid(self):
        original = protocol.CONTRACT
        protocol.CONTRACT = {**original, "enabled": True, "capabilities": [FIXTURE["capability"]]}
        try:
            with self.assertRaisesRegex(ValueError, "scope_invalid"):
                self.make_scope(handler=lambda args: {"recordId": "row3"})
        finally:
            protocol.CONTRACT = original

    def test_matrix_row4_enabled_manifest_plus_non_synthetic_dispatches_the_fixed_module_handler(self):
        calls = []

        def fixed_handler(arguments):
            calls.append(arguments)
            return {"recordId": "from-fixed-module"}

        original_contract, original_handlers = protocol.CONTRACT, local_task_handlers.HANDLERS
        protocol.CONTRACT = {**original_contract, "enabled": True,
                             "capabilities": [FIXTURE["capability"]]}
        # 只换固定模块引用的那张表；protocol 通过模块对象读它，所以派发会落到这个替身。
        local_task_handlers.HANDLERS = {FIXTURE["capability"]["name"]: fixed_handler}
        try:
            scope = self.make_plain_scope()
            self.assertEqual(scope.advertised_capabilities(), [FIXTURE["capability"]["name"]])
            self.assertEqual(scope.dispatch(self.request(scope, request_id="row4")),
                             {"ok": True, "code": "completed",
                              "evidence": {"kind": "synthetic-record", "reference": "row4"},
                              "output": {"recordId": "from-fixed-module"}, "remainingCalls": 3})
            self.assertEqual(calls, [FIXTURE["validArguments"]])
        finally:
            protocol.CONTRACT, local_task_handlers.HANDLERS = original_contract, original_handlers
        self.assertEqual(local_task_handlers.HANDLERS, {})

    def test_non_synthetic_scope_refuses_a_caller_handler_table(self):
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1",
                           expires_at_ms=2000, now_ms=lambda: 1000,
                           handlers={FIXTURE["capability"]["name"]: lambda args: {"recordId": "x"}})

    def test_non_synthetic_scope_refuses_caller_capabilities_even_an_empty_list(self):
        with self.assertRaisesRegex(ValueError, "scope_invalid"):
            LocalTaskScope(root_version="root-v1", recipient_version="recipient-v1",
                           expires_at_ms=2000, now_ms=lambda: 1000, capabilities=[])

    def test_a_fixed_module_handler_the_manifest_never_advertises_is_scope_invalid(self):
        original_contract, original_handlers = protocol.CONTRACT, local_task_handlers.HANDLERS
        protocol.CONTRACT = {**original_contract, "enabled": True,
                             "capabilities": [FIXTURE["capability"]]}
        local_task_handlers.HANDLERS = {"local_not_implemented": lambda arguments: {"recordId": "x"}}
        try:
            with self.assertRaisesRegex(ValueError, "scope_invalid"):
                self.make_plain_scope()
        finally:
            protocol.CONTRACT, local_task_handlers.HANDLERS = original_contract, original_handlers
        self.assertEqual(local_task_handlers.HANDLERS, {})

    def test_an_advertised_capability_without_a_fixed_module_handler_stays_unavailable(self):
        original_contract, original_handlers = protocol.CONTRACT, local_task_handlers.HANDLERS
        protocol.CONTRACT = {**original_contract, "enabled": True,
                             "capabilities": [FIXTURE["capability"]]}
        local_task_handlers.HANDLERS = {}
        try:
            scope = self.make_plain_scope()
            self.assertEqual(scope.advertised_capabilities(), [FIXTURE["capability"]["name"]])
            self.assertEqual(scope.dispatch(self.request(scope, request_id="pending")),
                             {"ok": False, "code": "capability_unavailable"})
            self.assertEqual(scope.snapshot()["usedCalls"], 0)
        finally:
            protocol.CONTRACT, local_task_handlers.HANDLERS = original_contract, original_handlers


def tearDownModule():
    # 文件头那处 protocol.CONTRACT 替换是本模块的进程级副作用：整模块跑完就还回出厂对象，
    # 免得同一进程里后跑的模块读到关态替身。要出厂清单的用例
    # （engine/test_local_task_manifest.py）会自己从磁盘复位，这里只是把副作用收回本模块。
    protocol.CONTRACT = FACTORY_CONTRACT


if __name__ == "__main__":
    unittest.main()
