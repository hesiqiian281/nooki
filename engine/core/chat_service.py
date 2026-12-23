"""跨聊天通道共用的模型调用边界。

QQ 与桌面端继续各自负责权限、路由、历史/记忆上下文和消息发送；
本服务只统一模型请求的形状与调用入口，避免适配层直接依赖某一家模型实现。
后续可在这里扩展流式输出、供应商路由和统一调用观测，而不改变通道语义。
"""
import asyncio
import math
import time
from dataclasses import dataclass, field, replace
from datetime import datetime, timezone
from typing import Awaitable, Callable, Sequence

from .natural_memory_transport import CompletionDiagnostic, NaturalMemoryPolicy, valid_policy


@dataclass(frozen=True, slots=True)
class TextTurnLimits:
    """Host-created deadline/output cap, not an authorization or daily reservation."""

    deadline: float
    max_output_tokens: int
    json_object: bool = False
    natural_memory: NaturalMemoryPolicy | None = None


@dataclass(frozen=True, slots=True)
class ChatRequest:
    """已由通道适配器完成权限与上下文组装的单轮生成请求。"""

    channel: str
    conversation_id: str
    actor_id: str
    text: str
    history: Sequence[dict] = field(default_factory=tuple)
    system: str = ""
    mode: str = "hybrid"
    image_urls: Sequence[str] = field(default_factory=tuple)
    text_turn_limits: TextTurnLimits | None = None
    web_query: str | None = None  # Host-selected CURRENT text only, never history/attachments.
    allow_self_web_search: bool = False


@dataclass(frozen=True, slots=True)
class ChatResponse:
    """模型原始文本；控制标记保留给对应通道自己的解析/发送层。"""

    content: str
    channel: str
    conversation_id: str
    completion: CompletionDiagnostic | None = None
    web_evidence: object | None = None


ModelCall = Callable[..., Awaitable[str]]


def _freeze_desktop_text_request(*, enabled=False, request=None, parameters=None):
    """Data-only projection of an original DTO; NEVER a permit or model call.

    Explicitly bounded desktop text subset, full system/history/user and pinned
    parameters. Does not read config, memory, attachments, credentials or stats.
    Upstream provenance and the original parent budget remain unverified here.
    Normal ChatService.generate does not invoke this opt-in private function.
    """
    if type(enabled) is not bool:
        raise ValueError('enablement_invalid')
    if not enabled:
        return None
    try:
        if (type(request) is not ChatRequest or type(request.channel) is not str or request.channel != 'desktop'
                or type(request.system) is not str or type(request.text) is not str
                or type(request.mode) is not str or request.mode not in {'work', 'companion', 'hybrid'}
                or request.text_turn_limits is not None
                or request.web_query is not None
                or request.allow_self_web_search is not False
                or type(request.history) not in (tuple, list) or len(request.history) > 30
                or type(request.image_urls) not in (tuple, list) or request.image_urls
                or type(parameters) is not dict or any(type(k) is not str for k in parameters)
                or not {'model', 'max_tokens'} <= set(parameters) <= {
                    'model', 'max_tokens', 'temperature', 'top_p', 'frequency_penalty', 'presence_penalty'}):
            raise ValueError()
        history = []
        for message in request.history:
            if (type(message) is not dict or set(message) != {'role', 'content'}
                    or type(message['role']) is not str or message['role'] not in {'user', 'assistant'}
                    or type(message['content']) is not str):
                raise ValueError()
            history.append(dict(message))
        from .llm_deepseek_text import encode_text_request
        # Empty system remains explicit empty text: never load a default prompt.
        return encode_text_request(enabled=True, body={**parameters,
            'messages': [{'role': 'system', 'content': request.system}, *history,
                         {'role': 'user', 'content': request.text}],
            'thinking': {'type': 'disabled'}, 'stream': False})
    except (ValueError, TypeError, UnicodeError, RecursionError, OverflowError):
        raise ValueError('desktop_text_projection_denied') from None


