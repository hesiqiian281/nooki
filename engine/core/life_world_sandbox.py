"""山谷自由领地（64×44 沙盒）纯规划内核：
- 零数据库 / 零网络 / 零副作用纯函数，便于单测与事件重放；
- 统一管理蓝图、默认预设、碰撞校验、自动选址、BFS 连路与建造操作计算。
"""
from __future__ import annotations

from collections import deque
from typing import Any

SANDBOX_COLS = 64
SANDBOX_ROWS = 44
SANDBOX_BUILD_X0 = 4
SANDBOX_BUILD_X1 = 55
SANDBOX_BUILD_Y0 = 9
SANDBOX_BUILD_Y1 = 35
SANDBOX_TILES = ("dirt", "cobble", "wood", "flower", "pond")
SANDBOX_FENCES = ("wood", "hedge")

SANDBOX_BLUEPRINTS: dict[str, dict[str, Any]] = {
    # 9 HD Countryside Buildings & Garden Structures (Full 4-way S/E/N/W sprites!)
    "cottage": {"w": 4, "h": 4, "label": "田园小木屋", "palette": "warm_amber", "category": "building", "dir4": True},
    "greenhouse_shed": {"w": 4, "h": 4, "label": "玻璃花棚", "palette": "moss_green", "category": "building", "dir4": True},
    "onsen_pavilion": {"w": 4, "h": 4, "label": "露天温泉亭", "palette": "sea_teal", "category": "building", "dir4": True},
    "windmill": {"w": 3, "h": 4, "label": "田园风车", "palette": "orange_tabby", "category": "building", "dir4": True},
    "gazebo": {"w": 4, "h": 3, "label": "观星凉亭", "palette": "warm_amber", "category": "building", "dir4": True},
    "campfire_camp": {"w": 3, "h": 3, "label": "露营篝火", "palette": "orange_tabby", "category": "building", "dir4": True},
    "stall": {"w": 3, "h": 3, "label": "自由小摊", "palette": "sakura_pink", "category": "building", "dir4": True},
    "wishing_well": {"w": 2, "h": 2, "label": "许愿石井", "palette": "sea_teal", "category": "building", "dir4": True},
    "rose_pergola": {"w": 3, "h": 2, "label": "玫瑰花架门", "palette": "sakura_pink", "category": "building", "dir4": True, "swap_footprint": True},
    # 10 Shared HD Courtyard Props (5 directional 4-way + 5 symmetrical flipX)
    "prop_bench": {"w": 2, "h": 1, "label": "庭院木长椅", "palette": "warm_amber", "category": "prop", "dir4": True, "swap_footprint": True},
    "prop_lantern": {"w": 1, "h": 1, "label": "花园灯柱", "palette": "warm_amber", "category": "prop", "dir4": False},
    "prop_hydrangea": {"w": 1, "h": 1, "label": "蓝绣球木桶", "palette": "sea_teal", "category": "prop", "dir4": False},
    "prop_easel": {"w": 1, "h": 1, "label": "写生画架", "palette": "warm_amber", "category": "prop", "dir4": True},
    "prop_camp_chair": {"w": 1, "h": 1, "label": "帆布露营椅", "palette": "warm_amber", "category": "prop", "dir4": True},
    "prop_guitar_stump": {"w": 1, "h": 1, "label": "吉他树桩", "palette": "orange_tabby", "category": "prop", "dir4": True},
    "prop_mailbox": {"w": 1, "h": 1, "label": "蓝木邮筒", "palette": "sea_teal", "category": "prop", "dir4": True},
    "prop_flower_pot": {"w": 1, "h": 1, "label": "野花陶盆", "palette": "sakura_pink", "category": "prop", "dir4": False},
    "prop_blossom_shrub": {"w": 1, "h": 1, "label": "白花灌木丛", "palette": "moss_green", "category": "prop", "dir4": False},
    "prop_mushroom_stump": {"w": 1, "h": 1, "label": "蘑菇小树桩", "palette": "moss_green", "category": "prop", "dir4": False},
}


