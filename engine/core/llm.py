"""多厂商大模型客户端：文本对话 + 视觉（图片）理解。

2026-09-15 多模型适配：以前只有 DeepSeek，现在任何 OpenAI 兼容 API 都能接
（/chat/completions + Bearer，各家协议一致，区别只是地址和模型名，
厂商表在 core/config.py 的 PROVIDERS，当前用哪家由 LLM_PROVIDER 决定）。

core/deepseek.py 是本模块的兼容 shim —— 老调用方和打桩测试不用改。
"""

import asyncio
import contextlib
import ipaddress
import json
import time
import urllib.parse
import urllib.request

import httpx
from nonebot.log import logger

from . import config, prompt, usage

_ORIG_ASYNC_CLIENT = httpx.AsyncClient
_POOLED_CLIENTS: dict[tuple, httpx.AsyncClient] = {}


def _is_loopback_url(url: str) -> bool:
    """Return True when url targets localhost/loopback and must bypass system proxies."""
    raw = str(url or "").strip()
    if not raw:
        return False
    try:
        host = urllib.parse.urlsplit(raw).hostname
    except Exception:  # noqa: BLE001
        return False
    if not host:
        return False
    host = host.rstrip(".").lower()
    if host in ("localhost", "0.0.0.0") or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _proxy_signature() -> tuple[tuple[str, str], ...]:
    """Snapshot active env/registry proxy config so cached clients rotate if proxies toggle."""
    try:
        proxies = urllib.request.getproxies() or {}
    except Exception:  # noqa: BLE001
        return ()
    return tuple(sorted((str(k).lower(), str(v)) for k, v in proxies.items()))


def _shared_http_limits() -> httpx.Limits:
    return httpx.Limits(
        max_keepalive_connections=10,
        max_connections=20,
        keepalive_expiry=60.0,
    )


def _get_pooled_client(url: str = "") -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    loop_id = id(loop)
    # Prune closed clients if any
    for old_key in list(_POOLED_CLIENTS):
        client = _POOLED_CLIENTS[old_key]
        if getattr(client, "is_closed", False):
            _POOLED_CLIENTS.pop(old_key, None)
    if _is_loopback_url(url):
        key: tuple = (loop_id, "direct")
        client = _POOLED_CLIENTS.get(key)
        if client is None or client.is_closed:
            client = _ORIG_ASYNC_CLIENT(limits=_shared_http_limits(), trust_env=False)
            _POOLED_CLIENTS[key] = client
        return client
    sig = _proxy_signature()
    key = (loop_id, "env", sig)
    for old_key in list(_POOLED_CLIENTS):
        if len(old_key) >= 3 and old_key[0] == loop_id and old_key[1] == "env" and old_key[2] != sig:
            old_client = _POOLED_CLIENTS.pop(old_key, None)
            if old_client is not None and not getattr(old_client, "is_closed", False):
                try:
                    loop.create_task(old_client.aclose())
                except Exception:  # noqa: BLE001
                    pass
    client = _POOLED_CLIENTS.get(key)
    if client is None or client.is_closed:
        client = _ORIG_ASYNC_CLIENT(limits=_shared_http_limits(), trust_env=True)
        _POOLED_CLIENTS[key] = client
    return client


@contextlib.asynccontextmanager
async def _acquire_client(timeout: float, url: str = ""):
    """Reuse a pooled AsyncClient in production; preserve monkeypatched AsyncClient in tests."""
    if httpx.AsyncClient is not _ORIG_ASYNC_CLIENT:
        async with httpx.AsyncClient(timeout=timeout) as client:
            yield client
        return
    yield _get_pooled_client(url)


async def close_shared_clients() -> None:
    """Close all pooled httpx.AsyncClient instances on engine shutdown."""
    clients = list(_POOLED_CLIENTS.values())
    _POOLED_CLIENTS.clear()
    for client in clients:
        try:
            if not getattr(client, "is_closed", False):
                await client.aclose()
        except Exception:  # noqa: BLE001
            pass


class LLMError(RuntimeError):
    """调用模型失败，message 可直接展示给用户。"""


# 老代码里的异常名（deepseek.DeepSeekError）原样保留
DeepSeekError = LLMError

_SEMAPHORE = None


def _semaphore():
    global _SEMAPHORE
    if _SEMAPHORE is None:
        _SEMAPHORE = asyncio.Semaphore(config.LLM_MAX_CONCURRENCY)
    return _SEMAPHORE


def _headers() -> dict:
    return {
        "Authorization": "Bearer " + config.API_KEY,
        "Content-Type": "application/json",
    }


