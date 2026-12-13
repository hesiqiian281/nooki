#!/usr/bin/env python3
"""
Build clean layered pixel-art assets for the `home` scene (48x32 tiles, 1536x1024 art px)
from the empty-room backdrop & 3 transparent furniture sprite sheets in
ui/assets/town/hd/raw_layers/, calibrated 1:1 against ui/assets/town/hd/home_hd.png.

Outputs:
  - ui/assets/town/hd/layers/home/ground.png
  - ui/assets/town/hd/layers/home/<prop>.png (crisp alpha, tight-cropped)
  - ui/assets/town/hd/layers/home/manifest.json (world coords & footY for Y-sort)
  - ui/assets/town/hd/layers/_verify/home_cutouts_sheet.png
  - ui/assets/town/hd/layers/_verify/home_recomposed.png
"""
from __future__ import annotations

from collections import deque
import json
import math
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageStat

ROOT = Path(__file__).resolve().parent.parent
HD_DIR = ROOT / "ui" / "assets" / "town" / "hd"
RAW_DIR = HD_DIR / "raw_layers"
OUT_HOME = HD_DIR / "layers" / "home"
OUT_WINDOWS = OUT_HOME / "windows"
OUT_VERIFY = HD_DIR / "layers" / "_verify"

ART_W, ART_H = 1536, 1024  # 48x32 tiles @ 32 art px/tile (world = 768x512 @ 16px/tile)
WIN_RECT = (584, 40, 954, 198)  # 370x158 art px -> world (292, 20, 185, 79)
HORIZON_Y = 126  # art px Y where sky meets sea inside bay window

GROUND_SRC = RAW_DIR / "Gemini_Generated_Image_xrksvuxrksvuxrks.jpeg"
MASTER_REF = HD_DIR / "home_hd.png"

SHEET_FILES = [
    "Gemini_Generated_Image_xrksvuxrksvuxrks.png",
    "Gemini_Generated_Image_xrksvuxrksvuxrks (1).png",
    "Gemini_Generated_Image_xrksvuxrksvuxrks (2).png",
]

# Stable sprite names mapped from connected-component index (sheet_idx, comp_idx)
SPRITE_INDEX_MAP: dict[tuple[int, int], str] = {
    # Sheet 0: Bedroom & Sunroom core
    (0, 0): "bed",
    (0, 1): "nightstand",
    (0, 2): "wardrobe",
    (0, 3): "mirror",
    (0, 4): "potted_plant",
    (0, 5): "sunroom_table",
    # Sheet 1: Living room & Workstation
    (1, 0): "sofa",
    (1, 1): "coffee_table",
    (1, 2): "armchair",
    (1, 3): "floor_lamp",
    (1, 4): "flower_side_table",
    (1, 5): "workstation",
    # Sheet 2: Study & Entryway
    (2, 0): "study_desk",
    (2, 1): "blue_chair",
    (2, 2): "study_bookshelf",
    (2, 3): "entry_dresser",
    (2, 4): "coat_rack",
    (2, 5): "wood_stool",
    (2, 6): "door_lamp",
}

# Export resolution cap per sprite (art px, preserving aspect ratio)
SPRITE_MAX_EXPORT: dict[str, tuple[int, int]] = {
    "bed":               (196, 260),
    "nightstand":        ( 96, 166),
    "wardrobe":          (106, 184),
    "mirror":            ( 66, 134),
    "potted_plant":      (108, 152),
    "sunroom_table":     (118, 154),
    "sofa":              (340, 156),
    "coffee_table":      (220, 162),
    "armchair":          (152, 186),
    "floor_lamp":        ( 86, 188),
    "flower_side_table": ( 78, 160),
    "workstation":       (136, 180),
    "study_desk":        (274, 184),
    "blue_chair":        ( 86, 126),
    "study_bookshelf":   (296, 224),
    "entry_dresser":     ( 96, 184),
    "coat_rack":         (104, 280),
    "wood_stool":        ( 64,  70),
    "door_lamp":         ( 64, 132),
}

