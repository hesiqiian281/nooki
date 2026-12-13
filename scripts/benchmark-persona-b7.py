"""Offline B7 measurements: synthetic files/mock model, never real credentials.

These are complete handler latencies, NOT provider latency or first-token time.
Run with bundled runtime/python.exe. Only the requested report is retained.
"""
import argparse
import asyncio
import importlib.util
import json
import os
import platform
import statistics
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]


def sample_stats(values):
    ordered = sorted(values)
    return {"samples": len(values), "median_ms": round(statistics.median(values), 3),
        "max_ms": round(max(values), 3), "p95_ms": round(ordered[min(len(ordered)-1, int(len(ordered)*.95))], 3)}


async def measure():
    # Import only after the caller has installed temporary environment paths.
    sys.path.insert(0, str(ROOT / "engine"))
    from loguru import logger
    from test_persona_b7_integration import IntegratedPersonaTests
    from test_desktop_memory import MemoryFixture
    from test_desktop_relation import A, SCOPE
    from core import desktop_memory as dm, desktop_relation as dr, personas, stage_profiles
    from core.chat_service import ChatResponse
    IntegratedPersonaTests.setUpClass()
    logger.remove()
    class BenchmarkFixture(MemoryFixture, unittest.TestCase):
        # A normal TestCase owns synchronous fixture cleanup. Reusing the
        # IsolatedAsyncioTestCase's cleanup without its runner would silently
        # record a cleanup error in a standalone benchmark.
        send = IntegratedPersonaTests.send

    results = []
    for enabled in (False, True):
        fixture = BenchmarkFixture()
        fixture.setUp()
        fixture.app = IntegratedPersonaTests.app
        fixture.stack.enter_context(patch.object(fixture.app, "_APP_TOKEN", "test-token"))
        fixture.stack.enter_context(patch.object(fixture.app, "_CHAT_LOCK", asyncio.Lock()))
        fixture.stack.enter_context(patch.object(fixture.app.chat_compaction, "schedule_if_needed"))
        fixture.stack.enter_context(patch.object(fixture.app.clock, "context", return_value="合成时间"))
        latencies, prompts = [], []
        calls = {"chat": 0, "extraction": 0, "active": 0, "peak": 0, "failures": 0}
        release = asyncio.Event()
        async def model(request):
            calls["chat"] += 1
            prompts.append(len(request.system))
            return ChatResponse("收到。", "desktop", SCOPE)
        async def extractor(*args, **kwargs):
            calls["extraction"] += 1
            calls["active"] += 1
            calls["peak"] = max(calls["peak"], calls["active"])
            try:
                await release.wait()
                return "[]"
            finally:
                calls["active"] -= 1
        try:
            profile = stage_profiles.blank()
            profile.update(enabled=True, style_id="tsundere", active_stage="medium")
            personas.update(A, text="合成测评角色。保持稳定身份、尊重用户边界、认真完成已授权任务。")
            personas.get(A)["stage_profile"] = profile
            personas._save()
            fixture.identity = dr.capture(SCOPE)
            pinned = fixture.mutate(text="我叫合成用户")
            fixture.mutate("pin", id=pinned["id"])
            fixture.mutate(text="我不喝咖啡")
            fixture.mutate(text="我喜欢电影")
            fixture.mutate("settings", enabled=enabled, auto_preferences=False)
            queue_peak, warnings = 0, 0
            with patch.object(fixture.app._CHAT_SERVICE, "generate", model), patch.object(dm.llm_service, "chat_text", extractor), patch.object(
                    fixture.app.chatlog, "summary", return_value="此前合成对话讨论过咖啡与设备维护；此摘要只用于预算测量。"):
                for index in range(20):
                    started = time.perf_counter()
                    result = await fixture.send("我喜欢咖啡", f"b7-bench-{enabled}-{index}")
                    latencies.append((time.perf_counter()-started)*1000)
                    warnings += int(bool(result.get("memory_warning")))
                    queue_peak = max(queue_peak, sum(row["status"] in {"running", "queued"}
                        for row in dm.view(fixture.identity)["jobs"]))
                    blocks = result["memory_recall"]["blocks"]
                completed_before_extractor_release = not release.is_set()
                assert queue_peak <= dm.MAX_PENDING
                assert calls["peak"] <= 1
                release.set()
                if dm._runner:
                    await asyncio.wait_for(dm._runner, 10)
                view = dm.view(fixture.identity)
                results.append({"candidate_extraction_enabled": enabled, "handler_latency": sample_stats(latencies),
                    "dataset": "Same persona + medium tsundere stage + 3 memories (1 pinned) + mocked prior summary; 20 turns",
                    "system_chars": {"min": min(prompts), "max": max(prompts), "last_blocks": blocks},
                    "chat_calls": calls["chat"], "extraction_calls": calls["extraction"],
                    "extraction_concurrency_peak": calls["peak"], "queue_peak": queue_peak,
                    "queue_limit": dm.MAX_PENDING, "queue_rejected_with_reply_warning": warnings,
                    "failed_jobs": sum(row["status"] == "failed" for row in view["jobs"]),
                    "done_jobs": sum(row["status"] == "done" for row in view["jobs"]),
                    "all_chat_replies_completed_before_extractor_release": completed_before_extractor_release,
                    "tokens": None, "tokens_note": "Mock model supplies no provider tokenizer/usage; no guessed token count."})
        finally:
            await dm.shutdown()
            if not fixture.doCleanups():
                raise RuntimeError("Synthetic fixture cleanup failed")
    spec = importlib.util.spec_from_file_location("b7_recall_eval", ROOT / "scripts/evaluate-desktop-recall.py")
    evaluator = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(evaluator)
    return {"version": 1, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
        "environment": {"python": sys.version.split()[0], "os": platform.platform()},
        "chat": results, "recall": evaluator.evaluate(),
        "limits": ["Synthetic handler timings, not real model first-token latency.",
            "No real backend server, QQ/DSH, TTS, user profile or network calls.",
            "Bounded 20-turn sample, not long-running leak acceptance.",
            "Queue rejection is not memory consolidation; merge is not implemented by this benchmark."]}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="whale-b7-bench-") as directory:
        os.environ["BOT_DATA_DIR"] = str(Path(directory) / "data")
        os.environ["BOT_ENV_FILE"] = str(Path(directory) / "isolated.env")
        report = asyncio.run(measure())
    raw = json.dumps(report, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(raw + "\n", encoding="utf-8")
    print(raw)


if __name__ == "__main__":
    main()
