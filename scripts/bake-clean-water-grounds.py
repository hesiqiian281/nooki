#!/usr/bin/env python3
"""Bake spotless V6 clean-water ground plates (Plan A) & export compact runtime water metadata.

Updates:
  - ui/assets/town/hd/layers/town/ground.png (full-width south ocean clean plate + crescent sand extension)
  - ui/assets/town/hd/layers/west_peninsula/ground.png (4-coast clean plate, 165 shoreline stone crumbs removed,
    south sandy cove sand extension, piers/bridges/sea-stacks 100% protected)
Leaves untouched (read-only analysis):
  - ui/assets/town/hd/layers/sandbox/ground.png (100% intact original south lake gradient & rocks!)

Outputs:
  - ui/assets/town/hd/layers/_verify/water_runtime_meta.json (compact 1x world-px metadata for ui/life-town-renderer.js)
  - ui/assets/town/hd/layers/_verify/bake_audit_town.png & bake_audit_west.png (before/after verification)

Usage:
  engine/.venv/Scripts/python.exe scripts/bake-clean-water-grounds.py [--from-git-head] [--dry-run]
"""
from __future__ import annotations

from collections import deque
import io
import json
import math
import os
import random
import subprocess
import sys
from PIL import Image, ImageDraw

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
TOWN_GROUND = os.path.join(ROOT, "ui/assets/town/hd/layers/town/ground.png")
TOWN_FOUNTAIN = os.path.join(ROOT, "ui/assets/town/hd/layers/town/fountain.png")
WEST_GROUND = os.path.join(ROOT, "ui/assets/town/hd/layers/west_peninsula/ground.png")
SANDBOX_GROUND = os.path.join(ROOT, "ui/assets/town/hd/layers/sandbox/ground.png")
VERIFY_DIR = os.path.join(ROOT, "ui/assets/town/hd/layers/_verify")

# Authoritative deckRects from ui/life-town-renderer.js SCENES (1 tile = 32 art px)
TOWN_DECK_RECTS = [[1, 14, 8, 2], [6, 28, 4, 1], [28, 28, 8, 2], [31, 30, 5, 5]]
WEST_DECK_RECTS = [[18, 5, 6, 1], [22, 6, 1, 3], [29, 12, 7, 2], [8, 17, 4, 2], [8, 19, 3, 1], [7, 20, 4, 1], [6, 21, 4, 1], [5, 22, 4, 1], [4, 23, 4, 1]]


def load_image(rel_path: str, from_git_head: bool) -> Image.Image:
    if from_git_head:
        raw = subprocess.check_output(["git", "show", f"HEAD:{rel_path}"], cwd=ROOT)
        return Image.open(io.BytesIO(raw)).convert("RGBA")
    return Image.open(os.path.join(ROOT, rel_path)).convert("RGBA")


def is_water_rgb(r: int, g: int, b: int) -> bool:
    if b > r + 14 and b > 105 and g > 90:
        return True
    if b > r + 8 and g > r + 6 and b > 125:
        return True
    return False


def is_sand_rgb(r: int, g: int, b: int) -> bool:
    return r > 152 and g > 118 and b > 66 and r >= g - 6 and (r - b) > 28


def is_foam_or_pale_rgb(r: int, g: int, b: int) -> bool:
    if r > 175 and g > 190 and b > 190 and abs(b - r) < 42 and b >= r - 20:
        return True
    if r > 205 and g > 205 and b > 186 and (r - b) <= 34:
        return True
    return False


def is_wood_or_rock(r: int, g: int, b: int, strict_beach: bool = False) -> bool:
    if g > b + 15 and g > 75 and b < 110:
        return True
    if r < 102 and g < 92 and b < 98:
        return True
    if strict_beach:
        return r < 140 and g < 104 and b < 76
    return r > b + 20 and g < 168 and b < 118


def in_deck_rects(ax: int, ay: int, rects: list[list[int]], pad_px: int = 4) -> bool:
    for dx, dy, dw, dh in rects:
        if (dx * 32 - pad_px) <= ax < ((dx + dw) * 32 + pad_px) and (dy * 32 - pad_px) <= ay < ((dy + dh) * 32 + pad_px):
            return True
    return False


def chamfer_distance(is_sea: list[list[bool]], seed_zero: list[list[bool]], max_d: float = 48.0) -> list[list[float]]:
    h = len(is_sea)
    w = len(is_sea[0])
    grid = [[0.0 if (is_sea[y][x] and seed_zero[y][x]) else max_d for x in range(w)] for y in range(h)]
    for y in range(1, h - 1):
        row = grid[y]
        row_u = grid[y - 1]
        sea_r = is_sea[y]
        for x in range(1, w - 1):
            if not sea_r[x]:
                continue
            d = row[x]
            v = row[x - 1] + 1.0
            if v < d: d = v
            v = row_u[x] + 1.0
            if v < d: d = v
            v = row_u[x - 1] + 1.414
            if v < d: d = v
            v = row_u[x + 1] + 1.414
            if v < d: d = v
            row[x] = d
    for y in range(h - 2, 0, -1):
        row = grid[y]
        row_d = grid[y + 1]
        sea_r = is_sea[y]
        for x in range(w - 2, 0, -1):
            if not sea_r[x]:
                continue
            d = row[x]
            v = row[x + 1] + 1.0
            if v < d: d = v
            v = row_d[x] + 1.0
            if v < d: d = v
            v = row_d[x - 1] + 1.414
            if v < d: d = v
            v = row_d[x + 1] + 1.414
            if v < d: d = v
            row[x] = d
    return grid


