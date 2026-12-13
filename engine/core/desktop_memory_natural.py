"""Disabled desktop candidate: same-turn envelope and explicit host confirmation.

No model calls here. Pending proposals are bounded, ephemeral and never authority.
Actual writes use the original memory transaction only after authenticated user
confirmation; restart/expiry drops pending work rather than regenerating it.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import re
import time
import uuid
from dataclasses import dataclass, replace

from . import chatlog, config, desktop_memory as dm, desktop_memory_intent as mi
from . import desktop_relation as relation, memory
from .chat_service import ChatRequest, TextTurnLimits
from .natural_memory_transport import NaturalMemoryPolicy, valid_completion

MAX_PENDING = 128


@dataclass(frozen=True)
class Snapshot:
    context: mi.Context
    facts_revision: str
    limits: TextTurnLimits
    source_generation: int = 0


@dataclass(frozen=True)
class Outcome:
    text: str
    intent: str
    proposal: dict | None = None
    warning: str = ""


def enabled():
    return config.DESKTOP_MEMORY_INTENT_ENABLED is True


def failure_note(error, *, capability_context=False):
    reasons = {
        "completion_length": "模型输出长度限制导致回复未完整，本轮没有执行记忆操作；没有自动重试。",
        "completion_empty": "模型返回空正文，本轮没有执行记忆操作；没有自动重试。",
        "completion_whitespace": "模型返回空白正文，本轮没有执行记忆操作；没有自动重试。",
        "completion_type": "模型正文类型不符合约定，本轮没有执行记忆操作。",
        "completion_filter": "模型完成被过滤，本轮没有执行记忆操作。",
        "completion_invalid": "主机完成诊断不符合约定，本轮没有执行记忆操作。",
        "response_invalid": "模型回复不是完整JSON，本轮没有执行记忆操作；没有自动重试。",
        "envelope_invalid": "模型回复的JSON顶层结构不符合约定，本轮没有执行记忆操作。",
        "intent_invalid": "模型回复的记忆意图字段不符合约定，本轮没有执行记忆操作。",
        "text_invalid": "模型回复的文本类型、长度或字符不符合约定，本轮没有执行记忆操作。",
        "question_invalid": "模型回复的追问字段不符合约定，本轮没有执行记忆操作。",
        "duplicate_field": "模型回复的JSON包含重复字段，本轮没有执行记忆操作。",
        "number_limit": "模型回复的数字超出协议范围，本轮没有执行记忆操作。",
        "nonfinite_value": "模型回复包含非有限数字，本轮没有执行记忆操作。",
        "noninteger_number": "模型回复包含协议不接受的数字，本轮没有执行记忆操作。",
        "unverified_success_claim": "模型草稿声称操作成功，但没有主机回执，未展示该草稿。",
        "unexpected_operation": "模型把普通回复与记忆操作字段混在一起，本轮没有执行记忆操作。",
        "quote_mismatch": "模型引用的原话与实际来源不一致，本轮没有执行记忆操作。",
        "text_not_literal": "模型改写了待保存原话，本轮没有执行记忆操作。",
        "target_unknown": "模型选中的记忆目标不在本轮范围，本轮没有执行记忆操作。",
        "proposal_expired_or_unknown": "本次确认已过期或后端已重启，没有再次执行。",
        "turn_expired": "原请求期限已到，没有续期或再次执行。",
        "request_expired": "原请求期限已到，没有续期或再次执行。",
        "source_unknown": "模型选择的原话不在本轮来源列表，没有执行。",
        "source_expired": "这条原话来源已超过有效期，没有执行；请重新明确原话。",
        "source_expired_or_unknown": "原话来源已过期或不在本次范围，没有执行。",
        "request_cancelled": "请求已取消，没有执行。",
        "binding_changed": "角色、历史或记忆版本已经变化，请重新核对。",
        "proposal_owner_changed": "这条提案不属于当前会话或角色，没有执行。",
        "proposal_closed": "这条提案已取消或关闭，迟到的同意不会重新执行。",
        "source_changed": "聊天原话已删除或变化，没有执行。",
        "pending_full": "待确认队列已满，没有自动删除旧提案或保存新记忆。",
    }
    if isinstance(error, mi.IntentError):
        note = reasons.get(str(error), "模型记忆提案未通过结构或来源校验，没有执行。")
        if capability_context and str(error) in {'response_invalid', 'envelope_invalid', 'completion_length',
                'completion_empty', 'completion_whitespace', 'completion_type', 'completion_filter',
                'completion_invalid', 'duplicate_field', 'nonfinite_value', 'number_limit', 'noninteger_number'}:
            # Feedback scope only: never repairs, routes, authorizes or executes.
            cause = note.split('，本轮')[0].rstrip('。')
            note = cause + '，本轮未登记提醒或执行其他操作；没有自动重试。'
        field, kind = mi.diagnostic(error)
        return note + (f" [{field}/{kind}]" if field != "unknown" and kind != "unknown" else "")
    if isinstance(error, dm.Conflict):
        return "记忆内容或操作版本已经变化，没有覆盖新数据，请核对面板。"
    if isinstance(error, OSError):
        return "记忆存储结果尚未确认，请核对面板；没有自动重试。"
    return "记忆内容未通过本地检查，请在记忆面板核对敏感信息或容量。"


def eligible(text, request_id, *, quoted=False, attachments=False):
    return (enabled() and not quoted and not attachments and type(text) is str
            and 0 < len(text) <= 1000 and type(request_id) is str
            and mi._REQUEST.fullmatch(request_id) is not None)


def binding(identity, request_id):
    live = relation.capture(identity.scope)
    state = dm._state(copy.deepcopy(memory._load()))
    return mi.Binding(identity.scope, live.persona_id, request_id,
                      state["epochs"].get(identity.scope, 0), state["revision"])


def _kind(text, meta):
    if meta.get("desktop_memory_veto") or dm.is_memory_veto(text):
        return "veto"
    if meta.get("desktop_quote_id") or dm._NONFACT.search(text):
        return "quote"
    if meta.get("desktop_media_ids") or meta.get("desktop_attachment_ids"):
        return "attachment"
    if meta.get("desktop_memory_command") or meta.get("desktop_memory_intent"):
        return "uncertain"
    return "direct"


def capture(identity, text, request_id, source_id, *, started_at, input_at=None):
    """Capture only when candidate was explicitly enabled by the host process."""
    if not eligible(text, request_id):
        raise mi.IntentError("candidate_disabled_or_ineligible")
    source_generation = pending.source_generation(identity.scope)
    timeout = config.REQUEST_TIMEOUT
    cap = config.MAX_TOKENS
    if (type(timeout) not in (int, float) or not math.isfinite(timeout) or not 0 < timeout <= 300
            or type(cap) is not int or not 1 <= cap <= 32768
            or type(started_at) not in (int, float) or not math.isfinite(started_at)):
        raise mi.IntentError("turn_limits_invalid")
    provider = config.PROVIDER
    policy = NaturalMemoryPolicy(provider, config.MODEL, config.BASE_URL) if provider == "deepseek" else None
    now = time.time()
    source_at = now if input_at is None else input_at
    if not mi._number(source_at) or not 0 <= now - source_at < mi.MAX_SOURCE_AGE:
        raise mi.IntentError("source_expired")
    source_remaining = mi.MAX_SOURCE_AGE - (now - source_at)
    limits = TextTurnLimits(min(started_at + timeout, started_at + mi.MAX_SOURCE_AGE,
        time.monotonic() + source_remaining), cap, json_object=provider == 'deepseek', natural_memory=policy)
    remaining = limits.deadline - time.monotonic()
    if remaining <= 0:
        raise mi.IntentError("turn_expired")
    view = dm.view(identity)
    frozen = binding(identity, request_id)
    current = mi.Source(source_id, request_id, text, source_at, identity.scope, identity.persona_id,
                        frozen.history_epoch, _kind(text, {}))
    history = []
    rows = chatlog.recent(identity.scope, limit=30, for_model=False, include_meta=True)
    completed = [(row, rows[index + 1]) for index, row in enumerate(rows[:-1])
                 if row.get("role") == "user" and rows[index + 1].get("role") == "assistant"][-2:]
    for row, answer in completed:
        meta = row.get("meta") or {}
        source = meta.get("desktop_message_id", "")
        proof = meta.get("desktop_memory_source", "")
        if (type(proof) is not str or not proof.startswith("eligible:")
                or (answer.get("meta") or {}).get("desktop_memory_source") != proof):
            continue
        turn_id = proof[len("eligible:"):]
        if (mi._REQUEST.fullmatch(turn_id) is None
                or not isinstance(source, str) or not mi._MESSAGE.fullmatch(source)
                or not isinstance(row.get("content"), str) or not 0 < len(row["content"]) <= 1000
                or not mi._number(row.get("ts"))):
            continue
        history.append(mi.Source(source, turn_id, row["content"], row["ts"], identity.scope,
                                 identity.persona_id, frozen.history_epoch, _kind(row["content"], meta)))
    targets = tuple(mi.Target(f["id"], f["text"], f.get("desktop_revision", 1))
                    for f in view["facts"] if f.get("editable") and f.get("active", True)
                    and f.get("scope") != dm.SHARED
                    and not dm._SECRET.search(f["text"]) and not dm._SENSITIVE.search(f["text"]))[:mi.MAX_TARGETS]
    context = mi.build_context(enabled=True, binding=frozen, current=current, history=history,
                               targets=targets, now=now, deadline=now + remaining)
    return Snapshot(context, view["facts_revision"], limits, source_generation)


def _prompt_history(history, rows):
    """Protocol examples only; historical replies never carry write authority.

    Keep stored history untouched. Host failures/receipts are not persona speech,
    including legacy failures identified by their paired user's host metadata.
    """
    aligned = len(history) == len(rows)
    result = []
    for index, message in enumerate(history):
        if message.get("role") != "assistant":
            result.append(dict(message))
            continue
        meta = (rows[index].get("meta") or {}) if aligned else {}
        previous = rows[index - 1] if aligned and index else {}
        previous_meta = previous.get("meta") or {}
        if (meta.get("desktop_chat_failure") in (True, "True") or meta.get("desktop_memory_notice")
                or (previous.get("role") == "user"
                    and previous_meta.get("desktop_memory_intent") == "invalid")):
            continue
        result.append({"role": "assistant", "content": json.dumps({
            "version": mi.VERSION, "reply": message.get("content", ""),
            "memory": {"intent": "none", "source_id": "", "quote": "", "text": "",
                       "target_id": "", "question": ""}}, ensure_ascii=False)})
    return result


def prepare(chat_request, snapshot, *, history_rows=()):
    if (type(chat_request) is not ChatRequest or chat_request.channel != "desktop"
            or chat_request.actor_id != "local-user" or chat_request.image_urls
            or chat_request.conversation_id != snapshot.context.binding.scope
            or chat_request.text_turn_limits is not None):
        raise mi.IntentError("chat_binding_invalid")
    from . import natural_capability_router
    marker_wire = (natural_capability_router.memory_marker_wire()
                   if natural_capability_router.MARKER_INSTRUCTION in chat_request.system else '')
    return replace(chat_request, text=json.dumps(mi.model_payload(snapshot.context), ensure_ascii=False),
                   history=tuple(_prompt_history(chat_request.history, history_rows)),
                   system=("【自然记忆候选wire规则】本轮唯一传输格式是完整JSON对象，禁止JSON外正文、围栏或思考。"
                           "下列人设、模式、召回和安全约束保持；其中‘只输出正文’、台词或末尾表情规则仅适用于reply字符串，"
                           "不允许在外层JSON前后添加任何字。权限和安全约束不因格式改变。\n\n"
                           + chat_request.system + "\n\n" + mi.INSTRUCTION + marker_wire
                           + "\n\n【本轮格式收束】只输出协议JSON；普通聊天/人设只影响reply内容和语气。"
                           "不要添加外层文字或表情，不要宣称保存、提醒或发送已经完成。"),
                   text_turn_limits=snapshot.limits)


class PendingProposals:
    def __init__(self):
        self._rows = {}
        self._source_generations = {}

    def source_generation(self, scope):
        return self._source_generations.setdefault(scope, 0)

    def clear(self):
        for scope in self._source_generations:
            self._source_generations[scope] += 1
        self._rows.clear()

    def discard(self, token):
        self._rows.pop(token, None)

    def invalidate_scope(self, scope):
        self._source_generations[scope] = self.source_generation(scope) + 1
        for row in self._rows.values():
            if row["snapshot"].context.binding.scope == scope and row["status"] == "pending":
                row["status"] = "cancelled"

    def _purge(self):
        now = time.monotonic()
        self._rows = {key: row for key, row in self._rows.items() if row["snapshot"].limits.deadline > now}

    @staticmethod
    def _ordinary_reply(reply):
        if mi.claims_memory_success(reply):
            return Outcome("这轮没有执行记忆操作；想保存的内容可以直接告诉我。", "none",
                           warning=failure_note(mi.IntentError("unverified_success_claim")))
        return Outcome(dm.guard_claim(reply), "none")

    def finish(self, identity, snapshot, raw, *, cancelled, completion=None, allow_memory=True):
        if type(allow_memory) is not bool:
            raise mi.IntentError("unexpected_operation")
        if snapshot.source_generation != self.source_generation(snapshot.context.binding.scope):
            raise mi.IntentError("binding_changed")
        live = binding(identity, snapshot.context.binding.request_id)
        if time.monotonic() >= snapshot.limits.deadline:
            raise mi.IntentError("turn_expired")
        if completion is not None:
            if not valid_completion(completion):
                raise mi.IntentError("completion_invalid")
            if type(cancelled) is not bool:
                raise mi.IntentError("cancellation_invalid")
            if cancelled:
                raise mi.IntentError("request_cancelled")
            if live != snapshot.context.binding:
                raise mi.IntentError("binding_changed")
            if not snapshot.context.captured_at <= time.time() < snapshot.context.deadline:
                raise mi.IntentError("turn_expired")
            if completion.finish_reason == "length":
                raise mi.IntentError("completion_length")
            if completion.finish_reason == "filter":
                raise mi.IntentError("completion_filter")
            if completion.content_state in {"empty", "whitespace", "type"}:
                raise mi.IntentError("completion_" + completion.content_state)
        try:
            proposal = mi.parse_response(snapshot.context, raw, live_binding=live,
                                         now=time.time(), cancelled=cancelled)
        except mi.IntentError as error:
            if str(error) not in {"text_invalid", "intent_invalid", "unexpected_operation", "question_invalid"}:
                raise
            if time.monotonic() >= snapshot.limits.deadline:
                raise mi.IntentError("turn_expired")
            live = binding(identity, snapshot.context.binding.request_id)
            now = time.time()
            try:
                proposal = mi.parse_compatible_response(snapshot.context, raw,
                    live_binding=live, now=now, cancelled=cancelled)
            except mi.IntentError as compatible_error:
                try:
                    reply = mi.project_none_reply(snapshot.context, raw,
                        live_binding=live, now=now, cancelled=cancelled)
                except mi.IntentError as projection_error:
                    if str(projection_error) in {"binding_changed", "request_expired", "request_cancelled",
                                                 "cancellation_invalid", "unverified_success_claim"}:
                        raise
                    if mi.diagnostic(compatible_error)[0] != "unknown":
                        raise compatible_error
                    raise error
                return self._ordinary_reply(reply)
        if proposal.intent == "none":
            return self._ordinary_reply(proposal.reply_draft)
        if not allow_memory:
            # Retrieved web material cannot cause even a pending memory write.
            raise mi.IntentError("unexpected_operation")
        if proposal.intent == "clarify":
            return Outcome(dm.guard_claim(proposal.question), "clarify")
        if proposal.intent == "no_store":
            return Outcome("好，这句话不保存为长期记忆，原来的记忆不变。", "no_store")
        if proposal.intent == "correct" and len(proposal.text.strip()) < 4:
            return Outcome("改完后的完整内容是什么？一起告诉我，我再帮你核对。", "clarify")
        # Sensitive/credential rules run BEFORE even offering confirmation.
        if proposal.text:
            dm._text(proposal.text)
        self._purge()
        if len(self._rows) >= MAX_PENDING:
            raise mi.IntentError("pending_full")
        token = uuid.uuid4().hex
        self._rows[token] = {"snapshot": snapshot, "raw": raw, "status": "pending", "result": None}
        target = next((t.text for t in snapshot.context.targets if t.memory_id == proposal.target_id), "")
        return Outcome(self._proposal_reply(proposal), proposal.intent,
                       {"id": token, "intent": proposal.intent, "text": proposal.text,
                        "previous_text": target, "expires_at": snapshot.context.deadline})

    @staticmethod
    def _proposal_reply(proposal):
        draft = proposal.reply_draft
        unsafe = (mi.claims_memory_success(draft) or dm.guard_claim(draft) != draft
                  or re.search(r"提醒|闹钟|定时|发送|通知|叫你|叫醒|已经|已建立|已归档|我已|设好了|安排好了|存好了|记好了"
                               r"|记[住下][啦咯]|(?:保存|存储|删除|删掉|更正|更新)[了啦好完]"
                               r"|(?i:remind|alarm|schedul|send|saved|deleted|updated)", draft))
        if draft.strip() and not unsafe:
            return draft
        return {"remember": "先核对一下，确认后我再记。", "correct": "先核对改动，确认后我再更新。",
                "forget": "先核对这条，确认后我再忘记。"}[proposal.intent]

    def respond(self, identity, token, *, confirmed, cancelled):
        if not enabled():
            raise mi.IntentError("candidate_disabled")
        if type(confirmed) is not bool or type(cancelled) is not bool:
            raise mi.IntentError("confirmation_invalid")
        self._purge()
        row = self._rows.get(token)
        if row is None:
            raise mi.IntentError("proposal_expired_or_unknown")
        snapshot = row["snapshot"]
        frozen = snapshot.context.binding
        if identity.scope != frozen.scope or identity.persona_id != frozen.persona_id:
            raise mi.IntentError("proposal_owner_changed")
        if cancelled:
            row["status"] = "cancelled"
            raise mi.IntentError("request_cancelled")
        if row["status"] == "done":
            return {**row["result"], "replayed": True,
                    "note": "此操作此前已完成；没有再次写入，以当前记忆面板为准"}
        if row["status"] != "pending":
            raise mi.IntentError("proposal_closed")
        if not confirmed:
            row["status"] = "denied"
            return {"ok": True, "status": "denied", "note": "本次记忆操作已取消，没有写入"}
        proposal = mi.parse_compatible_response(snapshot.context, row["raw"], live_binding=binding(identity, frozen.request_id),
                                     now=time.time(), cancelled=False)
        # Confirmed chat must actually have committed. Clearing/changing history
        # or a source between preview and confirmation cannot manufacture facts.
        messages = chatlog.recent(identity.scope, limit=30, for_model=False, include_meta=True)
        for expected in (snapshot.context.current, next(s for s in snapshot.context.sources
                                                        if s.message_id == proposal.source_id)):
            actual = next((m for m in messages if m.get("role") == "user"
                           and (m.get("meta") or {}).get("desktop_message_id") == expected.message_id), None)
            if not actual or actual["content"] != expected.text:
                raise mi.IntentError("source_changed")
        body = {"action": "delete" if proposal.intent == "forget" else proposal.intent,
                "request_id": hashlib.sha256((frozen.request_id + "/natural/" + token).encode()).hexdigest()[:32],
                "revision": frozen.memory_revision, "facts_revision": snapshot.facts_revision,
                "confirmed": True, "source_id": proposal.source_id}
        if proposal.intent != "forget":
            body["text"] = proposal.text
        if proposal.target_id:
            body["id"] = proposal.target_id
        if time.monotonic() >= snapshot.limits.deadline:
            raise mi.IntentError("turn_expired")
        source = next(s for s in snapshot.context.sources if s.message_id == proposal.source_id)
        result = dm.mutate(identity, body, _source_at=source.at)
        row.update(status="done", result={k: v for k, v in result.items() if k != "view"})
        return {**row["result"], "status": "saved"}


pending = PendingProposals()
