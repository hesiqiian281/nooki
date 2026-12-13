"""Python test suite runner for check-all.ps1.

Separates repo mainline product tests from:
1. Historical 2026-11-07~10 one-off model A/B experiment tests that depend on
   `.runtime-cache/companion-*` and install process-global `sys.addaudithook`
   guards (which cannot be removed in Python and poison subsequent tests).
2. R27-R47 candidate-stage overlay tests that target `.runtime-cache` candidate
   engine overlays (`core.dsh_lifecycle`, `core.r24_dsh`, etc.) not yet merged
   into repo `engine/`.

Nothing is deleted: pass `--suite experiments`, `--suite candidate-stage`, or
`--suite all` to run the separated groups explicitly.
"""
import argparse
import os
import pathlib
import re
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
ENGINE_DIR = ROOT / "engine"

EXPERIMENT_RE = re.compile(
    r"^test_companion_("
    r"ab_|completion_read|continuous|controlled|cross_topic|desktop_models|"
    r"dsh|followup|gemini_|http_diagnostics|native_compatibility|on1|"
    r"qq_prefix|qq_work|scale_|service_|small_trouble|social_|unanswered_review"
    r")"
)

CANDIDATE_STAGE_RE = re.compile(
    r"^("
    r"test_r27_chat_activity|"
    r"test_r28_.*|"
    r"test_r29_.*|"
    r"test_r3[0-9]_.*|"
    r"test_r4[0-7]_.*|"
    r"test_receipt_narration|"
    r"test_relation_owner|"
    r"test_shared_.*"
    r")$"
)


def classify(stem: str) -> str:
    if EXPERIMENT_RE.match(stem):
        return "experiments"
    if CANDIDATE_STAGE_RE.match(stem):
        return "candidate-stage"
    return "product"


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Run categorized engine Python tests.")
    parser.add_argument(
        "--suite",
        choices=("product", "experiments", "candidate-stage", "all"),
        default="product",
    )
    parser.add_argument("-v", "--verbosity", type=int, default=1)
    args = parser.parse_args(argv)

    all_modules = sorted(p.stem for p in ENGINE_DIR.glob("test_*.py"))
    buckets = {"product": [], "experiments": [], "candidate-stage": []}
    for name in all_modules:
        buckets[classify(name)].append(name)

    selected = all_modules if args.suite == "all" else buckets[args.suite]
    print(
        f"[python-tests] suite={args.suite} selected={len(selected)} "
        f"(product={len(buckets['product'])}, experiments={len(buckets['experiments'])}, "
        f"candidate-stage={len(buckets['candidate-stage'])})",
        flush=True,
    )

    temp_ctx = None
    if not os.environ.get("BOT_DATA_DIR"):
        temp_ctx = tempfile.TemporaryDirectory(prefix="whale-pytests-data-")
        os.environ["BOT_DATA_DIR"] = temp_ctx.name

    try:
        sys.path.insert(0, str(ENGINE_DIR))
        loader = unittest.TestLoader()
        suite = unittest.TestSuite()
        for name in selected:
            suite.addTests(loader.loadTestsFromName(name))

        result = unittest.TextTestRunner(verbosity=args.verbosity).run(suite)
        return 0 if result.wasSuccessful() else 1
    finally:
        if temp_ctx is not None:
            temp_ctx.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