def is_sandbox_entry_protected(tx: int, ty: int) -> bool:
    return tx <= 6 and 14 <= ty <= 18


_is_sandbox_entry_protected = is_sandbox_entry_protected


def default_sandbox_state(preset: str = "wild_valley") -> dict[str, Any]:
    """生成确定性的「山谷自由领地」沙盒布局预设（0 随机，可完整事件重放）。"""
    p = str(preset or "wild_valley").strip()
    tiles: dict[str, str] = {}
    fences: dict[str, str] = {}
    structures: list[dict[str, Any]] = []
    mod_placements: dict[str, dict[str, int]] = {}

    if p == "blank_meadow":
        for x in range(4, 9):
            tiles[f"{x},16"] = "dirt"
        return {
            "preset": "blank_meadow",
            "tiles": tiles,
            "fences": fences,
            "structures": structures,
            "mod_placements": mod_placements,
        }

    if p == "pastoral_farm":
        for x in range(4, 42):
            tiles[f"{x},16"] = "cobble"
            tiles[f"{x},17"] = "cobble"
        for y in range(10, 29):
            tiles[f"16,{y}"] = "dirt"
            tiles[f"31,{y}"] = "cobble"
        for y in range(21, 25):
            for x in range(8, 13):
                tiles[f"{x},{y}"] = "flower"
        for x in range(18, 28):
            fences[f"{x},9"] = "wood"
            if x != 22 and x != 23:
                fences[f"{x},19"] = "wood"
        structures.append(
            {"sid": "st_windmill_1", "blueprint": "windmill", "name": "山谷风车", "tx": 9, "ty": 10, "w": 3, "h": 4, "palette": "orange_tabby"}
        )
        structures.append(
            {"sid": "st_greenhouse_1", "blueprint": "greenhouse_shed", "name": "阳光育苗棚", "tx": 34, "ty": 10, "w": 4, "h": 4, "palette": "moss_green"}
        )
        structures.append(
            {"sid": "st_well_1", "blueprint": "wishing_well", "name": "田园许愿井", "tx": 22, "ty": 12, "w": 2, "h": 2, "palette": "sea_teal"}
        )
        return {
            "preset": "pastoral_farm",
            "tiles": tiles,
            "fences": fences,
            "structures": structures,
            "mod_placements": mod_placements,
        }

    if p == "forest_onsen":
        for x in range(4, 38):
            tiles[f"{x},16"] = "wood"
        for y in range(10, 27):
            tiles[f"18,{y}"] = "wood"
        for y in range(20, 25):
            for x in range(22, 28):
                tiles[f"{x},{y}"] = "pond"
        for x in range(10, 16):
            tiles[f"{x},20"] = "flower"
            tiles[f"{x},21"] = "flower"
        for x in range(9, 34):
            fences[f"{x},9"] = "hedge"
        structures.append(
            {"sid": "st_onsen_1", "blueprint": "onsen_pavilion", "name": "松林露天温泉", "tx": 22, "ty": 11, "w": 4, "h": 4, "palette": "sea_teal"}
        )
        structures.append(
            {"sid": "st_gazebo_1", "blueprint": "gazebo", "name": "听风凉亭", "tx": 11, "ty": 11, "w": 4, "h": 3, "palette": "warm_amber"}
        )
        structures.append(
            {"sid": "st_camp_1", "blueprint": "campfire_camp", "name": "林间营火", "tx": 31, "ty": 20, "w": 3, "h": 3, "palette": "orange_tabby"}
        )
        return {
            "preset": "forest_onsen",
            "tiles": tiles,
            "fences": fences,
            "structures": structures,
            "mod_placements": mod_placements,
        }

    # Default: "wild_valley" — inviting 64x44 starter valley with huge open plains to expand!
    for x in range(4, 32):
        tiles[f"{x},16"] = "dirt"
    for y in range(14, 17):
        tiles[f"11,{y}"] = "dirt"
    for y in range(9, 16):
        tiles[f"31,{y}"] = "dirt"
    for x in range(9, 14):
        tiles[f"{x},20"] = "flower"
    for y in range(22, 26):
        for x in range(13, 18):
            tiles[f"{x},{y}"] = "pond"
    structures.append(
        {"sid": "st_starter_cottage", "blueprint": "cottage", "name": "山谷小木屋", "tx": 9, "ty": 10, "w": 4, "h": 4, "palette": "warm_amber"}
    )
    return {
        "preset": "wild_valley",
        "tiles": tiles,
        "fences": fences,
        "structures": structures,
        "mod_placements": mod_placements,
    }


