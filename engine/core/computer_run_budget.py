"""Per-task reservations and partial receipts, never a provider billing ledger."""

import time
import json
from contextlib import contextmanager

from .desktop_tool_errors import DesktopToolProtocolError

MAX_OBSERVATION_CHARS = 800_000
_JPEG_PREFIX = "data:image/jpeg;base64,"
MAX_REPORTED_TOKEN_VALUE = 1_000_000_000
MAX_OUTPUT_TOKENS = 32_768
MAX_TIMING_MS = 600_100
# Stable, content-free terminal codes. No exception message is retained.
RUNNING, COMPLETED, CANCELLED, BUDGET_STOP, PROTOCOL_STOP, MODEL_FAILED, UNCERTAIN, FAILED, TIME_LIMIT, STEP_LIMIT, INVALID, MODEL_PENDING = range(12)
PARTIAL, NEEDS_USER = 12, 13  # task result, not a provider billing assertion


def result_outcome_code(result):
    """The run's terminal code; both the diagnostic row and the budget ledger use this one.

    A structured task state can only ever report partial/needs_user (goalVerified is
    hard False), so a dict that names any other outcome is still not a completion.
    """
    if not isinstance(result, dict):
        return COMPLETED
    return PARTIAL if result.get("outcome") == "partial" else NEEDS_USER


def normalize_computer_usage(raw):
    """No coercion, no strings/booleans/nested data, missing is not zero."""
    raw = raw if isinstance(raw, dict) else {}
    result = {}
    for name in ("prompt_tokens", "completion_tokens", "total_tokens"):
        value = raw.get(name)
        result[name] = value if type(value) is int and 0 <= value <= MAX_REPORTED_TOKEN_VALUE else None
    p, c, total = (result[name] for name in ("prompt_tokens", "completion_tokens", "total_tokens"))
    if total is not None and ((p is not None and total < p) or (c is not None and total < c)
                             or (p is not None and c is not None and total != p + c)):
        # Inconsistent totals cannot authorize another request. Components are
        # still observed as a lower bound; daily limits require a full receipt.
        result["total_tokens"] = None
    return result


class ComputerBudgetExceeded(DesktopToolProtocolError):
    pass


# 只读观察不消耗动作步数，但每一次都真的发一次模型请求。这里固定退 8 次：模型可以先
# 看清再动手，而退还只抵 step_number（computer_assist_agent.py 的工具轮次记账），
# total_steps 仍是纯动作计数。额度用完之后观察照旧计费，所以「只看不动」的 run 依然
# 会被 max_requests 收口，不会变成无限循环。
OBSERVATION_REFUNDS = 8


