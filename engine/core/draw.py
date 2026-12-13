"""AI 画图（走云 API，不本地跑）。

**为什么不在本地跑**：本地要常驻 ComfyUI（8–10GB 磁盘 + 20GB 模型），
而且会跟 faster-whisper 抢显存 —— 语音识别是已经在用的功能，不该为了画图把它挤掉。
成本对比和选型见 `docs/一键部署与AI画图调研_2026-09.md`。

默认走**硅基流动**（`api.siliconflow.cn`，国内直连、人民币充值、OpenAI 兼容）：
- `Kwai-Kolors/Kolors` 有免费档，顶日常用量
- `Z-Image-Turbo` 约 ¥0.10/张，当兜底

也支持 OpenAI 的 GPT Image 系列。和硅基/智谱不同，GPT Image 接口返回的是
base64 图片数据，不是图片 URL，所以本文件会在发图前统一解码到本地。

⚠️ 没配 API key 时**必须明确说没配**，不能静默失败 ——
用户会以为是"画不出来"，实际是"没接上"。
"""

import json
import base64
import time

from nonebot.log import logger

from . import config, deepseek, images, jsonstore

FILE = config.DATA_DIR / "draw_count.json"
# 三家服务商。为什么保留多家：硅基流动的 Kolors **已经不免费用了**
# （实测 402 "account balance is insufficient"，一手证据在 AGENTS 里），
# 而智谱的 CogView-3-Flash **是免费的** —— 用户不想充值时得有退路。
PROVIDERS = {
    "siliconflow": {
        "name": "硅基流动",
        "url": "https://api.siliconflow.cn/v1/images/generations",
        "models": "https://api.siliconflow.cn/v1/models",
        "model": "Kwai-Kolors/Kolors",
        "size_key": "image_size",         # 各家的尺寸字段名不一样
        "extra": {"batch_size": 1},
        "signup": "cloud.siliconflow.cn",
    },
    "zhipu": {
        "name": "智谱",
        "url": "https://open.bigmodel.cn/api/paas/v4/images/generations",
        "models": "",
        "model": "cogview-3-flash",       # 这个型号是免费的
        "size_key": "size",
        "extra": {},
        "signup": "open.bigmodel.cn",
    },
    "openai": {
        "name": "OpenAI",
        "url": "https://api.openai.com/v1/images/generations",
        "models": "",
        "model": "gpt-image-2",
        "size_key": "size",
        "extra": {},
        "signup": "platform.openai.com",
    },
}
DEFAULT_PROVIDER = "siliconflow"
DEFAULT_SIZE = "1024x1024"

_cache = None


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    return _cache


def _save() -> None:
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=1)
    except Exception as e:  # noqa: BLE001
        logger.warning("画图用量写不进去: {}", e)


def reload() -> None:
    global _cache
    _cache = None


# ---------- 配置 ----------

def api_key() -> str:
    from . import runtime

    p = provider()
    # 控制台按服务商分别保存 key。优先读当前服务商的槽位，
    # 再兼容旧版只有一个 draw_key 的运行时配置。
    saved = runtime.get("draw_keys", {})
    if isinstance(saved, dict):
        runtime_key = str(saved.get(p, "") or "").strip()
        if runtime_key:
            return runtime_key
    if str(runtime.get_setting("draw_provider", DEFAULT_PROVIDER) or DEFAULT_PROVIDER).strip().lower() == p:
        runtime_key = str(runtime.get_setting("draw_key", "") or "").strip()
        if runtime_key:
            return runtime_key

    # 否则按当前画图服务商读对应的环境变量。
    # 不能直接复用 config.API_KEY：那可能是 DeepSeek 的文本 key。
    env_key = getattr(config, {
        "openai": "OPENAI_API_KEY",
        "zhipu": "ZHIPU_API_KEY",
        "siliconflow": "SILICONFLOW_API_KEY",
    }[p], "")
    # 如果文本模型也选了同一家，兼容复用它的 LLM_API_KEY。
    same_provider_key = config.API_KEY if getattr(config, "PROVIDER", "") == p else ""
    return str(env_key or same_provider_key or "").strip()


def configured() -> bool:
    return bool(api_key())


