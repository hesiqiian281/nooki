#!/usr/bin/env python3
"""Extract layered 2.5D assets + 8-state dynamic window backdrops for Claude's Library (24x16).

Outputs:
- ui/assets/town/hd/layers/library/ground.png (768x512 RGBA with transparent 6-pane window cutout)
- ui/assets/town/hd/layers/library/windows/{day_clear,dawn,dusk,night_clear,cloudy,rain,night_rain,snow}.png
- ui/assets/town/hd/layers/library/{shelf_workshop,shelf_memory,shelf_chronicle,reading_desk,
  desk_chair_front,librarian_chair,terracotta_armchair,tea_side_table,floor_lamp,
  corner_book_cabinet,window_pot,corner_plant_bl,door_lantern}.png
- ui/assets/town/hd/layers/library/manifest.json
- ui/assets/town/hd/layers/_verify/library_{recomposed,window_weather_preview}.png
"""
from __future__ import annotations

from collections import deque
import json
import math
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageStat

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "ui" / "assets" / "town" / "hd" / "raw_layers"
OUT_DIR = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "library"
OUT_WIN = OUT_DIR / "windows"
OUT_VERIFY = ROOT / "ui" / "assets" / "town" / "hd" / "layers" / "_verify"

SRC_MASTER = ROOT / "ui" / "assets" / "town" / "hd" / "library_hd.png"
SRC_EMPTY = RAW_DIR / "Gemini_Generated_Image_qwzj8hqwzj8hqwzj (1).jpeg"
SRC_SHELVES = RAW_DIR / "Gemini_Generated_Image_qwzj8hqwzj8hqwzj (2).png"
SRC_FURN = RAW_DIR / "Gemini_Generated_Image_qwzj8hqwzj8hqwzj (3).png"
SRC_EXTRA = (
    RAW_DIR / "library_extra_props.png"
    if (RAW_DIR / "library_extra_props.png").exists()
    else RAW_DIR / "Gemini_Generated_Image_qwdnxfqwdnxfqwdn.png"
)

ART_W, ART_H = 768, 512  # 24x16 tiles at 32 art px/tile (world = 384x256)
WIN_RECT = (320, 24, 510, 140)  # 190x116 art px 3x2 lakeside mullioned window


def clamp_u8(v: float) -> int:
    return max(0, min(255, int(round(v))))


