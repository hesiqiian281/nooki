"""定期反思（「她眼中的你」）与桌面/QQ 共用的融合日记服务。

借鉴 Stanford Generative Agents 的 Reflection 思路：
- 不再直接把零散记忆原文堆成「scope：text」列表，而是把高重要度事实 +
  最近一起通过 Agent 完成的协作经历，定期综合成角色口吻的「她眼中的你」卡片；
- 晚间或手动触发「写今日日记」时，把今天聊过的话、新记住的事、以及一起用 Agent
  完成的项目自然融进同一篇日记，并作为明天「她的一天」的衔接背景。
"""
from __future__ import annotations

import json
from datetime import datetime

from nonebot.log import logger

from . import companion_memory, config, deepseek, diary, jsonstore, life, personas

FILE = config.DATA_DIR / "companion_reflection.json"


def _load() -> dict:
    raw = jsonstore.load(FILE, {})
    return raw if isinstance(raw, dict) else {}


def _save(data: dict) -> None:
    try:
        FILE.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, data, indent=2)
    except Exception as exc:  # noqa: BLE001
        logger.warning("保存她眼中的你反思卡片失败: {}", exc)


def _persona_brief(persona_id: str) -> tuple[str, str]:
    pid = life._resolve(persona_id)
    item = personas.get(pid) if pid else None
    name = str((item or {}).get("name") or life.persona_label(pid) or "鲸鱼娘")
    card = personas.card_of(item) or {} if item else {}
    bits = []
    if card.get("identity"):
        bits.append(str(card["identity"]))
    if card.get("voice"):
        bits.append("说话风格：" + str(card["voice"]))
    traits = [str(x) for x in (card.get("traits") or []) if str(x).strip()]
    if traits:
        bits.append("性格：" + "；".join(traits[:4]))
    if not bits and item:
        anchor = personas.desktop_voice_anchor(persona_snapshot=item, limit=280)
        if anchor:
            return name, anchor
        raw_txt = " ".join(str(item.get("text") or "").split())[:220]
        if raw_txt:
            bits.append(raw_txt)
    return name, "；".join(bits)


def _recent_shared_moments(persona_id: str, limit: int = 5) -> list[str]:
    pid = life._resolve(persona_id)
    moments: list[str] = []
    for row in life.recent(7, persona=pid):
        day_label = str(row.get("date") or "")[5:]
        for ev in reversed(row.get("events") or []):
            text = str((ev or {}).get("text") or "").strip()
            if not text:
                continue
            item = f"{day_label} {text}".strip() if day_label else text
            if item not in moments:
                moments.append(item)
            if len(moments) >= limit:
                return moments
    return moments