def provider() -> str:
    from . import runtime

    v = str(runtime.get_setting("draw_provider", DEFAULT_PROVIDER) or DEFAULT_PROVIDER).strip().lower()
    return v if v in PROVIDERS else DEFAULT_PROVIDER


def provider_info() -> dict:
    return PROVIDERS[provider()]


def default_model() -> str:
    return provider_info()["model"]


def _model_fits(m: str, prov: str) -> bool:
    """这个模型名跟当前服务商对得上吗。

    各家的命名习惯不一样：硅基流动是 `组织/模型`（带斜杠），智谱和 OpenAI 是
    `cogview-3-flash` / `gpt-image-2`（不带）。**不判断的话**：从硅基流动切到智谱时，
    存着的 `Kwai-Kolors/Kolors` 会被原样发过去，然后报一个让人摸不着头脑的错。
    """
    if not m:
        return False
    if prov in ("zhipu", "openai"):
        return "/" not in m
    return "/" in m


def model() -> str:
    """当前用的画图模型。

    显式设过且**跟当前服务商对得上**才用它；否则回落到服务商的默认
    （换服务商时模型自动跟着走，不用手动改两处）。
    """
    from . import runtime

    m = str(runtime.get_setting("draw_model", "") or "").strip()
    if m and _model_fits(m, provider()):
        return m
    if m:
        logger.info("画图模型 {} 跟服务商 {} 不匹配，改用默认 {}", m, provider(), default_model())
    return default_model()


def size() -> str:
    from . import runtime

    v = str(runtime.get_setting("draw_size", DEFAULT_SIZE) or DEFAULT_SIZE).strip()
    return v if "x" in v else DEFAULT_SIZE


def daily_limit() -> int:
    from . import runtime

    try:
        return max(0, int(float(runtime.get_setting("draw_daily", 10))))
    except (TypeError, ValueError):
        return 10


def enhance_on() -> bool:
    from . import runtime

    return bool(runtime.get_setting("draw_enhance", True))


def quality() -> str:
    """OpenAI GPT Image 的质量档位；其他服务商会忽略这个设置。"""
    from . import runtime

    v = str(runtime.get_setting("draw_quality", "high") or "high").strip().lower()
    return v if v in ("auto", "low", "medium", "high") else "high"


# ---------- 每日限额 ----------

def used_today(scope: str = "") -> int:
    d = _load()
    today = time.strftime("%Y-%m-%d")
    rec = d.get(today) or {}
    if scope:
        return int(rec.get(scope) or 0)
    return sum(int(v or 0) for v in rec.values())


def can_draw(scope: str) -> tuple:
    """返回 (能不能画, 不能的原因)。"""
    if not configured():
        return False, "还没配画图的 key"
    lim = daily_limit()
    if lim and used_today(scope) >= lim:
        return False, "今天的画图额度用完了（" + str(lim) + " 张）"
    return True, ""


def bump(scope: str) -> None:
    d = _load()
    today = time.strftime("%Y-%m-%d")
    rec = d.setdefault(today, {})
    rec[scope] = int(rec.get(scope) or 0) + 1
    for old in [k for k in d if k < time.strftime("%Y-%m-%d", time.localtime(time.time() - 7 * 86400))]:
        d.pop(old, None)          # 只留最近一周的计数
    _save()


# ---------- 提示词 ----------

_SYS_PROMPT = """把用户的口语转成**英文绘画提示词**，给文生图模型用。

规矩：
- 只输出提示词本身，不要解释、不要引号、不要换行
- 保留用户的意图和主体，补上能提升成图质量的描述（风格、光线、构图、画质词）
- 有中文专有名词（人名、动漫角色）就保留原文，别硬翻
- 如果用户说了尺寸/比例/风格（比如"竖版""水彩"），一起体现出来
- 不要在提示词里写"禁止""不要"这类负面词（模型容易理解反），只写要什么"""