# Home scene placements (art px in 1536x1024):
# (instance_id, sprite_key, center_x, bottom_y, max_w, max_h, foot_offset_from_bottom_px)
HOME_PLACEMENTS: list[tuple[str, str, int, int, int, int, int]] = [
    # Wing A: Bedroom (top-left)
    ("nightstand",        "nightstand",         114, 242,  78, 134, 14),
    ("wardrobe",          "wardrobe",           416, 218,  86, 148, 14),
    ("mirror",            "mirror",             474, 300,  60, 122, 12),
    ("bed",               "bed",                248, 354, 184, 246, 20),
    ("bed_plant",         "potted_plant",       100, 430,  82, 114, 14),
    # Wing B: Sunroom Conservatory (top-center)
    ("sun_plant_w",       "potted_plant",       606, 294,  78, 110, 14),
    ("sun_table",         "sunroom_table",      768, 304, 110, 140, 18),
    ("sun_plant_e",       "potted_plant",       926, 294,  78, 110, 14),
    # Wing C: Study & Collectible Gallery (top-right)
    ("study_bookshelf",   "study_bookshelf",   1196, 238, 280, 204, 16),
    ("coat_rack",         "coat_rack",         1446, 336,  82, 218, 16),
    ("study_desk",        "study_desk",        1244, 378, 224, 150, 18),
    ("study_lamp",        "door_lamp",         1366, 358,  66, 136, 12),
    ("study_chair",       "blue_chair",        1212, 398,  58,  86, 14),
    # Wing D: Living Room & User's Cross-Screen Workstation (bottom-left/center)
    ("floor_lamp",        "floor_lamp",         278, 686,  82, 176, 14),
    ("side_table_w",      "flower_side_table",  342, 708,  64, 128, 14),
    ("sofa",              "sofa",               582, 728, 336, 152, 18),
    ("workstation",       "workstation",        876, 734, 114, 148, 16),
    ("coffee_table",      "coffee_table",       576, 800, 212, 154, 18),
    ("armchair",          "armchair",           294, 838, 138, 169, 18),
    ("living_plant_e",    "potted_plant",       926, 840,  84, 116, 14),
    ("living_plant_w",    "potted_plant",       224, 912,  80, 112, 14),
    # Wing E: Entry Foyer & Door (bottom-right/center)
    ("entry_stool_l",     "wood_stool",        1082, 646,  52,  58, 10),
    ("entry_stool_r",     "wood_stool",        1140, 646,  52,  58, 10),
    ("entry_palm",        "potted_plant",      1372, 684, 104, 146, 16),
    ("entry_dresser",     "entry_dresser",     1414, 924,  86, 162, 16),
    ("door_lamp",         "door_lamp",          908, 992,  60, 122, 12),
    ("door_plant",        "potted_plant",       690, 1000, 78, 108, 14),
]