def _bond_context(persona_id: str, scope: str) -> dict:
    if not scope:
        return {}
    try:
        from . import desktop_relation
        identity = desktop_relation.capture(scope)
        if persona_id and identity.persona_id and identity.persona_id != persona_id:
            return {}
        snap = desktop_relation.snapshot(identity, "hybrid")
        bond = snap.get("bond_profile")
        return bond if isinstance(bond, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def build_fallback_reflection(persona_id: str, scope: str = "") -> dict:
    """无模型调用时的优雅兜底印象卡（告别裸 scope 拼接）。"""
    pid = life._resolve(persona_id)
    name, _ = _persona_brief(pid)
    facts = companion_memory.ranked_facts(pid, scope, limit=8)
    moments = _recent_shared_moments(pid, limit=4)
    bond = _bond_context(pid, scope)
    milestones = [
        {
            "id": str(m.get("id") or ""),
            "title": str(m.get("title") or ""),
            "label": str(m.get("label") or ""),
        }
        for m in (bond.get("milestones") or [])[:5]
        if isinstance(m, dict) and m.get("title")
    ]
    traits = [str(f.get("text") or "").strip()[:48] for f in facts[:5] if f.get("text")]
    if facts and moments:
        summary = (
            f"目前我记住了关于你的 {len(facts)} 条清晰印象，最近还一起经历了「{moments[0]}」。"
            "随着我们继续聊天和一起折腾项目，我对你的了解会越来越立体。"
        )
    elif facts:
        summary = f"已经慢慢记下关于你的 {len(facts)} 条小事啦，点一下「刷新印象」我就能用自己的话整理成一段完整的印象。"
    elif moments:
        summary = f"虽然长期事实还没攒够，但记得我们最近一起做了「{moments[0]}」。多聊几句或点「从近期对话提炼记忆」，我就会记得更牢。"
    else:
        summary = "我们刚认识不久，还没有攒够可以总结的长期印象；正常聊天几轮，或者点「从近期对话提炼记忆」让我先整理一遍吧。"
    return {
        "persona_id": pid,
        "persona_name": name,
        "summary": summary,
        "traits": traits,
        "shared_moments": moments,
        "milestones": milestones,
        "bond_tier": str(bond.get("bond_tier") or ""),
        "fact_count": len(facts),
        "updated_at": "",
        "source": "heuristic",
    }


def get_reflection(persona_id: str = "", scope: str = "") -> dict:
    """读取已保存的反思卡片；若尚无保存记录，返回温和的兜底卡片。"""
    pid = life._resolve(persona_id)
    saved = (_load().get("personas") or {}).get(pid)
    if isinstance(saved, dict) and saved.get("summary"):
        out = dict(saved)
        out["persona_id"] = pid
        if not out.get("shared_moments"):
            out["shared_moments"] = _recent_shared_moments(pid, limit=4)
        bond = _bond_context(pid, scope)
        if bond:
            out["milestones"] = [
                {"id": str(m.get("id") or ""), "title": str(m.get("title") or ""), "label": str(m.get("label") or "")}
                for m in (bond.get("milestones") or [])[:5]
                if isinstance(m, dict) and m.get("title")
            ]
            out["bond_tier"] = str(bond.get("bond_tier") or "")
        return out
    return build_fallback_reflection(pid, scope)


def _parse_json(raw: str) -> dict:
    text = str(raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        head, sep, rest = text.partition("\n")
        if sep and head.strip().lower() in {"json", ""}:
            text = rest.strip()
    start = text.find("{")
    end = text.rfind("}")
    if start != -1 and end > start:
        text = text[start:end + 1]
    obj = json.loads(text)
    return obj if isinstance(obj, dict) else {}


async def reflect_persona(persona_id: str, scope: str = "", *, model_call=None) -> dict:
    """调用快模型把零散记忆与共同经历综合成角色口吻的「她眼中的你」卡片。"""
    pid = life._resolve(persona_id)
    name, brief = _persona_brief(pid)
    facts = companion_memory.ranked_facts(pid, scope, limit=18)
    moments = _recent_shared_moments(pid, limit=6)
    if not facts and not moments:
        return build_fallback_reflection(pid, scope)
    if not config.API_KEY and model_call is None:
        return build_fallback_reflection(pid, scope)

    sys_prompt = (
        f"你是「{name}」" + (f"（{brief}）" if brief else "") + "。\n"
        "请根据下面你已经记住的关于用户的事实和最近共同经历，用你自己的自然第一人称口吻，整理一张「我眼中的你」卡片。\n"
        "要求：\n"
        "1. 只输出 JSON 对象，格式：{\"summary\":\"2-3句自然口吻的印象(60-180字)\",\"traits\":[\"3-5个简短特点词组\"]}\n"
        "2. 严格基于提供的事实和经历，不编造、不说「作为AI」、不列数字评分。\n"
        "3. 语气真实温暖，像熟悉的朋友或搭档随口写下的观察。"
    )
    bond = _bond_context(pid, scope)
    milestone_lines = [
        f"{m.get('title')}（{m.get('label')}）"
        for m in (bond.get("milestones") or [])[:4]
        if isinstance(m, dict) and m.get("title")
    ]
    user_payload = (
        "【我记住的关于你的事实】\n"
        + ("\n".join(f"- {f.get('text')}" for f in facts) if facts else "（暂无）")
        + "\n\n【最近一起经历的事】\n"
        + ("\n".join(f"- {m}" for m in moments) if moments else "（暂无）")
        + (
            "\n\n【关系里程碑与相处默契】\n" + "\n".join(f"- {m}" for m in milestone_lines)
            if milestone_lines
            else ""
        )
    )
    chosen_model = companion_memory.utility_model()
    try:
        if model_call is not None:
            raw = await model_call(
                [{"role": "system", "content": sys_prompt},
                 {"role": "user", "content": user_payload}],
                model=chosen_model,
            )
        else:
            raw = await deepseek.chat_text(
                [{"role": "system", "content": sys_prompt},
                 {"role": "user", "content": user_payload}],
                max_tokens=1000,
                model=chosen_model,
            )
        parsed = _parse_json(raw)
        summary = " ".join(str(parsed.get("summary") or "").strip().split())[:260]
        raw_traits = parsed.get("traits") if isinstance(parsed.get("traits"), list) else []
        traits = [" ".join(str(x).strip().split())[:36] for x in raw_traits if str(x).strip()][:6]
        if not summary:
            return build_fallback_reflection(pid, scope)
    except Exception as exc:  # noqa: BLE001
        logger.warning("生成她眼中的你反思卡片失败 [{}]：{}", pid, type(exc).__name__)
        return build_fallback_reflection(pid, scope)

    card = {
        "persona_id": pid,
        "persona_name": name,
        "summary": summary,
        "traits": traits,
        "shared_moments": moments[:5],
        "milestones": [
            {"id": str(m.get("id") or ""), "title": str(m.get("title") or ""), "label": str(m.get("label") or "")}
            for m in (bond.get("milestones") or [])[:5]
            if isinstance(m, dict) and m.get("title")
        ],
        "bond_tier": str(bond.get("bond_tier") or ""),
        "fact_count": len(facts),
        "updated_at": datetime.now().isoformat(timespec="seconds"),
        "source": "model",
        "model": chosen_model,
    }
    with jsonstore.lock_for(FILE):
        data = _load()
        data.setdefault("personas", {})[pid] = card
        _save(data)
    return card


def recent_diaries(scope: str, persona_id: str = "", *, limit: int = 7) -> list[dict]:
    """返回当前桌面角色最近 N 篇日记（按日期倒序）。"""
    pid = life._resolve(persona_id)
    label = life.persona_label(pid) if pid else ""
    rows = []
    for item in diary._load():
        if not isinstance(item, dict):
            continue
        if scope and item.get("scope") == scope:
            rows.append(item)
        elif pid and item.get("persona") in {pid, label}:
            rows.append(item)
    rows.sort(key=lambda x: (str(x.get("date") or ""), float(x.get("created") or 0)), reverse=True)
    out = []
    seen = set()
    for row in rows:
        did = str(row.get("id") or "")
        if did and did in seen:
            continue
        seen.add(did)
        out.append({
            "id": did,
            "date": str(row.get("date") or ""),
            "mood": str(row.get("mood") or ""),
            "text": str(row.get("text") or ""),
            "persona": str(row.get("persona") or ""),
        })
        if len(out) >= max(1, int(limit or 7)):
            break
    return out


async def compose_desktop_diary(persona_id: str, scope: str, *, day=None, model_call=None) -> dict:
    """融合今天桌面聊天、新记住的事实与 Agent 协作动态，生成/更新今日日记。"""
    pid = life._resolve(persona_id)
    name, _ = _persona_brief(pid)
    material = diary.collect_material(scope, persona=pid or name, user="local-user", day=day)
    # 同时把今天通过 life.py 记录的 Agent 协作经历纳入素材
    life_events = (material.get("life") or {}).get("events") or []
    if not (material.get("chats") or material.get("facts") or life_events):
        return {"ok": False, "error": "今天还没有足够的聊天或 Agent 协作记录可以写成日记"}
    if not config.API_KEY and model_call is None:
        return {"ok": False, "error": "尚未配置模型密钥，无法生成今日日记"}

    chosen_model = companion_memory.utility_model()
    try:
        if model_call is not None:
            raw = await model_call(
                [{"role": "system", "content": diary._system_for_material(material)},
                 {"role": "user", "content": diary.material_text(material)}],
                model=chosen_model,
            )
            text = diary._clean(raw)
        else:
            text = await diary.compose(material)
    except Exception as exc:  # noqa: BLE001
        logger.warning("生成桌面今日日记失败 [{}]：{}", scope, type(exc).__name__)
        return {"ok": False, "error": f"日记生成失败：{type(exc).__name__}"}

    if not text:
        return {"ok": False, "error": "模型未返回有效日记正文"}
    badge = life.status_badge(pid, auto_seed=False)
    mood_word = str(badge.get("mood_label") or material.get("mood") or "平静")
    saved = diary.set_day(scope, text, mood=mood_word, persona=pid or name, day=material["date"])
    return {"ok": True, "diary": saved, "model": chosen_model}
