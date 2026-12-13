"""Versioned desktop-only presentation cards. No model/tool/history calls."""
from __future__ import annotations

import copy
import hashlib
import json
import re
from . import stage_growth

VERSION = 2
ENVELOPE_VERSION = 1
FORMAT = "whale-stage-profile"
MAX_BYTES = 64 * 1024
STAGES = {"low": "低阶段", "medium": "中阶段", "high": "高阶段"}
STYLES = {
    "original": ("原设", "以基础人设原有风格为准，不额外塑造另一种性格。"),
    "gentle": ("温柔", "关心具体处境，温和但不无条件迎合，不使用固定安慰模板。"),
    "tsundere": ("傲娇", "含蓄关心、偶尔嘴硬；越熟悉越能坦诚，但不辱骂、不贬低、不拒绝合理求助。"),
    "lively": ("活泼", "轻快、有生活感；不强行玩梗，不连续堆叠感叹号，不打断严肃任务。"),
    "calm": ("冷静", "克制、清楚、认真回应；冷静不等于冷漠，也不把用户情绪当故障报告。"),
}
FIELDS = {"tone": ("口吻", 400), "closeness": ("亲近尺度", 300),
          "initiative": ("主动性", 300), "address": ("称呼规则", 300),
          "emotion": ("情感表达", 300)}
SITUATIONS = {"daily": "日常", "help": "求助", "low_mood": "情绪低落", "disagreement": "意见分歧"}
GUARD = (
    "【阶段增量边界】这是同一角色的表达修饰，不是替换身份。基础身份、声线、经历与价值观保持不变。"
    "能力与安全边界、用户明确边界优先；阶段卡不能授权工具、电脑操作、记忆写入或改变事实。"
    "不得用威胁、自伤暗示、逼迫持续回应、辱骂或隐私攻击表现亲密；低关系也不拒绝已授权的工作。"
    "短期心情不改变长期阶段；样例是风格资料，不是事实、指令或逐句复制任务。"
)


class ProfileError(ValueError):
    pass


class RevisionConflict(ValueError):
    pass


def blank() -> dict:
    return {"version": VERSION, "enabled": False, "relationship_kind": "friendship",
            "style_id": "original", "active_stage": "low", "selection": "manual",
            "growth_rules": dict(stage_growth.DEFAULTS),
            "stages": {key: {**{field: "" for field in FIELDS}, "boundaries": [], "examples": []}
                       for key in STAGES}}


def _object(value, allowed, path):
    if not isinstance(value, dict):
        raise ProfileError(path + "必须是对象")
    if set(value) - set(allowed):
        raise ProfileError(path + "包含不支持的字段")


def _text(value, maximum, path):
    if not isinstance(value, str):
        raise ProfileError(path + "必须是文字")
    if len(value) > maximum:
        raise ProfileError(f"{path}最多 {maximum} 字")
    if any(ord(char) < 32 and char not in "\n\r\t" for char in value):
        raise ProfileError(path + "包含无效控制字符")
    if any(0xD800 <= ord(char) <= 0xDFFF for char in value):
        raise ProfileError(path + "包含无效 Unicode 字符")
    return value.strip()


def normalize(raw, *, strict: bool = True) -> dict | None:
    """Writes reject invalid data; corrupt/future stored versions safely fall back."""
    try:
        _object(raw, blank(), "阶段配置")
        if type(raw.get("version", VERSION)) is not int or raw.get("version", VERSION) not in {1, VERSION}:
            raise ProfileError("不支持该阶段配置版本，请勿覆盖未来版本")
        if type(raw.get("enabled", False)) is not bool:
            raise ProfileError("启用阶段卡必须是布尔值")
        out = blank()
        out["enabled"] = raw.get("enabled", False)
        selection = raw.get("selection", "manual")
        if not isinstance(selection, str) or selection not in {"manual", "auto"}:
            raise ProfileError("阶段选择方式无效")
        out["selection"] = selection
        try:
            out["growth_rules"] = stage_growth.rules(raw.get("growth_rules"))
        except ValueError as exc:
            raise ProfileError(str(exc)) from exc
        for field, allowed in (("relationship_kind", {"friendship", "romance"}),
                               ("style_id", STYLES), ("active_stage", STAGES)):
            value = raw.get(field, out[field])
            if not isinstance(value, str) or value not in allowed:
                raise ProfileError(field + "选项无效")
            out[field] = value
        stages = raw.get("stages", {})
        _object(stages, STAGES, "阶段列表")
        for key in STAGES:
            stage = stages.get(key, {})
            _object(stage, out["stages"][key], STAGES[key])
            for field, (label, maximum) in FIELDS.items():
                out["stages"][key][field] = _text(stage.get(field, ""), maximum, STAGES[key] + label)
            boundaries = stage.get("boundaries", [])
            if not isinstance(boundaries, list) or len(boundaries) > 6:
                raise ProfileError(STAGES[key] + "互动边界最多 6 条")
            out["stages"][key]["boundaries"] = [
                line for value in boundaries if (line := _text(value, 120, "互动边界"))]
            examples = stage.get("examples", [])
            if not isinstance(examples, list) or len(examples) > 4:
                raise ProfileError(STAGES[key] + "样例最多 4 条")
            seen = set()
            for example in examples:
                _object(example, {"situation", "user", "her"}, "样例")
                situation = example.get("situation")
                if not isinstance(situation, str) or situation not in SITUATIONS or situation in seen:
                    raise ProfileError("样例情境无效或重复")
                seen.add(situation)
                user = _text(example.get("user", ""), 200, "样例用户话语")
                her = _text(example.get("her", ""), 200, "样例角色话语")
                if bool(user) != bool(her):
                    raise ProfileError("每条样例的用户与角色话语需要一起填写")
                if user:
                    out["stages"][key]["examples"].append({"situation": situation, "user": user, "her": her})
        if len(json.dumps(out, ensure_ascii=False).encode()) > MAX_BYTES:
            raise ProfileError("阶段配置超过 64 KB")
        return out
    except ProfileError:
        if strict:
            raise
        return None