def _sandbox_rects(sb: dict[str, Any], *, skip_sid: str = "", skip_mod: str = "") -> list[tuple[int, int, int, int]]:
    rects: list[tuple[int, int, int, int]] = []
    for row in sb.get("structures") or []:
        if not isinstance(row, dict) or str(row.get("sid") or "") == skip_sid:
            continue
        rects.append((int(row.get("tx", 0)), int(row.get("ty", 0)), int(row.get("w", 3)), int(row.get("h", 3))))
    for mid, mp in (sb.get("mod_placements") or {}).items():
        if str(mid) == skip_mod or not isinstance(mp, dict):
            continue
        rects.append((int(mp.get("tx", 0)), int(mp.get("ty", 0)), int(mp.get("w", 4)), int(mp.get("h", 4))))
    return rects


def _sandbox_rect_valid(
    sb: dict[str, Any],
    tx: int,
    ty: int,
    w: int,
    h: int,
    *,
    skip_sid: str = "",
    skip_mod: str = "",
) -> tuple[bool, str]:
    if tx < SANDBOX_BUILD_X0 or ty < SANDBOX_BUILD_Y0 or (tx + w - 1) > SANDBOX_BUILD_X1 or (ty + h) > SANDBOX_BUILD_Y1:
        return False, "超出山谷可建造平原范围（需在围界内并留出前方门道）"
    # Never overlap protected West Archway entrance corridor (tx <= 6, ty 14..18)
    for x in range(tx, tx + w):
        for y in range(ty, ty + h + 1):
            if is_sandbox_entry_protected(x, y):
                return False, "入口拱门通道受保护，不能在此放置建筑"
    # Check overlap against existing structures & mod placements (with 1-tile vertical doorway clearance)
    for rx, ry, rw, rh in _sandbox_rects(sb, skip_sid=skip_sid, skip_mod=skip_mod):
        if tx < rx + rw and tx + w > rx and ty < ry + rh + 1 and ty + h + 1 > ry:
            return False, "与已有建筑或设施重叠，请换一块空地"
    return True, ""


def _sandbox_find_auto_spot(sb: dict[str, Any], w: int, h: int, zone: str = "auto") -> tuple[int, int] | None:
    y_range = range(SANDBOX_BUILD_Y0 + 1, SANDBOX_BUILD_Y1 - h)
    x_range = range(SANDBOX_BUILD_X0 + 2, SANDBOX_BUILD_X1 - w + 1)
    if zone == "north":
        y_range = range(SANDBOX_BUILD_Y0 + 1, min(14, SANDBOX_BUILD_Y1 - h))
    elif zone == "south":
        y_range = range(17, SANDBOX_BUILD_Y1 - h)
    elif zone == "east":
        x_range = range(22, SANDBOX_BUILD_X1 - w + 1)
    for ty in y_range:
        for tx in x_range:
            ok, _ = _sandbox_rect_valid(sb, tx, ty, w, h)
            if ok:
                return tx, ty
    for ty in range(SANDBOX_BUILD_Y0 + 1, SANDBOX_BUILD_Y1 - h):
        for tx in range(SANDBOX_BUILD_X0 + 1, SANDBOX_BUILD_X1 - w + 1):
            ok, _ = _sandbox_rect_valid(sb, tx, ty, w, h)
            if ok:
                return tx, ty
    return None