def _friendly(code: int, detail: str = "") -> str:
    name = config.PROVIDER_NAME
    if code in (401, 403):
        return ("🔑 " + name + " API Key 无效或未授权（HTTP " + str(code) + "），"
                "请检查控制台或 .env 里的 API Key 配置。")
    if code == 402:
        return "💰 " + name + " 账户余额不足（HTTP 402），请去官网充值。"
    if code == 429:
        low = str(detail or "").lower()
        if any(x in low for x in (
                "insufficient_quota", "credit_balance_exhausted", "spend_limit",
                "usage_limit", "quota")):
            return ("💳 " + name + " 的 API 额度/消费上限触发了（HTTP 429），"
                    "请检查账户余额、项目消费上限和组织额度。")
        return "⏳ " + name + " 触发上游限流（HTTP 429），等几秒或换配额更宽松的模型再试。"
    if code in (502, 503, 504, 529):
        return "🚧 " + name + " 上游服务过载或暂时不可用（HTTP " + str(code) + "），稍后再试或切换更稳定的模型。"
    return "😵 调用 " + name + " 出错（HTTP " + str(code) + "），稍后再试。"


def _vision_hint() -> str:
    """当前厂商没配视觉模型时，告诉用户怎么补。"""
    prov = config.PROVIDERS.get(config.PROVIDER, {})
    if prov.get("vision"):
        return "把「视觉模型」填成 " + prov["vision"] + " 就能看图。"
    return "换一家有视觉模型的厂商（如智谱 GLM / DeepSeek / 通义），或填一个支持看图的模型名。"