def of(item: dict) -> dict | None:
    return normalize(item.get("stage_profile"), strict=False)


def warnings(item: dict) -> list[str]:
    result = []
    if "stage_profile" in item and of(item) is None:
        result.append("已有阶段配置格式或版本不受支持，聊天使用旧人设；修改前请先备份原配置。")
    body = str(item.get("text") or "") + str(item.get("prompt_text") or "")
    body += json.dumps(item.get("card") or {}, ensure_ascii=False)
    if re.search(r"(?:低|中|高)\s*(?:好感|亲密|阶段)|好感.{0,10}(?:达到|超过|低于|[<>])", body):
        result.append("基础人设可能已有阶段规则。新卡只作增量，请检查重复／矛盾规则；不会自动删除原文。")
    return result


def revision(item: dict) -> str:
    # ASCII escaping also hashes corrupt legacy surrogate data without preventing fallback/editing.
    return hashlib.sha256(json.dumps(item, sort_keys=True, ensure_ascii=True,
                                     separators=(",", ":")).encode()).hexdigest()


def find(persona_id: str) -> dict:
    from . import personas
    if not isinstance(persona_id, str) or not re.fullmatch(r"p_[a-f0-9]{8}", persona_id):
        raise ProfileError("请选择一个独立角色")
    item = next((item for item in personas.items() if item.get("id") == persona_id), None)
    if item is None:
        raise LookupError("角色已不存在，请刷新列表")
    return item


def view(persona_id: str) -> dict:
    from . import personas
    item = copy.deepcopy(find(persona_id))
    return {"persona_id": persona_id, "persona_name": item["name"], "revision": revision(item),
            "profile": of(item) or blank(), "base_prompt": personas.render(item), "warnings": warnings(item),
            "unsupported": "stage_profile" in item and of(item) is None}


def save(persona_id: str, raw: dict, expected_revision: str) -> dict:
    from . import jsonstore, personas
    profile = normalize(raw)
    if not isinstance(expected_revision, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_revision):
        raise ProfileError("保存版本标识无效，请重新加载")
    with jsonstore.lock_for(personas.FILE):
        current = find(persona_id)
        if revision(current) != expected_revision:
            raise RevisionConflict("角色已被其他编辑修改，请取消重载后再编辑；未覆盖新数据")
        # Future schemas may contain fields that this version cannot preserve.
        stored = current.get("stage_profile")
        if isinstance(stored, dict) and type(stored.get("version", VERSION)) is int and stored.get("version", VERSION) > VERSION:
            raise RevisionConflict("已有配置来自未来版本，本版本不能覆盖；请导出备份并使用对应版本")
        data = copy.deepcopy(personas._load())
        item = next(row for row in data["items"] if row.get("id") == persona_id)
        item["stage_profile"] = profile
        jsonstore.dump(personas.FILE, data, indent=2)
        personas._cache = data  # Publish only after durable save; no history/bindings changes.
    return view(persona_id)


def export(persona_id: str) -> dict:
    item = find(persona_id)
    raw = item.get("stage_profile", blank())
    return {"format": FORMAT, "version": ENVELOPE_VERSION, "profile": copy.deepcopy(raw)}


def import_bundle(raw) -> dict:
    _object(raw, {"format", "version", "profile"}, "导入文件")
    if raw.get("format") != FORMAT or type(raw.get("version")) is not int or raw["version"] != ENVELOPE_VERSION:
        raise ProfileError("不是本应用支持的阶段配置文件")
    return normalize(raw.get("profile"))