def extract_sheet_components(path: Path) -> list[Image.Image]:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    sm = im.getchannel("A").resize((w // 16, h // 16), Image.Resampling.BILINEAR)
    sw, sh = sm.size
    spx = sm.load()
    vis: set[tuple[int, int]] = set()
    found: list[tuple[int, int, Image.Image]] = []
    for y in range(sh):
        for x in range(sw):
            if (x, y) in vis or spx[x, y] <= 24:
                continue
            q = [(x, y)]
            vis.add((x, y))
            xs: list[int] = []
            ys: list[int] = []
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
                    found.append((rx0 + bb[0], ry0 + bb[1], sub.crop(bb)))
    found.sort(key=lambda c: (c[1] // 350, c[0]))
    return [c[2] for c in found]


def resize_pixel_sprite(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    sw, sh = im.size
    scale = min(max_w / max(1, sw), max_h / max(1, sh))
    nw = max(1, int(round(sw * scale)))
    nh = max(1, int(round(sh * scale)))
    resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
    r, g, b, al = resized.split()
    al_crisp = al.point(lambda v: 255 if v >= 132 else 0)
    out = Image.merge("RGBA", (r, g, b, al_crisp))
    bb = al_crisp.getbbox()
    return out.crop(bb) if bb else out


def make_checkerboard(w: int, h: int, cell: int = 12) -> Image.Image:
    im = Image.new("RGBA", (w, h), (42, 46, 54, 255))
    draw = ImageDraw.Draw(im)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            if ((x // cell) + (y // cell)) % 2 == 0:
                draw.rectangle((x, y, x + cell - 1, y + cell - 1), fill=(58, 63, 74, 255))
    return im


def clamp_u8(v: float) -> int:
    return 0 if v < 0 else (255 if v > 255 else int(round(v)))


def build_bay_window_glass_mask(gnd_rgb: Image.Image) -> Image.Image:
    """Return an L mask (255 = transparent glass pane, 0 = opaque wall/frame/curtain)."""
    px = gnd_rgb.load()
    mask = Image.new("L", gnd_rgb.size, 0)
    mpx = mask.load()

    def is_glass(x: int, y: int) -> bool:
        r, g, b = px[x, y]
        if max(r, g, b) < 116:
            return False
        if (r - b) > 22:
            return False
        if (r - b) > 12 and r > g and b < 158:
            return False
        if b < 114:
            return False
        return True

    # 1. Pure unobstructed rectangular glass panes
    pure_panes = [
        (703, 46, 834, 193),  # center panoramic glass
        (641, 66, 678, 113),  # inner-left upper
        (642, 130, 678, 192), # inner-left lower
        (860, 66, 896, 113),  # inner-right upper
        (859, 130, 896, 192), # inner-right lower
    ]
    for x0, y0, x1, y1 in pure_panes:
        for y in range(y0, y1):
            for x in range(x0, x1):
                r, g, b = px[x, y]
                if (x <= x0 + 1 or x >= x1 - 2 or y <= y0 + 1 or y >= y1 - 2) and (max(r, g, b) < 115 or (r - b) > 24):
                    continue
                mpx[x, y] = 255

    # 2. Curtain-clipped outer panes via bounded flood-fill from verified glass seeds
    outer_panes = [
        ((588, 66, 624, 113), [(621, 90), (618, 108)]),
        ((588, 130, 624, 192), [(614, 155), (604, 172)]),
        ((913, 66, 948, 113), [(916, 90), (918, 108)]),
        ((913, 130, 948, 192), [(922, 155), (934, 172)]),
    ]
    for (bx0, by0, bx1, by1), seeds in outer_panes:
        q: deque[tuple[int, int]] = deque()
        for sx, sy in seeds:
            if is_glass(sx, sy):
                mpx[sx, sy] = 255
                q.append((sx, sy))
        while q:
            cx, cy = q.popleft()
            for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                if bx0 <= nx < bx1 and by0 <= ny < by1 and mpx[nx, ny] == 0 and is_glass(nx, ny):
                    mpx[nx, ny] = 255
                    q.append((nx, ny))

    return mask


def grade_window_variants(gnd_rgb: Image.Image) -> dict[str, Image.Image]:
    """Generate 8 cohesive pixel-art weather/time bay window backdrops from the original sea view."""
    wx0, wy0, wx1, wy1 = WIN_RECT
    base = gnd_rgb.crop(WIN_RECT).convert("RGB")
    bw, bh = base.size
    bpx = base.load()
    hy = HORIZON_Y - wy0  # local horizon Y (~86)

    def make_variant(mode: str) -> Image.Image:
        out = Image.new("RGB", (bw, bh))
        opx = out.load()
        for y in range(bh):
            is_sky = y < hy
            t_sky = max(0.0, min(1.0, (y - 6) / max(1.0, hy - 6)))
            t_sea = max(0.0, min(1.0, (y - hy) / max(1.0, bh - hy)))
            for x in range(bw):
                r, g, b = bpx[x, y]
                lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                # Detect bright clouds/sail vs blue sky/sea
                whiteness = max(0.0, min(1.0, (min(r, g, b) - 155) / 75.0))

                if mode == "day_clear":
                    nr, ng, nb = float(r), float(g), float(b)

                elif mode == "dawn":
                    if is_sky:
                        # Lavender-blue zenith -> warm peach-apricot horizon
                        tr = 148 + 102 * (t_sky ** 1.15)
                        tg = 152 + 54 * (t_sky ** 1.0)
                        tb = 204 - 36 * (t_sky ** 1.3)
                        nr = r * 0.40 + tr * 0.60 + whiteness * 26
                        ng = g * 0.38 + tg * 0.62 + whiteness * 18
                        nb = b * 0.42 + tb * 0.58 + whiteness * 8
                    else:
                        # Serene morning rose-teal ocean with golden horizon reflection
                        glow = max(0.0, 1.0 - t_sea * 1.55)
                        nr = r * 0.55 + 108 * 0.45 + glow * 52 + whiteness * 18
                        ng = g * 0.62 + 124 * 0.38 + glow * 32 + whiteness * 14
                        nb = b * 0.72 + 152 * 0.28 + glow * 8 + whiteness * 8

                elif mode == "dusk":
                    if is_sky:
                        # Deep twilight plum-indigo zenith -> vivid sunset coral-amber horizon
                        tr = 94 + 158 * (t_sky ** 1.1)
                        tg = 72 + 88 * (t_sky ** 1.35)
                        tb = 128 - 44 * (t_sky ** 1.1)
                        # Clouds catch fiery orange-gold light
                        nr = r * 0.26 + tr * 0.74 + whiteness * 34
                        ng = g * 0.24 + tg * 0.76 + whiteness * 16
                        nb = b * 0.28 + tb * 0.72 - whiteness * 6
                    else:
                        # Rich twilight-indigo sea with warm amber reflection band near center-horizon
                        cx_dist = abs((x + wx0) - 768) / 130.0
                        sun_path = max(0.0, 1.0 - cx_dist) * (0.85 - 0.55 * t_sea)
                        nr = r * 0.38 + 72 * 0.62 + sun_path * 118 + whiteness * 22
                        ng = g * 0.35 + 64 * 0.65 + sun_path * 64 + whiteness * 10
                        nb = b * 0.48 + 104 * 0.52 - sun_path * 14
                        # Sailboat warm silhouette rim
                        if 795 <= x + wx0 <= 822 and 126 <= y + wy0 <= 156 and whiteness > 0.35:
                            nr = min(255, nr * 0.62 + 95)
                            ng = min(255, ng * 0.55 + 58)
                            nb = min(255, nb * 0.50 + 42)

                elif mode == "night_clear":
                    # Slightly elevated luminance so after the room's night tint glaze it reads crisp & luminous
                    if is_sky:
                        tr = 20 + 26 * t_sky
                        tg = 34 + 42 * t_sky
                        tb = 76 + 62 * t_sky
                        # Soft moonlight-edged dark clouds
                        cloud_mix = whiteness * 0.34
                        nr = tr * (1.0 - cloud_mix) + (56 + 22 * t_sky) * cloud_mix
                        ng = tg * (1.0 - cloud_mix) + (78 + 26 * t_sky) * cloud_mix
                        nb = tb * (1.0 - cloud_mix) + (132 + 32 * t_sky) * cloud_mix
                    else:
                        # Midnight navy sea with silver-gold moonlight shimmer under moon x=764
                        nr = r * 0.16 + 18 * 0.84
                        ng = g * 0.22 + 36 * 0.78
                        nb = b * 0.36 + 76 * 0.64
                        mx_dist = abs((x + wx0) - 764)
                        wave_w = 10 + t_sea * 22
                        if mx_dist < wave_w:
                            spark = (1.0 - mx_dist / wave_w) * (0.45 + 0.55 * whiteness)
                            stripe = 1.0 if ((y + (x // 4)) % 3 != 0) else 0.35
                            nr += spark * stripe * 145
                            ng += spark * stripe * 155
                            nb += spark * stripe * 135
                        # Darkened sailboat silhouette with moonlit sail edge
                        if 796 <= x + wx0 <= 822 and 126 <= y + wy0 <= 156 and whiteness > 0.45:
                            nr = 58 + whiteness * 42
                            ng = 74 + whiteness * 48
                            nb = 112 + whiteness * 58

                elif mode == "cloudy":
                    # Desaturated soft misty overcast
                    gray = lum * 255.0
                    if is_sky:
                        nr = gray * 0.68 + 158 * 0.32 - 6 * (1.0 - t_sky)
                        ng = gray * 0.70 + 168 * 0.30
                        nb = gray * 0.74 + 178 * 0.26
                    else:
                        nr = gray * 0.58 + 120 * 0.42
                        ng = gray * 0.66 + 138 * 0.34
                        nb = gray * 0.74 + 152 * 0.26

                elif mode == "rain":
                    # Moody stormy slate-blue rain day
                    gray = lum * 255.0
                    if is_sky:
                        tr = 74 + 34 * t_sky
                        tg = 92 + 36 * t_sky
                        tb = 114 + 36 * t_sky
                        nr = gray * 0.36 + tr * 0.64
                        ng = gray * 0.40 + tg * 0.60
                        nb = gray * 0.46 + tb * 0.54
                    else:
                        nr = gray * 0.32 + 64 * 0.68
                        ng = gray * 0.38 + 86 * 0.62
                        nb = gray * 0.46 + 108 * 0.54

                elif mode == "night_rain":
                    # Stormy rainy night (no moon/stars, moody deep slate-navy)
                    gray = lum * 255.0
                    if is_sky:
                        nr = gray * 0.14 + (20 + 14 * t_sky) * 0.86
                        ng = gray * 0.18 + (30 + 18 * t_sky) * 0.82
                        nb = gray * 0.24 + (48 + 24 * t_sky) * 0.76
                    else:
                        nr = gray * 0.14 + 18 * 0.86
                        ng = gray * 0.19 + 30 * 0.81
                        nb = gray * 0.26 + 48 * 0.74

                elif mode == "snow":
                    # Crisp icy winter pale blue-white sky & frosty sea
                    gray = lum * 255.0
                    if is_sky:
                        tr = 166 + 64 * t_sky
                        tg = 192 + 46 * t_sky
                        tb = 216 + 30 * t_sky
                        nr = gray * 0.35 + tr * 0.65 + whiteness * 18
                        ng = gray * 0.35 + tg * 0.65 + whiteness * 16
                        nb = gray * 0.35 + tb * 0.65 + whiteness * 12
                    else:
                        mist = max(0.0, 1.0 - t_sea * 1.4)
                        nr = r * 0.38 + 162 * 0.62 + mist * 36 + whiteness * 18
                        ng = g * 0.44 + 188 * 0.56 + mist * 32 + whiteness * 16
                        nb = b * 0.54 + 212 * 0.46 + mist * 24 + whiteness * 14
                    # Delicate frost vignette along bottom glass sill
                    if t_sea > 0.78:
                        fr = (t_sea - 0.78) / 0.22
                        nr = nr * (1.0 - 0.35 * fr) + 235 * (0.35 * fr)
                        ng = ng * (1.0 - 0.35 * fr) + 244 * (0.35 * fr)
                        nb = nb * (1.0 - 0.35 * fr) + 255 * (0.35 * fr)
                else:
                    nr, ng, nb = float(r), float(g), float(b)

                opx[x, y] = (clamp_u8(nr), clamp_u8(ng), clamp_u8(nb))

        # Pixel-art details for night variants (crescent moon, stars, tiny sailboat lantern)
        if mode == "night_clear":
            dr = ImageDraw.Draw(out)
            # Soft glowing halo + crisp pixel crescent moon in upper center pane (art x=764, y=72)
            mcx, mcy = 764 - wx0, 72 - wy0
            for yy in range(mcy - 22, mcy + 23):
                for xx in range(mcx - 22, mcx + 23):
                    if 0 <= xx < bw and 0 <= yy < bh:
                        d = math.hypot(xx - mcx, yy - mcy)
                        if d < 22:
                            a = ((1.0 - d / 22.0) ** 2) * 0.48
                            cr, cg, cb = opx[xx, yy]
                            opx[xx, yy] = (
                                clamp_u8(cr * (1 - a) + 246 * a),
                                clamp_u8(cg * (1 - a) + 236 * a),
                                clamp_u8(cb * (1 - a) + 186 * a),
                            )
            for yy in range(mcy - 10, mcy + 11):
                for xx in range(mcx - 10, mcx + 11):
                    in_outer = (xx - mcx) ** 2 + (yy - mcy) ** 2 <= 9.2 ** 2
                    in_cut = (xx - (mcx + 4.2)) ** 2 + (yy - (mcy - 2.2)) ** 2 <= 7.8 ** 2
                    if in_outer and not in_cut and 0 <= xx < bw and 0 <= yy < bh:
                        opx[xx, yy] = (255, 250, 214) if (xx - mcx) < 2 else (248, 232, 168)
            # Crisp 2x2 pixel stars across all 3 window panes' sky region
            stars = [
                (652, 74, True), (668, 86, False), (648, 98, False),
                (716, 58, True), (734, 70, False), (724, 92, False), (748, 56, False),
                (794, 58, True), (812, 74, False), (822, 60, False), (804, 92, False), (784, 88, False),
                (870, 76, True), (886, 88, False), (866, 102, False),
            ]
            for sx, sy, bright in stars:
                lx, ly = sx - wx0, sy - wy0
                col = (255, 252, 224) if bright else (206, 226, 255)
                dr.rectangle((lx, ly, lx + 1, ly + 1), fill=col)
            # Tiny warm lantern pixel on the sailboat!
            bx, by = 808 - wx0, 148 - wy0
            dr.rectangle((bx - 1, by - 1, bx + 2, by + 2), fill=(245, 178, 72))
            dr.rectangle((bx, by, bx + 1, by + 1), fill=(255, 246, 184))

        elif mode == "night_rain":
            dr = ImageDraw.Draw(out)
            # Faint distant warm sailboat beacon through the rainy night
            bx, by = 808 - wx0, 148 - wy0
            dr.rectangle((bx, by, bx + 1, by + 1), fill=(242, 198, 102))

        return out

    modes = ["day_clear", "dawn", "dusk", "night_clear", "cloudy", "rain", "night_rain", "snow"]
    return {m: make_variant(m) for m in modes}


def main() -> None:
    OUT_HOME.mkdir(parents=True, exist_ok=True)
    OUT_WINDOWS.mkdir(parents=True, exist_ok=True)
    OUT_VERIFY.mkdir(parents=True, exist_ok=True)

    # 1. Extract all 19 sprites from the 3 sheets
    raw_sprites: dict[str, Image.Image] = {}
    for si, fn in enumerate(SHEET_FILES):
        comps = extract_sheet_components(RAW_DIR / fn)
        for ci, spr in enumerate(comps):
            key = SPRITE_INDEX_MAP.get((si, ci))
            if key:
                raw_sprites[key] = spr

    # Clean stale PNGs in OUT_HOME
    keep_names = {"ground.png", "manifest.json"} | {f"{k}.png" for k in raw_sprites}
    for p in OUT_HOME.glob("*.png"):
        if p.name not in keep_names:
            p.unlink()

    # 2. Build 1536x1024 loft ground with transparent bay-window glass panes + 8 weather/time window backdrops
    gnd_rgb = Image.open(GROUND_SRC).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    glass_mask = build_bay_window_glass_mask(gnd_rgb)
    window_variants = grade_window_variants(gnd_rgb)
    for vname, vim in window_variants.items():
        vim.save(OUT_WINDOWS / f"{vname}.png", optimize=True)
    print(f"[WINDOWS] Exported {len(window_variants)} weather/time backdrops to {OUT_WINDOWS}")

    gnd_rgba = gnd_rgb.convert("RGBA")
    gnd_rgba.putalpha(Image.eval(glass_mask, lambda v: 0 if v > 128 else 255))
    gnd_rgba.save(OUT_HOME / "ground.png", optimize=True)

    # For recomposed daylight verification, composite day_clear behind ground_rgba
    gnd = gnd_rgb.copy()
    gnd_preview = Image.new("RGBA", (ART_W, ART_H), (0, 0, 0, 255))
    gnd_preview.paste(window_variants["day_clear"], (WIN_RECT[0], WIN_RECT[1]))
    gnd_preview.alpha_composite(gnd_rgba)
    gnd = gnd_preview.convert("RGB")

    # 3. Export tight-cropped transparent sprites
    exported_sprites: list[tuple[str, Image.Image]] = []
    for key, raw_im in raw_sprites.items():
        mw, mh = SPRITE_MAX_EXPORT[key]
        exp_im = resize_pixel_sprite(raw_im, mw, mh)
        exp_im.save(OUT_HOME / f"{key}.png", optimize=True)
        exported_sprites.append((key, exp_im))
        print(f"[SPRITE] {key:18s} raw={raw_im.size[0]:3d}x{raw_im.size[1]:<3d} -> export={exp_im.size[0]:3d}x{exp_im.size[1]:<3d}")

    # 4. Compose placements in Y-sort order and compare against home_hd.png
    master_ref = Image.open(MASTER_REF).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    props_manifest = []
    placed_for_compose = []
    for inst_id, sprite_key, cx, bottom_y, mw, mh, foot_off in HOME_PLACEMENTS:
        spr = resize_pixel_sprite(raw_sprites[sprite_key], mw, mh)
        sw, sh = spr.size
        x0 = cx - sw // 2
        y0 = bottom_y - sh
        abs_bb = (x0, y0, x0 + sw, y0 + sh)
        foot_y_world = round((bottom_y - foot_off) / 2, 2)

        # Per-prop MAE vs master_ref inside opaque silhouette
        cx0, cy0 = max(0, x0), max(0, y0)
        cx1, cy1 = min(ART_W, x0 + sw), min(ART_H, y0 + sh)
        spr_crop = spr.crop((cx0 - x0, cy0 - y0, cx1 - x0, cy1 - y0))
        ref_crop = master_ref.crop((cx0, cy0, cx1, cy1))
        mask = spr_crop.getchannel("A").point(lambda v: 255 if v > 128 else 0)
        mae = round(sum(ImageStat.Stat(ImageChops.difference(ref_crop, spr_crop.convert("RGB")), mask=mask).mean) / 3, 1)
        print(f"  [PLACE] {inst_id:18s} ({sprite_key:17s}) art=({x0:4d},{y0:4d}) {sw:3d}x{sh:<3d} footY={foot_y_world:5.1f} mae={mae:4.1f}")

        entry = {
            "id": inst_id,
            "sprite": sprite_key,
            "file": f"assets/town/hd/layers/home/{sprite_key}.png",
            "artRect": list(abs_bb),
            "x": round(x0 / 2, 2),
            "y": round(y0 / 2, 2),
            "w": round(sw / 2, 2),
            "h": round(sh / 2, 2),
            "footY": foot_y_world,
        }
        props_manifest.append(entry)
        placed_for_compose.append((foot_y_world, inst_id, spr, x0, y0))

    props_manifest.sort(key=lambda item: item["footY"])
    placed_for_compose.sort(key=lambda item: item[0])

    recomposed = gnd.convert("RGBA")
    for _fy, _id, spr, x0, y0 in placed_for_compose:
        recomposed.alpha_composite(spr, (x0, y0))

    recomposed.convert("RGB").save(OUT_VERIFY / "home_recomposed.png", optimize=True)

    overall_diff = round(
        sum(ImageStat.Stat(ImageChops.difference(recomposed.convert("RGB"), master_ref)).mean) / 3, 2
    )
    print(f"[RECOMPOSE] Placed {len(props_manifest)} props on clean loft ground; global mean diff vs home_hd.png = {overall_diff}")

    manifest = {
        "scene": "home",
        "sourceGround": f"assets/town/hd/raw_layers/{GROUND_SRC.name}",
        "worldWidthPx": ART_W,
        "worldHeightPx": ART_H,
        "artPxPerTile": 32,
        "ground": "assets/town/hd/layers/home/ground.png",
        "windowBackdrop": {
            "artRect": list(WIN_RECT),
            "x": round(WIN_RECT[0] / 2, 2),
            "y": round(WIN_RECT[1] / 2, 2),
            "w": round((WIN_RECT[2] - WIN_RECT[0]) / 2, 2),
            "h": round((WIN_RECT[3] - WIN_RECT[1]) / 2, 2),
            "variants": {
                k: f"assets/town/hd/layers/home/windows/{k}.png"
                for k in window_variants
            },
        },
        "props": props_manifest,
    }
    (OUT_HOME / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 6. Build 2x4 visual QA contact sheet of the bay window across all 8 weather/time states
    sun_crop = (524, 16, 1012, 326)  # sunroom area including curtains, mullions, plants & tea table
    scw, sch = sun_crop[2] - sun_crop[0], sun_crop[3] - sun_crop[1]
    sun_props = [item for item in placed_for_compose if item[1] in {"sun_plant_w", "sun_table", "sun_plant_e"}]
    w_cols = 4
    w_rows = (len(window_variants) + w_cols - 1) // w_cols
    w_sheet = Image.new("RGB", (w_cols * scw, w_rows * (sch + 26)), (24, 22, 20))
    w_draw = ImageDraw.Draw(w_sheet)
    for idx, (vname, vim) in enumerate(window_variants.items()):
        r_i, c_i = divmod(idx, w_cols)
        ox, oy = c_i * scw, r_i * (sch + 26)
        panel = Image.new("RGBA", (ART_W, ART_H), (0, 0, 0, 255))
        panel.paste(vim, (WIN_RECT[0], WIN_RECT[1]))
        panel.alpha_composite(gnd_rgba)
        for _fy, _id, spr, px0, py0 in sun_props:
            panel.alpha_composite(spr, (px0, py0))
        w_sheet.paste(panel.crop(sun_crop).convert("RGB"), (ox, oy + 26))
        w_draw.rectangle((ox, oy, ox + scw - 1, oy + 25), fill=(30, 24, 18))
        w_draw.text((ox + 10, oy + 7), f"home window: {vname}", fill=(246, 214, 146))
        w_draw.rectangle((ox, oy, ox + scw - 1, oy + sch + 25), outline=(120, 88, 60), width=1)
    w_sheet.save(OUT_VERIFY / "home_window_weather_preview.png", optimize=True)
    print("[VERIFY] Saved home_window_weather_preview.png")

    # 5. Cutout contact sheet on checkerboard
    cols = 5
    cell_w, cell_h = 240, 260
    rows = (len(exported_sprites) + cols - 1) // cols
    sheet = make_checkerboard(cols * cell_w, rows * cell_h)
    draw = ImageDraw.Draw(sheet)
    for idx, (key, sprite) in enumerate(exported_sprites):
        r_idx, c_idx = divmod(idx, cols)
        ox, oy = c_idx * cell_w, r_idx * cell_h
        sw, sh = sprite.size
        scale = min((cell_w - 24) / max(1, sw), (cell_h - 46) / max(1, sh), 1.0)
        disp = sprite if scale >= 0.999 else sprite.resize((int(sw * scale), int(sh * scale)), Image.Resampling.NEAREST)
        px = ox + (cell_w - disp.size[0]) // 2
        py = oy + 28 + (cell_h - 36 - disp.size[1]) // 2
        sheet.alpha_composite(disp, (px, py))
        draw.rectangle((ox, oy, ox + cell_w - 1, oy + 22), fill=(26, 20, 16, 230))
        draw.text((ox + 8, oy + 5), f"{key} ({sw}x{sh})", fill=(242, 207, 139, 255))
        draw.rectangle((ox, oy, ox + cell_w - 1, oy + cell_h - 1), outline=(120, 82, 56, 255), width=1)
    sheet.save(OUT_VERIFY / "home_cutouts_sheet.png", optimize=True)


if __name__ == "__main__":
    main()