def _sandbox_bfs_path(sb: dict[str, Any], start: tuple[int, int], goal: tuple[int, int]) -> list[tuple[int, int]]:
    blocked: set[tuple[int, int]] = set()
    for rx, ry, rw, rh in _sandbox_rects(sb):
        for y in range(ry, ry + rh):
            for x in range(rx, rx + rw):
                blocked.add((x, y))
    for fk in (sb.get("fences") or {}).keys():
        parts = str(fk).split(",")
        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
            blocked.add((int(parts[0]), int(parts[1])))
    blocked.discard(start)
    blocked.discard(goal)

    q: deque[tuple[int, int]] = deque([start])
    parent: dict[tuple[int, int], tuple[int, int] | None] = {start: None}
    while q:
        cx, cy = q.popleft()
        if (cx, cy) == goal:
            break
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = cx + dx, cy + dy
            if not (SANDBOX_BUILD_X0 <= nx <= SANDBOX_BUILD_X1 and SANDBOX_BUILD_Y0 <= ny <= SANDBOX_BUILD_Y1):
                continue
            if (nx, ny) in blocked or (nx, ny) in parent:
                continue
            parent[(nx, ny)] = (cx, cy)
            q.append((nx, ny))
    if goal not in parent:
        return []
    path: list[tuple[int, int]] = []
    cur: tuple[int, int] | None = goal
    while cur is not None:
        path.append(cur)
        cur = parent[cur]
    path.reverse()
    return path