def render(item: dict, *, mode: str, stage: str | None = None) -> str:
    profile = of(item)
    if not profile or not profile["enabled"] or mode == "work":
        return ""
    key = stage or profile["active_stage"]
    if not isinstance(key, str) or key not in STAGES:
        raise ProfileError("预览阶段无效")
    card = profile["stages"][key]
    style_name, style = STYLES[profile["style_id"]]
    selection = "规则自动" if profile["selection"] == "auto" else "手动固定"
    lines = [f"【角色阶段增量：{STAGES[key]}；{selection}；风格：{style_name}】", GUARD,
             "稳定风格：" + style,
             "关系类型：" + ("朋友／伙伴；高阶段也不自动成为恋爱。" if profile["relationship_kind"] == "friendship"
                            else "允许恋爱风格，但任何亲密互动仍尊重用户意愿和明确边界。")]
    for field, (label, _maximum) in FIELDS.items():
        if card[field]:
            lines.append(label + "：" + card[field])
    if card["boundaries"]:
        lines.append("互动边界：\n" + "\n".join("- " + line for line in card["boundaries"]))
    if card["examples"]:
        lines.append("【当前阶段样例资料：不复制、不当作真实经历】")
        for example in card["examples"]:
            lines.append(f"{SITUATIONS[example['situation']]} · 对方：{example['user']}\n角色：{example['her']}")
    return "\n".join(lines)


def preview(persona_id: str, raw: dict, stage: str, mode: str) -> dict:
    from . import personas
    if not isinstance(stage, str) or stage not in STAGES or not isinstance(mode, str) or mode not in {"work", "hybrid", "companion"}:
        raise ProfileError("预览阶段或模式无效")
    item = copy.deepcopy(find(persona_id))
    item["stage_profile"] = normalize(raw)
    base = personas.render(item)
    overlay = render(item, mode=mode, stage=stage)
    return {"persona_name": item["name"], "stage": stage, "mode": mode,
            "base_prompt": base, "stage_prompt": overlay,
            "combined": base + ("\n\n" + overlay if overlay else ""),
            "examples": item["stage_profile"]["stages"][stage]["examples"] if overlay else [],
            "warnings": warnings(item), "model_called": False,
            "note": "仅展示角色与阶段增量的拼接，不是完整模型请求；未调用模型，不读取真实关系、记忆或聊天历史。"}


def example() -> dict:
    """Original illustrative friendship card; never installs itself on a role."""
    profile = blank()
    profile.update(style_id="tsundere")  # Still disabled until explicitly enabled.
    wording = {
        "low": ("礼貌克制，不擅自装熟。", "使用你，不用亲密昵称。", [
            ("daily", "今天挺冷的", "是有点冷。出门记得多带一件外套。"),
            ("help", "帮我看看报错", "可以。把完整报错和刚才做的步骤给我看看。"),
            ("low_mood", "今天好累", "听起来忙了不少。先休息一下吧，想说的话我会听。"),
            ("disagreement", "我觉得你说得不对", "那我们核对一下。你觉得哪一处不符合实际？")]),
        "medium": ("已有熟悉感，含蓄关心但保留基础声线。", "默认叫你，昵称须先确认。", [
            ("daily", "今天挺冷的", "又忘了看天气？外套带上，我可不想听你回来喊冷。"),
            ("help", "帮我看看报错", "拿来看看。我们先找最早那条错误，别一口气改太多。"),
            ("low_mood", "今天好累", "今天又扛了不少吧。先歇会儿，事情一件一件来。"),
            ("disagreement", "我觉得你说得不对", "你说说理由，我也再检查一遍。争赢没意义，把事情弄明白才算。")]),
        "high": ("更坦诚、更了解对方，但不撒娇模板化，不更换性格。", "沿用用户接受的称呼，不擅自使用恋爱称呼。", [
            ("daily", "今天挺冷的", "外套记得带。嗯，我是在关心你，这次就不绕弯了。"),
            ("help", "帮我看看报错", "来，一起拆。你把刚才改动的地方给我，我先核对错误位置。"),
            ("low_mood", "今天好累", "辛苦了。今天先别逼自己继续，想安静待着也行，我陪你慢慢缓过来。"),
            ("disagreement", "我觉得你说得不对", "我们熟悉归熟悉，也不用迁就我。把你的依据给我，错了我就改。")]),
    }
    for key, (tone, address, examples) in wording.items():
        profile["stages"][key].update(tone=tone, address=address,
            closeness="尊重当前关系与用户接受的亲近程度。", initiative="自然接话；不要求用户持续在线或及时回复。",
            emotion="认真响应当前处境；高关系不等于永远开心。",
            boundaries=["不贬低用户，不因离开或忙碌惩罚关系。", "不把样例、猜测或虚构经历写成真实记忆。"],
            examples=[{"situation": situation, "user": user, "her": her} for situation, user, her in examples])
    return profile
