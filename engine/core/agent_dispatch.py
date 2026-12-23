"""Chat-to-Agent delegation protocol, multi-workspace routing, and natural narration helpers."""
from __future__ import annotations

import json
import re
from typing import Any

PROMPT_INSTRUCTION = (
    "\n\n【内置 Agent 协同能力】你背后连接着本机 Agent（可读写工作目录文件、搜索代码与文档、运行终端命令、抓取网页等）。\n"
    "- 普通闲聊、玩梗、反问（如“你怎么知道……万一呢”）、日常吐槽、问答或情绪陪伴：直接自然回复，**严禁**输出 <agent_task> 派发标记，也不要把普通对话误当成电脑任务。\n"
    "- 只有当用户**明确**要求操作本地文件、整理/统计目录、排查或修改项目代码、运行脚本/命令、抓取/查证外部资料，或明确要求接着改/停掉正在执行的 Agent 任务时，才输出标记：\n"
    "  1. 先用简短自然的口吻回应用户（明确告诉用户打算交给、插话转告还是停掉哪个项目会话，或者拿不准时简短反问确认）；\n"
    "  2. 在回复末尾附上一行完整标签：<agent_task>{\"action\":\"resume|new|interject|cancel|clarify\",\"sessionId\":\"已有项目会话id或留空\",\"title\":\"新项目简短名\",\"cwd\":\"新项目绝对路径或留空\",\"prompt\":\"整理后的清晰可执行任务提示词\",\"confidence\":\"high|low\"}</agent_task>\n"
    "  3. 多项目防发错、打断与中途插话规则：\n"
    "     - 若下方「已有 Agent 项目会话」中有某会话标注了「正在执行中」，且用户明确要求**停止、取消、别跑了、先算了、中断当前任务**（而不是补充或修改任务要求）→ 必须设 action=\"cancel\"、sessionId 填该正在执行会话的精确 id、confidence 填 \"high\"、prompt 留空或写简短取消原因；程序会立刻干净终止该后台任务；\n"
    "     - 若下方「已有 Agent 项目会话」中有某会话标注了「正在执行中」，且用户在补充要求、放宽限制、纠正方向或催促调整当前任务 → 必须设 action=\"interject\"、sessionId 填该正在执行会话的精确 id、confidence 填 \"high\"，并在 prompt 里写清最新完整补充/修改指令；**不要**说“得等前一个跑完”，程序会自动中断当前步并按新指令无缝续接；\n"
    "     - 若下方「已有 Agent 项目会话」中能明确匹配唯一项目（且未标注正在执行中）→ action 填 \"resume\"、sessionId 填该项目的精确 id、confidence 填 \"high\"；如果该会话已有历史上下文，Agent 记着之前读过的文件和改过的代码，prompt 只需写这轮新增需求或要接着做的部分，**不要**每次让 Agent 从头通读整个项目；\n"
    "     - 若用户明确要新开一个独立项目或指定了新目录 → action 填 \"new\"、填好 title/cwd、confidence 填 \"high\"；\n"
    "     - 若已有 2 个及以上持续项目且用户这句没说清是哪一个（有发错工作区风险）→ 必须设 action=\"clarify\"、confidence=\"low\"，正文里自然问一句让用户选，程序会在气泡下自动附一键选择按钮，绝不盲发！\n"
    "     - 若拿不准用户只是随便聊聊还是真要立刻动手派给 Agent → 宁可设 action=\"clarify\"、confidence=\"low\" 轻声确认，不要盲目开跑。\n"
    "  4. **严禁口头空炮（画大饼）**：绝不允许嘴上答应「我这就让 Agent 接着去跑 / 已经帮你派过去了」却不在末尾输出合法 `<agent_task>` 标签；若这轮真的要派发、续跑、插话或取消，必须在末尾附完整标签，否则就如实说明没有派发。\n"
    "  5. 正文不要解释或复述标签格式，程序会自动解析该标签。"
)