def compute_sandbox_op(
    raw_sb: dict[str, Any] | None,
    op: str,
    payload: dict[str, Any] | None,
    now_ts: float,
) -> dict[str, Any]:
    """纯函数计算一次沙盒建造/规划结果；返回 {'ok', 'changed', 'op', 'sandbox', 'summary', 'error'}。"""
    data = payload if isinstance(payload, dict) else {}
    src_sb = raw_sb if isinstance(raw_sb, dict) else default_sandbox_state()
    sb: dict[str, Any] = {
        "preset": str(src_sb.get("preset") or "wild_valley"),
        "tiles": dict(src_sb.get("tiles") or {}),
        "fences": dict(src_sb.get("fences") or {}),
        "structures": [dict(r) for r in (src_sb.get("structures") or []) if isinstance(r, dict)],
        "mod_placements": {str(k): dict(v) for k, v in (src_sb.get("mod_placements") or {}).items() if isinstance(v, dict)},
    }

    op_name = str(op or "").strip()
    summary = ""

    if op_name == "paint_tiles":
        tile = str(data.get("tile") or "grass").strip()
        if tile not in SANDBOX_TILES and tile not in ("grass", ""):
            return {"ok": False, "error": f"不支持的地表笔刷：{tile}"}
        cells = data.get("cells")
        if not isinstance(cells, list) or not cells:
            return {"ok": False, "error": "缺少要绘制的格子坐标"}
        changed = 0
        for cell in cells[:160]:
            if not (isinstance(cell, (list, tuple)) and len(cell) == 2):
                continue
            try:
                tx, ty = int(cell[0]), int(cell[1])
            except (TypeError, ValueError):
                continue
            if not (SANDBOX_BUILD_X0 <= tx <= SANDBOX_BUILD_X1 and SANDBOX_BUILD_Y0 <= ty <= SANDBOX_BUILD_Y1):
                continue
            if tile == "pond" and is_sandbox_entry_protected(tx, ty):
                continue
            key = f"{tx},{ty}"
            if tile in ("grass", ""):
                if key in sb["tiles"]:
                    del sb["tiles"][key]
                    changed += 1
            else:
                if sb["tiles"].get(key) != tile:
                    sb["tiles"][key] = tile
                    changed += 1
        if changed == 0:
            return {"ok": True, "changed": 0}
        if len(sb["tiles"]) > 1800:
            return {"ok": False, "error": "地表铺装数量达到上限"}

    elif op_name == "paint_fences":
        style = str(data.get("style") or "none").strip()
        if style not in SANDBOX_FENCES and style not in ("none", ""):
            return {"ok": False, "error": f"不支持的围栏样式：{style}"}
        cells = data.get("cells")
        if not isinstance(cells, list) or not cells:
            return {"ok": False, "error": "缺少围栏坐标"}
        rects = _sandbox_rects(sb)
        changed = 0
        for cell in cells[:160]:
            if not (isinstance(cell, (list, tuple)) and len(cell) == 2):
                continue
            try:
                tx, ty = int(cell[0]), int(cell[1])
            except (TypeError, ValueError):
                continue
            if not (SANDBOX_BUILD_X0 <= tx <= SANDBOX_BUILD_X1 and SANDBOX_BUILD_Y0 <= ty <= SANDBOX_BUILD_Y1):
                continue
            key = f"{tx},{ty}"
            if style in ("none", ""):
                if key in sb["fences"]:
                    del sb["fences"][key]
                    changed += 1
                continue
            if is_sandbox_entry_protected(tx, ty):
                continue
            if any(rx <= tx < rx + rw and ry <= ty < ry + rh for rx, ry, rw, rh in rects):
                continue
            if sb["fences"].get(key) != style:
                sb["fences"][key] = style
                changed += 1
        if changed == 0:
            return {"ok": True, "changed": 0}

    elif op_name == "place_structure":
        bp_key = str(data.get("blueprint") or "cottage").strip()
        bp = SANDBOX_BLUEPRINTS.get(bp_key)
        if bp is None:
            return {"ok": False, "error": f"未知建筑蓝图：{bp_key}"}
        if len(sb["structures"]) >= 48:
            return {"ok": False, "error": "山谷领地最多可摆放 48 座建筑与庭院摆件"}
        has_dir4 = bool(bp.get("dir4"))
        flip_x = bool(data.get("flipX", False))
        try:
            raw_rot = int(data.get("rot") or 0) % 360
        except (TypeError, ValueError):
            raw_rot = 0
        rot = raw_rot if (has_dir4 and raw_rot in (0, 90, 180, 270)) else 0
        if rot:
            flip_x = False
        base_w, base_h = int(bp["w"]), int(bp["h"])
        swap_fp = bool(bp.get("swap_footprint")) and rot in (90, 270)
        w, h = (base_h, base_w) if swap_fp else (base_w, base_h)
        if data.get("tx") == "auto" or data.get("tx") is None or data.get("ty") is None:
            spot = _sandbox_find_auto_spot(sb, w, h, zone=str(data.get("zone") or "auto"))
            if spot is None:
                return {"ok": False, "error": "山谷里暂时没有足够的空地放下这座建筑"}
            tx, ty = spot
        else:
            try:
                tx, ty = int(data["tx"]), int(data["ty"])
            except (TypeError, ValueError):
                return {"ok": False, "error": "建筑坐标无效"}
            ok, err_msg = _sandbox_rect_valid(sb, tx, ty, w, h)
            if not ok:
                return {"ok": False, "error": err_msg}
        name = " ".join(str(data.get("name") or bp["label"]).split())[:24] or bp["label"]
        palette = str(data.get("palette") or bp["palette"]).strip()[:24]
        sid = str(data.get("sid") or f"st_{bp_key}_{int(now_ts * 1000) % 1000000}")[:40]
        for x in range(tx, tx + w):
            for y in range(ty, ty + h):
                sb["fences"].pop(f"{x},{y}", None)
        entry: dict[str, Any] = {
            "sid": sid,
            "blueprint": bp_key,
            "name": name,
            "tx": tx,
            "ty": ty,
            "w": w,
            "h": h,
            "palette": palette,
            "placed_at": round(float(now_ts), 2),
        }
        if flip_x:
            entry["flipX"] = True
        if rot:
            entry["rot"] = rot
        sb["structures"].append(entry)
        summary = f"在山谷自由领地建起了一座「{name}」。"

    elif op_name == "rotate_structure":
        sid = str(data.get("sid") or "").strip()
        target = next((r for r in sb["structures"] if r.get("sid") == sid), None)
        if target is None:
            return {"ok": False, "error": "未找到要翻转/旋转的建筑"}
        bp = SANDBOX_BLUEPRINTS.get(str(target.get("blueprint") or "")) or {}
        has_dir4 = bool(bp.get("dir4"))
        cur_flip = bool(target.get("flipX", False))
        cur_rot = int(target.get("rot") or 0) % 360
        if has_dir4:
            next_rot = (cur_rot + 90) % 360
            next_flip = False
        else:
            next_flip, next_rot = (not cur_flip), 0
        base_w = int(bp.get("w") or target.get("w") or 3)
        base_h = int(bp.get("h") or target.get("h") or 3)
        swap_fp = bool(bp.get("swap_footprint")) and next_rot in (90, 270)
        new_w, new_h = (base_h, base_w) if swap_fp else (base_w, base_h)
        tx, ty = int(target["tx"]), int(target["ty"])
        ok, err_msg = _sandbox_rect_valid(sb, tx, ty, new_w, new_h, skip_sid=sid)
        if not ok:
            return {"ok": False, "error": err_msg or "旋转后空间不足，请先挪到空旷处再转"}
        target["w"] = new_w
        target["h"] = new_h
        if next_flip:
            target["flipX"] = True
        else:
            target.pop("flipX", None)
        if next_rot:
            target["rot"] = next_rot
        else:
            target.pop("rot", None)
        for x in range(tx, tx + new_w):
            for y in range(ty, ty + new_h):
                sb["fences"].pop(f"{x},{y}", None)
        summary = f"调整了「{target.get('name', '建筑')}」的朝向。"

    elif op_name == "move_structure":
        sid = str(data.get("sid") or "").strip()
        target = next((r for r in sb["structures"] if r.get("sid") == sid), None)
        if target is None:
            return {"ok": False, "error": "未找到要移动的建筑"}
        try:
            tx, ty = int(data["tx"]), int(data["ty"])
        except (TypeError, ValueError, KeyError):
            return {"ok": False, "error": "目标坐标无效"}
        ok, err_msg = _sandbox_rect_valid(sb, tx, ty, int(target["w"]), int(target["h"]), skip_sid=sid)
        if not ok:
            return {"ok": False, "error": err_msg}
        target["tx"] = tx
        target["ty"] = ty
        for x in range(tx, tx + int(target["w"])):
            for y in range(ty, ty + int(target["h"])):
                sb["fences"].pop(f"{x},{y}", None)
        summary = f"把山谷里的「{target.get('name', '建筑')}」挪到了新位置。"

    elif op_name == "remove_structure":
        sid = str(data.get("sid") or "").strip()
        before = len(sb["structures"])
        removed = next((r for r in sb["structures"] if r.get("sid") == sid), None)
        sb["structures"] = [r for r in sb["structures"] if r.get("sid") != sid]
        if len(sb["structures"]) == before:
            return {"ok": False, "error": "未找到要拆除的建筑"}
        summary = f"收起了山谷里的「{(removed or {}).get('name', '建筑')}」。"

    elif op_name == "move_mod":
        mod_id = str(data.get("mod_id") or "").strip()[:48]
        if not mod_id:
            return {"ok": False, "error": "缺少 Mod ID"}
        try:
            tx = int(data["tx"])
            ty = int(data["ty"])
            w = max(2, min(10, int(data.get("w") or 4)))
            h = max(2, min(10, int(data.get("h") or 4)))
        except (TypeError, ValueError, KeyError):
            return {"ok": False, "error": "Mod 目标坐标或尺寸无效"}
        ok, err_msg = _sandbox_rect_valid(sb, tx, ty, w, h, skip_mod=mod_id)
        if not ok:
            return {"ok": False, "error": err_msg}
        sb["mod_placements"][mod_id] = {"tx": tx, "ty": ty, "w": w, "h": h}
        summary = f"重新规划了山谷设施（{mod_id}）的摆放位置。"

    elif op_name == "remove_mod":
        mod_id = str(data.get("mod_id") or "").strip()[:48]
        if not mod_id:
            return {"ok": False, "error": "缺少 Mod ID"}
        sb["mod_placements"].pop(mod_id, None)
        summary = f"清理了山谷设施（{mod_id}）的摆放位置。"

    elif op_name == "connect_path":
        style = str(data.get("style") or "cobble").strip()
        if style not in ("dirt", "cobble", "wood"):
            style = "cobble"
        src = data.get("from", "entrance")
        if src == "entrance":
            start_pt = (4, 16)
        elif isinstance(src, (list, tuple)) and len(src) == 2:
            start_pt = (int(src[0]), int(src[1]))
        else:
            return {"ok": False, "error": "起点坐标无效"}
        dst = data.get("to")
        goal_pt: tuple[int, int] | None = None
        if isinstance(dst, str):
            st_row = next((r for r in sb["structures"] if r.get("sid") == dst), None)
            if st_row:
                goal_pt = (int(st_row["tx"]) + int(st_row["w"]) // 2, int(st_row["ty"]) + int(st_row["h"]))
            elif dst in sb["mod_placements"]:
                mp = sb["mod_placements"][dst]
                goal_pt = (int(mp["tx"]) + int(mp["w"]) // 2, int(mp["ty"]) + int(mp["h"]))
        elif isinstance(dst, (list, tuple)) and len(dst) == 2:
            goal_pt = (int(dst[0]), int(dst[1]))
        if goal_pt is None:
            return {"ok": False, "error": "未找到连路目标建筑或坐标"}
        path = _sandbox_bfs_path(sb, start_pt, goal_pt)
        if not path:
            return {"ok": False, "error": "未能找到连通路径，请检查是否被建筑或围栏挡住"}
        for px0, py0 in path:
            sb["tiles"][f"{px0},{py0}"] = style
        summary = "在山谷自由领地自动铺设了一条蜿蜒小路。"

    elif op_name == "surround_fence":
        style = str(data.get("style") or "wood").strip()
        if style not in SANDBOX_FENCES:
            style = "wood"
        target_id = str(data.get("target") or "").strip()
        rect: tuple[int, int, int, int] | None = None
        st_row = next((r for r in sb["structures"] if r.get("sid") == target_id), None)
        if st_row:
            rect = (int(st_row["tx"]), int(st_row["ty"]), int(st_row["w"]), int(st_row["h"]))
        elif target_id in sb["mod_placements"]:
            mp = sb["mod_placements"][target_id]
            rect = (int(mp["tx"]), int(mp["ty"]), int(mp["w"]), int(mp["h"]))
        if rect is None:
            return {"ok": False, "error": "未找到要围栅栏的目标建筑或设施"}
        rx, ry, rw, rh = rect
        gate_x = rx + rw // 2
        x0, y0, x1, y1 = rx - 1, ry - 1, rx + rw, ry + rh
        for x in range(x0, x1 + 1):
            for y in (y0, y1):
                if y == y1 and x == gate_x:
                    continue
                if SANDBOX_BUILD_X0 <= x <= SANDBOX_BUILD_X1 and SANDBOX_BUILD_Y0 <= y <= SANDBOX_BUILD_Y1 and not is_sandbox_entry_protected(x, y):
                    sb["fences"][f"{x},{y}"] = style
        for y in range(y0 + 1, y1):
            for x in (x0, x1):
                if SANDBOX_BUILD_X0 <= x <= SANDBOX_BUILD_X1 and SANDBOX_BUILD_Y0 <= y <= SANDBOX_BUILD_Y1 and not is_sandbox_entry_protected(x, y):
                    sb["fences"][f"{x},{y}"] = style
        summary = "给山谷设施围上了一圈整齐的栅栏（已自动留出大门）。"

    elif op_name == "apply_preset":
        preset = str(data.get("preset") or "wild_valley").strip()
        if preset not in ("wild_valley", "pastoral_farm", "forest_onsen", "blank_meadow"):
            return {"ok": False, "error": f"未知沙盒布局模板：{preset}"}
        sb = default_sandbox_state(preset)
        preset_labels = {
            "wild_valley": "荒野初开",
            "pastoral_farm": "田园牧歌",
            "forest_onsen": "森系温泉庭院",
            "blank_meadow": "纯净草坡空画布",
        }
        summary = f"将山谷自由领地切换为了「{preset_labels[preset]}」布局模板。"

    else:
        return {"ok": False, "error": f"不支持的沙盒操作：{op_name}"}

    return {"ok": True, "changed": 1, "op": op_name, "sandbox": sb, "summary": summary}
