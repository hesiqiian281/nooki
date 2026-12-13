"""Synthetic B5 evaluation/latency samples; no disk writes or model calls."""
import json
import statistics
import sys
import time
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "engine"))
from core import desktop_recall as recall, desktop_relation as dr, memory, config

NOW = 1800000000
A = "p_12345678"
SCOPE = f"desktop:local-user:persona:{A}"
IDENTITY = dr.Identity(SCOPE, A, "合成角色", (A,), {"id": A, "name": "合成角色", "text": "合成身份"})


def fact(id, text, **kwargs):
    return {"id": id, "text": text, "scope": SCOPE, "persona": A, "active": True, "source": "manual",
        "created": NOW, "updated": NOW, "confidence": .95, "strength": .65, "memory_type": "preference", **kwargs}


POOL = [fact("coffee", "我喜欢咖啡但不加糖"), fact("movie", "我喜欢电影"), fact("code", "我喜欢写代码"),
        fact("bike", "我喜欢自行车"), fact("tea", "我喜欢茶"), fact("old", "我喜欢咖啡加糖", active=False),
        fact("expired", "我今天要买咖啡", expires_at=NOW-1), fact("foreign", "我喜欢咖啡", persona="p_87654321"),
        fact("qq", "我喜欢咖啡", scope="group:123")]
CASES = [
    ("exact", "咖啡", ["coffee"], []), ("english_alias", "coffee", ["coffee"], []),
    ("coding_alias", "编程", ["code"], []), ("bike_alias", "bike", ["bike"], []),
    ("movie_alias", "movies", ["movie"], []), ("single_character", "茶", ["tea"], []),
    ("unrelated", "打印机故障", [], []), ("generic_preference", "你喜欢什么", [], []),
    ("followup", "那个呢", ["coffee"], [{"role": "user", "content": "咖啡", "ts": NOW-10}]),
    ("stale_followup", "那个呢", [], [{"role": "user", "content": "咖啡", "ts": NOW-1900}]),
    ("opposite_current", "咖啡加糖", ["coffee"], []),
    # Explicit known semantic gaps, included rather than hiding hard examples.
    ("uncatalogued_synonym", "饮品拿铁", ["coffee"], []),
    ("uncatalogued_paraphrase", "周末去骑行", ["bike"], []),
]


def evaluate():
    results = []
    with patch.object(memory, "_cache", {"facts": POOL}), patch.object(config, "MEMORY_ENABLED", True), patch.object(memory, "_RECALL_STATE", {}), patch.object(memory.time, "time", return_value=NOW):
        for name, query, expected, recent in CASES:
            old = [row["id"] for row in memory.search(SCOPE, query, persona=(A,))]
            new = recall.select(IDENTITY, query, recent, now=NOW)["report"]["injected_ids"]
            results.append({"case": name, "query": query, "expected": expected, "before": old, "after": new,
                "before_exact": set(old) == set(expected), "after_exact": set(new) == set(expected)})
    timings = []
    for size in (100, 1000, 10000):
        rows = [fact(f"m_{index:010x}", "合成条目编号" + str(index) + "：设备维护档案") for index in range(size-1)]
        rows.append(fact("coffee", "我喜欢咖啡"))
        with patch.object(memory, "_cache", {"facts": rows}), patch.object(config, "MEMORY_ENABLED", True), patch.object(memory, "_RECALL_STATE", {}), patch.object(memory.time, "time", return_value=NOW):
            samples = {"before": [], "after": []}
            for _ in range(5):
                for key, fn in (("before", lambda: memory.search(SCOPE, "咖啡", persona=(A,))),
                    ("after", lambda: recall.select(IDENTITY, "咖啡", now=NOW))):
                    start = time.perf_counter(); fn(); samples[key].append((time.perf_counter()-start)*1000)
            timings.append({"facts": size, **{key+"_median_ms": round(statistics.median(value), 3) for key, value in samples.items()}})
    return {"cases": results, "before_exact": sum(row["before_exact"] for row in results),
        "after_exact": sum(row["after_exact"] for row in results), "total": len(results), "timings": timings,
        "boundary": "synthetic lexical evaluation, not model/embedding/installed-app accuracy or full memory usage benchmark"}


if __name__ == '__main__':
    print(json.dumps(evaluate(), ensure_ascii=False, indent=2))