class ChatService:
    """通道中立的模型调用服务，不吞掉供应商异常或改写输出。"""

    def __init__(self, model_call: ModelCall | None = None):
        self._model_call = model_call

    def _resolve_model_call(self) -> ModelCall:
        if self._model_call is not None:
            return self._model_call
        # 延迟导入保持纯单元测试和非机器人上下文可导入。
        from core.deepseek import chat_with_history

        return chat_with_history

    async def generate(self, request: ChatRequest, *, on_delta=None, on_status=None) -> ChatResponse:
        options = {"system": request.system}
        limits = request.text_turn_limits
        remaining = None
        completion = []
        if limits is not None:
            if (type(limits) is not TextTurnLimits or request.channel != "desktop"
                    or request.actor_id != "local-user" or request.image_urls
                    or type(limits.deadline) not in (int, float) or not math.isfinite(limits.deadline)
                    or type(limits.json_object) is not bool
                    or type(limits.max_output_tokens) is not int or not 1 <= limits.max_output_tokens <= 32768):
                raise ValueError("text_turn_limits_invalid")
            remaining = limits.deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("text_turn_expired")
            # Existing transport honors retry_limit=0 for BOTH retries and the
            # sampling fallback. No classification/repair call is made here.
            options.update(retry_limit=0, max_tokens=limits.max_output_tokens)
            if limits.json_object:
                options['response_format'] = {'type': 'json_object'}
            if limits.natural_memory is not None:
                from . import config
                policy = limits.natural_memory
                if (not valid_policy(policy) or not limits.json_object
                        or (config.PROVIDER, config.MODEL, config.BASE_URL) != (policy.provider, policy.model, policy.base_url)):
                    raise ValueError("natural_memory_policy_invalid")
                options.update(natural_memory_policy=policy, natural_memory_observer=completion.append)
        web_evidence = None
        if request.web_query is not None:
            from . import chat_web, prompt
            if callable(on_status) and chat_web._enabled():
                maybe_coro = on_status("正在联网查证…")
                if asyncio.iscoroutine(maybe_coro):
                    await maybe_coro
            web_evidence = await chat_web.lookup(request.web_query,
                deadline=limits.deadline if limits is not None else None)
            options['system'] = prompt.with_turn_context(request.system, chat_web.context(web_evidence))
            if limits is not None:
                remaining = limits.deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError('text_turn_expired')
        async def _invoke_model(call_options: dict) -> str:
            if callable(on_delta) and self._model_call is None and limits is None:
                from core.deepseek import chat_with_history_stream

                call = chat_with_history_stream(
                    list(request.history),
                    request.text,
                    list(request.image_urls) or None,
                    on_delta=on_delta,
                    **call_options,
                )
            else:
                model_call = self._resolve_model_call()
                call = model_call(
                    list(request.history),
                    request.text,
                    list(request.image_urls) or None,
                    **call_options,
                )
            return str(await (call if remaining is None else asyncio.wait_for(call, remaining)) or "")

        content = await _invoke_model(options)
        if web_evidence is None and request.allow_self_web_search and limits is None:
            from . import chat_web, prompt
            self_q, stripped_turn1 = chat_web.extract_self_search_query(content)
            if self_q is not None and chat_web._enabled():
                if callable(on_status):
                    maybe_coro = on_status("正在顺手搜一下…")
                    if asyncio.iscoroutine(maybe_coro):
                        await maybe_coro
                if chat_web._query_safe(self_q):
                    raw_ev = await chat_web.lookup(self_q, site_restrict=False)
                    web_evidence = replace(raw_ev, self_initiated=True)
                else:
                    web_evidence = chat_web.Evidence(
                        'query_rejected',
                        datetime.now(timezone.utc).isoformat(timespec='seconds'),
                        self_initiated=True,
                    )
                base_sys = request.system.replace(chat_web.SELF_SEARCH_INSTRUCTION, '')
                turn2_options = dict(options)
                turn2_options['system'] = prompt.with_turn_context(base_sys, chat_web.context(web_evidence))
                content = chat_web.strip_web_search_tags(await _invoke_model(turn2_options))
            elif stripped_turn1 != content:
                content = stripped_turn1
        return ChatResponse(
            content=str(content or ""),
            channel=request.channel,
            conversation_id=request.conversation_id,
            completion=completion[0] if len(completion) == 1 else None,
            web_evidence=web_evidence,
        )
