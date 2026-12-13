"""User-configured, explicitly approximate API cost estimates.

No provider prices are bundled: rates change and may depend on the account tier.
Vision tokens are already included in core.usage and are never added twice here.
"""
from __future__ import annotations

import math

from nonebot.log import logger

from . import runtime

_KEY = "cost_rates"
_CURRENCIES = {"CNY", "USD"}
_RATE_LIMIT = 1_000_000.0
_invalid_rates_reported = False


def _number(value, *, field: str) -> float | None:
    if value is None or value == "":
        return None
    if isinstance(value, bool):
        raise ValueError(field + " 必须是非负数字")
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError) as exc:
        raise ValueError(field + " 必须是非负数字") from exc
    if not math.isfinite(result) or result < 0 or result > _RATE_LIMIT:
        raise ValueError(field + " 超出允许范围（0~1000000）")
    return result


def normalize_rates(raw) -> dict:
    if raw is None:
        raw = {}
    if not isinstance(raw, dict):
        raise ValueError("费率格式必须是对象")
    currency = str(raw.get("currency") or "CNY").upper()
    if currency not in _CURRENCIES:
        raise ValueError("币种仅支持 CNY 或 USD")
    models_raw = raw.get("models") or {}
    media_raw = raw.get("media") or {}
    if not isinstance(models_raw, dict) or len(models_raw) > 64:
        raise ValueError("模型费率最多支持 64 个模型")
    if not isinstance(media_raw, dict):
        raise ValueError("多模态费率格式不正确")
    models = {}
    for name, value in models_raw.items():
        model = str(name or "").strip()[:128]
        if not model or not isinstance(value, dict):
            continue
        models[model] = {
            "input_per_million": _number(value.get("input_per_million"),
                                          field=model + " 输入费率"),
            "output_per_million": _number(value.get("output_per_million"),
                                           field=model + " 输出费率"),
        }
    return {
        "currency": currency,
        "models": models,
        "media": {
            "tts_per_1000_chars": _number(media_raw.get("tts_per_1000_chars"),
                                           field="TTS 每千字费率"),
            "draw_per_call": _number(media_raw.get("draw_per_call"),
                                      field="画图单次费率"),
        },
    }


def rates() -> dict:
    global _invalid_rates_reported
    try:
        result = normalize_rates(runtime.get(_KEY, {}))
        _invalid_rates_reported = False
        return result
    except ValueError:
        # 手工编辑损坏了配置时仍能展示状态并允许重新保存。
        if not _invalid_rates_reported:
            logger.warning("费用估算费率配置无效，已暂用空费率；请到控制台重新保存")
            _invalid_rates_reported = True
        return normalize_rates({})


def save_rates(raw) -> dict:
    normalized = normalize_rates(raw)
    if not runtime.put(_KEY, normalized):
        raise OSError("费率写入失败，请检查 data 目录权限")
    return normalized


def _count(value) -> int:
    try:
        return max(0, min(10**15, int(value or 0)))
    except (TypeError, ValueError, OverflowError):
        return 0


def snapshot(usage_today: dict, media_today: dict) -> dict:
    usage_today = usage_today if isinstance(usage_today, dict) else {}
    media_today = media_today if isinstance(media_today, dict) else {}
    configured = rates()
    currency = configured["currency"]
    model_rates = configured["models"]
    by_model = usage_today.get("by_model") or {}
    if not isinstance(by_model, dict):
        by_model = {}
    models = []
    known_total = 0.0
    complete = True
    has_activity = False
    for name, usage in sorted(by_model.items()):
        if not isinstance(usage, dict):
            continue
        prompt = _count(usage.get("prompt"))
        completion = _count(usage.get("completion"))
        calls = _count(usage.get("calls"))
        has_activity = has_activity or calls > 0 or prompt > 0 or completion > 0
        configured_model = model_rates.get(name) or {}
        input_rate = configured_model.get("input_per_million")
        output_rate = configured_model.get("output_per_million")
        input_cost = prompt * input_rate / 1_000_000 if input_rate is not None else None
        output_cost = completion * output_rate / 1_000_000 if output_rate is not None else None
        model_complete = ((prompt == 0 or input_rate is not None)
                          and (completion == 0 or output_rate is not None)
                          and not (calls > 0 and prompt == 0 and completion == 0))
        if input_cost is not None:
            known_total += input_cost
        if output_cost is not None:
            known_total += output_cost
        if not model_complete:
            complete = False
        models.append({"model": str(name), "calls": calls,
                       "prompt": prompt, "completion": completion,
                       "input_cost": input_cost, "output_cost": output_cost,
                       "complete": model_complete})

    media_rates = configured["media"]
    media_costs = {}
    for kind, rate_key, count_key, unit_divisor in (
            ("tts", "tts_per_1000_chars", "input_chars", 1000),
            ("draw", "draw_per_call", "calls", 1)):
        row = media_today.get(kind) or {}
        if not isinstance(row, dict):
            row = {}
        rate = media_rates[rate_key]
        count = _count(row.get(count_key))
        calls = _count(row.get("calls"))
        has_activity = has_activity or calls > 0
        value = (count * rate / unit_divisor) if rate is not None else None
        known = value is not None
        if kind == "tts" and calls and count == 0:
            known = False
            value = None
        if calls and not known:
            complete = False
        if value is not None:
            known_total += value
        media_costs[kind] = {"count": count, "calls": calls, "cost": value,
                             "complete": known}

    return {"currency": currency, "rates": configured,
            "estimate": round(known_total, 6), "complete": complete,
            "has_activity": has_activity,
            "models": models, "media": media_costs,
            "notes": ["估算只覆盖已填写费率的调用；空费率不会按 0 元处理。",
                      "视觉模型 Token 已计入模型输入/输出，不重复叠加。",
                      "无服务端 Token 用量的模型调用会标记为未完整估算。",
                      "ASR 当前为本地识别；失败重试、缓存和供应商计费口径以账单为准。"]}