_CODE_FENCE_RE = re.compile(r"```.*?```", re.S)
_AGENT_TASK_RE = re.compile(r"<agent_task>\s*(\{.*?\})\s*</agent_task>", re.S)
_DEFAULT_DISPATCH_REPLY = "好，我已经把任务整理好交给后台 Agent 处理了，你可以在右侧随时查看进度或插话～"
_DEFAULT_INTERJECT_REPLY = "收到，我这就中途插话告诉后台 Agent 按你的新要求接着做～"
_DEFAULT_CANCEL_REPLY = "好，我已经把后台正在执行的 Agent 任务停掉啦～"
_DEFAULT_CLARIFY_REPLY = "你手头有好几个进行中的项目，这句话我不太确定该发给哪一个工作区，点下面对应的按钮我就立刻帮你派过去～"


def build_sessions_context(sessions: list[dict[str, Any]] | None = None) -> str:
    """Format only the per-turn dynamic multi-project workspace inventory (Prefix-Cache friendly)."""
    if not isinstance(sessions, list) or not sessions:
        return ""
    lines = ["【当前已有的 Agent 项目会话（路由时只能填写下面真实存在的 sessionId）】"]
    for item in sessions[:8]:
        if not isinstance(item, dict):
            continue
        sid = str(item.get("id") or "").strip()[:64]
        title = str(item.get("title") or "").strip()[:60]
        cwd = str(item.get("cwd") or "").strip()[:260]
        summary = str(item.get("lastSummary") or "").strip()[:100]
        is_current = bool(item.get("isCurrent"))
        is_running = bool(item.get("isRunning"))
        running_prompt = str(item.get("runningPrompt") or "").strip()[:140]
        try:
            running_steps = max(0, int(item.get("runningStepCount") or 0))
        except (TypeError, ValueError):
            running_steps = 0
        try:
            running_elapsed_min = max(0, int(item.get("runningElapsedMin") or 0))
        except (TypeError, ValueError):
            running_elapsed_min = 0
        awaiting_approval = bool(item.get("awaitingApproval"))
        try:
            task_count = max(0, int(item.get("taskCount") or 0))
        except (TypeError, ValueError):
            task_count = 0
        has_context = bool(item.get("hasContext") or task_count > 0)
        marks = []
        if is_current:
            marks.append("当前激活")
        if is_running:
            marks.append("等待确认审批" if awaiting_approval else "正在执行中")
        mark = f"（{' · '.join(marks)}）" if marks else ""
        if not sid:
            continue
        line = f'- id: "{sid}"{mark} | 项目: "{title}" | 目录: "{cwd}"'
        if running_prompt:
            line += f' | 正在执行的任务: "{running_prompt}"'
        elif summary:
            line += f' | 最近在做: "{summary}"'
        if is_running and (running_steps > 0 or running_elapsed_min > 0):
            prog = []
            if running_steps > 0:
                prog.append(f"第 {running_steps} 步")
            if running_elapsed_min > 0:
                prog.append(f"已运行约 {running_elapsed_min} 分钟")
            line += f" | 当前进度: {' · '.join(prog)}（尚未完成）"
        if has_context:
            line += f' | 已连续执行 {task_count} 轮（保留本会话上下文，续接时只需写增量需求）'
        lines.append(line)
    if len(lines) == 1:
        return ""
    return "\n".join(lines)


def build_prompt_instruction(sessions: list[dict[str, Any]] | None = None) -> str:
    """Append active multi-project workspace inventory so the chat model routes accurately."""
    sessions_block = build_sessions_context(sessions)
    if not sessions_block:
        return PROMPT_INSTRUCTION
    return PROMPT_INSTRUCTION + "\n\n" + sessions_block


def _code_ranges(text: str) -> list[tuple[int, int]]:
    return [(m.start(), m.end()) for m in _CODE_FENCE_RE.finditer(text)]


def _in_ranges(pos: int, ranges: list[tuple[int, int]]) -> bool:
    return any(start <= pos < end for start, end in ranges)


