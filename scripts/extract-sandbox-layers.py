#!/usr/bin/env python3
"""Build 64x44 expanded Sandbox Valley (山谷自由领地) layered assets + 9 HD buildable blueprints.

Outputs:
- ui/assets/town/hd/layers/sandbox/ground.png (2048x1408 art px = 64x44 tiles)
- ui/assets/town/hd/layers/sandbox/{west_arch,valley_oak,crystal_cluster_a,crystal_cluster_b}.png
- ui/assets/town/hd/layers/sandbox/buildings/{cottage,greenhouse_shed,onsen_pavilion,windmill,gazebo,campfire_camp,stall,wishing_well,rose_pergola}.png
- ui/assets/town/hd/layers/sandbox/manifest.json
- ui/assets/town/hd/layers/_verify/sandbox_{buildings_preview,recomposed}.png
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "ui" / "assets" / "town" / "hd" / "raw_layers"
PROPS_DIR = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "props"
OUT_SB = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "sandbox"
OUT_BLDG = OUT_SB / "buildings"
OUT_SB_PROPS = OUT_SB / "props"
OUT_TILES = OUT_SB / "tiles"
OUT_VERIFY = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "_verify"
TOWN_GROUND = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "town" / "ground.png"

SRC_EMPTY_BG = RAW_DIR / "Gemini_Generated_Image_fktcxufktcxufktc (1).jpeg"
SRC_MASTER_HD = ROOT / "ui" / "assets" / "town" / "hd" / "sandbox_hd.png"
SRC_VALLEY_SPRITES = RAW_DIR / "Gemini_Generated_Image_fktcxufktcxufktc (3).png"
SRC_BUILDINGS_SHEET = RAW_DIR / "Gemini_Generated_Image_ohdkdkohdkdkohdk.png"
SRC_BUILDINGS_SIDE = (
    RAW_DIR / "sandbox_buildings_side.png"
    if (RAW_DIR / "sandbox_buildings_side.png").exists()
    else RAW_DIR / "Gemini_Generated_Image_7lsx4i7lsx4i7lsx.png"
)
SRC_BUILDINGS_BACK = (
    RAW_DIR / "sandbox_buildings_back.png"
    if (RAW_DIR / "sandbox_buildings_back.png").exists()
    else RAW_DIR / "Gemini_Generated_Image_42zhol42zhol42zh.png"
)
SRC_PROPS_DIRS = (
    RAW_DIR / "sandbox_props_dirs.png"
    if (RAW_DIR / "sandbox_props_dirs.png").exists()
    else RAW_DIR / "Gemini_Generated_Image_42zhol42zhol42zh (1).png"
)

COLS, ROWS = 64, 44
TILE_ART = 32
ART_W, ART_H = COLS * TILE_ART, ROWS * TILE_ART  # 2048 x 1408

# 3x3 buildable blueprints order across Front / Side (East) / Back (North) sheets
# (blueprint_key, grid_w, grid_h, max_export_w, max_export_h, side_max_w, side_max_h)
BLUEPRINT_GRID: list[tuple[str, int, int, int, int, int, int]] = [
    ("cottage",         4, 4, 152, 152, 152, 152),
    ("greenhouse_shed", 4, 4, 152, 152, 152, 152),
    ("onsen_pavilion",  4, 4, 152, 152, 152, 152),
    ("windmill",        3, 4, 132, 160, 146, 160),
    ("gazebo",          4, 3, 146, 136, 138, 146),
    ("campfire_camp",   3, 3, 128, 120, 132, 124),
    ("stall",           3, 3, 120, 120, 120, 128),
    ("wishing_well",    2, 2,  86,  96,  86,  96),
    ("rose_pergola",    3, 2, 118, 112, 108, 134),
]

# 3x3 directional courtyard props sheet order (side=East facing right, back=North facing away)
# (out_stem, max_w, max_h)
PROP_DIRS_GRID: list[tuple[str, int, int]] = [
    ("prop_bench_side",        60, 94),
    ("prop_camp_chair_side",   54, 68),
    ("prop_easel_side",        54, 78),
    ("prop_mailbox_side",      48, 66),
    ("prop_guitar_stump_side", 64, 68),
    ("prop_bench_back",        84, 58),
    ("prop_camp_chair_back",   54, 66),
    ("prop_easel_back",        54, 78),
    ("prop_mailbox_back",      38, 66),
]


def trim_and_resize(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    rgba = im.convert("RGBA")
    bb = rgba.getchannel("A").point(lambda v: 255 if v > 20 else 0).getbbox()
    if bb:
        rgba = rgba.crop(bb)
    w, h = rgba.size
    scale = min(max_w / max(1, w), max_h / max(1, h))
    nw = max(8, int(round(w * scale)))
    nh = max(8, int(round(h * scale)))
    return rgba.resize((nw, nh), Image.Resampling.LANCZOS)


def extract_valley_components(path: Path) -> list[Image.Image]:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    sm = im.getchannel("A").resize((w // 16, h // 16), Image.Resampling.BILINEAR)
    sw, sh = sm.size
    spx = sm.load()
    vis = set()
    comps: list[tuple[int, int, Image.Image]] = []
    for y in range(sh):
        for x in range(sw):
            if (x, y) in vis or spx[x, y] <= 24:
                continue
            q = [(x, y)]
            vis.add((x, y))
            xs, ys = [], []
            while q:
                cx, cy = q.pop()
                xs.append(cx)
                ys.append(cy)
                for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                    if 0 <= nx < sw and 0 <= ny < sh and (nx, ny) not in vis and spx[nx, ny] > 24:
                        vis.add((nx, ny))
                        q.append((nx, ny))
            if len(xs) >= 12:
                rx0 = max(0, min(xs) * 16 - 8)
                ry0 = max(0, min(ys) * 16 - 8)
                rx1 = min(w, (max(xs) + 1) * 16 + 8)
                ry1 = min(h, (max(ys) + 1) * 16 + 8)
                sub = im.crop((rx0, ry0, rx1, ry1))
                bb = sub.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
                if bb:
                    comps.append((rx0 + bb[0], ry0 + bb[1], sub.crop(bb)))
    comps.sort(key=lambda c: (c[1] // 400, c[0]))
    return [c[2] for c in comps]


def feathered_paste(dst: Image.Image, patch: Image.Image, xy: tuple[int, int], feather: int = 36, sides: str = "lrtb") -> None:
    pw, ph = patch.size
    mask = Image.new("L", (pw, ph), 255)
    mpx = mask.load()
    f = max(1, feather)
    for y in range(ph):
        my = 255
        if "t" in sides and y < f:
            my = min(my, int(255 * y / f))
        if "b" in sides and y >= ph - f:
            my = min(my, int(255 * (ph - 1 - y) / f))
        for x in range(pw):
            mx = my
            if "l" in sides and x < f:
                mx = min(mx, int(255 * x / f))
            if "r" in sides and x >= pw - f:
                mx = min(mx, int(255 * (pw - 1 - x) / f))
            if mx < 255:
                mpx[x, y] = mx
    if f >= 8:
        mask = mask.filter(ImageFilter.GaussianBlur(radius=min(6, f // 6)))
    dst.paste(patch, xy, mask)


def build_expanded_ground() -> Image.Image:
    # Base clean empty valley ground normalized to original 48x36 (1536x1152)
    base = Image.open(SRC_EMPTY_BG).convert("RGB").resize((1536, 1152), Image.Resampling.LANCZOS)
    master = Image.open(SRC_MASTER_HD).convert("RGB").resize((1536, 1152), Image.Resampling.LANCZOS)

    # Restore static crystal mine cliff & east stone stairs cleanly from master onto base copy
    # while keeping the central meadow 100% clean from base.
    canvas = Image.new("RGB", (ART_W, ART_H), (122, 152, 68))

    # 1. Fill interior meadow with overlapping clean grass patches from base (tx 9..38, ty 9..27 -> x 288..1216, y 288..864)
    g_patch_a = base.crop((288, 320, 1152, 832))   # 864 x 512 clean sunlit grass
    g_patch_b = base.crop((416, 352, 1184, 832)).transpose(Image.Transpose.FLIP_LEFT_RIGHT)  # 768 x 480
    # Tile base fill first without gaps
    for yy in range(192, ART_H - 192, 420):
        for xx in range(128, ART_W - 128, 680):
            src = g_patch_a if ((xx // 680 + yy // 420) % 2 == 0) else g_patch_b
            feathered_paste(canvas, src, (xx, yy), feather=64, sides="lrtb")

    # 2. North cliff & forest band (ty 0..8, y 0..272)
    # Lay down full continuous cliff & forest backing across x=0..ART_W first (ZERO green canvas gaps!)
    canvas.paste(base.crop((0, 0, 576, 272)), (0, 0))
    canvas.paste(base.crop((960, 0, 1536, 272)), (ART_W - 576, 0))
    # Extend rock cliff & trees solidly UNDER the centered mine mouth (x=480..1024 and x=1024..1560)
    forest_ext_l = base.crop((240, 0, 624, 272))  # 384px wide
    forest_ext_r = base.crop((912, 0, 1296, 272)) # 384px wide
    feathered_paste(canvas, forest_ext_l, (520, 0), feather=36, sides="lb")
    feathered_paste(canvas, forest_ext_l.transpose(Image.Transpose.FLIP_LEFT_RIGHT), (660, 0), feather=40, sides="lb")
    feathered_paste(canvas, forest_ext_r, (1144, 0), feather=36, sides="rb")
    feathered_paste(canvas, forest_ext_r.transpose(Image.Transpose.FLIP_LEFT_RIGHT), (1004, 0), feather=40, sides="rb")
    # Now composite the Natural North Cliff Crystal Mine Mouth seamlessly OVER the continuous rock cliff!
    mine_patch = master.crop((592, 0, 944, 288))
    feathered_paste(canvas, mine_patch, (848, 0), feather=36, sides="lrb")

    # 3. West border & West Archway corridor (tx 0..10, keep y=256..864 at exact same y so West Archway stays at ty 12..17, doorTile=[3,16]!)
    west_upper = base.crop((0, 240, 320, 864))
    feathered_paste(canvas, west_upper, (0, 240), feather=40, sides="rtb")
    # Extend west forest down 8 tiles (y 800..1184)
    west_ext = base.crop((0, 608, 320, 960))
    feathered_paste(canvas, west_ext, (0, 820), feather=44, sides="rtb")

    # 4. East border & East Stone Stairs future expansion trail (tx 54..63, x 1728..2048)
    east_upper = master.crop((1216, 240, 1536, 864))
    feathered_paste(canvas, east_upper, (ART_W - 320, 240), feather=40, sides="ltb")
    # Extend east border forest down 8 tiles
    east_ext = base.crop((1216, 624, 1536, 960))
    feathered_paste(canvas, east_ext, (ART_W - 320, 820), feather=44, sides="ltb")

    # 5. South shoreline & lake band (ty 35..43, y 1120..1408)
    # Fill continuous middle shoreline solidly first so corners/seams NEVER expose green canvas!
    south_h = 288  # base y 864..1152
    shore_mid_a = base.crop((416, 1152 - south_h, 1088, 1152))  # 672px wide
    shore_mid_b = base.crop((448, 1152 - south_h, 1056, 1152)).transpose(Image.Transpose.FLIP_LEFT_RIGHT)  # 608px wide
    canvas.paste(shore_mid_a, (480, ART_H - south_h))
    feathered_paste(canvas, shore_mid_b, (980, ART_H - south_h), feather=48, sides="lt")
    feathered_paste(canvas, base.crop((0, 1152 - south_h, 544, 1152)), (0, ART_H - south_h), feather=36, sides="rt")
    feathered_paste(canvas, base.crop((992, 1152 - south_h, 1536, 1152)), (ART_W - 544, ART_H - south_h), feather=36, sides="lt")

    # 6. Zero-collision subtle ground micro-details along perimeter & approaches (keeps buildable center super clean)
    rgba = canvas.convert("RGBA")
    stamps = [
        ("stepping_stones", 268, 534, 0.90),   # West archway welcome stones
        ("stepping_stones", 1024, 286, 0.92),  # North mine approach stones
        ("stepping_stones", 1804, 520, 0.90),  # East expansion trail approach stones
        ("wildflower_tuft", 190, 310, 0.88),
        ("wildflower_tuft", 430, 272, 0.85),
        ("wildflower_tuft", 750, 268, 0.86),
        ("wildflower_tuft", 1290, 268, 0.88),
        ("wildflower_tuft", 1620, 278, 0.84),
        ("wildflower_tuft", 360, 1142, 0.90),
        ("wildflower_tuft", 860, 1148, 0.88),
        ("wildflower_tuft", 1260, 1146, 0.90),
        ("wildflower_tuft", 1670, 1142, 0.86),
    ]
    for prop_id, cx, by, sc in stamps:
        p = PROPS_DIR / f"{prop_id}.png"
        if not p.exists():
            continue
        sp = Image.open(p).convert("RGBA")
        sw, sh = max(8, int(round(sp.size[0] * sc))), max(8, int(round(sp.size[1] * sc)))
        sp = sp.resize((sw, sh), Image.Resampling.LANCZOS)
        rgba.alpha_composite(sp, (cx - sw // 2, by - sh))

    return rgba.convert("RGB")


def make_seamless_tile(src: Image.Image, size: int = 64) -> Image.Image:
    """Turn a hand-painted HD texture crop into a seamless tileable (size x size) swatch via half-offset blending."""
    im = src.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)
    half = size // 2
    # Shift by half in X and Y so original edges move to center, then blend original patch softly over the center cross
    shifted = Image.new("RGB", (size, size))
    shifted.paste(im.crop((half, half, size, size)), (0, 0))
    shifted.paste(im.crop((0, half, half, size)), (half, 0))
    shifted.paste(im.crop((half, 0, size, half)), (0, half))
    shifted.paste(im.crop((0, 0, half, half)), (half, half))
    # Radial/diamond center mask preserving shifted outer borders (which are 100% seamless!) while replacing center seam
    mask = Image.new("L", (size, size), 0)
    mpx = mask.load()
    for y in range(size):
        dy = abs(y - (half - 0.5)) / half
        for x in range(size):
            dx = abs(x - (half - 0.5)) / half
            d = max(dx, dy)
            # 1 inside center (d <= 0.45), smooth fade to 0 by d >= 0.85
            val = 1.0 - max(0.0, min(1.0, (d - 0.42) / 0.43))
            mpx[x, y] = int(round(val * 255))
    mask = mask.filter(ImageFilter.GaussianBlur(radius=3))
    out = shifted.copy()
    out.paste(im, (0, 0), mask)
    return out


def _hash2(ix: int, iy: int, seed: int) -> float:
    n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFF) / 65535.0


def _tile_noise(x: int, y: int, size: int, period: int, seed: int) -> float:
    """Periodic 2D smooth value noise on a [0, size) torus with `period` cells."""
    fx = (x / size) * period
    fy = (y / size) * period
    x0 = int(math.floor(fx)) % period
    y0 = int(math.floor(fy)) % period
    x1 = (x0 + 1) % period
    y1 = (y0 + 1) % period
    tx = fx - math.floor(fx)
    ty = fy - math.floor(fy)
    tx = tx * tx * (3.0 - 2.0 * tx)
    ty = ty * ty * (3.0 - 2.0 * ty)
    v00 = _hash2(x0, y0, seed)
    v10 = _hash2(x1, y0, seed)
    v01 = _hash2(x0, y1, seed)
    v11 = _hash2(x1, y1, seed)
    a = v00 + (v10 - v00) * tx
    b = v01 + (v11 - v01) * tx
    return a + (b - a) * ty


def _clamp8(v: float) -> int:
    return max(0, min(255, int(round(v))))


def synth_dirt_128() -> Image.Image:
    """128x128 (4x4 tile) seamless sunlit warm earth/dirt pixel texture — zero green blotches, zero seams."""
    N = 128
    # Paint on 64x64 pixel-art grid then 2x nearest-upscale so pixel size matches 32px/tile HD art!
    S = 64
    im = Image.new("RGB", (S, S))
    px = im.load()
    for y in range(S):
        for x in range(S):
            n1 = _tile_noise(x, y, S, 4, 11)
            n2 = _tile_noise(x, y, S, 8, 23)
            n3 = _tile_noise(x, y, S, 16, 37)
            v = n1 * 0.45 + n2 * 0.35 + n3 * 0.20
            # Subtle warm sandy ochre matching Town/West dirt roads
            r = 196 + (v - 0.5) * 34
            g = 156 + (v - 0.5) * 28
            b = 94 + (v - 0.5) * 22
            # Occasional tiny soft pebbles (non-grid)
            peb = _hash2(x, y, 71)
            if peb > 0.968:
                r -= 24
                g -= 22
                b -= 16
            elif peb < 0.025:
                r += 18
                g += 15
                b += 10
            px[x, y] = (_clamp8(r), _clamp8(g), _clamp8(b))
    return im.resize((N, N), Image.Resampling.NEAREST)


def synth_wood_128() -> Image.Image:
    """128x128 (4x4 tile) seamless staggered warm cedar deck planks — zero pier posts, crisp pixel grain."""
    N = 128
    S = 64  # 16px per tile -> 2 planks high per tile (each plank = 8px tall -> 16 art px)
    im = Image.new("RGB", (S, S))
    px = im.load()
    plank_h = 8
    # Staggered vertical joints for 8 plank rows across 64px width
    row_joints = [
        [0, 32],
        [14, 46],
        [6, 38],
        [22, 54],
        [10, 42],
        [28, 58],
        [4, 34],
        [18, 50],
    ]
    row_tints = [0, -7, 6, -4, 4, -8, 3, -5]
    for y in range(S):
        row = y // plank_h
        ly = y % plank_h
        joints = row_joints[row]
        base_tint = row_tints[row]
        for x in range(S):
            # Determine which plank segment along X for slight plank-to-plank warmth variation
            seg = 0 if (joints[0] <= x < joints[1]) else 1
            seg_tint = base_tint + (5 if seg == 0 else -4)
            is_h_seam = (ly == plank_h - 1)
            is_h_hi = (ly == 0)
            is_v_seam = (x in joints)
            is_v_hi = ((x - 1) % S in joints)
            # Subtle horizontal wood grain streak
            grain = _tile_noise(x, y * 3, S, 16, 101 + row) * 0.6 + _tile_noise(x, y, S, 8, 131) * 0.4
            r = 176 + seg_tint + (grain - 0.5) * 18
            g = 119 + seg_tint * 0.72 + (grain - 0.5) * 14
            b = 71 + seg_tint * 0.45 + (grain - 0.5) * 10
            if is_h_seam or is_v_seam:
                r, g, b = 96, 58, 33
            elif is_h_hi:
                r += 16
                g += 13
                b += 9
            elif is_v_hi:
                r += 10
                g += 8
                b += 6
            # Subtle nail rivets near plank joints (offset 2px from joint, centered vertically on plank)
            for jx in joints:
                if ly in (2, 5) and (x == (jx + 2) % S or x == (jx - 2) % S):
                    r, g, b = 88, 53, 30
            px[x, y] = (_clamp8(r), _clamp8(g), _clamp8(b))
    return im.resize((N, N), Image.Resampling.NEAREST)


def synth_pond_128() -> Image.Image:
    """128x128 (4x4 tile) seamless calm turquoise pond water — smooth organic ripples, zero grid plaid."""
    N = 128
    S = 64
    im = Image.new("RGB", (S, S))
    px = im.load()
    for y in range(S):
        for x in range(S):
            # Gently stretched horizontal ripples for classic RPG water feel
            n1 = _tile_noise(x, (y * 2) % S, S, 4, 211)
            n2 = _tile_noise((x + 17) % S, (y * 2) % S, S, 8, 227)
            n3 = _tile_noise(x, y, S, 16, 241)
            v = n1 * 0.50 + n2 * 0.35 + n3 * 0.15
            # Serene clear turquoise matching Town bay & Sandbox south lake
            r = 52 + (v - 0.5) * 26
            g = 158 + (v - 0.5) * 28
            b = 192 + (v - 0.5) * 22
            # Soft subtle caustic highlight bands (gentle, never stark white crosses!)
            if v > 0.67:
                r += 18
                g += 20
                b += 16
            elif v < 0.34:
                r -= 10
                g -= 12
                b -= 8
            px[x, y] = (_clamp8(r), _clamp8(g), _clamp8(b))
    return im.resize((N, N), Image.Resampling.NEAREST)


def synth_park_bench_side() -> Image.Image:
    """44x84 HD pixel-art side-facing wooden park bench (facing RIGHT) matching props/park_bench.png palette."""
    # Draw on 22x42 crisp pixel grid then 2x nearest upscale to match 32 art-px/tile scale!
    W, H = 22, 42
    im = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    OUT = (72, 44, 34, 255)
    IRON = (68, 56, 52, 255)
    WOOD_DK = (126, 77, 48, 255)
    WOOD_MD = (152, 102, 64, 255)
    WOOD_LT = (182, 124, 74, 255)
    WOOD_HI = (204, 148, 92, 255)

    # Soft ground shadow
    dr.rectangle((3, 37, 19, 40), fill=(26, 32, 22, 75))
    # Backrest frame (vertical slats on the LEFT edge so bench faces RIGHT!)
    dr.rectangle((3, 3, 8, 35), fill=OUT)
    dr.rectangle((4, 4, 7, 34), fill=WOOD_MD)
    dr.rectangle((4, 4, 5, 34), fill=WOOD_HI)
    # Horizontal slat divisions along vertical backrest
    for sy in (11, 20, 29):
        dr.line((4, sy, 7, sy), fill=WOOD_DK)
    # Seat planks extending right (x=8..17, y=5..34)
    dr.rectangle((8, 5, 18, 35), fill=OUT)
    dr.rectangle((9, 6, 17, 34), fill=WOOD_LT)
    dr.rectangle((9, 6, 11, 34), fill=WOOD_MD)
    dr.rectangle((14, 6, 16, 34), fill=WOOD_HI)
    # Vertical plank seam running down the seat
    dr.line((13, 6, 13, 34), fill=WOOD_DK)
    # Top & bottom wooden armrests + iron bench legs
    for ay in (4, 32):
        dr.rectangle((4, ay, 19, ay + 3), fill=OUT)
        dr.rectangle((5, ay + 1, 18, ay + 2), fill=WOOD_HI if ay == 4 else WOOD_LT)
        dr.rectangle((16, ay + 3, 18, ay + 6), fill=IRON)
        dr.rectangle((4, ay + 3, 6, ay + 6), fill=IRON)
    return im.resize((W * 2, H * 2), Image.Resampling.NEAREST)


def export_hd_tile_swatches() -> None:
    OUT_TILES.mkdir(parents=True, exist_ok=True)
    town = Image.open(TOWN_GROUND).convert("RGB")
    # Cobble: clean unobstructed 64x64 town plaza flagstones extended seamlessly to 128x128 with subtle 2x2 variation
    c_a = make_seamless_tile(town.crop((736, 480, 800, 544)), 64)
    c_b = make_seamless_tile(town.crop((864, 480, 928, 544)), 64)
    cobble_128 = Image.new("RGB", (128, 128))
    cobble_128.paste(c_a, (0, 0))
    cobble_128.paste(c_b, (64, 0))
    cobble_128.paste(c_b.transpose(Image.Transpose.FLIP_LEFT_RIGHT), (0, 64))
    cobble_128.paste(c_a.transpose(Image.Transpose.FLIP_TOP_BOTTOM), (64, 64))
    cobble_128 = make_seamless_tile(cobble_128, 128)

    wood_h = synth_wood_128()
    swatches = {
        "cobble": cobble_128,
        "dirt":   synth_dirt_128(),
        "wood":   wood_h,
        "wood_v": wood_h.transpose(Image.Transpose.ROTATE_90),
        "pond":   synth_pond_128(),
    }
    for name, tile_im in swatches.items():
        tile_im.save(OUT_TILES / f"{name}.png", optimize=True)
        print(f"[TILE SWATCH] {name:10s} -> {tile_im.size[0]}x{tile_im.size[1]} seamless HD")

    # Render a 2x2 verification sheet showing thick 6x6 blocks of all 4 tiles!
    prev = Image.new("RGB", (520, 520), (34, 42, 34))
    dr = ImageDraw.Draw(prev)
    for idx, name in enumerate(("wood", "dirt", "pond", "cobble")):
        r, c = divmod(idx, 2)
        ox, oy = 16 + c * 252, 24 + r * 252
        im = swatches[name]
        # Tile 2x2 (256px cropped to 232px = ~7.25 tiles wide!)
        for ty in range(2):
            for tx in range(2):
                prev.paste(im, (ox + tx * 128, oy + ty * 128))
        # Crop mask border
        dr.rectangle((ox + 232, oy, ox + 256, oy + 256), fill=(34, 42, 34))
        dr.rectangle((ox, oy + 232, ox + 256, oy + 256), fill=(34, 42, 34))
        dr.text((ox, oy - 16), f"{name} (thick 7x7 preview)", fill=(250, 224, 150))
    prev.save(OUT_VERIFY / "sandbox_tiles_preview.png", optimize=True)


def main() -> None:
    OUT_SB.mkdir(parents=True, exist_ok=True)
    OUT_BLDG.mkdir(parents=True, exist_ok=True)
    OUT_SB_PROPS.mkdir(parents=True, exist_ok=True)
    OUT_VERIFY.mkdir(parents=True, exist_ok=True)
    export_hd_tile_swatches()

    # 1. Extract 9 HD buildable structures (Front / East-Side / North-Back)
    sheet_front = Image.open(SRC_BUILDINGS_SHEET).convert("RGBA")
    sheet_side = Image.open(SRC_BUILDINGS_SIDE).convert("RGBA")
    sheet_back = Image.open(SRC_BUILDINGS_BACK).convert("RGBA")
    sw, sh = sheet_front.size
    cw, ch = sw // 3, sh // 3
    preview = Image.new("RGB", (600, 600), (42, 48, 42))
    pdr = ImageDraw.Draw(preview)
    preview_4dir = Image.new("RGB", (600, 9 * 170 + 30), (36, 42, 36))
    p4dr = ImageDraw.Draw(preview_4dir)
    bldg_manifest = {}
    for idx, (bp_key, gw, gh, mw, mh, smw, smh) in enumerate(BLUEPRINT_GRID):
        r, c = divmod(idx, 3)
        box = (c * cw, r * ch, (c + 1) * cw, (r + 1) * ch)
        spr_f = trim_and_resize(sheet_front.crop(box), mw, mh)
        spr_s = trim_and_resize(sheet_side.crop(box), smw, smh)
        spr_b = trim_and_resize(sheet_back.crop(box), mw, mh)
        spr_f.save(OUT_BLDG / f"{bp_key}.png", optimize=True)
        spr_s.save(OUT_BLDG / f"{bp_key}_side.png", optimize=True)
        spr_b.save(OUT_BLDG / f"{bp_key}_back.png", optimize=True)
        bldg_manifest[bp_key] = {
            "file": f"assets/town/hd/layers/sandbox/buildings/{bp_key}.png",
            "sideFile": f"assets/town/hd/layers/sandbox/buildings/{bp_key}_side.png",
            "backFile": f"assets/town/hd/layers/sandbox/buildings/{bp_key}_back.png",
            "w": gw,
            "h": gh,
            "pxW": spr_f.size[0],
            "pxH": spr_f.size[1],
        }
        print(f"[BLDG] {bp_key:16s} front={spr_f.size[0]:3d}x{spr_f.size[1]:<3d} side={spr_s.size[0]:3d}x{spr_s.size[1]:<3d} back={spr_b.size[0]:3d}x{spr_b.size[1]:<3d}")
        ox, oy = c * 200, r * 200
        preview.paste(spr_f, (ox + (200 - spr_f.size[0]) // 2, oy + 24 + (170 - spr_f.size[1]) // 2), spr_f)
        pdr.text((ox + 8, oy + 6), f"{bp_key} ({gw}x{gh})", fill=(250, 224, 150))
        ry = 16 + idx * 170
        for col_i, (lbl, sp) in enumerate((("S(front)", spr_f), ("E(side)", spr_s), ("N(back)", spr_b))):
            px0 = col_i * 200
            preview_4dir.paste(sp, (px0 + (200 - sp.size[0]) // 2, ry + 18 + (150 - sp.size[1]) // 2), sp)
            p4dr.text((px0 + 8, ry + 2), f"{bp_key} {lbl}", fill=(250, 224, 150))
    preview.save(OUT_VERIFY / "sandbox_buildings_preview.png", optimize=True)
    preview_4dir.save(OUT_VERIFY / "sandbox_4dir_preview.png", optimize=True)

    # 1b. Extract 9 directional courtyard props (side East & back North)
    sheet_props = Image.open(SRC_PROPS_DIRS).convert("RGBA")
    pw_s, ph_s = sheet_props.size
    pcw, pch = pw_s // 3, ph_s // 3
    p_prev = Image.new("RGB", (450, 450), (36, 42, 36))
    ppdr = ImageDraw.Draw(p_prev)
    for idx, (stem, mw, mh) in enumerate(PROP_DIRS_GRID):
        r, c = divmod(idx, 3)
        cell = sheet_props.crop((c * pcw, r * pch, (c + 1) * pcw, (r + 1) * pch))
        spr = trim_and_resize(cell, mw, mh)
        spr.save(OUT_SB_PROPS / f"{stem}.png", optimize=True)
        print(f"[PROP DIR] {stem:24s} -> {spr.size[0]:3d}x{spr.size[1]:<3d}")
        ox, oy = c * 150, r * 150
        p_prev.paste(spr, (ox + (150 - spr.size[0]) // 2, oy + 22 + (120 - spr.size[1]) // 2), spr)
        ppdr.text((ox + 6, oy + 4), stem.replace("prop_", ""), fill=(250, 224, 150))
    p_prev.save(OUT_VERIFY / "sandbox_props_4dir_preview.png", optimize=True)

    # 2. Extract valley native perimeter sprites from fktcxu (3).png
    comps = extract_valley_components(SRC_VALLEY_SPRITES)
    # 0=mine_entrance, 1=crystal_cluster_a, 2=west_arch, 3=valley_oak, 4=crystal_cluster_b, 5=mine_boulder
    valley_exports = {
        "west_arch": trim_and_resize(comps[2], 196, 176),
        "valley_oak": trim_and_resize(comps[3], 150, 190),
        "crystal_cluster_a": trim_and_resize(comps[1], 84, 76),
        "crystal_cluster_b": trim_and_resize(comps[4], 84, 76),
    }
    for k, im in valley_exports.items():
        im.save(OUT_SB / f"{k}.png", optimize=True)
        print(f"[VALLEY SPRITE] {k:18s} -> {im.size[0]:3d}x{im.size[1]:<3d}")

    # 3. Build 64x44 expanded ground.png
    gnd = build_expanded_ground()
    gnd.save(OUT_SB / "ground.png", optimize=True)
    print(f"[GROUND] Saved expanded 64x44 ground.png ({gnd.size[0]}x{gnd.size[1]})")

    # 4. Perimeter Y-sort props (STRICTLY outside SANDBOX_BOUNDS x=4..55, y=8..35 so zero buildable space is wasted!)
    # (inst_id, source_ns ['sandbox'|'props'], sprite_key, cx, bottom_y, max_w, max_h, foot_offset_px, foot_y_override)
    placements: list[tuple[str, str, str, int, int, int, int, int, float | None]] = [
        # West Wooden Archway: footY=278 (ty=17.38) so players walking through ty 15..16 pass cleanly UNDER the lintel!
        ("west_arch",         "sandbox", "west_arch",         120,  576, 196, 176, 20, 278.0),
        # North cliff framing trees & crystal clusters (ty <= 7)
        ("oak_nw_1",          "sandbox", "valley_oak",         78,  256, 136, 172, 22, None),
        ("oak_nw_2",          "sandbox", "valley_oak",        360,  238, 128, 162, 22, None),
        ("oak_n_west_mine",   "sandbox", "valley_oak",        720,  236, 134, 170, 22, None),
        ("oak_n_east_mine",   "sandbox", "valley_oak",       1330,  238, 134, 170, 22, None),
        ("oak_ne_1",          "sandbox", "valley_oak",       1690,  244, 132, 168, 22, None),
        ("oak_ne_2",          "sandbox", "valley_oak",       1956,  276, 142, 180, 22, None),
        ("crystal_mine_w",    "sandbox", "crystal_cluster_a", 856,  254,  68,  62, 10, None),
        ("crystal_mine_e",    "sandbox", "crystal_cluster_b",1194,  254,  68,  62, 10, None),
        # West & SW forest edge trees (tx <= 3)
        ("oak_sw_1",          "sandbox", "valley_oak",         62,  790, 136, 172, 22, None),
        ("oak_sw_2",          "sandbox", "valley_oak",         88, 1068, 144, 182, 22, None),
        # East & SE forest edge trees (tx >= 58)
        ("oak_se_1",          "sandbox", "valley_oak",       1968,  836, 140, 178, 22, None),
        ("oak_se_2",          "sandbox", "valley_oak",       1936, 1110, 144, 182, 22, None),
        # Cozy perimeter props (West gate lantern, East expansion trail signpost & lantern, South lakeside benches & lanterns!)
        ("lantern_west_gate", "props",   "garden_lantern",    210,  462,  24,  72,  8, None),
        ("sign_east_trail",   "props",   "coastal_signpost", 1846,  482,  46,  74, 10, None),
        ("lantern_east_trail","props",   "garden_lantern",   1886,  618,  24,  72,  8, None),
        ("bench_south_w",     "props",   "park_bench",        544, 1184,  82,  56, 10, None),
        ("lantern_south_w",   "props",   "garden_lantern",    478, 1186,  24,  72,  8, None),
        ("bench_south_e",     "props",   "park_bench",       1440, 1184,  82,  56, 10, None),
        ("lantern_south_e",   "props",   "garden_lantern",   1506, 1186,  24,  72,  8, None),
        ("stump_nw",          "props",   "mushroom_stump",    178,  280,  46,  36,  8, None),
        ("shrub_sw",          "props",   "blossom_shrub",     220, 1178,  52,  46, 10, None),
        ("shrub_se",          "props",   "blossom_shrub",    1780, 1178,  52,  46, 10, None),
    ]

    props_manifest = []
    recomposed = gnd.convert("RGBA")
    placed = []
    for inst_id, ns, spr_key, cx, by, mw, mh, foff, fy_override in placements:
        if ns == "sandbox":
            spr = trim_and_resize(valley_exports[spr_key], mw, mh)
            rel_file = f"assets/town/hd/layers/sandbox/{spr_key}.png"
        else:
            spr = trim_and_resize(Image.open(PROPS_DIR / f"{spr_key}.png"), mw, mh)
            rel_file = f"assets/town/hd/layers/props/{spr_key}.png"
        pw, ph = spr.size
        x0 = cx - pw // 2
        y0 = by - ph
        foot_y = fy_override if fy_override is not None else round((by - foff) / 2, 2)
        entry = {
            "id": inst_id,
            "sprite": spr_key,
            "file": rel_file,
            "artRect": [x0, y0, x0 + pw, y0 + ph],
            "x": round(x0 / 2, 2),
            "y": round(y0 / 2, 2),
            "w": round(pw / 2, 2),
            "h": round(ph / 2, 2),
            "footY": foot_y,
        }
        props_manifest.append(entry)
        placed.append((foot_y, spr, x0, y0))

    props_manifest.sort(key=lambda item: item["footY"])
    placed.sort(key=lambda item: item[0])
    for _fy, spr, x0, y0 in placed:
        recomposed.alpha_composite(spr, (x0, y0))
    recomposed.convert("RGB").save(OUT_VERIFY / "sandbox_recomposed.png", optimize=True)
    print(f"[RECOMPOSE] Saved sandbox_recomposed.png ({len(props_manifest)} perimeter Y-sort props)")

    manifest = {
        "scene": "sandbox",
        "worldWidthPx": ART_W,
        "worldHeightPx": ART_H,
        "artPxPerTile": TILE_ART,
        "ground": "assets/town/hd/layers/sandbox/ground.png",
        "props": props_manifest,
        "buildings": bldg_manifest,
    }
    (OUT_SB / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