def extract_rock_coast_points(
    is_sea: list[list[bool]],
    dist_land: list[list[float]],
    skip_fn,
    offset_x: int = 0,
    offset_y: int = 0,
    min_spacing_w: float = 2.6,
) -> list[list[float]]:
    """Sample ordered-feel evenly spaced coastal foam anchor points `[wx, wy, nx, ny]` (1x world px)
    with outward seaward unit normals computed from `dist_land` gradient!
    """
    h = len(is_sea)
    w = len(is_sea[0])
    cands: list[tuple[int, int, float, float]] = []
    for y in range(4, h - 4, 2):
        for x in range(4, w - 4, 2):
            if not is_sea[y][x]:
                continue
            dl = dist_land[y][x]
            if not (0.5 <= dl <= 2.4):
                continue
            if skip_fn(x + offset_x, y + offset_y):
                continue
            gx = dist_land[y][x + 2] - dist_land[y][x - 2]
            gy = dist_land[y + 2][x] - dist_land[y - 2][x]
            mag = math.hypot(gx, gy)
            if mag < 0.2:
                continue
            cands.append((x + offset_x, y + offset_y, gx / mag, gy / mag))

    # Deterministic spatial thinning in 1x world px
    kept: list[list[float]] = []
    cell = max(1.0, min_spacing_w)
    buckets: dict[tuple[int, int], list[tuple[float, float]]] = {}
    for ax, ay, nx, ny in cands:
        wx = ax * 0.5
        wy = ay * 0.5
        cx, cy = int(wx // cell), int(wy // cell)
        too_close = False
        for dy in (-1, 0, 1):
            for dx in (-1, 0, 1):
                for px_o, py_o in buckets.get((cx + dx, cy + dy), ()):
                    if math.hypot(wx - px_o, wy - py_o) < min_spacing_w:
                        too_close = True
                        break
                if too_close:
                    break
            if too_close:
                break
        if too_close:
            continue
        buckets.setdefault((cx, cy), []).append((wx, wy))
        kept.append([round(wx, 1), round(wy, 1), round(nx, 2), round(ny, 2)])
    return kept


def scatter_points_art(
    is_water: list[list[bool]],
    dist_art: list[list[float]],
    min_dist_art: float,
    min_spacing_w: float,
    count: int,
    seed: int,
    offset_x: int = 0,
    offset_y: int = 0,
    y_min: int = 4,
    y_max: int | None = None,
    x_min: int = 6,
    x_max: int | None = None,
    extra_check=None,
) -> list[dict]:
    rng = random.Random(seed)
    h = len(is_water)
    w = len(is_water[0])
    hi_y = h - 6 if y_max is None else min(h - 6, y_max)
    hi_x = w - 6 if x_max is None else min(w - 6, x_max)
    pts: list[dict] = []
    for _ in range(count * 60):
        if len(pts) >= count:
            break
        ax = rng.randint(max(4, x_min), max(4, hi_x))
        ay = rng.randint(max(4, y_min), max(4, hi_y))
        if not is_water[ay][ax] or dist_art[ay][ax] < min_dist_art:
            continue
        if extra_check and not extra_check(ax + offset_x, ay + offset_y):
            continue
        wx = (ax + offset_x) * 0.5
        wy = (ay + offset_y) * 0.5
        if any(math.hypot(wx - p["wx"], (wy - p["wy"]) * 1.45) < min_spacing_w for p in pts):
            continue
        pts.append(
            {
                "wx": round(wx, 1),
                "wy": round(wy, 1),
                "phase": round(rng.random(), 3),
                "len": round(rng.uniform(5.2, 9.0), 1),
                "drift": round(rng.uniform(1.6, 2.8) * (1 if rng.random() > 0.35 else -1), 2),
                "hasSub": 1 if rng.random() < 0.42 else 0,
                "bright": round(rng.uniform(0.78, 1.0), 2),
                "size": rng.choice([0, 1, 1, 2]),
            }
        )
    return pts


def bake_town_ground(tg_orig: Image.Image) -> tuple[Image.Image, dict, dict]:
    """Full-width (0..1536, y=896..1152) V6 clean south sea + NW waterfall/creek metadata."""
    rgb = tg_orig.convert("RGB")
    full_w, full_h = rgb.size  # 1536 x 1152
    ay0 = 896
    crop = rgb.crop((0, ay0, full_w, full_h))
    w, h = crop.size  # 1536 x 256
    spx = crop.load()

    def is_town_pier_zone(ax: int, ay: int) -> bool:
        return (
            in_deck_rects(ax, ay, TOWN_DECK_RECTS, pad_px=4)
            or (896 <= ax <= 1168 and 896 <= ay <= 1108)
            or (180 <= ax <= 336 and 896 <= ay <= 952)  # river mouth footbridge
        )

    # 1. Contiguous ocean flood-fill from bottom deep sea (y=1140..1151)
    is_sea = [[False] * w for _ in range(h)]
    q: deque[tuple[int, int]] = deque()
    for ly in range(h - 12, h):
        for lx in range(w):
            if is_water_rgb(*spx[lx, ly]):
                is_sea[ly][lx] = True
                q.append((lx, ly))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
            if not (0 <= nx < w and 0 <= ny < h) or is_sea[ny][nx]:
                continue
            ax, ay = nx, ay0 + ny
            if ay < 944:
                continue
            r, g, b = spx[nx, ny]
            in_pier = is_town_pier_zone(ax, ay)
            in_crescent = (348 <= ax <= 886)
            if in_pier:
                # Strict pier protection: ONLY strong clear blue water beneath/beside pilings!
                if b > r + 18 and b > 112 and g > 95 and not is_wood_or_rock(r, g, b, strict_beach=False):
                    is_sea[ny][nx] = True
                    q.append((nx, ny))
                continue
            if is_wood_or_rock(r, g, b, strict_beach=in_crescent) or is_sand_rgb(r, g, b):
                continue
            if not in_crescent and r < 142 and g < 142 and b < 142 and (b - r) < 16:
                continue
            if is_water_rgb(r, g, b) or is_foam_or_pale_rgb(r, g, b):
                is_sea[ny][nx] = True
                q.append((nx, ny))
            elif in_crescent and ay >= 952 and (r > 135 and g > 140 and b > 130 and abs(r - b) < 30):
                if ny + 2 < h and (is_water_rgb(*spx[nx, ny + 2]) or is_foam_or_pale_rgb(*spx[nx, ny + 2])):
                    is_sea[ny][nx] = True
                    q.append((nx, ny))

    # Fill tiny 1-2px enclosed holes inside sea (excluding pier)
    for _ in range(2):
        add = []
        for ly in range(1, h - 1):
            for lx in range(1, w - 1):
                if is_sea[ly][lx] or is_town_pier_zone(lx, ay0 + ly):
                    continue
                n_cnt = int(is_sea[ly - 1][lx]) + int(is_sea[ly + 1][lx]) + int(is_sea[ly][lx - 1]) + int(is_sea[ly][lx + 1])
                if n_cnt >= 3:
                    r, g, b = spx[lx, ly]
                    if not is_wood_or_rock(r, g, b, strict_beach=(348 <= lx <= 886)):
                        add.append((lx, ly))
        for lx, ly in add:
            is_sea[ly][lx] = True

    # Absorb tiny isolated foam/stone crumbs floating inside south sea (area < 280, not touching pier or top border)
    forced_clean = [[False] * w for _ in range(h)]
    vis_l = [[False] * w for _ in range(h)]
    for ly in range(h):
        for lx in range(w):
            if is_sea[ly][lx] or vis_l[ly][lx]:
                continue
            qlc = deque([(lx, ly)])
            vis_l[ly][lx] = True
            pts = []
            touches_border_or_pier = False
            while qlc:
                cx, cy = qlc.popleft()
                pts.append((cx, cy))
                if cy <= 2 or is_town_pier_zone(cx, ay0 + cy):
                    touches_border_or_pier = True
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h and not is_sea[ny][nx] and not vis_l[ny][nx]:
                        vis_l[ny][nx] = True
                        qlc.append((nx, ny))
            if len(pts) < 280 and not touches_border_or_pier:
                for px_i, py_i in pts:
                    is_sea[py_i][px_i] = True
                    forced_clean[py_i][px_i] = True

    # 2. Extract exact South Crescent Beach upper-envelope `crest_y[lx]` (identical to V6.3!)
    raw_top: list[int | None] = [None] * w
    raw_beach: list[bool] = [False] * w
    for lx in range(w):
        for ly in range(max(0, 944 - ay0), h - 6):
            if is_sea[ly][lx]:
                raw_top[lx] = ly
                if 344 <= lx <= 888:
                    sand_cnt = 0
                    wood_cnt = 0
                    for sy in range(max(0, ly - 24), max(0, ly - 1)):
                        sr, sg, sb = spx[lx, sy]
                        if is_sand_rgb(sr, sg, sb):
                            sand_cnt += 1
                        elif is_wood_or_rock(sr, sg, sb, strict_beach=True):
                            wood_cnt += 1
                    if sand_cnt >= 6 and wood_cnt <= 14:
                        raw_beach[lx] = True
                break

    b_xs = [lx for lx in range(w) if raw_beach[lx]]
    b_min, b_max = b_xs[0], b_xs[-1]
    for lx in range(b_min, b_max + 1):
        if not raw_beach[lx]:
            raw_beach[lx] = True
            if raw_top[lx] is None:
                l_v = next((raw_top[k] for k in range(lx - 1, b_min - 1, -1) if raw_top[k] is not None), 80)
                r_v = next((raw_top[k] for k in range(lx + 1, b_max + 1) if raw_top[k] is not None), 80)
                raw_top[lx] = (l_v + r_v) // 2

    env_top = [float(h)] * w
    for lx in range(w):
        if raw_beach[lx]:
            vals = [raw_top[k] for k in range(max(b_min, lx - 4), min(b_max + 1, lx + 5)) if raw_top[k] is not None]
            env_top[lx] = float(min(vals)) if vals else float(raw_top[lx] or 80)
        elif raw_top[lx] is not None:
            env_top[lx] = float(raw_top[lx])

    crest_y = [float(h)] * w
    beach_weight = [0.0] * w
    for lx in range(w):
        if not raw_beach[lx]:
            crest_y[lx] = env_top[lx]
            continue
        tot = 0.0
        wt = 0.0
        for dx in range(-8, 9):
            nx = lx + dx
            if b_min <= nx <= b_max:
                gw = math.exp(-(dx * dx) / (2.0 * 3.6 * 3.6))
                tot += env_top[nx] * gw
                wt += gw
        crest_y[lx] = (tot / max(1e-6, wt)) - 1.2
        wl = min(1.0, (lx - b_min) / 22.0)
        wr = min(1.0, (b_max - lx) / 22.0)
        wl = wl * wl * (3.0 - 2.0 * wl)
        wr = wr * wr * (3.0 - 2.0 * wr)
        beach_weight[lx] = min(wl, wr)

    # 3. 2D Chamfer distances for full-width inpainting & rocky coast surf contours
    seed_all = [[False] * w for _ in range(h)]
    seed_land = [[False] * w for _ in range(h)]
    for ly in range(1, h - 1):
        for lx in range(1, w - 1):
            if not is_sea[ly][lx]:
                continue
            for nx, ny in ((lx + 1, ly), (lx - 1, ly), (lx, ly + 1), (lx, ly - 1)):
                if not is_sea[ny][nx]:
                    seed_all[ly][lx] = True
                    if not is_town_pier_zone(nx, ay0 + ny):
                        seed_land[ly][lx] = True
    dist_coast = chamfer_distance(is_sea, seed_all, max_d=48.0)
    dist_land = chamfer_distance(is_sea, seed_land, max_d=48.0)

    # 4. Depth-band clean sea color reference & full-width static ripple/foam/star removal
    ref_sea_top = [crest_y[lx] if raw_beach[lx] else (float(raw_top[lx]) if raw_top[lx] is not None else float(h)) for lx in range(w)]
    depth_samples: dict[int, list[tuple[int, int, int]]] = {}
    for ly in range(h):
        for lx in range(w):
            if not is_sea[ly][lx] or forced_clean[ly][lx]:
                continue
            r, g, b = spx[lx, ly]
            if is_water_rgb(r, g, b) and r < 105 and b > r + 24:
                db = max(0, min(60, int((ly - ref_sea_top[lx]) // 4)))
                depth_samples.setdefault(db, []).append((r, g, b))

    depth_ref: dict[int, tuple[int, int, int]] = {}
    last_good = (68, 168, 188)
    for db in range(61):
        arr = depth_samples.get(db)
        if arr and len(arr) >= 16:
            rs = sorted(p[0] for p in arr)
            gs = sorted(p[1] for p in arr)
            bs = sorted(p[2] for p in arr)
            idx = int(len(arr) * 0.35)
            last_good = (rs[idx], gs[idx], bs[idx])
        depth_ref[db] = last_good

    rip_mask = [[False] * w for _ in range(h)]
    for ly in range(h):
        for lx in range(w):
            if not is_sea[ly][lx]:
                continue
            if forced_clean[ly][lx]:
                rip_mask[ly][lx] = True
                continue
            d = ly - ref_sea_top[lx]
            db = max(0, min(60, int(max(0.0, d) // 4)))
            rr, gg, bb = depth_ref[db]
            r, g, b = spx[lx, ly]
            if is_foam_or_pale_rgb(r, g, b):
                rip_mask[ly][lx] = True
            elif (r - rr) > 20 or (g - gg) > 18 or ((r + g + b) - (rr + gg + bb)) > 42:
                rip_mask[ly][lx] = True
            elif d < 28 and r > 102 and (b - r) < 46:
                rip_mask[ly][lx] = True
            elif not is_water_rgb(r, g, b):
                rip_mask[ly][lx] = True

    rip_dil = [[rip_mask[ly][lx] for lx in range(w)] for ly in range(h)]
    for ly in range(1, h - 1):
        for lx in range(1, w - 1):
            if is_sea[ly][lx] and not rip_mask[ly][lx]:
                if rip_mask[ly - 1][lx] or rip_mask[ly + 1][lx] or rip_mask[ly][lx - 1] or rip_mask[ly][lx + 1]:
                    r, g, b = spx[lx, ly]
                    db = max(0, min(60, int(max(0.0, ly - ref_sea_top[lx]) // 4)))
                    if (r - depth_ref[db][0]) > 8 or (g - depth_ref[db][1]) > 8:
                        rip_dil[ly][lx] = True

    clean_crop = crop.copy()
    cpx = clean_crop.load()
    rng = random.Random(202607)

    for ly in range(h):
        for lx in range(w):
            if not (is_sea[ly][lx] and rip_dil[ly][lx]):
                continue
            d = max(0.0, ly - ref_sea_top[lx])
            db = max(0, min(60, int(d // 4)))
            cands = []
            for dx in (-34, -24, -16, -10, -6, 6, 10, 16, 24, 34, -46, 46):
                nx = lx + dx
                if not (0 <= nx < w):
                    continue
                ny = int(round(ref_sea_top[nx] + d))
                if 0 <= ny < h and is_sea[ny][nx] and not rip_dil[ny][nx]:
                    cands.append(spx[nx, ny])
            if not cands:
                for dx, dy in ((-16, 0), (16, 0), (0, 16), (0, -16), (-28, 8), (28, 8)):
                    nx, ny = lx + dx, ly + dy
                    if 0 <= nx < w and 0 <= ny < h and is_sea[ny][nx] and not rip_dil[ny][nx]:
                        cands.append(spx[nx, ny])
            if cands:
                cands.sort(key=lambda p: p[0] + p[1])
                med = cands[len(cands) // 2]
                pick = cands[rng.randrange(len(cands))]
                cpx[lx, ly] = (
                    int(med[0] * 0.65 + pick[0] * 0.35),
                    int(med[1] * 0.65 + pick[1] * 0.35),
                    int(med[2] * 0.65 + pick[2] * 0.35),
                )
            else:
                rr, gg, bb = depth_ref[db]
                j = rng.randint(-4, 4)
                cpx[lx, ly] = (max(0, min(255, rr + j)), max(0, min(255, gg + j)), max(0, min(255, bb + j)))

    # Final zero-speck pass inside contiguous sea
    for ly in range(h):
        for lx in range(w):
            if is_sea[ly][lx]:
                rc, gc, bc = cpx[lx, ly]
                if is_foam_or_pale_rgb(rc, gc, bc) or not is_water_rgb(rc, gc, bc):
                    d = max(0.0, ly - ref_sea_top[lx])
                    db = max(0, min(60, int(d // 4)))
                    cpx[lx, ly] = depth_ref[db]

    # 5. Extend real artist beach sand across South Crescent swash zone (16 art px = 8 world px)
    SWASH_ART_PX = 16
    sea_rgb_samples: list[tuple[int, int, int]] = []
    for lx in range(b_min, b_max + 1):
        bw = beach_weight[lx]
        cy = crest_y[lx]
        swash_eff = SWASH_ART_PX * (0.25 + 0.75 * bw)
        # Sample authentic shallow clean sea color directly below low_y
        sy_sea = min(h - 2, int(cy + swash_eff) + 12)
        if is_sea[sy_sea][lx]:
            sea_rgb_samples.append(cpx[lx, sy_sea])

        sand_strip = []
        for sx in (lx, max(b_min, lx - 3), min(b_max, lx + 3)):
            for sy in range(max(0, int(cy) - 24), max(0, int(cy) - 4)):
                sr, sg, sb = spx[sx, sy]
                if is_sand_rgb(sr, sg, sb) and sr > 185:
                    sand_strip.append((sr, sg, sb))
            if len(sand_strip) >= 8:
                break
        if not sand_strip:
            sand_strip = [(244, 198, 134), (238, 190, 126), (250, 208, 140)]

        y_start = max(0, int(math.floor(cy)) - 5)
        y_end = min(h - 1, int(math.ceil(cy + swash_eff)) + 5)
        for ly in range(y_start, y_end + 1):
            r0, g0, b0 = cpx[lx, ly]
            if (lx < 354 or lx > 878) and is_wood_or_rock(r0, g0, b0, strict_beach=False) and not is_sea[ly][lx]:
                continue
            rel = ly - cy
            s_idx = (len(sand_strip) - 1 - (abs(int(ly * 1.15 + (lx % 7))) % len(sand_strip)))
            sr, sg, sb = sand_strip[s_idx]
            if rel < 0:
                if is_foam_or_pale_rgb(r0, g0, b0) or (not is_sand_rgb(r0, g0, b0) and is_sea[ly][lx]):
                    cpx[lx, ly] = (sr, sg, sb)
            elif rel <= swash_eff:
                slope = 1.0 - (rel / max(1.0, swash_eff)) * 0.08
                blend_s = 0.35 + 0.65 * bw
                cpx[lx, ly] = (
                    int(sr * slope * blend_s + r0 * (1.0 - blend_s)),
                    int(sg * slope * blend_s + g0 * (1.0 - blend_s)),
                    int(sb * slope * blend_s + b0 * (1.0 - blend_s)),
                )
            else:
                ft = min(1.0, (rel - swash_eff) / 5.0)
                blend_s = (1.0 - ft) * (0.35 + 0.65 * bw)
                cpx[lx, ly] = (
                    int(sr * 0.90 * blend_s + r0 * (1.0 - blend_s)),
                    int(sg * 0.90 * blend_s + g0 * (1.0 - blend_s)),
                    int(sb * 0.90 * blend_s + b0 * (1.0 - blend_s)),
                )

    # Paste clean south strip onto full town ground.png (preserving alpha 255)
    out_full = tg_orig.copy()
    out_full.paste(clean_crop.convert("RGBA"), (0, ay0))

    # Audit Town clean plate
    pier_changed = 0
    leftover_foam = 0
    above_crest_foam = 0
    for ly in range(h):
        for lx in range(w):
            r0, g0, b0 = spx[lx, ly]
            rc, gc, bc = cpx[lx, ly]
            if is_sea[ly][lx] and is_foam_or_pale_rgb(rc, gc, bc):
                leftover_foam += 1
            if beach_weight[lx] > 0.05 and (crest_y[lx] - 8 <= ly <= crest_y[lx]):
                if is_foam_or_pale_rgb(rc, gc, bc) and not is_sand_rgb(rc, gc, bc):
                    above_crest_foam += 1
            if is_town_pier_zone(lx, ay0 + ly) and is_wood_or_rock(r0, g0, b0, strict_beach=False):
                if (r0, g0, b0) != (rc, gc, bc):
                    pier_changed += 1

    # Build NW Waterfall exact row spans (world px) + West Creek pre-verified points
    full_px = rgb.load()
    wf_rows: list[list[float]] = []
    for wy in range(44, 102):  # art y=88..204
        ay = wy * 2
        xs = []
        for wx in range(53, 91):  # art x=106..182
            r, g, b = full_px[wx * 2, ay]
            if is_water_rgb(r, g, b) or is_foam_or_pale_rgb(r, g, b):
                xs.append(wx)
        if xs:
            wf_rows.append([wy, min(xs), max(xs) + 1])

    # Build West Creek water mask (world x=0..165, y=104..470 -> art x=0..330, y=208..940)
    # Exclude west bridge (deckRect [1,14,8,2] -> world y=224..256) and river mouth bridge ([6,28,4,1] -> y=448..464)
    creek_h, creek_w = 370, 165
    creek_y0_w = 104
    creek_water = [[False] * creek_w for _ in range(creek_h)]
    creek_seed = [[False] * creek_w for _ in range(creek_h)]
    for ly in range(creek_h):
        wy = creek_y0_w + ly
        if (220 <= wy <= 258) or (444 <= wy <= 468):
            continue
        for lx in range(creek_w):
            r, g, b = full_px[lx * 2, wy * 2]
            if is_water_rgb(r, g, b) or is_foam_or_pale_rgb(r, g, b):
                creek_water[ly][lx] = True
    for ly in range(1, creek_h - 1):
        for lx in range(1, creek_w - 1):
            if creek_water[ly][lx]:
                if not (creek_water[ly - 1][lx] and creek_water[ly + 1][lx] and creek_water[ly][lx - 1] and creek_water[ly][lx + 1]):
                    creek_seed[ly][lx] = True
    creek_dist = chamfer_distance(creek_water, creek_seed, max_d=16.0)

    rng_ck = random.Random(42)
    creek_streams: list[list[float]] = []
    for _ in range(2400):
        if len(creek_streams) >= 34:
            break
        lx = rng_ck.randint(4, creek_w - 6)
        ly = rng_ck.randint(4, creek_h - 8)
        if not creek_water[ly][lx] or creek_dist[ly][lx] < 2.2:
            continue
        wx, wy = float(lx), float(creek_y0_w + ly)
        # Make sure the stream stays in water along its vertical travel
        if any(not creek_water[min(creek_h - 1, ly + d)][min(creek_w - 1, lx + d // 5)] for d in range(-4, 12, 2)):
            continue
        if any(math.hypot(wx - p[0], (wy - p[1]) * 1.2) < 11.5 for p in creek_streams):
            continue
        creek_streams.append([round(wx, 1), round(wy, 1), round(rng_ck.uniform(6.0, 10.5), 1), round(rng_ck.random(), 3), round(rng_ck.uniform(0.78, 1.0), 2)])

    creek_flecks: list[list[float]] = []
    for _ in range(1800):
        if len(creek_flecks) >= 22:
            break
        lx = rng_ck.randint(4, creek_w - 6)
        ly = rng_ck.randint(4, creek_h - 6)
        if not creek_water[ly][lx] or not (0.5 <= creek_dist[ly][lx] <= 1.6):
            continue
        wx, wy = float(lx), float(creek_y0_w + ly)
        if any(math.hypot(wx - p[0], wy - p[1]) < 12.0 for p in creek_flecks):
            continue
        creek_flecks.append([round(wx, 1), round(wy, 1), round(rng_ck.random(), 3), round(rng_ck.uniform(0.76, 1.0), 2)])

    # Compact 1x world-px crescent beach crest curve (step = 2 world px = 4 art px)
    c_x0_w = (b_min // 4) * 2
    c_x1_w = ((b_max + 3) // 4) * 2
    crest_arr = []
    for wx in range(c_x0_w, c_x1_w + 1, 2):
        ax = max(b_min, min(b_max, wx * 2))
        crest_arr.append(round((ay0 + crest_y[ax]) * 0.5, 1))

    # Median authentic shallow sea RGB behind surf foam
    sea_rgb_samples.sort(key=lambda p: p[0] + p[1])
    med_sea = sea_rgb_samples[len(sea_rgb_samples) // 2] if sea_rgb_samples else (74, 174, 194)

    # Full-width Town South Sea wavelets, ribbons, stars, and SW/SE rocky coast contour points
    def not_in_swash(ax: int, ay: int) -> bool:
        if 0 <= ax < w and beach_weight[ax] > 0.15 and ay < ay0 + crest_y[ax] + SWASH_ART_PX + 10:
            return False
        if is_town_pier_zone(ax, ay):
            return False
        return True

    town_wavelets_d = scatter_points_art(
        is_sea, dist_coast, min_dist_art=10.0, min_spacing_w=14.5, count=90, seed=108,
        offset_x=0, offset_y=ay0, y_min=52, y_max=h - 6, extra_check=not_in_swash
    )
    town_wavelets = [[p["wx"], p["wy"], p["len"], p["phase"], p["drift"], p["bright"], p["hasSub"]] for p in town_wavelets_d]

    # Iconic artist-matched stars + organic full-width open sea stars
    town_stars: list[list[float]] = [
        [304.0, 533.0, 0.08, 2],
        [408.0, 555.0, 0.42, 2],
        [214.0, 544.0, 0.72, 2],
        [262.0, 524.0, 0.26, 1],
        [358.0, 526.0, 0.58, 1],
    ]
    extra_s = scatter_points_art(
        is_sea, dist_coast, min_dist_art=12.0, min_spacing_w=22.0, count=30, seed=314,
        offset_x=0, offset_y=ay0, y_min=62, y_max=h - 10, extra_check=not_in_swash
    )
    for st in extra_s:
        if all(math.hypot(st["wx"] - s[0], st["wy"] - s[1]) > 20.0 for s in town_stars):
            town_stars.append([st["wx"], st["wy"], st["phase"], st["size"]])
    town_stars = town_stars[:28]

    # Curved V6 mid-sea ribbons across FULL width (0..768 world px)
    rng_tr = random.Random(606)
    town_ribbons: list[list[float]] = [
        # Core crescent bay ribbons matching V6 preview exactly (converted to 1x world px)
        [201.5, 520.0, 24.0, 1.8, 0.04, 4.5, 1.5, 0.96],
        [246.5, 523.0, 28.0, 2.0, 0.34, 5.0, -1.2, 1.00],
        [303.0, 515.0, 26.0, 1.8, 0.66, 4.5, 1.5, 0.96],
        [363.0, 510.0, 25.0, 1.8, 0.19, 4.8, -1.5, 0.94],
        [418.0, 507.0, 23.0, 1.5, 0.52, 4.2, 1.2, 0.92],
        [224.0, 540.0, 22.0, 1.5, 0.78, 4.0, 1.0, 0.84],
        [281.0, 536.0, 24.0, 1.6, 0.12, 4.2, 1.2, 0.86],
        [338.0, 539.0, 25.0, 1.5, 0.46, 4.2, -1.2, 0.84],
        [399.0, 534.0, 22.0, 1.4, 0.88, 4.0, 1.0, 0.82],
        [256.5, 557.0, 23.0, 1.3, 0.58, 3.8, 1.2, 0.78],
        [321.5, 561.0, 24.0, 1.3, 0.25, 3.8, -1.0, 0.78],
        [386.5, 556.0, 22.0, 1.2, 0.92, 3.8, 1.0, 0.76],
    ]
    # Add west-of-bay (x=20..180) and east-of-pier (x=540..750) ocean ribbons!
    for _ in range(900):
        if len(town_ribbons) >= 22:
            break
        ax = rng_tr.choice([rng_tr.randint(36, 330), rng_tr.randint(1140, 1500)])
        ay = rng_tr.randint(ay0 + 80, full_h - 24)
        ly = ay - ay0
        if not is_sea[ly][ax] or dist_coast[ly][ax] < 16.0:
            continue
        # Ensure full ribbon span stays in sea
        if any(not is_sea[ly][max(0, min(w - 1, ax + dx))] for dx in (-26, -14, 14, 26)):
            continue
        wx, wy = round(ax * 0.5, 1), round(ay * 0.5, 1)
        if any(math.hypot(wx - r[0], (wy - r[1]) * 1.6) < 42.0 for r in town_ribbons):
            continue
        town_ribbons.append([wx, wy, round(rng_tr.uniform(20.0, 27.0), 1), 1.5, round(rng_tr.random(), 3), 4.0, round(rng_tr.uniform(-1.4, 1.4), 1), round(rng_tr.uniform(0.78, 0.94), 2)])

    # SW headland & SE lighthouse rocky coast foam contour points (skipping crescent sandy beach & river mouth!)
    town_rock_coast = extract_rock_coast_points(
        is_sea, dist_land,
        skip_fn=lambda ax, ay: (224 <= ax <= 910) or is_town_pier_zone(ax, ay),
        offset_x=0, offset_y=ay0, min_spacing_w=3.2
    )

    # Save before/after full-width audit image
    audit_im = Image.new("RGB", (w, h * 2 + 28), (20, 24, 30))
    adr = ImageDraw.Draw(audit_im)
    adr.text((8, 4), "TOWN FULL-WIDTH CLEAN PLATE — TOP: Original South Sea  |  BOTTOM: Baked Clean Ground + Crescent Crest (red)", fill=(250, 204, 21))
    audit_im.paste(crop, (0, 22))
    audit_im.paste(clean_crop, (0, h + 26))
    for lx in range(b_min, b_max + 1):
        cy_i = int(round(crest_y[lx]))
        if 0 <= cy_i < h:
            adr.point((lx, h + 26 + cy_i), fill=(255, 65, 85))
    audit_im.save(os.path.join(VERIFY_DIR, "bake_audit_town.png"), optimize=True)

    meta = {
        "crescent": {"x0": c_x0_w, "step": 2, "swashW": SWASH_ART_PX * 0.5, "crestY": crest_arr, "seaRgb": list(med_sea)},
        "rockCoast": town_rock_coast,
        "ribbons": town_ribbons,
        "wavelets": town_wavelets,
        "stars": town_stars,
        "wfRows": wf_rows,
        "creekStreams": creek_streams,
        "creekFlecks": creek_flecks,
    }
    stats = {
        "leftover_sea_foam": leftover_foam,
        "above_crest_foam": above_crest_foam,
        "pier_wood_changed": pier_changed,
        "crescent_cols": len(crest_arr),
        "rock_coast_pts": len(town_rock_coast),
    }
    return out_full, meta, stats


def bake_west_ground(wg_orig: Image.Image) -> tuple[Image.Image, dict, dict]:
    """Full 4-coast V6 West Lighthouse Peninsula clean plate (165 tiny stone crumbs cleaned)."""
    rgb = wg_orig.convert("RGB")
    w, h = rgb.size  # 1152 x 864
    spx = rgb.load()

    def is_west_deck_zone(ax: int, ay: int, pad: int = 4) -> bool:
        return (
            in_deck_rects(ax, ay, WEST_DECK_RECTS, pad_px=pad)
            or (ax >= 904 and 352 <= ay <= 468)
            or (100 <= ax <= 380 and 576 <= ay <= 798)
        )

    # 1. Contiguous ocean flood-fill from all 4 outer borders
    is_sea = [[False] * w for _ in range(h)]
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, 1, h - 2, h - 1):
            if is_water_rgb(*spx[x, y]) and not is_sea[y][x]:
                is_sea[y][x] = True
                q.append((x, y))
    for y in range(h):
        for x in (0, 1, w - 2, w - 1):
            if is_water_rgb(*spx[x, y]) and not is_sea[y][x]:
                is_sea[y][x] = True
                q.append((x, y))

    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
            if not (0 <= nx < w and 0 <= ny < h) or is_sea[ny][nx]:
                continue
            r, g, b = spx[nx, ny]
            if is_west_deck_zone(nx, ny, pad=4):
                if b > r + 18 and b > 110 and g > 92 and not is_wood_or_rock(r, g, b, strict_beach=False):
                    is_sea[ny][nx] = True
                    q.append((nx, ny))
                continue
            if is_sand_rgb(r, g, b) or is_wood_or_rock(r, g, b, strict_beach=False):
                continue
            if r < 145 and g < 145 and b < 145 and (b - r) < 16:
                continue
            if is_water_rgb(r, g, b) or is_foam_or_pale_rgb(r, g, b):
                is_sea[ny][nx] = True
                q.append((nx, ny))

    for _ in range(2):
        add = []
        for y in range(1, h - 1):
            for x in range(1, w - 1):
                if is_sea[y][x] or is_west_deck_zone(x, y, pad=4):
                    continue
                n_cnt = int(is_sea[y - 1][x]) + int(is_sea[y + 1][x]) + int(is_sea[y][x - 1]) + int(is_sea[y][x + 1])
                if n_cnt >= 3 and not is_wood_or_rock(*spx[x, y], strict_beach=False):
                    add.append((x, y))
        for x, y in add:
            is_sea[y][x] = True

    # 1b. Absorb ALL tiny scattered stone/foam-crumb fragments (area < 1400, not touching pier/bridge) into sea!
    forced_clean = [[False] * w for _ in range(h)]
    vis_land = [[False] * w for _ in range(h)]
    removed_pebbles = 0
    for y in range(h):
        for x in range(w):
            if is_sea[y][x] or vis_land[y][x]:
                continue
            qlc = deque([(x, y)])
            vis_land[y][x] = True
            pts = []
            touches_deck = False
            while qlc:
                cx, cy = qlc.popleft()
                pts.append((cx, cy))
                if is_west_deck_zone(cx, cy, pad=4):
                    touches_deck = True
                for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
                    if 0 <= nx < w and 0 <= ny < h and not is_sea[ny][nx] and not vis_land[ny][nx]:
                        vis_land[ny][nx] = True
                        qlc.append((nx, ny))
            if len(pts) < 1400 and not touches_deck:
                removed_pebbles += 1
                for px_i, py_i in pts:
                    is_sea[py_i][px_i] = True
                    forced_clean[py_i][px_i] = True

    for _ in range(2):
        trim = []
        for y in range(1, h - 1):
            for x in range(1, w - 1):
                if is_sea[y][x] or is_west_deck_zone(x, y, pad=4):
                    continue
                n_sea = int(is_sea[y - 1][x]) + int(is_sea[y + 1][x]) + int(is_sea[y][x - 1]) + int(is_sea[y][x + 1])
                if n_sea >= 3:
                    trim.append((x, y))
        for x, y in trim:
            is_sea[y][x] = True
            forced_clean[y][x] = True

    # 2. 2-pass 8-neighbor Chamfer distances
    seed_all = [[False] * w for _ in range(h)]
    seed_land = [[False] * w for _ in range(h)]
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            if not is_sea[y][x]:
                continue
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if not is_sea[ny][nx]:
                    seed_all[y][x] = True
                    if not is_west_deck_zone(nx, ny, pad=6):
                        seed_land[y][x] = True
    dist_coast = chamfer_distance(is_sea, seed_all, max_d=48.0)
    dist_land = chamfer_distance(is_sea, seed_land, max_d=48.0)

    # 3. South Sandy Cove upper-envelope crest
    raw_top: list[int | None] = [None] * w
    raw_beach = [False] * w
    for x in range(450, 880):
        for y in range(635, 740):
            if is_sea[y][x]:
                sand_cnt = sum(1 for sy in range(max(600, y - 24), max(600, y - 1)) if is_sand_rgb(*spx[x, sy]))
                if sand_cnt >= 6:
                    raw_top[x] = y
                    raw_beach[x] = True
                break

    b_xs = [x for x in range(w) if raw_beach[x]]
    b_min, b_max = b_xs[0], b_xs[-1]
    for x in range(b_min, b_max + 1):
        if not raw_beach[x]:
            l_x = next((k for k in range(x - 1, max(b_min - 1, x - 22), -1) if raw_beach[k]), None)
            r_x = next((k for k in range(x + 1, min(b_max + 1, x + 22)) if raw_beach[k]), None)
            if l_x is not None and r_x is not None and raw_top[l_x] is not None and raw_top[r_x] is not None:
                raw_beach[x] = True
                raw_top[x] = (raw_top[l_x] + raw_top[r_x]) // 2

    env_top = [float(h)] * w
    for x in range(b_min, b_max + 1):
        if raw_beach[x]:
            vals = [raw_top[k] for k in range(max(b_min, x - 4), min(b_max + 1, x + 5)) if raw_top[k] is not None]
            env_top[x] = float(min(vals)) if vals else float(raw_top[x] or 700)

    crest_y = [float(h)] * w
    beach_weight = [0.0] * w
    for x in range(b_min, b_max + 1):
        if not raw_beach[x]:
            continue
        tot = 0.0
        wt = 0.0
        for dx in range(-8, 9):
            nx = x + dx
            if b_min <= nx <= b_max and raw_beach[nx]:
                gw = math.exp(-(dx * dx) / (2.0 * 3.6 * 3.6))
                tot += env_top[nx] * gw
                wt += gw
        crest_y[x] = (tot / max(1e-6, wt)) - 1.2
        wl = min(1.0, (x - b_min) / 22.0)
        wr = min(1.0, (b_max - x) / 22.0)
        wl = wl * wl * (3.0 - 2.0 * wl)
        wr = wr * wr * (3.0 - 2.0 * wr)
        beach_weight[x] = min(wl, wr)

    # 4. Inpaint static ripples/foam/stars + absorbed crumbs with depth-matched clean sea
    depth_samples: dict[int, list[tuple[int, int, int]]] = {}
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            if not is_sea[y][x] or forced_clean[y][x]:
                continue
            r, g, b = spx[x, y]
            if is_water_rgb(r, g, b) and r < 105 and b > r + 24:
                db = min(12, int(dist_coast[y][x] // 4))
                depth_samples.setdefault(db, []).append((r, g, b))

    depth_ref: dict[int, tuple[int, int, int]] = {}
    last_good = (52, 162, 192)
    for db in range(13):
        arr = depth_samples.get(db)
        if arr and len(arr) >= 20:
            rs = sorted(p[0] for p in arr)
            gs = sorted(p[1] for p in arr)
            bs = sorted(p[2] for p in arr)
            idx = int(len(arr) * 0.36)
            last_good = (rs[idx], gs[idx], bs[idx])
        depth_ref[db] = last_good

    rip_mask = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            if not is_sea[y][x]:
                continue
            if forced_clean[y][x]:
                rip_mask[y][x] = True
                continue
            db = min(12, int(dist_coast[y][x] // 4))
            rr, gg, bb = depth_ref[db]
            r, g, b = spx[x, y]
            if is_foam_or_pale_rgb(r, g, b) or (r - rr) > 22 or (g - gg) > 20 or ((r + g + b) - (rr + gg + bb)) > 46:
                rip_mask[y][x] = True
            elif dist_coast[y][x] < 16 and r > 105 and (b - r) < 46:
                rip_mask[y][x] = True
            elif not is_water_rgb(r, g, b):
                rip_mask[y][x] = True

    rip_dil = [[rip_mask[y][x] for x in range(w)] for y in range(h)]
    for y in range(1, h - 1):
        for x in range(1, w - 1):
            if is_sea[y][x] and not rip_mask[y][x]:
                if rip_mask[y - 1][x] or rip_mask[y + 1][x] or rip_mask[y][x - 1] or rip_mask[y][x + 1]:
                    r, g, b = spx[x, y]
                    db = min(12, int(dist_coast[y][x] // 4))
                    if (r - depth_ref[db][0]) > 9 or (g - depth_ref[db][1]) > 9 or (b - r) < 22:
                        rip_dil[y][x] = True

    clean = rgb.copy()
    cpx = clean.load()
    rng = random.Random(202608)
    offsets = [(-18, 0), (-10, 0), (10, 0), (18, 0), (0, -18), (0, -10), (0, 10), (0, 18), (-14, -14), (14, -14), (-14, 14), (14, 14), (-28, 0), (28, 0), (0, -28), (0, 28), (-42, 0), (42, 0), (0, 36)]
    for y in range(h):
        for x in range(w):
            if not (is_sea[y][x] and rip_dil[y][x]):
                continue
            dc0 = dist_coast[y][x]
            db = min(12, int(dc0 // 4))
            cands = []
            for dx, dy in offsets:
                nx, ny = x + dx, y + dy
                if 0 <= nx < w and 0 <= ny < h and is_sea[ny][nx] and not rip_dil[ny][nx]:
                    if abs(dist_coast[ny][nx] - dc0) <= 14:
                        cands.append(spx[nx, ny])
            if cands:
                cands.sort(key=lambda p: p[0] + p[1])
                med = cands[len(cands) // 2]
                pick = cands[rng.randrange(len(cands))]
                cpx[x, y] = (
                    int(med[0] * 0.65 + pick[0] * 0.35),
                    int(med[1] * 0.65 + pick[1] * 0.35),
                    int(med[2] * 0.65 + pick[2] * 0.35),
                )
            else:
                rr, gg, bb = depth_ref[db]
                j = rng.randint(-4, 4)
                cpx[x, y] = (max(0, min(255, rr + j)), max(0, min(255, gg + j)), max(0, min(255, bb + j)))

    for y in range(h):
        for x in range(w):
            if is_sea[y][x] and (is_foam_or_pale_rgb(*cpx[x, y]) or not is_water_rgb(*cpx[x, y])):
                db = min(12, int(dist_coast[y][x] // 4))
                cpx[x, y] = depth_ref[db]

    # 5. Extend real beach sand across South Sandy Cove swash zone (14 art px = 7 world px)
    SWASH_ART_PX = 14
    sea_rgb_samples: list[tuple[int, int, int]] = []
    for x in range(b_min, b_max + 1):
        bw = beach_weight[x]
        if bw <= 0.01:
            continue
        cy = crest_y[x]
        swash_eff = SWASH_ART_PX * (0.25 + 0.75 * bw)
        sy_sea = min(h - 2, int(cy + swash_eff) + 12)
        if is_sea[sy_sea][x]:
            sea_rgb_samples.append(cpx[x, sy_sea])

        sand_strip = []
        for sx in (x, max(b_min, x - 3), min(b_max, x + 3)):
            for sy in range(max(600, int(cy) - 24), max(600, int(cy) - 4)):
                sr, sg, sb = spx[sx, sy]
                if is_sand_rgb(sr, sg, sb) and sr > 180:
                    sand_strip.append((sr, sg, sb))
            if len(sand_strip) >= 8:
                break
        if not sand_strip:
            sand_strip = [(238, 194, 132), (232, 186, 124), (244, 202, 138)]

        y_start = max(0, int(math.floor(cy)) - 5)
        y_end = min(h - 1, int(math.ceil(cy + swash_eff)) + 4)
        for y in range(y_start, y_end + 1):
            r0, g0, b0 = cpx[x, y]
            if x >= 844 and y >= 716 and not is_sea[y][x]:
                continue
            rel = y - cy
            s_idx = (len(sand_strip) - 1 - (abs(int(y * 1.15 + (x % 7))) % len(sand_strip)))
            sr, sg, sb = sand_strip[s_idx]
            if rel < 0:
                if is_foam_or_pale_rgb(r0, g0, b0) or (not is_sand_rgb(r0, g0, b0) and (is_sea[y][x] or rel >= -3.5)):
                    cpx[x, y] = (sr, sg, sb)
            elif rel <= swash_eff:
                slope = 1.0 - (rel / max(1.0, swash_eff)) * 0.08
                blend_s = 0.35 + 0.65 * bw
                cpx[x, y] = (
                    int(sr * slope * blend_s + r0 * (1.0 - blend_s)),
                    int(sg * slope * blend_s + g0 * (1.0 - blend_s)),
                    int(sb * slope * blend_s + b0 * (1.0 - blend_s)),
                )
            else:
                if not is_sea[y][x]:
                    continue
                ft = min(1.0, (rel - swash_eff) / 4.5)
                blend_s = (1.0 - ft) * (0.35 + 0.65 * bw)
                cpx[x, y] = (
                    int(sr * 0.90 * blend_s + r0 * (1.0 - blend_s)),
                    int(sg * 0.90 * blend_s + g0 * (1.0 - blend_s)),
                    int(sb * 0.90 * blend_s + b0 * (1.0 - blend_s)),
                )

    # Audit West clean plate
    pier_changed = 0
    bridge_changed = 0
    seastack_changed = 0
    leftover_foam = 0
    for y in range(h):
        for x in range(w):
            r0, g0, b0 = spx[x, y]
            rc, gc, bc = cpx[x, y]
            if is_sea[y][x] and is_foam_or_pale_rgb(rc, gc, bc):
                leftover_foam += 1
            if (r0, g0, b0) != (rc, gc, bc):
                if 100 <= x <= 376 and 580 <= y <= 798 and is_wood_or_rock(r0, g0, b0, strict_beach=False):
                    pier_changed += 1
                if x >= 912 and 360 <= y <= 456 and is_wood_or_rock(r0, g0, b0, strict_beach=False):
                    bridge_changed += 1
                if 854 <= x <= 924 and 722 <= y <= 768 and not is_sea[y][x]:
                    seastack_changed += 1

    # Export compact metadata (1x world px)
    c_x0_w = (b_min // 4) * 2
    c_x1_w = ((b_max + 3) // 4) * 2
    crest_arr = []
    for wx in range(c_x0_w, c_x1_w + 1, 2):
        ax = max(b_min, min(b_max, wx * 2))
        crest_arr.append(round(crest_y[ax] * 0.5, 1))

    sea_rgb_samples.sort(key=lambda p: p[0] + p[1])
    med_sea = sea_rgb_samples[len(sea_rgb_samples) // 2] if sea_rgb_samples else (58, 166, 194)

    west_rock_coast = extract_rock_coast_points(
        is_sea, dist_land,
        skip_fn=lambda ax, ay: (beach_weight[ax] > 0.25 and (crest_y[ax] - 6 <= ay <= crest_y[ax] + SWASH_ART_PX + 10)),
        offset_x=0, offset_y=0, min_spacing_w=3.2
    )

    west_wavelets_d = scatter_points_art(
        is_sea, dist_coast, min_dist_art=12.0, min_spacing_w=17.0, count=95, seed=701,
        extra_check=lambda ax, ay: not (beach_weight[ax] > 0.2 and ay <= crest_y[ax] + SWASH_ART_PX + 10)
    )
    west_wavelets = [[p["wx"], p["wy"], p["len"], p["phase"], p["drift"], p["bright"], p["hasSub"]] for p in west_wavelets_d]

    west_stars_d = scatter_points_art(
        is_sea, dist_coast, min_dist_art=14.0, min_spacing_w=26.0, count=30, seed=809,
        extra_check=lambda ax, ay: not (beach_weight[ax] > 0.2 and ay <= crest_y[ax] + SWASH_ART_PX + 10)
    )
    west_stars = [[p["wx"], p["wy"], p["phase"], p["size"]] for p in west_stars_d]

    rng_rb = random.Random(909)
    west_ribbons: list[list[float]] = []
    for _ in range(1400):
        if len(west_ribbons) >= 26:
            break
        rx = rng_rb.randint(36, w - 36)
        ry = rng_rb.randint(24, h - 20)
        if not is_sea[ry][rx] or dist_coast[ry][rx] < 16.0:
            continue
        if any(not is_sea[ry][max(0, min(w - 1, rx + dx))] for dx in (-26, -14, 14, 26)):
            continue
        wx, wy = round(rx * 0.5, 1), round(ry * 0.5, 1)
        if any(math.hypot(wx - r[0], (wy - r[1]) * 1.6) < 38.0 for r in west_ribbons):
            continue
        travel = -4.2 if ry > 440 else (3.8 if ry < 220 else -1.8)
        curve = 1.5 if ry > 420 else -1.3
        west_ribbons.append([wx, wy, round(rng_rb.uniform(19.0, 28.0), 1), curve, round(rng_rb.random(), 3), travel, round(rng_rb.uniform(-1.5, 1.5), 1), round(rng_rb.uniform(0.78, 0.98), 2)])

    # Save audit image
    box = (160, 560, 1024, 864)
    wo, wc = rgb.crop(box), clean.crop(box)
    wdiag = Image.new("RGB", (wo.width, wo.height * 2 + 28), (20, 24, 30))
    wddr = ImageDraw.Draw(wdiag)
    wddr.text((8, 4), "WEST PENINSULA BAKED CLEAN PLATE — TOP: Original  |  BOTTOM: Baked Clean + Cove Crest (red)", fill=(250, 204, 21))
    wdiag.paste(wo, (0, 22))
    wdiag.paste(wc, (0, wo.height + 26))
    for lx in range(wo.width):
        ax = box[0] + lx
        if beach_weight[ax] > 0.05:
            cy_i = int(round(crest_y[ax])) - box[1]
            if 0 <= cy_i < wo.height:
                wddr.point((lx, wo.height + 26 + cy_i), fill=(255, 65, 85))
    wdiag.save(os.path.join(VERIFY_DIR, "bake_audit_west.png"), optimize=True)

    meta = {
        "cove": {"x0": c_x0_w, "step": 2, "swashW": SWASH_ART_PX * 0.5, "crestY": crest_arr, "seaRgb": list(med_sea)},
        "rockCoast": west_rock_coast,
        "ribbons": west_ribbons,
        "wavelets": west_wavelets,
        "stars": west_stars,
    }
    stats = {
        "removed_pebble_crumbs": removed_pebbles,
        "leftover_sea_foam": leftover_foam,
        "pier_wood_changed": pier_changed,
        "bridge_wood_changed": bridge_changed,
        "seastack_changed": seastack_changed,
        "cove_cols": len(crest_arr),
        "rock_coast_pts": len(west_rock_coast),
    }
    return clean.convert("RGBA"), meta, stats


def analyze_sandbox_full_intact(sg_orig: Image.Image) -> dict:
    """Read-only analysis of FULL-WIDTH Sandbox South Lake (2048x1408, y=1180..1408).
    NEVER modifies sandbox/ground.png!
    """
    rgb = sg_orig.convert("RGB")
    full_w, full_h = rgb.size
    ay0 = 1180
    crop = rgb.crop((0, ay0, full_w, full_h))
    w, h = crop.size
    spx = crop.load()

    is_lake = [[False] * w for _ in range(h)]
    q: deque[tuple[int, int]] = deque()
    for ly in range(h - 10, h):
        for lx in range(w):
            r, g, b = spx[lx, ly]
            if b > r + 10 and b > 105:
                is_lake[ly][lx] = True
                q.append((lx, ly))
    while q:
        cx, cy = q.popleft()
        for nx, ny in ((cx + 1, cy), (cx - 1, cy), (cx, cy + 1), (cx, cy - 1)):
            if not (0 <= nx < w and 0 <= ny < h) or is_lake[ny][nx]:
                continue
            r, g, b = spx[nx, ny]
            if (b > r + 10 and b > 95 and g > 75) or (b > r + 16 and b > 110):
                is_lake[ny][nx] = True
                q.append((nx, ny))

    seed_edge = [[False] * w for _ in range(h)]
    for ly in range(1, h - 1):
        for lx in range(1, w - 1):
            if is_lake[ly][lx] and not (is_lake[ly - 1][lx] and is_lake[ly + 1][lx] and is_lake[ly][lx - 1] and is_lake[ly][lx + 1]):
                seed_edge[ly][lx] = True
    dist_edge = chamfer_distance(is_lake, seed_edge, max_d=36.0)

    # Shore & lake-rock edge breath anchors
    lake_edge = extract_rock_coast_points(
        is_lake, dist_edge, skip_fn=lambda _ax, _ay: False, offset_x=0, offset_y=ay0, min_spacing_w=6.5
    )
    lake_edge_compact = [[p[0], p[1]] for p in lake_edge]

    wavelets_d = scatter_points_art(is_lake, dist_edge, min_dist_art=6.0, min_spacing_w=17.5, count=46, seed=204, offset_x=0, offset_y=ay0)
    lake_wavelets = [[p["wx"], p["wy"], p["len"], p["phase"], p["drift"], p["bright"], p["hasSub"]] for p in wavelets_d]

    stars_d = scatter_points_art(is_lake, dist_edge, min_dist_art=8.0, min_spacing_w=32.0, count=16, seed=512, offset_x=0, offset_y=ay0)
    lake_stars = [[p["wx"], p["wy"], p["phase"], p["size"]] for p in stars_d]

    rng_lr = random.Random(303)
    lake_ribbons: list[list[float]] = []
    for _ in range(900):
        if len(lake_ribbons) >= 18:
            break
        rx = rng_lr.randint(36, w - 36)
        ry = rng_lr.randint(18, h - 14)
        if not is_lake[ry][rx] or dist_edge[ry][rx] < 10.0:
            continue
        if any(not is_lake[ry][max(0, min(w - 1, rx + dx))] for dx in (-20, -10, 10, 20)):
            continue
        wx, wy = round(rx * 0.5, 1), round((ay0 + ry) * 0.5, 1)
        if any(math.hypot(wx - r[0], (wy - r[1]) * 1.5) < 42.0 for r in lake_ribbons):
            continue
        lake_ribbons.append([wx, wy, round(rng_lr.uniform(16.0, 24.0), 1), 1.0, round(rng_lr.random(), 3), -2.6, round(rng_lr.uniform(-1.0, 1.0), 1), round(rng_lr.uniform(0.68, 0.86), 2)])

    return {
        "lakeEdge": lake_edge_compact,
        "ribbons": lake_ribbons,
        "wavelets": lake_wavelets,
        "stars": lake_stars,
    }


def bake_town_fountain_plan2(src_im: Image.Image) -> tuple[Image.Image, list[list[int]], dict]:
    """Plan 2 Pelican Bicycle Fountain cleaner:
    Gently removes frozen basin foam clumps, static circular basin ripples, and 18px of frozen
    floating mist dots while leaving pelican, bicycle, stone rim, pedestal stone & basin reflections 100% intact.
    Also extracts compact local-world horizontal water spans (`[wy, x0, x1]`) for zero-bleed JS clipping.
    """
    im = src_im.copy().convert("RGBA")
    w, h = im.size
    px = im.load()

    def is_clean_basin_water(r: int, g: int, b: int, a: int) -> bool:
        if a < 180:
            return False
        return (b >= r + 24) and (b >= 115) and (g >= 85) and (r <= 158)

    def is_basin_foam_or_ripple(r: int, g: int, b: int, a: int) -> bool:
        if a < 120:
            return False
        if b >= r - 2 and g >= 168 and b >= 198 and (r + g + b) >= 515:
            return True
        if b >= r + 8 and r >= 132 and g >= 186 and b >= 214:
            return True
        return False

    in_basin_zone = [[False] * w for _ in range(h)]
    clean_water = [[False] * w for _ in range(h)]
    to_clean = [[False] * w for _ in range(h)]

    for y in range(96, min(h, 178)):
        for x in range(34, min(w, 210)):
            nx = (x - 121.0) / 83.0
            ny = (y - 137.0) / 39.5
            if nx * nx + ny * ny > 1.0:
                continue
            if 90 <= x <= 152 and y <= 143:
                continue
            if y < 104 and 72 <= x <= 170:
                continue
            r, g, b, a = px[x, y]
            if a < 120:
                continue
            if r > b + 6 or (r < 80 and g < 95 and b < 110):
                continue
            in_basin_zone[y][x] = True
            if is_clean_basin_water(r, g, b, a):
                clean_water[y][x] = True
            elif is_basin_foam_or_ripple(r, g, b, a):
                to_clean[y][x] = True

    # Protect falling jet shafts above splash impact
    for y in range(96, 131):
        for x in range(57, 67):
            to_clean[y][x] = False
        for x in range(176, 187):
            to_clean[y][x] = False

    # Dilate 1px into pale foam halo inside water basin only
    halo_add = []
    for y in range(100, min(h - 1, 176)):
        for x in range(36, min(w - 1, 208)):
            if not in_basin_zone[y][x] or to_clean[y][x]:
                continue
            r, g, b, a = px[x, y]
            if r >= 115 and g >= 175 and b >= 205 and b >= r:
                if any(to_clean[y + dy][x + dx] for dy in (-1, 0, 1) for dx in (-1, 0, 1)):
                    halo_add.append((x, y))
    for x, y in halo_add:
        to_clean[y][x] = True
        clean_water[y][x] = False

    filled = [[clean_water[y][x] for x in range(w)] for y in range(h)]
    grid_rgb = [[px[x, y][:3] for x in range(w)] for y in range(h)]
    pending = [(x, y) for y in range(h) for x in range(w) if to_clean[y][x]]
    cleaned_basin_px = len(pending)

    for _pass in range(28):
        if not pending:
            break
        next_pending = []
        updates = []
        for x, y in pending:
            sr = sg = sb = cnt = 0
            for dy in (-2, -1, 0, 1, 2):
                ny = y + dy
                if not (0 <= ny < h):
                    continue
                for dx in (-2, -1, 0, 1, 2):
                    nx = x + dx
                    if 0 <= nx < w and filled[ny][nx]:
                        wt = 2 if (abs(dx) <= 1 and abs(dy) <= 1) else 1
                        cr, cg, cb = grid_rgb[ny][nx]
                        sr += cr * wt
                        sg += cg * wt
                        sb += cb * wt
                        cnt += wt
            if cnt >= 2:
                updates.append((x, y, (sr // cnt, sg // cnt, sb // cnt)))
            else:
                next_pending.append((x, y))
        if not updates:
            break
        for x, y, rgb in updates:
            grid_rgb[y][x] = rgb
            filled[y][x] = True
        pending = next_pending

    for _smooth in range(2):
        new_vals = {}
        for y in range(h):
            for x in range(w):
                if not to_clean[y][x] or not filled[y][x]:
                    continue
                sr = sg = sb = cnt = 0
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < w and 0 <= ny < h and (filled[ny][nx] or clean_water[ny][nx]):
                            cr, cg, cb = grid_rgb[ny][nx]
                            sr += cr
                            sg += cg
                            sb += cb
                            cnt += 1
                if cnt:
                    new_vals[(x, y)] = (sr // cnt, sg // cnt, sb // cnt)
        for (x, y), rgb in new_vals.items():
            grid_rgb[y][x] = rgb

    for y in range(h):
        for x in range(w):
            if to_clean[y][x] and filled[y][x]:
                nr, ng, nb = grid_rgb[y][x]
                _, _, _, oa = px[x, y]
                px[x, y] = (nr, ng, nb, oa)

    removed_air_dots = 0
    for (x0, x1, y0, y1) in ((38, 56, 78, 95), (189, 202, 76, 95)):
        vis = set()
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                if (x, y) in vis:
                    continue
                r, g, b, a = px[x, y]
                if a < 40 or not (b >= r - 2 and (b >= 150 or (r >= 185 and g >= 200))):
                    continue
                comp = []
                q = deque([(x, y)])
                vis.add((x, y))
                touches_stone = False
                while q:
                    cx, cy = q.popleft()
                    comp.append((cx, cy))
                    for dy in (-1, 0, 1):
                        for dx in (-1, 0, 1):
                            nx, ny = cx + dx, cy + dy
                            if not (0 <= nx < w and 0 <= ny < h):
                                continue
                            nr, ng, nb, na = px[nx, ny]
                            if na >= 80 and not (nb >= nr - 2 and (nb >= 140 or (nr >= 180 and ng >= 195))):
                                touches_stone = True
                            if x0 <= nx <= x1 and y0 <= ny <= y1 and (nx, ny) not in vis and na >= 40:
                                if nb >= nr - 2 and (nb >= 140 or (nr >= 180 and ng >= 195)):
                                    vis.add((nx, ny))
                                    q.append((nx, ny))
                if len(comp) <= 22 and not touches_stone:
                    for cx, cy in comp:
                        px[cx, cy] = (0, 0, 0, 0)
                        removed_air_dots += 1

    # Soften static pedestal front lip white spike by 45% so live jewel twinkle pulses cleanly
    for y in range(116, 125):
        for x in range(112, 130):
            r, g, b, a = px[x, y]
            if a >= 180 and r >= 225 and g >= 238 and b >= 245:
                px[x, y] = (int(r * 0.55 + 118 * 0.45), int(g * 0.55 + 206 * 0.45), int(b * 0.55 + 236 * 0.45), a)

    # Extract compact 1x local-world basin water horizontal spans [wy, x0, x1] (prop world size = 120 x 118)
    basin_spans: list[list[int]] = []
    for wy in range(48, 89):
        ay = min(h - 1, int(round(wy * (h / 118.0))))
        in_run = False
        sx = 0
        for wx in range(16, 106):
            ax = min(w - 1, int(round(wx * (w / 120.0))))
            is_b = False
            if 34 <= ax <= 208 and 96 <= ay <= 176 and not (91 <= ax <= 151 and ay <= 142):
                r, g, b, a = px[ax, ay]
                if a >= 140 and (b >= r + 16) and (b >= 110):
                    is_b = True
            if is_b:
                if not in_run:
                    sx = wx
                    in_run = True
            else:
                if in_run:
                    if wx - sx >= 2:
                        basin_spans.append([wy, sx, wx - 1])
                    in_run = False
        if in_run and (106 - sx >= 2):
            basin_spans.append([wy, sx, 105])

    # Verify zero hits on warm stone & upper pelican/bicycle
    spx = src_im.load()
    warm_stone_hit = 0
    pelican_bike_hit = 0
    for y in range(h):
        for x in range(w):
            if spx[x, y] != px[x, y]:
                r, g, b, _ = spx[x, y]
                if r > b + 6:
                    warm_stone_hit += 1
                if y < 104 and 65 <= x <= 178:
                    pelican_bike_hit += 1

    stats = {
        "cleaned_basin_px": cleaned_basin_px,
        "removed_air_dots": removed_air_dots,
        "basin_spans": len(basin_spans),
        "warm_stone_hit": warm_stone_hit,
        "pelican_bike_hit": pelican_bike_hit,
    }
    return im, basin_spans, stats


def sync_renderer_meta(meta_out: dict) -> None:
    renderer_path = os.path.join(ROOT, "ui/life-town-renderer.js")
    with open(renderer_path, "rb") as f:
        raw = f.read().decode("utf-8")
    nl = "\r\n" if "\r\n" in raw else "\n"
    start_marker = "  // <WATER_RUNTIME_META_START>"
    end_marker = "  // <WATER_RUNTIME_META_END>"
    i0 = raw.index(start_marker)
    i1 = raw.index(end_marker) + len(end_marker)

    def dump_obj(d: dict) -> str:
        return json.dumps(d, separators=(",", ":"))

    lines = [
        start_marker,
        "  const WATER_RUNTIME_META = {",
        f"    town: {dump_obj(meta_out['town'])},",
        f"    west_peninsula: {dump_obj(meta_out['west_peninsula'])},",
        f"    sandbox: {dump_obj(meta_out['sandbox'])},",
        "  };",
        end_marker,
    ]
    replacement = nl.join(lines)
    updated = raw[:i0] + replacement + raw[i1:]
    with open(renderer_path, "wb") as f:
        f.write(updated.encode("utf-8"))
    print(f"Synced WATER_RUNTIME_META into {renderer_path} ({len(replacement)} chars)")


def main() -> None:
    os.makedirs(VERIFY_DIR, exist_ok=True)
    from_git = "--from-git-head" in sys.argv
    dry_run = "--dry-run" in sys.argv
    sync_only = "--sync-js-only" in sys.argv
    fountain_only = "--fountain-only" in sys.argv
    meta_path = os.path.join(VERIFY_DIR, "water_runtime_meta.json")

    if sync_only:
        with open(meta_path, "r", encoding="utf-8") as f:
            meta_out = json.load(f)
        sync_renderer_meta(meta_out)
        return

    if fountain_only:
        print(f"Baking Pelican Fountain Plan 2 only (from_git_head={from_git}, dry_run={dry_run})...")
        fg = load_image("ui/assets/town/hd/layers/town/fountain.png", from_git)
        fountain_baked, fountain_spans, f_stats = bake_town_fountain_plan2(fg)
        print(f"[FOUNTAIN PLAN 2] {f_stats}")
        with open(meta_path, "r", encoding="utf-8") as f:
            meta_out = json.load(f)
        meta_out["town"]["fountainBasinSpans"] = fountain_spans
        with open(meta_path, "w", encoding="utf-8") as f:
            json.dump(meta_out, f, separators=(",", ":"))
        print(f"Updated metadata: {meta_path} ({os.path.getsize(meta_path)} bytes)")
        if not dry_run:
            fountain_baked.save(TOWN_FOUNTAIN, optimize=True)
            sync_renderer_meta(meta_out)
            print(f"Wrote Plan-2 cleaned fountain:\n  - {TOWN_FOUNTAIN}")
        else:
            print("Dry-run: skipped overwriting fountain.png.")
        return

    print(f"Loading ground & fountain images (from_git_head={from_git}, dry_run={dry_run})...")
    tg = load_image("ui/assets/town/hd/layers/town/ground.png", from_git)
    fg = load_image("ui/assets/town/hd/layers/town/fountain.png", from_git)
    wg = load_image("ui/assets/town/hd/layers/west_peninsula/ground.png", from_git)
    sg = load_image("ui/assets/town/hd/layers/sandbox/ground.png", from_git)

    town_baked, town_meta, town_stats = bake_town_ground(tg)
    print(f"[TOWN BAKED] {town_stats}")
    fountain_baked, fountain_spans, f_stats = bake_town_fountain_plan2(fg)
    town_meta["fountainBasinSpans"] = fountain_spans
    print(f"[FOUNTAIN PLAN 2] {f_stats}")
    west_baked, west_meta, west_stats = bake_west_ground(wg)
    print(f"[WEST BAKED] {west_stats}")
    sandbox_meta = analyze_sandbox_full_intact(sg)
    print(
        f"[SANDBOX INTACT] lakeEdge={len(sandbox_meta['lakeEdge'])}, "
        f"ribbons={len(sandbox_meta['ribbons'])}, wavelets={len(sandbox_meta['wavelets'])}, stars={len(sandbox_meta['stars'])}"
    )

    meta_out = {
        "town": town_meta,
        "west_peninsula": west_meta,
        "sandbox": sandbox_meta,
    }
    with open(meta_path, "w", encoding="utf-8") as f:
        json.dump(meta_out, f, separators=(",", ":"))
    print(f"Saved metadata: {meta_path} ({os.path.getsize(meta_path)} bytes)")

    if not dry_run:
        town_baked.save(TOWN_GROUND, optimize=True)
        fountain_baked.save(TOWN_FOUNTAIN, optimize=True)
        west_baked.save(WEST_GROUND, optimize=True)
        sync_renderer_meta(meta_out)
        print(f"Wrote clean Plan-A grounds & Plan-2 fountain:\n  - {TOWN_GROUND}\n  - {TOWN_FOUNTAIN}\n  - {WEST_GROUND}")
    else:
        print("Dry-run: skipped overwriting ground.png / fountain.png files.")


if __name__ == "__main__":
    main()