def extract_agent_task(
    reply: str,
    *,
    valid_session_ids: set[str] | None = None,
) -> tuple[str, dict[str, str] | None]:
    """Extract and strip <agent_task>{...}</agent_task> outside code fences, with safe routing validation."""
    text = str(reply or "")
    if "<agent_task>" not in text:
        return text, None
    ranges = _code_ranges(text)
    found: dict[str, str] | None = None
    spans_to_strip: list[tuple[int, int]] = []

    for match in _AGENT_TASK_RE.finditer(text):
        if _in_ranges(match.start(), ranges):
            continue
        spans_to_strip.append((match.start(), match.end()))
        if found is None:
            try:
                raw = json.loads(match.group(1))
            except (json.JSONDecodeError, TypeError, ValueError):
                raw = None
            if isinstance(raw, dict):
                prompt = str(raw.get("prompt") or "").strip()
                cwd = str(raw.get("cwd") or "").strip()
                action = str(raw.get("action") or "").strip().lower()
                if action not in {"resume", "new", "interject", "cancel", "clarify"}:
                    action = "resume" if raw.get("sessionId") else "new"
                session_id = str(raw.get("sessionId") or "").strip()[:64]
                title = str(raw.get("title") or "").strip()[:48]
                confidence = str(raw.get("confidence") or "high").strip().lower()
                if confidence not in {"high", "low"}:
                    confidence = "high"

                # Fail-safe routing guard: never allow hallucinated sessionId or low-confidence silent dispatch.
                if confidence == "low" and action != "cancel":
                    action = "clarify"
                if action == "resume" and valid_session_ids is not None:
                    if not session_id or session_id not in valid_session_ids:
                        action = "clarify"
                        session_id = ""
                elif action in {"interject", "cancel"} and valid_session_ids is not None:
                    if session_id and session_id not in valid_session_ids:
                        session_id = ""

                if prompt or action == "cancel":
                    found = {
                        "action": action,
                        "sessionId": session_id,
                        "title": title,
                        "prompt": prompt[:4000],
                        "cwd": cwd[:420],
                        "confidence": confidence,
                    }

    if not spans_to_strip:
        return text, None

    parts: list[str] = []
    cursor = 0
    for start, end in spans_to_strip:
        parts.append(text[cursor:start])
        cursor = end
    parts.append(text[cursor:])
    cleaned = "".join(parts).strip()
    if found is not None and not cleaned:
        if found["action"] == "clarify":
            cleaned = _DEFAULT_CLARIFY_REPLY
        elif found["action"] == "interject":
            cleaned = _DEFAULT_INTERJECT_REPLY
        elif found["action"] == "cancel":
            cleaned = _DEFAULT_CANCEL_REPLY
        else:
            cleaned = _DEFAULT_DISPATCH_REPLY
    return cleaned, found


def build_compact_execution_receipt(
    *,
    status: str,
    cwd: str = "",
    steps: list[dict[str, Any]] | None = None,
    output: str = "",
    error: str = "",
    max_chars: int = 300,
) -> str:
    """Build a compact <=300-char factual receipt stored in chatlog meta for follow-up Q&A."""
    status_cn = {
        "completed": "已完成",
        "cancelled": "已停止",
        "failed": "失败",
    }.get(str(status or "").strip(), str(status or "已结束"))
    parts = [f"[后台Agent执行回执] 状态:{status_cn}"]
    clean_cwd = " ".join(str(cwd or "").split())
    if clean_cwd:
        if len(clean_cwd) > 48:
            clean_cwd = "…" + clean_cwd[-47:]
        parts.append(f"目录:{clean_cwd}")

    step_items: list[str] = []
    seen: set[str] = set()
    if isinstance(steps, list):
        for step in steps[:16]:
            if not isinstance(step, dict):
                continue
            kind = str(step.get("kindLabel") or step.get("kind") or "").strip()[:14]
            title = " ".join(str(step.get("title") or "").split())[:56]
            st = str(step.get("status") or "").strip().lower()
            if not title:
                continue
            tag = f"{kind}:{title}" if kind else title
            if st in {"failed", "error", "denied"}:
                tag += f"({st})"
            key = tag.lower()
            if key in seen:
                continue
            seen.add(key)
            step_items.append(tag)
            if len(step_items) >= 6:
                break

    if step_items:
        parts.append(f"操作({len(steps or step_items)}): " + "; ".join(step_items))
    elif error:
        parts.append("错误:" + " ".join(str(error).split())[:90])
    elif output:
        parts.append("摘要:" + " ".join(str(output).split())[:90])

    receipt = " | ".join(parts)
    cap = max(80, int(max_chars or 300))
    if len(receipt) > cap:
        receipt = receipt[:cap - 1].rstrip(" ;|") + "…"
    return receipt