async def _post(model: str, messages: list, **kw) -> str:
    policy = kw.get("natural_memory_policy")
    observer = kw.get("natural_memory_observer")
    if policy is not None:
        from .natural_memory_transport import valid_policy, completion_diagnostic
        if (not valid_policy(policy) or not callable(observer)
                or not set(kw) <= {"natural_memory_policy", "natural_memory_observer", "retry_limit", "max_tokens", "response_format"}
                or _messages_have_image(messages) or kw.get("retry_limit") != 0
                or type(kw.get("retry_limit")) is not int
                or kw.get("response_format") != {"type": "json_object"}
                or kw.get("tools") is not None or kw.get("return_message")
                or kw.get("computer_configuration_revision") is not None
                or type(kw.get("max_tokens")) is not int or not 1 <= kw["max_tokens"] <= 32768):
            raise LLMError("候选传输策略无效。")
    elif observer is not None:
        raise LLMError("候选传输策略无效。")
    expected_revision = kw.get("computer_configuration_revision")
    def assert_recipient():
        if policy is not None and ((config.PROVIDER, config.MODEL, config.BASE_URL) != (policy.provider, policy.model, policy.base_url)
                                   or model != policy.model):
            raise LLMError("候选模型接收方已变化，没有再次调用。")
        if expected_revision is not None:
            from . import computer_model_config
            if expected_revision != computer_model_config.revision() or model != config.VISION_MODEL:
                raise LLMError("电脑任务的模型接收方已变化，请重新授权。")
    assert_recipient()
    pinned_headers = _headers() if expected_revision is not None or policy is not None else None
    if not config.API_KEY:
        raise LLMError("🔑 还没配 " + config.PROVIDER_NAME
                       + " 的 API Key，去控制台「基础」页或 .env 里填一下。")
    if not config.BASE_URL:
        raise LLMError("🔗 自定义厂商还没填 API 地址（LLM_BASE_URL），"
                       "去控制台「基础」页填一个 OpenAI 兼容地址。")
    if usage.over_budget():
        if usage.should_warn():
            logger.warning("LLM 调用被每日 token 预算拦截：{}", usage.today()["total"])
        raise LLMError("💳 今天的模型额度已经用完了，先歇一会儿吧。"
                       "想恢复就把 DAILY_TOKEN_BUDGET 调大或设成 0。")
    disable_thinking = bool(kw.get("disable_thinking"))
    thinking_fn = globals().get("_is_thinking_or_gemini_model")
    thinking_model = bool(
        callable(thinking_fn) and policy is None and expected_revision is None
        and not disable_thinking
        and thinking_fn(model, config.BASE_URL)
    )
    req_max_tokens = kw.get("max_tokens", config.MAX_TOKENS)
    if thinking_model and "max_tokens" not in kw and isinstance(req_max_tokens, int) and 0 < req_max_tokens < 16384:
        req_max_tokens = 16384
    elif thinking_model and isinstance(req_max_tokens, int) and 0 < req_max_tokens < 2048:
        req_max_tokens = 2048
    payload = {
        "model": model,
        "messages": messages,
        "temperature": kw.get("temperature", config.TEMPERATURE),
        "stream": False,
    }
    if req_max_tokens is not None and (not isinstance(req_max_tokens, int) or req_max_tokens > 0):
        payload["max_tokens"] = req_max_tokens
    # Opt-in bounded desktop envelope only. Ordinary QQ/text requests omit it.
    if kw.get('response_format') is not None:
        if kw['response_format'] != {'type': 'json_object'} or type(kw['response_format']) is not dict:
            raise LLMError('不支持的结构化回复格式。')
        payload['response_format'] = {'type': 'json_object'}
    if policy is not None or (disable_thinking and callable(thinking_fn) and thinking_fn(model, config.BASE_URL)):
        payload["thinking"] = {"type": "disabled"}
    # 部分 OpenAI 兼容厂商不接受采样扩展，所以保留总开关；关闭时请求体
    # 与旧版本完全一致，避免因为“去人机感”影响已有自定义端点。
    # Natural-memory envelopes repeat required keys/quotes. Conversational
    # repetition penalties belong to prose, not to the structured wire format.
    # Ordinary QQ/text configuration is unchanged; no fallback POST is added.
    if config.SAMPLING_EXTRAS and policy is None and not thinking_model:
        payload.update({
            "top_p": kw.get("top_p", config.TOP_P),
            "frequency_penalty": kw.get("frequency_penalty", config.FREQUENCY_PENALTY),
            "presence_penalty": kw.get("presence_penalty", config.PRESENCE_PENALTY),
        })
    if kw.get("tools") is not None:
        payload["tools"] = kw["tools"]
        payload["tool_choice"] = kw.get("tool_choice", "auto")
    url = config.BASE_URL + "/chat/completions"
    retries = max(0, min(3, int(kw.get("retry_limit", getattr(config, "LLM_RETRIES", 2)))))
    retry_base = float(getattr(config, "LLM_RETRY_BASE", 1.0) or 1.0)
    raw_timeout = kw.get("timeout")
    req_timeout = float(raw_timeout) if isinstance(raw_timeout, (int, float)) and raw_timeout > 0 else config.REQUEST_TIMEOUT
    try:
        async with _semaphore():
            acquire = globals().get("_acquire_client")
            client_cm = acquire(req_timeout, url=url) if callable(acquire) else httpx.AsyncClient(timeout=req_timeout)
            async with client_cm as client:
                post_kw = {"timeout": req_timeout} if callable(acquire) and httpx.AsyncClient is globals().get("_ORIG_ASYNC_CLIENT") else {}
                for attempt in range(retries + 1):
                    try:
                        assert_recipient()
                        resp = await client.post(url, json=payload, headers=pinned_headers or _headers(), **post_kw)
                        if resp.status_code == 400 and disable_thinking and "thinking" in payload:
                            fallback = {k: v for k, v in payload.items() if k != "thinking"}
                            assert_recipient()
                            resp = await client.post(url, json=fallback, headers=pinned_headers or _headers(), **post_kw)
                        if resp.status_code == 400 and config.SAMPLING_EXTRAS and kw.get("retry_limit") != 0:
                            # 兼容只实现了基础 Chat Completions 的端点：采样扩展不认时
                            # 自动退回旧请求体，避免一次配置让整个机器人失去回复能力。
                            fallback = {k: v for k, v in payload.items()
                                        if k not in {"top_p", "frequency_penalty",
                                                     "presence_penalty"}}
                            logger.warning("LLM[{}] 不接受采样扩展，回退基础请求",
                                           config.PROVIDER)
                            assert_recipient()
                            resp = await client.post(url, json=fallback, headers=pinned_headers or _headers(), **post_kw)
                        retryable = (resp.status_code in (408, 425, 429)
                                     or resp.status_code >= 500)
                        if retryable and attempt < retries:
                            delay = retry_base * (2 ** attempt)
                            logger.warning("LLM[{}] HTTP {}，{} 秒后重试 ({}/{})",
                                           config.PROVIDER, resp.status_code, delay,
                                           attempt + 1, retries)
                            await asyncio.sleep(delay)
                            continue
                        resp.raise_for_status()
                        data = resp.json()
                        break
                    except httpx.TimeoutException:
                        if attempt >= retries:
                            raise
                        delay = retry_base * (2 ** attempt)
                        logger.warning("LLM[{}] 请求超时，{} 秒后重试 ({}/{})",
                                       config.PROVIDER, delay, attempt + 1, retries)
                        await asyncio.sleep(delay)
                    except httpx.TransportError:
                        if attempt >= retries:
                            raise
                        delay = retry_base * (2 ** attempt)
                        logger.warning("LLM[{}] 网络异常，{} 秒后重试 ({}/{})",
                                       config.PROVIDER, delay, attempt + 1, retries)
                        await asyncio.sleep(delay)
    except httpx.HTTPStatusError as e:
        code = e.response.status_code
        # 不回显上游响应体：自定义端点可能把请求内容、调试头甚至 Authorization
        # 原样塞进错误响应，日志只保留状态码，额度判断交给脱敏后的短摘要。
        detail = "" if policy is not None else e.response.text[:300]
        logger.warning("LLM[{}] HTTP {}", config.PROVIDER, code)
        raise LLMError(_friendly(code, detail)) from (None if policy is not None else e)
    except httpx.TimeoutException as e:
        logger.warning("LLM[{}] 请求超时", config.PROVIDER)
        raise LLMError("⏰ " + config.PROVIDER_NAME + " 响应超时了，稍后再试。") from (None if policy is not None else e)
    except LLMError:
        raise
    except Exception as e:  # noqa: BLE001
        if policy is not None:
            logger.warning("自然记忆候选传输或响应格式失败，没有自动重试。")
            raise LLMError("模型传输或响应格式不符合约定，没有执行记忆操作；没有自动重试。") from None
        logger.exception("调用 {} 失败", config.PROVIDER_NAME)
        raise LLMError("😵 出错了：" + type(e).__name__) from e

    # Computer receipts are opt-in and never go into the HTTP request payload.
    computer_usage_callback = kw.get("computer_usage_callback")
    reported_usage = data.get("usage") if isinstance(data, dict) else None
    if computer_usage_callback is not None:
        from .computer_run_budget import normalize_computer_usage
        reported_usage = normalize_computer_usage(reported_usage)
    # 记一条用量（接口返回的 usage；模型名也记上，方便按模型看花在哪儿）
    try:
        from . import media_usage
        media_usage.note_llm_usage(reported_usage)
        usage.record(model, reported_usage)
    except Exception as e:  # noqa: BLE001
        if policy is not None:
            logger.debug("候选用量记录失败，未输出异常正文。")
        else:
            logger.debug("记录用量失败: {}", e)

    if computer_usage_callback is not None:
        computer_usage_callback(reported_usage)

    if policy is not None:
        try:
            choice = data["choices"][0]
            msg = choice["message"]
        except (KeyError, IndexError, TypeError):
            raise LLMError("模型完成结构不符合约定，没有执行记忆操作。") from None
        observer(completion_diagnostic(choice, msg))
        return msg["content"] if type(msg) is dict and type(msg.get("content")) is str else ""
    try:
        choice0 = data["choices"][0]
        msg = choice0["message"]
    except (KeyError, IndexError) as e:
        raise LLMError("😵 " + config.PROVIDER_NAME + " 返回格式异常。") from e
    if isinstance(choice0, dict) and choice0.get("finish_reason") == "length":
        logger.warning(
            "LLM[{}] 非流式回复达到 max_tokens={} 上限被截断 (model={})",
            config.PROVIDER,
            req_max_tokens,
            model,
        )
    # 推理模型会额外返回 reasoning_content。桌面专用 tool API 可请求原始
    # assistant message；历史聊天调用仍只拿字符串，保持 ChatService 合同。
    if kw.get("return_message"):
        return msg
    return (msg.get("content") or "").strip()