def extract_components(path: Path) -> list[Image.Image]:
    im = Image.open(path).convert("RGBA")
    w, h = im.size
    sm = im.getchannel("A").resize((w // 16, h // 16), Image.Resampling.BILINEAR)
    sw, sh = sm.size
    spx = sm.load()
    vis: set[tuple[int, int]] = set()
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
            if len(xs) >= 10:
                rx0 = max(0, min(xs) * 16 - 8)
                ry0 = max(0, min(ys) * 16 - 8)
                rx1 = min(w, (max(xs) + 1) * 16 + 8)
                ry1 = min(h, (max(ys) + 1) * 16 + 8)
                sub = im.crop((rx0, ry0, rx1, ry1))
                bb = sub.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
                if bb:
                    comps.append((rx0 + bb[0], ry0 + bb[1], sub.crop(bb)))
    comps.sort(key=lambda c: (c[1] // 350, c[0]))
    return [c[2] for c in comps]


def build_window_mask(empty_rgb: Image.Image) -> Image.Image:
    """Flood-fill the 6 mullioned glass panes while keeping walnut wood mullions & frame intact."""
    px = empty_rgb.load()
    mask = Image.new("L", (ART_W, ART_H), 0)
    mpx = mask.load()

    def is_wood_frame(x: int, y: int) -> bool:
        r, g, b = px[x, y]
        if r < 118 and g < 94 and b < 84:
            return True
        if b < 84 and r > b + 28:
            return True
        if r < 146 and g < 110 and b < 94 and (r - b) > 34:
            return True
        return False

    # 3x2 mullioned panes verified against ASCII profile
    panes = [
        (324, 26, 386, 70, [(344, 44), (366, 52)]),
        (390, 26, 448, 70, [(412, 44), (428, 52)]),
        (452, 26, 504, 70, [(474, 44), (488, 52)]),
        (324, 74, 386, 136, [(344, 96), (366, 114)]),
        (390, 74, 448, 136, [(412, 96), (428, 114)]),
        (452, 74, 504, 136, [(474, 96), (488, 114)]),
    ]
    for bx0, by0, bx1, by1, seeds in panes:
        q: deque[tuple[int, int]] = deque()
        for sx, sy in seeds:
            if bx0 <= sx < bx1 and by0 <= sy < by1 and not is_wood_frame(sx, sy):
                mpx[sx, sy] = 255
                q.append((sx, sy))
        while q:
            cx, cy = q.popleft()
            for nx, ny in ((cx - 1, cy), (cx + 1, cy), (cx, cy - 1), (cx, cy + 1)):
                if bx0 <= nx < bx1 and by0 <= ny < by1 and mpx[nx, ny] == 0 and not is_wood_frame(nx, ny):
                    mpx[nx, ny] = 255
                    q.append((nx, ny))
    # Fill tiny 1px foliage holes inside glass panes
    for bx0, by0, bx1, by1, _ in panes:
        for y in range(by0 + 1, by1 - 1):
            for x in range(bx0 + 1, bx1 - 1):
                if mpx[x, y] == 0:
                    nbrs = (mpx[x - 1, y] > 0) + (mpx[x + 1, y] > 0) + (mpx[x, y - 1] > 0) + (mpx[x, y + 1] > 0)
                    if nbrs >= 3:
                        mpx[x, y] = 255
    return mask


def grade_window_variants(empty_rgb: Image.Image) -> dict[str, Image.Image]:
    """Generate 8 cohesive weather/time lakeside window backdrops from empty_rgb."""
    base = empty_rgb.crop(WIN_RECT).convert("RGB")
    bw, bh = base.size
    bpx = base.load()
    hy = int(bh * 0.56)

    def make_variant(mode: str) -> Image.Image:
        out = Image.new("RGB", (bw, bh))
        opx = out.load()
        for y in range(bh):
            is_sky = y < hy
            t_sky = max(0.0, min(1.0, y / max(1.0, float(hy))))
            t_low = max(0.0, min(1.0, (y - hy) / max(1.0, float(bh - hy))))
            for x in range(bw):
                r, g, b = bpx[x, y]
                lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                whiteness = max(0.0, min(1.0, (min(r, g, b) - 150) / 80.0))

                if mode == "day_clear":
                    nr, ng, nb = float(r), float(g), float(b)
                elif mode == "dawn":
                    if is_sky:
                        tr = 158 + 94 * (t_sky ** 1.1)
                        tg = 154 + 54 * t_sky
                        tb = 208 - 32 * (t_sky ** 1.2)
                        nr = r * 0.42 + tr * 0.58 + whiteness * 22
                        ng = g * 0.40 + tg * 0.60 + whiteness * 16
                        nb = b * 0.42 + tb * 0.58 + whiteness * 8
                    else:
                        nr = r * 0.72 + 178 * 0.28
                        ng = g * 0.72 + 150 * 0.28
                        nb = b * 0.72 + 156 * 0.28
                elif mode == "dusk":
                    if is_sky:
                        tr = 104 + 148 * (t_sky ** 1.05)
                        tg = 74 + 86 * (t_sky ** 1.3)
                        tb = 132 - 42 * t_sky
                        nr = r * 0.28 + tr * 0.72 + whiteness * 30
                        ng = g * 0.26 + tg * 0.74 + whiteness * 14
                        nb = b * 0.30 + tb * 0.70 - whiteness * 6
                    else:
                        nr = r * 0.62 + 148 * 0.38
                        ng = g * 0.54 + 92 * 0.46
                        nb = b * 0.56 + 98 * 0.44
                elif mode == "night_clear":
                    if is_sky:
                        tr = 18 + 24 * t_sky
                        tg = 32 + 38 * t_sky
                        tb = 74 + 58 * t_sky
                        nr = r * 0.14 + tr * 0.86
                        ng = g * 0.16 + tg * 0.84
                        nb = b * 0.22 + tb * 0.78
                    else:
                        nr = r * 0.24 + 22 * 0.76
                        ng = g * 0.28 + 34 * 0.72
                        nb = b * 0.40 + 68 * 0.60
                elif mode == "cloudy":
                    gray = lum * 255.0
                    nr = gray * 0.64 + 154 * 0.36
                    ng = gray * 0.66 + 164 * 0.34
                    nb = gray * 0.70 + 176 * 0.30
                elif mode == "rain":
                    gray = lum * 255.0
                    nr = gray * 0.36 + (72 + 24 * t_sky) * 0.64
                    ng = gray * 0.40 + (92 + 26 * t_sky) * 0.60
                    nb = gray * 0.46 + (116 + 26 * t_sky) * 0.54
                elif mode == "night_rain":
                    gray = lum * 255.0
                    nr = gray * 0.14 + (18 + 12 * t_sky) * 0.86
                    ng = gray * 0.18 + (30 + 16 * t_sky) * 0.82
                    nb = gray * 0.24 + (50 + 22 * t_sky) * 0.76
                elif mode == "snow":
                    gray = lum * 255.0
                    nr = gray * 0.36 + (170 + 56 * t_sky) * 0.64 + whiteness * 16
                    ng = gray * 0.36 + (196 + 42 * t_sky) * 0.64 + whiteness * 14
                    nb = gray * 0.38 + (220 + 26 * t_sky) * 0.62 + whiteness * 10
                    if t_low > 0.72:
                        fr = (t_low - 0.72) / 0.28
                        nr = nr * (1.0 - 0.38 * fr) + 238 * (0.38 * fr)
                        ng = ng * (1.0 - 0.38 * fr) + 246 * (0.38 * fr)
                        nb = nb * (1.0 - 0.38 * fr) + 255 * (0.38 * fr)
                else:
                    nr, ng, nb = float(r), float(g), float(b)

                opx[x, y] = (clamp_u8(nr), clamp_u8(ng), clamp_u8(nb))

        if mode == "night_clear":
            dr = ImageDraw.Draw(out)
            mcx, mcy = 104, 22
            for yy in range(mcy - 14, mcy + 15):
                for xx in range(mcx - 14, mcx + 15):
                    if 0 <= xx < bw and 0 <= yy < bh:
                        d = math.hypot(xx - mcx, yy - mcy)
                        if d < 14:
                            a = ((1.0 - d / 14.0) ** 2) * 0.45
                            cr, cg, cb = opx[xx, yy]
                            opx[xx, yy] = (
                                clamp_u8(cr * (1 - a) + 248 * a),
                                clamp_u8(cg * (1 - a) + 236 * a),
                                clamp_u8(cb * (1 - a) + 188 * a),
                            )
            for yy in range(mcy - 7, mcy + 8):
                for xx in range(mcx - 7, mcx + 8):
                    in_outer = (xx - mcx) ** 2 + (yy - mcy) ** 2 <= 6.2 ** 2
                    in_cut = (xx - (mcx + 3.0)) ** 2 + (yy - (mcy - 1.5)) ** 2 <= 5.2 ** 2
                    if in_outer and not in_cut and 0 <= xx < bw and 0 <= yy < bh:
                        opx[xx, yy] = (255, 250, 214)
            for sx, sy, bright in [
                (26, 20, True), (42, 30, False), (80, 16, True), (90, 34, False),
                (148, 22, True), (164, 34, False), (156, 44, False),
            ]:
                col = (255, 252, 224) if bright else (206, 226, 255)
                dr.rectangle((sx, sy, sx + 1, sy + 1), fill=col)
            for lx, ly in [(46, 92), (108, 88), (160, 96)]:
                dr.rectangle((lx - 1, ly - 1, lx + 2, ly + 2), fill=(224, 158, 66))
                dr.rectangle((lx, ly, lx + 1, ly + 1), fill=(255, 242, 186))
        elif mode == "night_rain":
            dr = ImageDraw.Draw(out)
            for lx, ly in [(46, 92), (108, 88), (160, 96)]:
                dr.rectangle((lx, ly, lx + 1, ly + 1), fill=(214, 168, 92))
        return out

    modes = ("day_clear", "dawn", "dusk", "night_clear", "cloudy", "rain", "night_rain", "snow")
    return {m: make_variant(m) for m in modes}


def trim_resize(im: Image.Image, tw: int, th: int) -> Image.Image:
    bb = im.getchannel("A").point(lambda v: 255 if v > 20 else 0).getbbox()
    if bb:
        im = im.crop(bb)
    return im.resize((tw, th), Image.Resampling.LANCZOS)


def main() -> None:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    OUT_WIN.mkdir(parents=True, exist_ok=True)
    OUT_VERIFY.mkdir(parents=True, exist_ok=True)

    master = Image.open(SRC_MASTER).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    empty_rgb = Image.open(SRC_EMPTY).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)

    # 1. Generate 8 weather/time window backdrops + transparent cutout ground.png
    win_variants = grade_window_variants(empty_rgb)
    win_manifest_variants = {}
    prev_win = Image.new("RGB", (4 * 202 + 12, 2 * 142 + 12), (24, 28, 34))
    pwdr = ImageDraw.Draw(prev_win)
    for idx, (v_key, v_img) in enumerate(win_variants.items()):
        v_img.save(OUT_WIN / f"{v_key}.png", optimize=True)
        win_manifest_variants[v_key] = f"assets/town/hd/layers/library/windows/{v_key}.png"
        r, c = divmod(idx, 4)
        ox, oy = 12 + c * 202, 22 + r * 142
        prev_win.paste(v_img, (ox, oy))
        pwdr.text((ox, oy - 14), v_key, fill=(250, 224, 150))
    prev_win.save(OUT_VERIFY / "library_window_weather_preview.png", optimize=True)

    win_mask = build_window_mask(empty_rgb)
    ground_rgba = empty_rgb.convert("RGBA")
    gpx = ground_rgba.load()
    mpx = win_mask.load()
    cut_px = 0
    for y in range(ART_H):
        for x in range(ART_W):
            if mpx[x, y] > 0:
                r, g, b, _ = gpx[x, y]
                gpx[x, y] = (r, g, b, 0)
                cut_px += 1
    ground_rgba.save(OUT_DIR / "ground.png", optimize=True)
    print(f"[GROUND] Saved library ground.png ({ART_W}x{ART_H} RGBA, {cut_px} glass px cut out)")

    # 2. Extract transparent furniture sprites
    shelves = extract_components(SRC_SHELVES)
    furn = extract_components(SRC_FURN)
    # 2x2 extra props sheet: (0,0)=librarian_chair, (0,1)=window_pot, (1,0)=corner_plant_bl, (1,1)=door_lantern
    extra_sheet = Image.open(SRC_EXTRA).convert("RGBA")
    ew, eh = extra_sheet.size
    ecw, ech = ew // 2, eh // 2
    extra_cells = [
        extra_sheet.crop((0, 0, ecw, ech)),
        extra_sheet.crop((ecw, 0, ew, ech)),
        extra_sheet.crop((0, ech, ecw, eh)),
        extra_sheet.crop((ecw, ech, ew, eh)),
    ]

    sprites_raw = {
        "shelf_workshop":      shelves[0],
        "shelf_memory":        shelves[1],
        "shelf_chronicle":     shelves[2],
        "reading_desk":        furn[0],
        "terracotta_armchair": furn[1],
        "desk_chair_front":    furn[2],
        "floor_lamp":          furn[3],
        "tea_side_table":      furn[4],
        "corner_book_cabinet": furn[5],
        "librarian_chair":     extra_cells[0],
        "window_pot":          extra_cells[1],
        "corner_plant_bl":     extra_cells[2],
        "door_lantern":        extra_cells[3],
    }

    canonical_sizes = {
        "shelf_workshop":      (148, 186),
        "shelf_memory":        (116, 166),
        "shelf_chronicle":     (138, 182),
        "reading_desk":        (182, 118),
        "terracotta_armchair": (86, 96),
        "desk_chair_front":    (52, 62),
        "librarian_chair":     (48, 62),
        "floor_lamp":          (42, 110),
        "tea_side_table":      (50, 64),
        "corner_book_cabinet": (106, 76),
        "window_pot":          (42, 54),
        "corner_plant_bl":     (60, 74),
        "door_lantern":        (24, 44),
    }
    exported: dict[str, Image.Image] = {}
    for key, (cw, ch) in canonical_sizes.items():
        sp = trim_resize(sprites_raw[key], cw, ch)
        sp.save(OUT_DIR / f"{key}.png", optimize=True)
        exported[key] = sp
        print(f"[PROP] {key:20s} -> {sp.size[0]:3d}x{sp.size[1]:<3d}")

    # 3. Exact Y-sort furniture placements matching library_hd.png + NEW Claude librarian chair behind the reading desk!
    # (id, sprite_key, art_x, art_y, art_w, art_h, foot_offset_art_px, foot_y_override)
    placements: list[tuple[str, str, int, int, int, int, int, float | None]] = [
        # Three tall walnut bookshelves along the north wall (footY=82 so players walking at ty=5 y=88 draw cleanly in front!)
        ("shelf_workshop",      "shelf_workshop",       28,  18, 148, 186, 16,  82.0),
        ("shelf_memory",        "shelf_memory",        196,  30, 116, 166, 14,  82.0),
        ("window_pot",          "window_pot",          458, 108,  42,  54,  8,  78.0),
        ("shelf_chronicle",     "shelf_chronicle",     548,  26, 138, 182, 16,  82.0),
        # NEW: South-facing Librarian Chair tucked behind the reading desk (Claude's seat at [4, 6] world y=104!)
        # footY=98 so chair draws BEHIND Claude when Claude sits at y=104, and Claude draws BEHIND reading_desk (footY=158)!
        ("librarian_chair",     "librarian_chair",     120, 184,  48,  62, 10,  98.0),
        # Right reading nook: floor lamp, terracotta armchair (with orange cat), round tea table
        ("floor_lamp",          "floor_lamp",          688, 182,  42, 110, 12, None),
        ("terracotta_armchair", "terracotta_armchair", 608, 220,  86,  96, 12, None),
        ("tea_side_table",      "tea_side_table",      556, 260,  50,  64, 10, None),
        # Left banker's lamp reading desk & south visitor chair
        ("reading_desk",        "reading_desk",         46, 214, 182, 118, 16, None),
        ("desk_chair_front",    "desk_chair_front",     98, 308,  52,  62, 10, None),
        # Bottom-right book cabinet + green plant & bottom-left potted plant
        ("corner_book_cabinet", "corner_book_cabinet", 622, 338, 106,  76, 10, None),
        ("corner_plant_bl",     "corner_plant_bl",      24, 344,  60,  74, 10, None),
        # Front door right-side hanging brass wall lantern
        ("door_lantern",        "door_lantern",        422, 412,  24,  44,  4, 226.0),
    ]

    props_manifest = []
    recomp = Image.new("RGBA", (ART_W, ART_H), (0, 0, 0, 255))
    recomp.paste(win_variants["day_clear"].convert("RGBA"), (WIN_RECT[0], WIN_RECT[1]))
    recomp.alpha_composite(ground_rgba)

    placed_items = []
    for inst_id, spr_key, ax, ay, aw, ah, foff, fy_override in placements:
        foot_y = fy_override if fy_override is not None else round((ay + ah - foff) / 2.0, 2)
        entry = {
            "id": inst_id,
            "sprite": spr_key,
            "file": f"assets/town/hd/layers/library/{spr_key}.png",
            "artRect": [ax, ay, ax + aw, ay + ah],
            "x": round(ax / 2.0, 2),
            "y": round(ay / 2.0, 2),
            "w": round(aw / 2.0, 2),
            "h": round(ah / 2.0, 2),
            "footY": foot_y,
        }
        placed_items.append((foot_y, entry, exported[spr_key].resize((aw, ah), Image.Resampling.LANCZOS)))

    placed_items.sort(key=lambda t: t[0])
    for _, entry, sp_img in placed_items:
        props_manifest.append(entry)
        recomp.alpha_composite(sp_img, (entry["artRect"][0], entry["artRect"][1]))

    recomp_rgb = recomp.convert("RGB")
    recomp_rgb.save(OUT_VERIFY / "library_recomposed.png", optimize=True)
    diff_mean = sum(ImageStat.Stat(ImageChops.difference(recomp_rgb, master)).mean) / 3.0
    print(f"[RECOMPOSE] Saved library_recomposed.png ({len(props_manifest)} Y-sort props, avg diff vs master={diff_mean:.1f})")

    wx0, wy0, wx1, wy1 = WIN_RECT
    manifest = {
        "scene": "library",
        "worldWidthPx": ART_W,
        "worldHeightPx": ART_H,
        "artPxPerTile": 32,
        "ground": "assets/town/hd/layers/library/ground.png",
        "windowBackdrop": {
            "artRect": [wx0, wy0, wx1, wy1],
            "x": round(wx0 / 2.0, 2),
            "y": round(wy0 / 2.0, 2),
            "w": round((wx1 - wx0) / 2.0, 2),
            "h": round((wy1 - wy0) / 2.0, 2),
            "variants": win_manifest_variants,
        },
        "props": props_manifest,
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("[MANIFEST] Saved ui/assets/town/hd/layers/library/manifest.json")


if __name__ == "__main__":
    main()