async def enhance(text: str) -> str:
    """把口语转成英文提示词。失败就**原样返回**（画中文提示词也能出图，别因此不画）。"""
    t = (text or "").strip()
    if not t or not enhance_on():
        return t
    try:
        raw = await deepseek.chat_text([
            {"role": "system", "content": _SYS_PROMPT},
            {"role": "user", "content": t},
        ], max_tokens=1200)     # ⚠️ reasoning 会吃额度，给小了正文是空的
        out = (raw or "").strip().splitlines()
        out = out[0].strip().strip('"').strip() if out else ""
        if out and len(out) <= 400:
            logger.info("画图提示词：{} -> {}", t[:30], out[:60])
            return out
    except Exception as e:  # noqa: BLE001
        logger.debug("提示词优化失败（用原文）: {}", e)
    return t


# ---------- 出图 ----------

def parse_images(raw) -> list:
    """从返回里挑出图片地址。兼容几种形状（OpenAI 风格 / 硅基流动风格）。"""
    if not isinstance(raw, dict):
        return []
    out = []
    for key in ("images", "data"):
        items = raw.get(key)
        if isinstance(items, list):
            for it in items:
                if isinstance(it, dict):
                    url = it.get("url") or it.get("image") or ""
                    if url:
                        out.append(str(url))
                    elif it.get("b64_json"):
                        # GPT Image 系列默认返回 b64_json，统一成 data URL，
                        # 这样插件层仍然可以走同一个 download() 流程。
                        out.append("data:image/png;base64," + str(it["b64_json"]))
    return out


async def generate(prompt: str, *, model_name: str | None = None) -> list:
    """调 API 出图，返回图片引用列表（URL 或 data URL）。"""
    from . import media_usage

    return await media_usage.track("draw", lambda: _generate_impl(prompt, model_name=model_name))


async def _generate_impl(prompt: str, *, model_name: str | None = None) -> list:
    key = api_key()
    if not key:
        raise RuntimeError("还没配当前画图服务商的 API Key（控制台「AI 画图」页填）")
    import httpx

    info = provider_info()
    body = {"model": model_name or model(), "prompt": prompt}
    if provider() == "openai":
        # GPT Image 接口不使用 response_format；返回值由 parse_images() 解 b64_json。
        body.update({"size": size(), "n": 1, "quality": quality(), "output_format": "png"})
    else:
        body[info["size_key"]] = size()
        body.update(info.get("extra") or {})
    try:
        async with httpx.AsyncClient(timeout=90) as c:
            r = await c.post(info["url"], json=body,
                             headers={"Authorization": "Bearer " + key,
                                      "Content-Type": "application/json"})
    except Exception as e:  # noqa: BLE001
        raise RuntimeError("连不上" + info["name"] + "：" + str(e)[:80]) from e
    if r.status_code == 401:
        raise RuntimeError(info["name"] + " 的 key 不对（401），去控制台重新填一个")
    if r.status_code == 402:
        if provider() == "openai":
            raise RuntimeError(
                "OpenAI 说账户没有可用额度（402）。请到 platform.openai.com 的 Billing 页面充值，"
                "或在控制台把画图服务商切回智谱/硅基流动"
            )
        raise RuntimeError(
            info["name"] + " 说余额不足（402）。\n"
            + "· 想不花钱：把控制台「AI 画图」页的服务商换成**智谱**，"
            + "模型用 cogview-3-flash（那个是免费的）\n"
            + "· 想用这家：去 " + info["signup"] + " 充值（Kolors 约 ¥0.1/张）")
    if r.status_code == 429:
        # 429 不一定只是“请求太快”：OpenAI 也会用 429 表示余额、项目消费上限
        # 或组织额度耗尽。把服务端的 error.type/code/message 留出来，方便判断。
        detail, err_type, err_code = "", "", ""
        try:
            payload = r.json()
            err = payload.get("error") if isinstance(payload, dict) else {}
            if isinstance(err, dict):
                detail = str(err.get("message") or "").strip()
                err_type = str(err.get("type") or "").strip().lower()
                err_code = str(err.get("code") or "").strip().lower()
        except Exception:  # noqa: BLE001
            detail = str(getattr(r, "text", "") or "").strip()
        logger.warning("画图[{}] HTTP 429 type={} code={} message={}",
                       provider(), err_type, err_code, detail[:300])
        low = (err_type + " " + err_code + " " + detail).lower()
        if provider() == "openai" and any(x in low for x in (
                "insufficient_quota", "credit_balance_exhausted", "spend_limit",
                "usage_limit", "quota")):
            raise RuntimeError(
                "OpenAI 账户额度/消费上限触发了（429），不是单纯等几秒就能恢复。"
                "请到 OpenAI API Billing / Limits 检查余额、项目消费上限和组织额度。"
            )
        retry_after = str((getattr(r, "headers", None) or {}).get("retry-after", "") or "").strip()
        wait_hint = ("建议至少等 " + retry_after + " 秒。" if retry_after.isdigit()
                     else "建议等几十秒后再试，避免连续重发继续触发限制。")
        if detail and provider() != "openai":
            raise RuntimeError(info["name"] + " 当前访问量过大（429）：" + detail[:100])
        raise RuntimeError(info["name"] + " 当前限流了（请求频率/并发受限，429）。" + wait_hint)
    if r.status_code >= 400:
        raise RuntimeError(info["name"] + " 返回 " + str(r.status_code) + "：" + r.text[:160])
    try:
        data = r.json()
    except Exception as e:  # noqa: BLE001
        raise RuntimeError("画图服务返回的不是 JSON") from e
    urls = parse_images(data)
    if not urls:
        raise RuntimeError("画图服务没给图：" + json.dumps(data, ensure_ascii=False)[:120])
    return urls