def _guard_vision():
    """视觉守卫：厂商/模型不支持看图时，别把图默默丢了，也别发一个必败的请求。"""
    if config.VISION_MODEL:
        return
    raise LLMError("🖼️ 当前厂商（" + config.PROVIDER_NAME + "）没配视觉模型，看不了图。"
                   + _vision_hint())


async def chat_text(messages: list, model: str | None = None, **kw) -> str:
    """纯文本对话。"""
    return await _post(model or config.MODEL, messages, **kw)


def _messages_have_image(messages: list) -> bool:
    for message in messages:
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list) and any(
            isinstance(part, dict) and part.get("type") == "image_url"
            for part in content
        ):
            return True
    return False


async def chat_tool_turn(messages: list, tools: list, model: str | None = None, **kw) -> dict:
    """Return one raw Chat Completions assistant message containing optional tool calls.

    This entry point is for the desktop agent only. Existing chat methods keep
    returning strings and do not send a `tools` field.
    """
    if not isinstance(tools, list) or not tools:
        raise LLMError("桌面工具请求缺少有效的工具定义。")
    has_image = _messages_have_image(messages)
    if has_image:
        _guard_vision()
    selected_model = model or (config.VISION_MODEL if has_image else config.MODEL)
    if kw.get("computer_configuration_revision") is not None:
        if model is not None and model != config.VISION_MODEL:
            raise LLMError("电脑任务的模型接收方已变化，请重新授权。")
        # Text-only follow-up still belongs to the approved vision/tool model.
        selected_model = config.VISION_MODEL
    options = {
        "tools": tools,
        "tool_choice": kw.get("tool_choice", "auto"),
        "return_message": True,
    }
    if kw.get("computer_configuration_revision") is not None:
        options["computer_configuration_revision"] = kw["computer_configuration_revision"]
    if kw.get("temperature") is not None:
        options["temperature"] = kw["temperature"]
    if kw.get("max_tokens") is not None:
        options["max_tokens"] = kw["max_tokens"]
    if kw.get("retry_limit") is not None:
        options["retry_limit"] = kw["retry_limit"]
    if kw.get("computer_usage_callback") is not None:
        options["computer_usage_callback"] = kw["computer_usage_callback"]
    call = lambda: _post(selected_model, messages, **options)
    if has_image:
        from . import media_usage
        return await media_usage.track("chat_vision", call)
    return await call()


