"""声明式轻 Mod（DeclarativeSmartObject）加载、Schema 校验与素材色板换色。

约定：
1. 每个 Mod 存放于 `data/life_plugins/<mod_id>/object.json`（schema_version = 1）；
2. 统一只使用 `fatigue_delta` 表达消耗/恢复，严禁使用第二套 `energy_cost` 体力池；
3. `cooldown_min` 直接参与 Utility AI 的 `-inf` 门控；
4. 所有加载和执行错误隔离熔断，绝不拖垮主程序。
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import re
import shutil
import sys
from pathlib import Path
from typing import Any

from . import config, life_world_mcp
from .life_world_objects import SmartObject

PLUGINS_DIR = config.DATA_DIR / "life_plugins"

ALLOWED_LOCATIONS: dict[str, str] = {
    "home:desk": "home",
    "home:player_desk": "home",
    "home:sofa": "home",
    "home:bed": "home",
    "home:window": "home",
    "home:balcony": "home",
    "home:shelf": "home",
    # 纯享版「溪畔慢街」公共城镇槽位
    "town:cafe": "town",
    "town:bookstore": "town",
    "town:shop": "town",
    "town:park": "town",
    "town:bottle_cove": "town",
    "town:post_office": "town",
    "town:vinyl_kiosk": "town",
    "town:bulletin": "town",
    "town:ferry_dock": "town",
    "town:neighbor_1": "town",
    "town:neighbor_2": "town",
    "plot:market_stall_1": "town",
    "plot:market_stall_2": "town",
    "plot:plaza_west": "town",
    # 河西灯塔半岛（过西桥）静谧自然与垂钓槽位
    "plot:fishing_pier": "west_peninsula",
    "west:lighthouse": "west_peninsula",
    "west:stargaze_deck": "west_peninsula",
    "west:picnic": "west_peninsula",
    # 东郊「山谷自由领地」沙盒可扩展地块（农田 / 牧场 / 矿洞 / 自由设施 Mod）
    "plot:farm_east": "sandbox",
    "plot:mine_cave": "sandbox",
    "plot:ranch_south": "sandbox",
    "plot:orchard_ne": "sandbox",
    "plot:meadow_east_1": "sandbox",
    "plot:meadow_east_2": "sandbox",
    "sandbox:free": "sandbox",
}

VISUAL_PRESETS: tuple[str, ...] = (
    "stall",
    "cottage",
    "garden",
    "pond",
    "campfire",
    "statue",
    "pet_pen",
)

MOD_SIZES: tuple[str, ...] = ("small", "medium", "large")

_DYNAMIC_PLOT_RE = re.compile(r"^plot:[a-z0-9_]{2,36}$")

ARCHETYPES: tuple[str, ...] = (
    "plot_grid",
    "timed_gather",
    "companion_pet",
    "shop_stall",
)

SPRITE_TAG_CATALOG: tuple[str, ...] = (
    "pet_cat",
    "pet_dog",
    "potted_plant",
    "book_stack",
    "coffee_cup",
    "arcade_cabinet",
    "vinyl_player",
    "notebook",
    "snack_box",
    "desk_toy",
    "crop_patch",
    "fishing_spot",
    "mine_cart",
    "farm_sheep",
    "farm_chicken",
    "gacha_machine",
    "flower_stall",
    "tea_cart",
)

PALETTE_PRESETS: dict[str, tuple[int, int, int]] = {
    "orange_tabby": (229, 146, 71),
    "calico": (217, 123, 67),
    "sea_teal": (91, 181, 207),
    "moss_green": (95, 181, 140),
    "warm_amber": (212, 162, 78),
    "sakura_pink": (226, 142, 168),
}

_VALID_DRIVES = {"fatigue", "curiosity", "social", "env_stimulus"}
_ID_RE = re.compile(r"^[a-z0-9_]{2,48}$")
_VAR_RE = re.compile(r"^[a-z0-9_]{1,32}$")
_DELTA_RE = re.compile(r"^[+-]?\d+(?:\.\d+)?$")


def remap_palette_png(raw_png_bytes: bytes, palette_preset: str) -> bytes:
    """使用预置色板对 16x16/32x32 PNG 像素图标做轻量色调重映射（避免 LLM 从零硬画）。"""
    rgb = PALETTE_PRESETS.get(str(palette_preset or "").strip())
    if not rgb or not raw_png_bytes:
        return raw_png_bytes
    try:
        from PIL import Image
    except ImportError:
        return raw_png_bytes

    try:
        with Image.open(io.BytesIO(raw_png_bytes)) as img:
            rgba = img.convert("RGBA")
            pixels = rgba.load()
            tr, tg, tb = rgb
            for py in range(rgba.height):
                for px in range(rgba.width):
                    r, g, b, a = pixels[px, py]
                    if a == 0:
                        continue
                    lum = (r * 0.299 + g * 0.587 + b * 0.114) / 255.0
                    nr = max(0, min(255, int(r * 0.35 + tr * lum * 0.85)))
                    ng = max(0, min(255, int(g * 0.35 + tg * lum * 0.85)))
                    nb = max(0, min(255, int(b * 0.35 + tb * lum * 0.85)))
                    pixels[px, py] = (nr, ng, nb, a)
            out = io.BytesIO()
            rgba.save(out, format="PNG")
            return out.getvalue()
    except Exception:
        return raw_png_bytes


def validate_object_spec(spec: Any) -> tuple[bool, list[str], dict[str, Any]]:
    errors: list[str] = []
    if not isinstance(spec, dict):
        return False, ["object.json 顶层必须是 JSON 对象"], {}

    if spec.get("schema_version") not in (1, 2):
        errors.append("schema_version 必须为 1 或 2")

    mod_id = str(spec.get("id") or "").strip()
    if not _ID_RE.match(mod_id):
        errors.append("id 仅允许 2~48 位小写字母、数字或下划线")

    name = str(spec.get("name") or "").strip()
    if not name or len(name) > 32:
        errors.append("name 必须为 1~32 字非空名称")

    location = str(spec.get("location") or "").strip()
    is_dynamic_plot = bool(_DYNAMIC_PLOT_RE.match(location))
    if location not in ALLOWED_LOCATIONS and not is_dynamic_plot:
        errors.append(
            "location 必须是合法槽位之一，或使用 plot:<小写标识> 自动落户山谷自由领地沙盒："
            + ", ".join(sorted(ALLOWED_LOCATIONS))
        )

    if "energy_cost" in spec or "energy" in spec:
        errors.append("V2.2 架构已移除第二套体力条 energy/energy_cost，请统一只用 fatigue_delta")

    raw_vars = spec.get("vars")
    clean_vars: dict[str, float | int | str | bool] = {}
    if raw_vars is not None:
        if not isinstance(raw_vars, dict):
            errors.append("vars 必须为键值对象")
        else:
            for k, v in list(raw_vars.items())[:12]:
                ks = str(k).strip()
                if not _VAR_RE.match(ks):
                    errors.append(f"vars 键名不合法：{ks}")
                    continue
                if isinstance(v, (int, float, bool, str)):
                    clean_vars[ks] = v if not isinstance(v, str) else v[:60]
                else:
                    errors.append(f"vars[{ks}] 仅支持基础标量值")

    raw_affs = spec.get("affordances")
    if not isinstance(raw_affs, list) or not (1 <= len(raw_affs) <= 6):
        errors.append("affordances 必须为包含 1~6 个动作的数组")
        raw_affs = []

    clean_affs: list[dict[str, Any]] = []
    seen_aff_ids: set[str] = set()
    for idx, aff in enumerate(raw_affs):
        if not isinstance(aff, dict):
            errors.append(f"affordances[{idx}] 必须是对象")
            continue
        if "energy_cost" in aff:
            errors.append(f"affordances[{idx}] 不允许使用 energy_cost，请改用 fatigue_delta")
        aid = str(aff.get("id") or "").strip()
        if not _ID_RE.match(aid) or aid in seen_aff_ids:
            errors.append(f"affordances[{idx}].id 不合法或重复：{aid}")
            continue
        seen_aff_ids.add(aid)

        label = str(aff.get("label") or "").strip()
        if not label or len(label) > 32:
            errors.append(f"affordances[{idx}].label 必须为 1~32 字")

        try:
            f_delta = float(aff.get("fatigue_delta") if aff.get("fatigue_delta") is not None else 0.02)
        except (TypeError, ValueError):
            errors.append(f"affordances[{idx}].fatigue_delta 必须为数字")
            f_delta = 0.02
        if not (-0.8 <= f_delta <= 0.5):
            errors.append(f"affordances[{idx}].fatigue_delta 需在 [-0.8, 0.5] 范围内")

        try:
            cooldown = float(aff.get("cooldown_min") if aff.get("cooldown_min") is not None else 60.0)
        except (TypeError, ValueError):
            errors.append(f"affordances[{idx}].cooldown_min 必须为数字")
            cooldown = 60.0
        if not (0.0 <= cooldown <= 1440.0):
            errors.append(f"affordances[{idx}].cooldown_min 需在 [0, 1440] 分钟内")

        raw_sat = aff.get("satisfies")
        clean_sat: dict[str, float] = {}
        if isinstance(raw_sat, dict):
            for drive, weight in raw_sat.items():
                ds = str(drive).strip()
                if ds not in _VALID_DRIVES:
                    errors.append(f"affordances[{idx}].satisfies 包含未知驱力轴：{ds}")
                    continue
                try:
                    w = float(weight)
                except (TypeError, ValueError):
                    errors.append(f"affordances[{idx}].satisfies[{ds}] 必须为数字")
                    continue
                clean_sat[ds] = max(-1.0, min(2.0, w))

        raw_eff = aff.get("effects")
        clean_eff: dict[str, float] = {}
        if isinstance(raw_eff, dict):
            for vk, delta_raw in raw_eff.items():
                vks = str(vk).strip()
                ds = str(delta_raw).strip()
                if not _VAR_RE.match(vks) or not _DELTA_RE.match(ds):
                    errors.append(f"affordances[{idx}].effects[{vk}] 仅支持安全数字增量如 '+35' 或 '-10'")
                    continue
                clean_eff[vks] = float(ds)

        mcp_tool = None
        if aff.get("mcp_tool") is not None:
            mt = aff.get("mcp_tool")
            if not isinstance(mt, dict) or not str(mt.get("server_id") or "").strip() or not str(mt.get("tool_name") or "").strip():
                errors.append(f"affordances[{idx}].mcp_tool 需提供 server_id 与 tool_name")
            else:
                mcp_tool = {
                    "server_id": str(mt["server_id"]).strip()[:48],
                    "tool_name": str(mt["tool_name"]).strip()[:64],
                    "arguments": mt.get("arguments") if isinstance(mt.get("arguments"), dict) else {},
                }

        clean_affs.append(
            {
                "id": aid,
                "label": label,
                "satisfies": clean_sat or {"curiosity": 0.35},
                "fatigue_delta": round(f_delta, 4),
                "cooldown_min": round(cooldown, 2),
                "effects": clean_eff,
                "narrative_hint": str(aff.get("narrative_hint") or "")[:160],
                **({"mcp_tool": mcp_tool} if mcp_tool else {}),
            }
        )

    sprite_tag = str(spec.get("sprite_tag") or "").strip()[:32]
    palette_preset = str(spec.get("palette_preset") or "").strip()[:32]
    archetype = str(spec.get("archetype") or "").strip()[:24]
    if archetype and archetype not in ARCHETYPES:
        errors.append(f"archetype 必须是以下之一：{', '.join(ARCHETYPES)}")
        archetype = ""

    raw_gameplay = spec.get("gameplay")
    clean_gameplay: dict[str, Any] = {}
    if isinstance(raw_gameplay, dict):
        if "slots" in raw_gameplay:
            try:
                clean_gameplay["slots"] = max(2, min(12, int(raw_gameplay["slots"])))
            except (TypeError, ValueError):
                clean_gameplay["slots"] = 6
        if raw_gameplay.get("crop_name"):
            clean_gameplay["crop_name"] = str(raw_gameplay["crop_name"]).strip()[:24]
        if raw_gameplay.get("product_name"):
            clean_gameplay["product_name"] = str(raw_gameplay["product_name"]).strip()[:24]
        if raw_gameplay.get("species"):
            clean_gameplay["species"] = str(raw_gameplay["species"]).strip()[:24]
        if raw_gameplay.get("verb"):
            clean_gameplay["verb"] = str(raw_gameplay["verb"]).strip()[:24]
        if raw_gameplay.get("reward_icon"):
            clean_gameplay["reward_icon"] = str(raw_gameplay["reward_icon"]).strip()[:24]
        if "reward_coins" in raw_gameplay:
            try:
                clean_gameplay["reward_coins"] = max(0, min(500, int(raw_gameplay["reward_coins"])))
            except (TypeError, ValueError):
                pass
        if "cost_coins" in raw_gameplay:
            try:
                clean_gameplay["cost_coins"] = max(0, min(500, int(raw_gameplay["cost_coins"])))
            except (TypeError, ValueError):
                pass
        if isinstance(raw_gameplay.get("loot_table"), list):
            clean_loot: list[dict[str, Any]] = []
            for entry in raw_gameplay["loot_table"][:12]:
                if not isinstance(entry, dict) or not str(entry.get("title") or "").strip():
                    continue
                try:
                    weight = max(1, min(1000, int(entry.get("weight") or 20)))
                    coins = max(0, min(500, int(entry.get("coins") or 0)))
                except (TypeError, ValueError):
                    continue
                clean_loot.append(
                    {
                        "id": str(entry.get("id") or f"loot_{len(clean_loot)}")[:32],
                        "title": str(entry["title"]).strip()[:32],
                        "weight": weight,
                        "coins": coins,
                        "icon": str(entry.get("icon") or "whale").strip()[:24],
                        "rarity": str(entry.get("rarity") or "common").strip()[:16],
                        "weather_bonus": str(entry.get("weather_bonus") or "").strip()[:16],
                        "to_bag": bool(entry.get("to_bag", entry.get("rarity") == "rare")),
                    }
                )
            if clean_loot:
                clean_gameplay["loot_table"] = clean_loot

    visual_preset = str(spec.get("visual_preset") or "").strip()[:24]
    size_tag = str(spec.get("size") or "").strip()[:16]
    normalized = {
        "schema_version": int(spec.get("schema_version") or 1),
        "id": mod_id,
        "name": name,
        "enabled": bool(spec.get("enabled", True)),
        "location": location,
        "scene": ALLOWED_LOCATIONS[location] if location in ALLOWED_LOCATIONS else ("sandbox" if is_dynamic_plot else "home"),
        "sprite_tag": sprite_tag if sprite_tag in SPRITE_TAG_CATALOG else "",
        "palette_preset": palette_preset if palette_preset in PALETTE_PRESETS else "",
        "visual_preset": visual_preset if visual_preset in VISUAL_PRESETS else "",
        "size": size_tag if size_tag in MOD_SIZES else "medium",
        "archetype": archetype,
        "gameplay": clean_gameplay,
        "activity_state": str(spec.get("activity_state") or "idle")[:24],
        "vars": clean_vars,
        "affordances": clean_affs,
    }
    return len(errors) == 0, errors, normalized


class DeclarativeSmartObject(SmartObject):
    """由 object.json 声明驱动的同构 SmartObject。"""

    def __init__(self, spec: dict[str, Any], *, plugin_dir: Path | None = None) -> None:
        self.spec = spec
        self.plugin_dir = plugin_dir
        self.object_id = spec["id"]
        self.name = spec["name"]
        self.scene = spec["scene"]
        self.location = spec["location"]
        self.affordances = tuple(spec["affordances"])

    def _current_vars(self, state: dict[str, Any]) -> dict[str, Any]:
        stored = ((state.get("object_vars") or {}).get(self.object_id)) if isinstance(state, dict) else None
        merged = dict(self.spec.get("vars") or {})
        if isinstance(stored, dict):
            merged.update(stored)
        return merged

    async def perceive(self, state: dict[str, Any], *, now_ts: float = 0.0, http_get: Any = None) -> dict[str, Any]:
        return {
            "object_id": self.object_id,
            "location": self.location,
            "vars": self._current_vars(state),
        }

    async def execute(
        self,
        action_id: str,
        state: dict[str, Any],
        *,
        now_ts: float = 0.0,
        allow_llm: bool = True,
        http_get: Any = None,
        http_post: Any = None,
    ) -> dict[str, Any]:
        aff = next((a for a in self.affordances if a["id"] == action_id), None)
        if aff is None:
            raise ValueError(f"Unsupported action: {action_id}")

        cur_vars = self._current_vars(state)
        for vk, delta in (aff.get("effects") or {}).items():
            base = cur_vars.get(vk, 0)
            try:
                cur_vars[vk] = max(0, min(100, round(float(base) + float(delta), 2)))
            except (TypeError, ValueError):
                cur_vars[vk] = delta

        archetype = str(self.spec.get("archetype") or "")
        gp = self.spec.get("gameplay") if isinstance(self.spec.get("gameplay"), dict) else {}
        coins_delta = 0
        loot_item: dict[str, Any] | None = None
        custom_summary = ""
        custom_bubble = ""

        if archetype == "plot_grid":
            slots = int(gp.get("slots") or 6)
            crop_name = str(gp.get("crop_name") or "小草莓")
            raw_stages = str(cur_vars.get("stages") or ("0" * slots))
            stages = [int(ch) if ch.isdigit() else 0 for ch in raw_stages[:slots]]
            while len(stages) < slots:
                stages.append(0)
            if action_id in {"harvest", "harvest_crops"} or all(s >= 3 for s in stages):
                ripe = sum(1 for s in stages if s >= 3)
                if ripe > 0:
                    stages = [0 if s >= 3 else s for s in stages]
                    reward = max(5, int(gp.get("reward_coins") or 22))
                    coins_delta = reward
                    cur_vars["harvest_total"] = int(cur_vars.get("harvest_total") or 0) + ripe
                    loot_item = {
                        "item_id": f"{self.object_id}_crop",
                        "title": f"新鲜{crop_name}",
                        "icon": str(gp.get("reward_icon") or "cake"),
                    }
                    custom_summary = f"在{self.name}收获了 {ripe} 株成熟{crop_name}（+{reward} 贝壳币，已收入新鲜战利品进背包）。"
                    custom_bubble = f"收获了{crop_name}！+{reward}币"
                else:
                    stages = [min(3, s + 1) for s in stages]
                    custom_summary = f"在{self.name}给{crop_name}松土浇水，幼苗又长高了一截。"
                    custom_bubble = f"给{crop_name}浇完水啦~"
            else:
                if all(s == 0 for s in stages):
                    stages = [1 for _ in stages]
                    custom_summary = f"在{self.name}整好 {slots} 块沃土，撒下了{crop_name}种子。"
                    custom_bubble = f"种下 {slots} 格{crop_name}！"
                else:
                    stages = [min(3, s + 1) for s in stages]
                    ripe_now = sum(1 for s in stages if s >= 3)
                    custom_summary = (
                        f"在{self.name}细心浇水照料，{crop_name}已经熟透可以收获啦！"
                        if ripe_now >= slots
                        else f"在{self.name}给{crop_name}浇了水，嫩芽长势正好。"
                    )
                    custom_bubble = f"{crop_name}成熟啦！" if ripe_now >= slots else f"照料{crop_name}中~"
            cur_vars["stages"] = "".join(str(s) for s in stages)

        elif archetype == "timed_gather":
            loot_table = gp.get("loot_table") if isinstance(gp.get("loot_table"), list) else []
            count = int(cur_vars.get("gather_count") or 0) + 1
            cur_vars["gather_count"] = count
            weather = state.get("weather") if isinstance(state, dict) else {}
            w_cond = str((weather or {}).get("condition") or "")
            is_rain = bool((weather or {}).get("is_rain"))
            is_snow = bool((weather or {}).get("is_snow") or w_cond == "snow")
            if loot_table:
                weighted: list[tuple[dict[str, Any], int]] = []
                total_w = 0
                for row in loot_table:
                    w = int(row.get("weight") or 20)
                    bonus = str(row.get("weather_bonus") or "")
                    if (bonus == "rain" and is_rain) or (bonus == "snow" and is_snow) or (bonus and bonus == w_cond):
                        w *= 2
                    weighted.append((row, w))
                    total_w += w
                seed_str = f"{state.get('actor_id', '')}:{self.object_id}:{int(now_ts)}:{count}"
                roll = int(hashlib.sha256(seed_str.encode("utf-8")).hexdigest()[:8], 16) % max(1, total_w)
                picked = weighted[0][0]
                acc = 0
                for row, w in weighted:
                    acc += w
                    if roll < acc:
                        picked = row
                        break
                coins_delta = int(picked.get("coins") or 0)
                if picked.get("to_bag") or picked.get("rarity") == "rare":
                    loot_item = {
                        "item_id": f"{self.object_id}_{picked['id']}",
                        "title": picked["title"],
                        "icon": str(picked.get("icon") or "whale"),
                    }
                verb = str(gp.get("verb") or aff["label"])
                rare_tag = "【稀有！】" if picked.get("rarity") == "rare" else ""
                coin_str = f"，赚了 {coins_delta} 贝壳币" if coins_delta > 0 else ""
                bag_str = "（已收进背包可摆上展柜）" if loot_item else ""
                custom_summary = f"在{self.name}{verb}，收获了{rare_tag}「{picked['title']}」{coin_str}{bag_str}。"
                custom_bubble = f"{rare_tag}获得「{picked['title'][:9]}」！"

        elif archetype == "companion_pet":
            product = str(gp.get("product_name") or "暖心小物")
            reward = max(0, int(gp.get("reward_coins") or 18))
            if action_id in {"collect_produce", "collect"}:
                coins_delta = reward
                cur_vars["collected"] = int(cur_vars.get("collected") or 0) + 1
                loot_item = {
                    "item_id": f"{self.object_id}_prod",
                    "title": product,
                    "icon": str(gp.get("reward_icon") or "whale"),
                }
                custom_summary = f"在{self.name}收获了「{product}」（+{reward} 贝壳币，已收入背包），小家伙开心地蹭了蹭你。"
                custom_bubble = f"收到「{product[:8]}」+{reward}币"
            else:
                cur_vars["affinity"] = min(100, int(cur_vars.get("affinity") or 10) + 8)
                cur_vars["hunger"] = min(100, int(cur_vars.get("hunger") or 50) + 25)
                custom_summary = f"在{self.name}喂食并摸了摸小家伙，好感度涨到了 {cur_vars['affinity']}。"
                custom_bubble = f"{self.name}好开心~"

        elif archetype == "shop_stall":
            cost = max(0, int(gp.get("cost_coins") or 0))
            cur_coins = int((state or {}).get("coins") if (state or {}).get("coins") is not None else 120)
            if cost > 0 and cur_coins < cost:
                custom_summary = f"在{self.name}逛了一圈，还差一点贝壳币（需要 {cost} 币），先攒攒再来。"
                custom_bubble = f"需要 {cost} 贝壳币~"
            else:
                coins_delta = -cost
                loot_table = gp.get("loot_table") if isinstance(gp.get("loot_table"), list) else []
                if loot_table:
                    count = int(cur_vars.get("uses") or 0) + 1
                    cur_vars["uses"] = count
                    idx = int(hashlib.sha256(f"{self.object_id}:{int(now_ts)}:{count}".encode()).hexdigest()[:6], 16) % len(loot_table)
                    picked = loot_table[idx]
                    coins_delta += int(picked.get("coins") or 0)
                    loot_item = {
                        "item_id": f"{self.object_id}_{picked['id']}",
                        "title": picked["title"],
                        "icon": str(picked.get("icon") or "globe"),
                    }
                    custom_summary = f"在{self.name}体验了「{aff['label']}」，抽到了「{picked['title']}」并收入背包！"
                    custom_bubble = f"抽中「{picked['title'][:9]}」！"

        artifact_ref = ""
        mcp_snippet = ""
        mcp_cfg = aff.get("mcp_tool")
        if isinstance(mcp_cfg, dict):
            mcp_res = await life_world_mcp.call_tool(
                mcp_cfg["server_id"],
                mcp_cfg["tool_name"],
                mcp_cfg.get("arguments"),
                http_post=http_post,
                now_ts=now_ts,
            )
            if mcp_res.get("ok"):
                mcp_snippet = " ".join(str(mcp_res.get("text") or "").split())[:90]
                artifact_ref = str(mcp_res.get("artifact_ref") or "")
            else:
                mcp_snippet = str(mcp_res.get("human_note") or "")

        var_desc = "、".join(f"{k}:{v}" for k, v in list(cur_vars.items())[:3])
        base_summary = custom_summary or f"在{self.name}进行了「{aff['label']}」"
        if mcp_snippet:
            summary = f"{base_summary}：{mcp_snippet}"
        elif custom_summary:
            summary = custom_summary
        elif var_desc:
            summary = f"{base_summary}（当前状态 {var_desc}）。"
        else:
            summary = f"{base_summary}。"

        out: dict[str, Any] = {
            "activity_state": str(self.spec.get("activity_state") or "idle"),
            "summary": summary[:160],
            "bubble": (custom_bubble or f"{self.name}：{aff['label']}")[:44],
            "artifact_ref": artifact_ref,
            "var_updates": cur_vars,
            "meta": {
                "mod_id": self.spec["id"],
                "archetype": archetype,
                "sprite_tag": self.spec.get("sprite_tag") or "",
                "palette_preset": self.spec.get("palette_preset") or "",
                "narrative_hint": aff.get("narrative_hint") or "",
            },
        }
        if coins_delta != 0:
            out["coins_delta"] = coins_delta
        if loot_item is not None:
            out["loot_item"] = loot_item
        return out


def load_declarative_objects(
    plugins_dir: Path | None = None,
    *,
    include_disabled: bool = False,
) -> tuple[dict[str, DeclarativeSmartObject], list[dict[str, Any]]]:
    root = Path(plugins_dir) if plugins_dir is not None else Path(PLUGINS_DIR)
    loaded: dict[str, DeclarativeSmartObject] = {}
    errors: list[dict[str, Any]] = []
    if not root.is_dir():
        return loaded, errors

    for sub in sorted(root.iterdir(), key=lambda p: p.name):
        if not sub.is_dir():
            continue
        spec_file = sub / "object.json"
        if not spec_file.is_file():
            continue
        try:
            raw = json.loads(spec_file.read_text(encoding="utf-8"))
        except Exception as exc:  # noqa: BLE001
            errors.append({"dir": sub.name, "errors": [f"JSON 解析失败：{exc}"]})
            continue
        ok, errs, normalized = validate_object_spec(raw)
        if not ok:
            errors.append({"dir": sub.name, "errors": errs})
            continue
        if not include_disabled and not normalized.get("enabled", True):
            continue
        obj = DeclarativeSmartObject(normalized, plugin_dir=sub)
        loaded[obj.object_id] = obj
    return loaded, errors


def toggle_declarative_mod(
    mod_id: str,
    enabled: bool,
    plugins_dir: Path | None = None,
) -> tuple[bool, str, dict[str, Any]]:
    """启用或停用指定声明式 Mod（写回 object.json 的 enabled 字段，保留全部配置）。"""
    mid = str(mod_id or "").strip()
    if not _ID_RE.match(mid):
        return False, "Mod ID 格式无效", {}
    root = (Path(plugins_dir) if plugins_dir is not None else Path(PLUGINS_DIR)).resolve()
    mod_dir = (root / mid).resolve()
    if root not in mod_dir.parents or not mod_dir.is_dir():
        return False, f"未找到已安装的 Mod：{mid}", {}
    spec_file = mod_dir / "object.json"
    if not spec_file.is_file():
        return False, f"Mod 缺少 object.json：{mid}", {}
    try:
        raw = json.loads(spec_file.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return False, f"读取 object.json 失败：{exc}", {}
    if not isinstance(raw, dict):
        return False, "object.json 顶层必须是对象", {}
    raw["enabled"] = bool(enabled)
    ok, errs, normalized = validate_object_spec(raw)
    if not ok:
        return False, "；".join(errs), {}
    spec_file.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    return True, "", normalized


def delete_declarative_mod(
    mod_id: str,
    plugins_dir: Path | None = None,
) -> tuple[bool, str]:
    """安全卸载声明式 Mod（严格校验路径在 PLUGINS_DIR 之内后移除整个 Mod 目录）。"""
    mid = str(mod_id or "").strip()
    if not _ID_RE.match(mid):
        return False, "Mod ID 格式无效"
    root = (Path(plugins_dir) if plugins_dir is not None else Path(PLUGINS_DIR)).resolve()
    mod_dir = (root / mid).resolve()
    if root not in mod_dir.parents or not mod_dir.is_dir():
        return False, f"未找到可卸载的 Mod：{mid}"
    try:
        shutil.rmtree(mod_dir)
    except Exception as exc:  # noqa: BLE001
        return False, f"卸载 Mod 失败：{exc}"
    return True, ""


_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
_MAX_SPRITE_BYTES = 512 * 1024


def _decode_png_data_url(data_url: str) -> tuple[bool, str, bytes]:
    raw = str(data_url or "").strip()
    if not raw:
        return True, "", b""
    prefix = "data:image/png;base64,"
    if not raw.lower().startswith(prefix):
        return False, "自定义贴图仅支持 PNG Data URL（data:image/png;base64,...）", b""
    b64_part = raw[len(prefix) :].strip()
    if len(b64_part) > _MAX_SPRITE_BYTES * 2:
        return False, "自定义 PNG 贴图体积不能超过 512 KiB", b""
    try:
        blob = base64.b64decode(b64_part, validate=True)
    except Exception:
        return False, "自定义 PNG 贴图 Base64 解码失败", b""
    if len(blob) > _MAX_SPRITE_BYTES:
        return False, "自定义 PNG 贴图体积不能超过 512 KiB", b""
    if not blob.startswith(_PNG_MAGIC):
        return False, "上传文件不是合法 PNG 图片", b""
    return True, "", blob


def create_declarative_mod(
    spec: dict[str, Any],
    plugins_dir: Path | None = None,
    *,
    sprite_data_url: str = "",
) -> tuple[bool, list[str], dict[str, Any]]:
    """校验并创建声明式 Mod 目录（data/life_plugins/<id>/object.json），带路径越界防护与可选 PNG 贴图落盘。"""
    ok, errors, normalized = validate_object_spec(spec)
    if not ok:
        return False, errors, {}
    sp_ok, sp_err, sp_bytes = _decode_png_data_url(sprite_data_url)
    if not sp_ok:
        return False, [sp_err], {}
    root = (Path(plugins_dir) if plugins_dir is not None else Path(PLUGINS_DIR)).resolve()
    root.mkdir(parents=True, exist_ok=True)
    mod_dir = (root / normalized["id"]).resolve()
    if root not in mod_dir.parents:
        return False, ["Mod 目录路径非法"], {}
    mod_dir.mkdir(parents=True, exist_ok=True)
    out_file = mod_dir / "object.json"
    out_file.write_text(json.dumps(normalized, ensure_ascii=False, indent=2), encoding="utf-8")
    if sp_bytes:
        (mod_dir / "sprite.png").write_bytes(sp_bytes)
    return True, [], normalized


async def preview_declarative_mod(
    spec: Any,
    state: dict[str, Any] | None = None,
    *,
    now_ts: float = 0.0,
) -> dict[str, Any]:
    """纯内存校验并试跑声明式 Mod 的首个互动动作（不写盘、不改存档）。"""
    ok, errors, normalized = validate_object_spec(spec)
    if not ok:
        return {"ok": False, "errors": errors, "normalized": {}, "sample_result": {}}
    obj = DeclarativeSmartObject(normalized, plugin_dir=None)
    affs = list(obj.affordances or ())
    if not affs:
        return {"ok": True, "errors": [], "normalized": normalized, "sample_result": {}}
    sample_state = dict(state) if isinstance(state, dict) else {"weather": {"condition": "clear", "label": "晴朗"}}
    try:
        res = await obj.execute(
            str(affs[0].get("id") or "interact"),
            sample_state,
            now_ts=float(now_ts or 0.0),
            allow_llm=False,
        )
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "errors": [f"试跑执行出错：{exc}"], "normalized": normalized, "sample_result": {}}
    return {
        "ok": True,
        "errors": [],
        "normalized": normalized,
        "sample_result": {
            "action_id": str(affs[0].get("id") or ""),
            "action_label": str(affs[0].get("label") or ""),
            "summary": str(res.get("summary") or ""),
            "bubble": str(res.get("bubble") or ""),
            "coins_delta": int(res.get("coins_delta") or 0),
            "activity_state": str(res.get("activity_state") or "idle"),
        },
    }


STARTER_MOD_TEMPLATES: tuple[dict[str, Any], ...] = (
    {
        "template_id": "riverside_fishing",
        "title": "灯塔半岛悠闲垂钓",
        "desc": "过西桥来到河西灯塔半岛的木栈桥甩竿钓鱼，下雨天稀有锦鲤概率翻倍，钓到稀有鱼直接进背包！",
        "spec": {
            "schema_version": 2,
            "id": "riverside_fishing",
            "name": "河畔钓鱼栈桥",
            "location": "plot:fishing_pier",
            "archetype": "timed_gather",
            "sprite_tag": "fishing_spot",
            "palette_preset": "sea_teal",
            "gameplay": {
                "verb": "甩竿垂钓",
                "loot_table": [
                    {"id": "stream_carp", "title": "溪畔银鲤", "weight": 50, "coins": 14, "icon": "soda", "rarity": "common"},
                    {"id": "glass_shell", "title": "透蓝琉璃贝", "weight": 30, "coins": 20, "icon": "whale", "rarity": "common"},
                    {"id": "rain_koi", "title": "雨夜金锦鲤", "weight": 15, "coins": 45, "icon": "whale", "rarity": "rare", "weather_bonus": "rain", "to_bag": True},
                    {"id": "drift_compass", "title": "古董青铜罗盘", "weight": 8, "coins": 35, "icon": "globe", "rarity": "rare", "to_bag": True},
                ],
            },
            "affordances": [
                {"id": "cast_line", "label": "甩竿钓鱼", "satisfies": {"curiosity": 0.65, "env_stimulus": 0.4}, "fatigue_delta": 0.04, "cooldown_min": 15, "narrative_hint": "听着溪水声等鱼漂抖动，下雨天锦鲤特别爱上钩。"},
            ],
        },
    },
    {
        "template_id": "east_berry_farm",
        "title": "山谷星露草莓菜园",
        "desc": "在东郊山谷自由领地开垦 6 格沃土，支持播种 → 浇水成长 → 收获草莓，还能在沙盒建造模式自由挪位置！",
        "spec": {
            "schema_version": 2,
            "id": "east_berry_farm",
            "name": "东坡草莓菜园",
            "location": "plot:farm_east",
            "archetype": "plot_grid",
            "sprite_tag": "crop_patch",
            "palette_preset": "moss_green",
            "vars": {"stages": "111000"},
            "gameplay": {
                "slots": 6,
                "crop_name": "星露草莓",
                "reward_coins": 28,
                "reward_icon": "cake",
            },
            "affordances": [
                {"id": "plant_water", "label": "播种 / 浇水照料", "satisfies": {"env_stimulus": 0.55}, "fatigue_delta": 0.05, "cooldown_min": 5, "narrative_hint": "清晨露水还没干的时候给草莓苗浇水最舒服。"},
                {"id": "harvest", "label": "收获成熟草莓", "satisfies": {"curiosity": 0.45, "social": 0.25}, "fatigue_delta": 0.03, "cooldown_min": 5, "narrative_hint": "满篮红彤彤的草莓拿回去做草莓蛋糕。"},
            ],
        },
    },
    {
        "template_id": "north_crystal_mine",
        "title": "山谷北崖水晶矿洞",
        "desc": "探索山谷自由领地北面山崖的天然矿口，挥镐采集暖阳石英、深海蓝晶与星尘原石！",
        "spec": {
            "schema_version": 2,
            "id": "north_crystal_mine",
            "name": "北崖水晶矿洞",
            "location": "plot:mine_cave",
            "archetype": "timed_gather",
            "sprite_tag": "mine_cart",
            "palette_preset": "warm_amber",
            "gameplay": {
                "verb": "挥镐探矿",
                "loot_table": [
                    {"id": "warm_quartz", "title": "暖阳石英石", "weight": 55, "coins": 16, "icon": "candle", "rarity": "common"},
                    {"id": "sea_crystal", "title": "深海蓝水晶", "weight": 22, "coins": 42, "icon": "globe", "rarity": "rare", "to_bag": True},
                    {"id": "snow_opal", "title": "霜雪欧泊石", "weight": 12, "coins": 55, "icon": "whale", "rarity": "rare", "weather_bonus": "snow", "to_bag": True},
                ],
            },
            "affordances": [
                {"id": "mine_ore", "label": "进矿洞敲矿石", "satisfies": {"curiosity": 0.75}, "fatigue_delta": 0.08, "cooldown_min": 20, "narrative_hint": "矿洞里回声清脆，偶尔能敲出蓝汪汪的水晶簇。"},
            ],
        },
    },
    {
        "template_id": "south_cloud_ranch",
        "title": "山谷云朵小羊牧场",
        "desc": "在山谷自由领地放牧慢悠悠的像素云朵小羊，可自由围栅栏、铺石板路、喂草收羊毛！",
        "spec": {
            "schema_version": 2,
            "id": "south_cloud_ranch",
            "name": "南麓云朵牧场",
            "location": "plot:ranch_south",
            "archetype": "companion_pet",
            "sprite_tag": "farm_sheep",
            "palette_preset": "sakura_pink",
            "vars": {"hunger": 65, "affinity": 20},
            "gameplay": {
                "species": "sheep",
                "product_name": "云朵软羊毛",
                "reward_coins": 24,
                "reward_icon": "whale",
            },
            "affordances": [
                {"id": "feed_pet", "label": "喂草摸摸小羊", "satisfies": {"social": 0.65}, "fatigue_delta": -0.05, "cooldown_min": 15, "narrative_hint": "小羊软绵绵像一团刚晒过太阳的云。"},
                {"id": "collect_produce", "label": "收集云朵羊毛", "satisfies": {"curiosity": 0.35}, "fatigue_delta": 0.03, "cooldown_min": 30, "narrative_hint": "蓬松软羊毛卖给杂货铺很抢手。"},
            ],
        },
    },
)


def list_starter_templates(plugins_dir: Path | None = None) -> list[dict[str, Any]]:
    loaded, _ = load_declarative_objects(plugins_dir, include_disabled=True)
    out: list[dict[str, Any]] = []
    for tpl in STARTER_MOD_TEMPLATES:
        mod_id = tpl["spec"]["id"]
        obj = loaded.get(mod_id)
        out.append(
            {
                "template_id": tpl["template_id"],
                "mod_id": mod_id,
                "title": tpl["title"],
                "desc": tpl["desc"],
                "location": tpl["spec"]["location"],
                "archetype": tpl["spec"]["archetype"],
                "sprite_tag": str(tpl["spec"].get("sprite_tag") or ""),
                "palette_preset": str(tpl["spec"].get("palette_preset") or ""),
                "action_labels": [str(a.get("label") or "") for a in (tpl["spec"].get("affordances") or []) if a.get("label")],
                "installed": obj is not None,
                "enabled": bool(obj.spec.get("enabled", True)) if obj is not None else False,
            }
        )
    return out


def install_starter_template(
    template_id: str,
    plugins_dir: Path | None = None,
) -> tuple[bool, list[str], dict[str, Any]]:
    tpl = next((t for t in STARTER_MOD_TEMPLATES if t["template_id"] == template_id), None)
    if tpl is None:
        return False, [f"未找到官方示例模板：{template_id}"], {}
    return create_declarative_mod(tpl["spec"], plugins_dir=plugins_dir)


def _cli_main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Validate life_world declarative SmartObject specs.")
    parser.add_argument("--validate", required=True, help="Path to object.json or plugin directory")
    args = parser.parse_args(argv)
    target = Path(args.validate)
    if target.is_dir():
        target = target / "object.json"
    if not target.is_file():
        print(json.dumps({"ok": False, "errors": [f"未找到文件：{target}"]}, ensure_ascii=False))
        return 1
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        print(json.dumps({"ok": False, "errors": [f"JSON 解析失败：{exc}"]}, ensure_ascii=False))
        return 1
    ok, errs, norm = validate_object_spec(raw)
    print(json.dumps({"ok": ok, "errors": errs, "normalized": norm if ok else {}}, ensure_ascii=False, indent=2))
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(_cli_main())