class ComputerRunBudget:
    def __init__(self, max_steps, *, single_frame=False, max_output_tokens=1200,
                 reported_total_limit=None, clock=time.monotonic, started_at=None):
        if type(max_steps) is not int or not 1 <= max_steps <= 40 or type(single_frame) is not bool:
            raise ValueError("电脑任务模型预算无效。")
        if type(max_output_tokens) is not int or not 1 <= max_output_tokens <= MAX_OUTPUT_TOKENS:
            raise ValueError("电脑任务单次输出上限无效（1–32768 token）。")
        if reported_total_limit is not None and (type(reported_total_limit) is not int or reported_total_limit < 0):
            raise ValueError("电脑任务已知用量预算无效。")
        self.max_requests = 1 if single_frame else max_steps + 2 + OBSERVATION_REFUNDS
        self.max_image_bytes = self.max_requests * MAX_OBSERVATION_CHARS
        self.requests = 0
        self.image_bytes = 0
        self.max_output_tokens = max_output_tokens
        self.reported_total_limit = reported_total_limit
        self._receipts = {}
        self._finished_requests = set()
        self._receipt_expected = set()
        self._clock = clock
        self._started = clock() if started_at is None else started_at
        self._ended = None
        self.outcome = RUNNING
        self._timing_clamped = False
        self._timings = {name: 0 for name in ("prepareMs", "modelWaitMs", "pauseWaitMs", "toolWaitMs")}

    @contextmanager
    def measure(self, name):
        if name not in self._timings:
            raise ValueError("unknown computer measurement")
        start = self._clock()
        try:
            yield
        finally:
            self.add_duration(name, start)

    def add_duration(self, name, start):
        if name not in self._timings:
            raise ValueError("unknown computer measurement")
        measured = self._timings[name] + max(0, int((self._clock() - start) * 1000))
        self._timing_clamped |= measured > MAX_TIMING_MS
        self._timings[name] = min(MAX_TIMING_MS, measured)

    def now(self):
        return self._clock()

    def finish(self, outcome):
        if self._ended is None:
            self._ended = self._clock()
            if self.outcome == RUNNING:
                self.outcome = outcome

    def report_usage(self, request_number, receipt):
        if type(request_number) is not int or not 1 <= request_number <= self.requests or request_number in self._receipts:
            raise DesktopToolProtocolError("模型用量回执重复或不属于已预留调用；已停止。")
        self._receipts[request_number] = normalize_computer_usage(receipt)

    def complete_request(self, request_number):
        if type(request_number) is not int or not 1 <= request_number <= self.requests:
            raise ValueError("unknown computer request")
        self._finished_requests.add(request_number)

    def require_receipt(self, request_number):
        """This reservation opened a usage-receipt channel, so a receipt is mandatory."""
        if type(request_number) is not int or not 1 <= request_number <= self.requests:
            raise ValueError("unknown computer request")
        self._receipt_expected.add(request_number)

    def check_tokens(self):
        receipts = list(self._receipts.values())
        known = sum(max(row["total_tokens"] or 0,
                        (row["prompt_tokens"] or 0) + (row["completion_tokens"] or 0)) for row in receipts)
        completion = sum(row["completion_tokens"] or 0 for row in receipts)
        if completion > self.requests * self.max_output_tokens or any(
                row["completion_tokens"] is not None and row["completion_tokens"] > self.max_output_tokens for row in receipts):
            self.outcome = BUDGET_STOP
            raise ComputerBudgetExceeded("服务商报告的输出用量超过本次预留上限；后续动作已停止。")
        # 回执缺失/不完整与还剩多少每日额度无关：日额度 0 = 不限时也必须判，
        # 否则「回执缺失即停」会被 total_limit is None 整条关掉。
        incomplete = any(row["total_tokens"] is None or row["prompt_tokens"] is None
                         or row["completion_tokens"] is None for row in receipts)
        missing = any(number not in self._receipts for number in self._finished_requests & self._receipt_expected)
        if incomplete or missing:
            self.outcome = BUDGET_STOP
            raise ComputerBudgetExceeded("模型用量回执缺失或不完整，无法继续核算；后续动作已停止。")
        if self.reported_total_limit is not None and known >= self.reported_total_limit:
            self.outcome = BUDGET_STOP
            raise ComputerBudgetExceeded("已知token达到原每日剩余额度；后续动作已停止。")

    def reserve(self, messages, *, semantic=False):
        self.check_tokens()
        if self.requests >= self.max_requests:
            self.outcome = BUDGET_STOP
            raise ComputerBudgetExceeded("已达到本次模型请求预算；暂停或重拍不退回请求次数，后续动作已停止。")
        if semantic:
            if (type(semantic) is not bool or not isinstance(messages, list)
                    or any(not isinstance(row, dict) or not isinstance(row.get("content"), (str, type(None))) for row in messages)
                    or len(json.dumps(messages, ensure_ascii=False, allow_nan=False).encode("utf-8")) > 65536):
                raise DesktopToolProtocolError("浏览器语义上下文含图片/非文本或超出字节预算，没有发送。")
            self.requests += 1
            return self.requests
        images = []
        for message in messages:
            content = message.get("content") if isinstance(message, dict) else None
            if isinstance(content, list):
                for item in content:
                    if isinstance(item, dict) and item.get("type") == "image_url":
                        image = item.get("image_url")
                        images.append(image.get("url") if isinstance(image, dict) else None)
        if len(images) != 1 or not isinstance(images[0], str):
            raise DesktopToolProtocolError("模型请求只能回传当前一张窗口截图；没有发送。")
        image = images[0]
        # Image decoding already belongs to prepare_uploads. Count the encoded
        # data URL (including its prefix), NOT decoded JPEG or HTTP wire bytes.
        if (not image.startswith(_JPEG_PREFIX) or not image.isascii()
                or not len(_JPEG_PREFIX) < len(image) <= MAX_OBSERVATION_CHARS):
            raise DesktopToolProtocolError("模型截图格式或回传字节超出预算；没有发送。")
        size = len(image)
        if self.image_bytes + size > self.max_image_bytes:
            self.outcome = BUDGET_STOP
            raise ComputerBudgetExceeded("累计截图回传预算已用完；没有发送。")
        self.requests += 1
        self.image_bytes += size
        return self.requests

    def snapshot(self):
        def known_sum(key):
            values = [row[key] for row in self._receipts.values() if row[key] is not None]
            return sum(values) if values else None
        lower = [max(row["total_tokens"] or 0, (row["prompt_tokens"] or 0) + (row["completion_tokens"] or 0))
                 for row in self._receipts.values() if any(value is not None for value in row.values())]
        elapsed = max(0, int(((self._ended if self._ended is not None else self._clock()) - self._started) * 1000))
        return {"modelRequestsReserved": self.requests, "maxModelRequests": self.max_requests,
                "encodedImageBytesReserved": self.image_bytes,
                "maxEncodedImageBytes": self.max_image_bytes,
                "maxOutputTokensPerCall": self.max_output_tokens,
                "outputTokensReserved": self.requests * self.max_output_tokens,
                "maxOutputTokensReserved": self.max_requests * self.max_output_tokens,
                "reportedPromptTokens": known_sum("prompt_tokens"),
                "reportedCompletionTokens": known_sum("completion_tokens"),
                "reportedTotalTokensLowerBound": sum(lower) if lower else None,
                "reportedTotalTokenLimit": self.reported_total_limit,
                "usageReceiptsReceived": len(self._receipts),
                "usageReceiptsIncomplete": sum(any(value is None for value in row.values()) for row in self._receipts.values()),
                "usageReceiptsMissing": len(self._finished_requests - self._receipts.keys()),
                "modelCallsOutstanding": self.requests - len(self._finished_requests),
                "outcomeCode": self.outcome,
                "elapsedMs": min(MAX_TIMING_MS, elapsed),
                "timingClamped": int(self._timing_clamped or elapsed > MAX_TIMING_MS),
                **self._timings}