async def chat_readonly_turn(messages: list, tools: list, model: str | None = None, **kw) -> dict:
    """One pinned browser screenshot answer: omit tools entirely, no retry."""
    if tools != [] or not isinstance(tools, list) or kw.get("computer_configuration_revision") is None:
        raise LLMError("网页只读回答需要固定接收方，且不得携带工具。")
    if model is not None and model != config.VISION_MODEL:
        raise LLMError("网页只读回答的模型已变化。")
    if _messages_have_image(messages):
        _guard_vision()
    from . import media_usage
    return await media_usage.track("chat_vision", lambda: _post(config.VISION_MODEL, messages,
        return_message=True, computer_configuration_revision=kw["computer_configuration_revision"], retry_limit=0,
        **({"computer_usage_callback": kw["computer_usage_callback"]} if kw.get("computer_usage_callback") is not None else {}),
        **({"max_tokens": kw["max_tokens"]} if kw.get("max_tokens") is not None else {})))


async def chat_vision(prompt: str, image_urls: list, system: str | None = None,
                      model: str | None = None, **kw) -> str:
    """带图片的对话。image_urls 是 data:image/...;base64,... 或 http(s) 地址。"""
    if kw.get("natural_memory_policy") is not None or kw.get("natural_memory_observer") is not None:
        raise LLMError("候选传输策略不适用于图片。")
    _guard_vision()
    content = [{"type": "text", "text": prompt}]
    for url in image_urls:
        content.append({"type": "image_url", "image_url": {"url": url}})
    messages = []
    if system:
        messages.append({"role": "system", "content": system})
    messages.append({"role": "user", "content": content})
    from . import media_usage
    return await media_usage.track(
        "chat_vision", lambda: _post(model or config.VISION_MODEL, messages, **kw))


async def chat_with_history(history: list, text: str, image_urls=None,
                            system: str | None = None, model: str | None = None,
                            **kw) -> str:
    """把历史 + 本轮消息（可能带图）拼起来发给合适的模型。

    system 传了就用自己的系统提示词（比如带长期记忆的那种），否则用默认的。
    """
    sys_prompt = system if system is not None else prompt.system_prompt()
    if image_urls:
        if kw.get("natural_memory_policy") is not None or kw.get("natural_memory_observer") is not None:
            raise LLMError("候选传输策略不适用于图片。")
        _guard_vision()
        user_content = [{"type": "text", "text": text or "看看这张图"}]
        for url in image_urls:
            user_content.append({"type": "image_url", "image_url": {"url": url}})
        messages = [{"role": "system", "content": sys_prompt}, *history,
                    {"role": "user", "content": user_content}]
        from . import media_usage
        return await media_usage.track(
            "chat_vision", lambda: _post(model or config.VISION_MODEL, messages, **kw))
    messages = [{"role": "system", "content": sys_prompt}, *history,
                {"role": "user", "content": text}]
    return await _post(model or config.MODEL, messages, **kw)


def _is_thinking_or_gemini_model(model: str, base_url: str = "") -> bool:
    low_m = str(model or "").lower()
    low_u = str(base_url or "").lower()
    return (
        "gemini" in low_m
        or "hydrogen" in low_m
        or "thinking" in low_m
        or "reasoner" in low_m
        or "deepseek-flash" in low_m
        or "deepseek-v4" in low_m
        or "deepseek-r1" in low_m
        or "qwq" in low_m
        or "generativelanguage.googleapis.com" in low_u
    )


def _extract_delta_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        out = []
        for part in content:
            if isinstance(part, str):
                out.append(part)
            elif isinstance(part, dict) and isinstance(part.get("text"), str):
                if part.get("type") in (None, "text", "output_text"):
                    out.append(part["text"])
        return "".join(out)
    return ""


async def _emit_delta(on_delta, chunk: str) -> None:
    if not chunk or not callable(on_delta):
        return
    res = on_delta(chunk)
    if asyncio.iscoroutine(res):
        await res