def format_steps_summary(steps: list[dict[str, Any]] | None) -> str:
    if not isinstance(steps, list) or not steps:
        return "（无工具调用记录）"
    lines: list[str] = []
    for idx, step in enumerate(steps[:16], start=1):
        if not isinstance(step, dict):
            continue
        kind = str(step.get("kindLabel") or step.get("kind") or "工具").strip()
        title = str(step.get("title") or "操作").strip()
        status = str(step.get("status") or "").strip()
        out = str(step.get("outputText") or "").strip().replace("\n", " ")[:180]
        line = f"{idx}. [{kind}] {title} ({status})"
        if out:
            line += f" -> {out}"
        lines.append(line)
    return "\n".join(lines) or "（无工具调用记录）"


def build_narration_messages(
    *,
    base_system: str,
    user_prompt: str,
    agent_prompt: str,
    status: str,
    cwd: str,
    steps: list[dict[str, Any]] | None,
    output: str,
    error: str,
) -> list[dict[str, str]]:
    from . import prompt as prompt_mod

    narration_rule = (
        "【后台 Agent 结果转述规则】\n"
        "你刚才把用户的请求交给了后台 Agent 执行，现在 Agent 已结束。请用你平时自然、口语化、接地气的角色口吻向用户汇报：\n"
        "1. 先一句话说清总结果，再用 2～5 句自然短话提炼最关键的发现、统计结论或下一步建议；\n"
        "2. **不要**把 Agent 的原始 Markdown 表格、长列表、一级/二级标题（##）或终端日志原文照搬出来——界面下方会自动附带可折叠的「原始回执」，用户想看全表随时可以展开；\n"
        "3. 严格忠于下方 Agent 原始执行结果，绝不编造未执行的操作、文件路径或虚构成功。"
    )
    system = prompt_mod.with_turn_context(base_system, narration_rule)
    status_cn = {
        "completed": "已完成",
        "cancelled": "已由用户停止",
        "failed": "执行失败",
    }.get(status, status or "已结束")
    facts = [
        f"【用户原话】\n{str(user_prompt or '')[:1000]}",
        f"【交给 Agent 的任务】\n{str(agent_prompt or '')[:1500]}",
        f"【执行状态】{status_cn}",
    ]
    if cwd:
        facts.append(f"【工作目录】{cwd}")
    facts.append(f"【工具执行步骤】\n{format_steps_summary(steps)}")
    if output:
        facts.append(f"【Agent 原始输出】\n{str(output)[:6000]}")
    if error:
        facts.append(f"【报错信息】\n{str(error)[:1000]}")
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n\n".join(facts)},
    ]


def fallback_narration(status: str, output: str, error: str) -> str:
    clean_out = str(output or "").strip()
    clean_err = str(error or "").strip()
    if status == "cancelled":
        return "后台 Agent 任务已经按你的要求停下了。" + (f"\n\n已产出的部分结果：\n{clean_out[:800]}" if clean_out else "")
    if status == "failed":
        low = clean_err.lower()
        if "404" in clean_err and ("model" in low or "not_found" in low):
            summary = "当前接口找不到所填模型名（HTTP 404），请在右侧「设置」里点「拉取」选择可用模型后保存再试"
        elif "401" in clean_err or "403" in clean_err or "unauthorized" in low:
            summary = "Agent 的 API Key 无效或未授权（HTTP 401/403），请检查右侧设置"
        elif "429" in clean_err:
            summary = "Agent 上游触发限流或额度不足（HTTP 429），稍后再试"
        elif "503" in clean_err or "502" in clean_err:
            summary = "Agent 上游服务暂时过载不可用（HTTP 503），稍后再试"
        else:
            summary = (clean_err[:180] + "…") if len(clean_err) > 180 else (clean_err or "未知错误")
        return f"后台 Agent 这次没跑通：{summary}。完整细节可以展开下方原始回执查看。"
    if clean_out:
        return f"后台 Agent 已经处理完了（当前聊天模型暂时忙，先直接把要点发你）：\n\n{clean_out[:1600]}"
    return "后台 Agent 已经执行结束，但没有返回文字结果；可以展开下方原始回执查看工具步骤。"