async def download(ref: str):
    """把 URL 或 data URL 转成 bytes，返回 bytes 或 None。"""
    try:
        if ref.startswith("data:"):
            header, encoded = ref.split(",", 1)
            if ";base64" not in header:
                return None
            return base64.b64decode(encoded, validate=True)
        return await images.fetch_bytes(ref)
    except Exception as e:  # noqa: BLE001
        logger.warning("画图结果下载失败: {}", e)
        return None


# 智谱没有"列出模型"的公开接口，就写死一份（含免费款，用户最需要知道这个）
ZHIPU_MODELS = [
    ("cogview-3-flash", "免费"),
    ("cogview-4", "约 ¥0.06/张"),
    ("glm-image", "约 ¥0.1/张"),
]

OPENAI_MODELS = [
    ("gpt-image-2", "高质量，推荐"),
    ("gpt-image-1.5", "高质量"),
    ("gpt-image-1", "稳定"),
    ("gpt-image-1-mini", "更省成本"),
]


async def list_image_models() -> list:
    """列出这家服务商现在**能用**的画图模型。

    为什么要它：① 余额接口官方已经废弃（`/v1/user/info` 返回 410 Gone，
    实测确认），所以"查余额"这条路走不通；② 更实际的问题是"我该填哪个模型名" ——
    硅基流动的模型上下架挺勤（Kolors 就从免费变成收费了）。这里直接问它自己。
    返回 [(模型名, 备注)]。
    """
    info = provider_info()
    if provider() == "zhipu":
        return list(ZHIPU_MODELS)
    if provider() == "openai":
        return list(OPENAI_MODELS)
    if not configured():
        return []
    import httpx

    try:
        async with httpx.AsyncClient(timeout=20) as c:
            r = await c.get(info["models"],
                            params={"sub_type": "text-to-image"},
                            headers={"Authorization": "Bearer " + api_key()})
        if r.status_code != 200:
            return []
        out = []
        for it in (r.json().get("data") or []):
            mid = str(it.get("id") or "").strip()
            if mid:
                out.append((mid, ""))
        return out
    except Exception as e:  # noqa: BLE001
        logger.debug("列画图模型失败: {}", e)
        return []


def charge_url() -> str:
    return {"siliconflow": "https://cloud.siliconflow.cn/account/charge",
            "zhipu": "https://open.bigmodel.cn/finance/pay",
            "openai": "https://platform.openai.com/settings/organization/billing"}.get(provider(), "")


def stats() -> dict:
    return {"configured": configured(), "provider": provider(),
            "charge_url": charge_url(),
            "provider_name": provider_info()["name"],
            "model": model(), "size": size(),
            "quality": quality(),
            "daily_limit": daily_limit(), "used": used_today(),
            "enhance": enhance_on()}