async def _post_stream(model: str, messages: list, on_delta=None, **kw) -> str:
    """OpenAI-compatible SSE streaming completion with pooled connection reuse."""
    if not config.API_KEY:
        raise LLMError("🔑 还没配 " + config.PROVIDER_NAME
                       + " 的 API Key，去控制台「基础」页或 .env 里填一下。")
    if not config.BASE_URL:
        raise LLMError("🔗 自定义厂商还没填 API 地址（LLM_BASE_URL），"
                       "去控制台「基础」页填一个 OpenAI 兼容地址。")
    if usage.over_budget():
        if usage.should_warn():
            logger.warning("LLM 调用被每日 token 预算拦截：{}", usage.today()["total"])
        raise LLMError("💳 今天的模型额度已经用完了，先歇一会儿吧。"
                       "想恢复就把 DAILY_TOKEN_BUDGET 调大或设成 0。")
    thinking_model = _is_thinking_or_gemini_model(model, config.BASE_URL)
    explicit_max_tokens = "max_tokens" in kw
    req_max_tokens = int(kw["max_tokens"]) if explicit_max_tokens else 0
    payload = {
        "model": model,
        "messages": messages,
        "temperature": kw.get("temperature", config.TEMPERATURE),
        "stream": True,
    }
    if req_max_tokens > 0:
        payload["max_tokens"] = req_max_tokens
    if config.SAMPLING_EXTRAS and not thinking_model:
        payload.update({
            "top_p": kw.get("top_p", config.TOP_P),
            "frequency_penalty": kw.get("frequency_penalty", config.FREQUENCY_PENALTY),
            "presence_penalty": kw.get("presence_penalty", config.PRESENCE_PENALTY),
        })
    url = config.BASE_URL + "/chat/completions"
    retries = max(0, min(3, int(kw.get("retry_limit", getattr(config, "LLM_RETRIES", 2)))))
    retry_base = float(getattr(config, "LLM_RETRY_BASE", 1.0) or 1.0)
    parts: list[str] = []
    reported_usage = None
    emitted_any = False
    chunk_count = 0
    last_finish_reason = None
    saw_reasoning = False
    try:
        async with _semaphore():
            async with _acquire_client(config.REQUEST_TIMEOUT, url=url) as client:
                req_kw = {"timeout": config.REQUEST_TIMEOUT} if httpx.AsyncClient is _ORIG_ASYNC_CLIENT else {}
                active_payload = payload
                fallback_tried = False
                attempt = 0
                while attempt <= retries:
                    try:
                        async with client.stream("POST", url, json=active_payload, headers=_headers(), **req_kw) as resp:
                            if (resp.status_code == 400 and config.SAMPLING_EXTRAS
                                    and not fallback_tried and kw.get("retry_limit") != 0):
                                fallback_tried = True
                                active_payload = {
                                    k: v for k, v in payload.items()
                                    if k not in {"top_p", "frequency_penalty", "presence_penalty"}
                                }
                                logger.warning("LLM[{}] 流式接口不接受采样扩展，回退基础请求", config.PROVIDER)
                                continue
                            retryable = resp.status_code in (408, 425, 429) or resp.status_code >= 500
                            if retryable and attempt < retries and not emitted_any:
                                delay = retry_base * (2 ** attempt)
                                logger.warning("LLM[{}] HTTP {}，{} 秒后重试 ({}/{})",
                                               config.PROVIDER, resp.status_code, delay, attempt + 1, retries)
                                attempt += 1
                                await asyncio.sleep(delay)
                                continue
                            if resp.status_code >= 400:
                                await resp.aread()
                                resp.raise_for_status()
                            ctype = str(resp.headers.get("content-type") or "").lower()
                            if "application/json" in ctype and "text/event-stream" not in ctype:
                                raw = await resp.aread()
                                data = json.loads(raw.decode("utf-8", errors="replace"))
                                reported_usage = data.get("usage") if isinstance(data, dict) else None
                                msg = data["choices"][0]["message"]
                                text_out = str(msg.get("content") or "")
                                if text_out:
                                    parts.append(text_out)
                                    emitted_any = True
                                    await _emit_delta(on_delta, text_out)
                                break
                            async for raw_line in resp.aiter_lines():
                                line = raw_line.strip()
                                if not line or not line.startswith("data:"):
                                    continue
                                data_str = line[5:].strip()
                                if not data_str or data_str == "[DONE]":
                                    if data_str == "[DONE]":
                                        break
                                    continue
                                try:
                                    chunk = json.loads(data_str)
                                except ValueError:
                                    continue
                                if isinstance(chunk, dict) and chunk.get("usage"):
                                    reported_usage = chunk.get("usage")
                                choices = chunk.get("choices") if isinstance(chunk, dict) else None
                                if not choices or not isinstance(choices, list):
                                    continue
                                choice0 = choices[0] if isinstance(choices[0], dict) else None
                                if choice0 is None:
                                    continue
                                chunk_count += 1
                                if choice0.get("finish_reason"):
                                    last_finish_reason = choice0.get("finish_reason")
                                delta = choice0.get("delta")
                                if not isinstance(delta, dict):
                                    continue
                                if delta.get("reasoning_content") or delta.get("reasoning") or delta.get("thought"):
                                    saw_reasoning = True
                                piece = _extract_delta_text(delta.get("content"))
                                if piece:
                                    parts.append(piece)
                                    emitted_any = True
                                    await _emit_delta(on_delta, piece)
                            break
                    except httpx.TimeoutException:
                        if emitted_any or attempt >= retries:
                            raise
                        delay = retry_base * (2 ** attempt)
                        logger.warning("LLM[{}] 流式请求超时，{} 秒后重试 ({}/{})",
                                       config.PROVIDER, delay, attempt + 1, retries)
                        attempt += 1
                        await asyncio.sleep(delay)
                    except httpx.TransportError:
                        if emitted_any or attempt >= retries:
                            raise
                        delay = retry_base * (2 ** attempt)
                        logger.warning("LLM[{}] 流式网络异常，{} 秒后重试 ({}/{})",
                                       config.PROVIDER, delay, attempt + 1, retries)
                        attempt += 1
                        await asyncio.sleep(delay)
    except httpx.HTTPStatusError as e:
        code = e.response.status_code
        detail = e.response.text[:300]
        logger.warning("LLM[{}] HTTP {}", config.PROVIDER, code)
        raise LLMError(_friendly(code, detail)) from e
    except httpx.TimeoutException as e:
        logger.warning("LLM[{}] 请求超时", config.PROVIDER)
        raise LLMError("⏰ " + config.PROVIDER_NAME + " 响应超时了，稍后再试。") from e
    except LLMError:
        raise
    except Exception as e:  # noqa: BLE001
        logger.exception("调用 {} 流式接口失败", config.PROVIDER_NAME)
        raise LLMError("😵 出错了：" + type(e).__name__) from e

    try:
        from . import media_usage
        media_usage.note_llm_usage(reported_usage)
        usage.record(model, reported_usage)
    except Exception as e:  # noqa: BLE001
        logger.debug("记录用量失败: {}", e)

    assembled = "".join(parts).strip()
    if not assembled:
        logger.warning(
            "LLM[{}] 流式返回空正文 model={} finish_reason={} reasoning={} chunks={} max_tokens={}",
            config.PROVIDER, model, last_finish_reason, saw_reasoning, chunk_count, req_max_tokens,
        )
    return assembled


async def chat_with_history_stream(history: list, text: str, image_urls=None,
                                   system: str | None = None, model: str | None = None,
                                   on_delta=None, **kw) -> str:
    """流式带历史对话（支持纯文本与带图消息）。"""
    sys_prompt = system if system is not None else prompt.system_prompt()
    if image_urls:
        _guard_vision()
        user_content = [{"type": "text", "text": text or "看看这张图"}]
        for url in image_urls:
            user_content.append({"type": "image_url", "image_url": {"url": url}})
        messages = [{"role": "system", "content": sys_prompt}, *history,
                    {"role": "user", "content": user_content}]
        from . import media_usage
        return await media_usage.track(
            "chat_vision",
            lambda: _post_stream(model or config.VISION_MODEL, messages, on_delta=on_delta, **kw),
        )
    messages = [{"role": "system", "content": sys_prompt}, *history,
                {"role": "user", "content": text}]
    return await _post_stream(model or config.MODEL, messages, on_delta=on_delta, **kw)


async def list_models(base_url: str = "", api_key: str = "") -> list:
    """列出该 key 可用的模型（控制台「拉取模型列表」用）。"""
    eff_url = str(base_url or config.BASE_URL or "").strip().rstrip("/")
    if eff_url.endswith("/chat/completions"):
        eff_url = eff_url[:-len("/chat/completions")].rstrip("/")
    eff_key = str(api_key or config.API_KEY or "").strip()
    if not eff_url:
        raise LLMError("还没填 API 地址（LLM_BASE_URL），请先填写后再拉取。")
    if not eff_key:
        raise LLMError("当前厂商还没填 API Key，请先填入对应厂商的 Key 再拉取。")
    headers = {"Authorization": f"Bearer {eff_key}", "Content-Type": "application/json"}
    async with _acquire_client(20, url=eff_url) as client:
        req_kw = {"timeout": 20} if httpx.AsyncClient is _ORIG_ASYNC_CLIENT else {}
        try:
            resp = await client.get(eff_url + "/models", headers=headers, **req_kw)
        except httpx.TimeoutException as e:
            raise LLMError(f"连接 {eff_url}/models 超时，请检查本地网关或网络是否正常。") from e
        except httpx.ConnectError as e:
            raise LLMError(
                f"无法连接到 {eff_url}/models（{e}）；请检查网关是否已启动、地址端口是否正确或代理设置。"
            ) from e
        if resp.status_code in (401, 403):
            raise LLMError(
                f"API Key 无效或未授权（HTTP {resp.status_code}）；切换厂商后请填入对应厂商的 Key 再拉取。"
            )
        if resp.status_code == 404:
            raise LLMError(
                "该地址未提供 /models 列表接口（HTTP 404）；请确认地址（例如 Google 需填 .../v1beta/openai）或直接手填模型名。"
            )
        resp.raise_for_status()
        body = resp.json()
        if isinstance(body, dict) and isinstance(body.get("data"), list):
            return [m.get("id") for m in body["data"] if isinstance(m, dict) and m.get("id")]
        if isinstance(body, dict) and isinstance(body.get("models"), list):
            return [
                (m.get("name") or m.get("id"))
                for m in body["models"]
                if isinstance(m, dict) and (m.get("name") or m.get("id"))
            ]
        return []


async def test_connection(base_url: str = "", api_key: str = "", model: str = "") -> dict:
    """一键检测当前填写的模型地址、Key 与模型名是否真正连通，并返回中文诊断结论。"""
    eff_url = str(base_url or config.BASE_URL or "").strip().rstrip("/")
    if eff_url.endswith("/chat/completions"):
        eff_url = eff_url[:-len("/chat/completions")].rstrip("/")
    eff_key = str(api_key or "").strip()
    eff_model = str(model or "").strip()
    is_local = _is_loopback_url(eff_url)
    if not eff_url:
        return {"ok": False, "code": "missing_url", "message": "还没填 API 地址（LLM_BASE_URL），请先选一个预设或填写接口地址。"}
    if not eff_key and not is_local:
        return {"ok": False, "code": "missing_key", "message": "当前厂商还没填 API Key；如使用本地 Ollama，请填写 http://127.0.0.1:11434/v1。"}

    headers = {"Content-Type": "application/json"}
    if eff_key:
        headers["Authorization"] = f"Bearer {eff_key}"

    t0 = time.perf_counter()
    async with _acquire_client(15, url=eff_url) as client:
        req_kw = {"timeout": 15} if httpx.AsyncClient is _ORIG_ASYNC_CLIENT else {}
        try:
            if eff_model:
                resp = await client.post(
                    eff_url + "/chat/completions",
                    headers=headers,
                    json={
                        "model": eff_model,
                        "messages": [{"role": "user", "content": "hi"}],
                        "max_tokens": 1,
                        "temperature": 0,
                    },
                    **req_kw,
                )
            else:
                resp = await client.get(eff_url + "/models", headers=headers, **req_kw)
        except httpx.TimeoutException:
            return {
                "ok": False,
                "code": "timeout",
                "message": "连接超时（15 秒无响应）；请检查网络连接、代理设置或服务商是否拥堵。",
            }
        except httpx.ConnectError:
            hint = (
                "无法连接本地模型服务；请确认 Ollama / 本地网关已启动且端口正确（Ollama 默认 11434）。"
                if is_local
                else "无法连接到接口地址；请检查网址拼写、DNS 或系统代理设置。"
            )
            return {"ok": False, "code": "connect_error", "message": hint}
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "code": "network_error", "message": f"请求异常：{str(e)[:160]}"}

    latency_ms = max(1, int((time.perf_counter() - t0) * 1000))
    status = int(resp.status_code)
    if 200 <= status < 300:
        return {
            "ok": True,
            "code": "ok",
            "latency_ms": latency_ms,
            "model": eff_model,
            "message": f"连通成功（延迟 {latency_ms} ms）" + (f" · 模型 {eff_model} 可正常回复" if eff_model else " · 接口与 Key 验证通过"),
        }

    detail = ""
    try:
        err_json = resp.json()
        if isinstance(err_json, dict):
            err_obj = err_json.get("error")
            if isinstance(err_obj, dict) and err_obj.get("message"):
                detail = str(err_obj["message"])[:120]
            elif isinstance(err_obj, str):
                detail = err_obj[:120]
            elif err_json.get("message"):
                detail = str(err_json["message"])[:120]
    except Exception:  # noqa: BLE001
        detail = ""

    suffix = f"（{detail}）" if detail else ""
    if status in (401, 403):
        return {"ok": False, "code": "auth", "status": status, "message": f"API Key 无效、过期或无权访问该模型（HTTP {status}）{suffix}"}
    if status == 402:
        return {"ok": False, "code": "quota", "status": status, "message": f"账户余额不足，请先前往服务商后台充值（HTTP 402）{suffix}"}
    if status == 404:
        return {"ok": False, "code": "not_found", "status": status, "message": f"接口地址或模型名不存在（HTTP 404）；请确认地址含 /v1 且模型名无误{suffix}"}
    if status == 429:
        return {"ok": False, "code": "rate_limit", "status": status, "message": f"触发限流或免费额度已用完（HTTP 429）{suffix}"}
    if status >= 500:
        return {"ok": False, "code": "server_error", "status": status, "message": f"模型服务商暂时繁忙或出错（HTTP {status}），请稍后再试{suffix}"}
    return {"ok": False, "code": "http_error", "status": status, "message": f"接口返回异常状态（HTTP {status}）{suffix}"}
