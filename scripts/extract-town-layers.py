#!/usr/bin/env python3
"""
Build clean layered pixel-art assets for the `town` scene (48x36 tiles, 1536x1152 art px)
from the transparent sprite sheets & standalone cutouts in ui/assets/town/hd/raw_layers/,
composited onto the clean flat-meadow ground map (Gemini_Generated_Image_4a3k084a3k084a3k.jpeg).

Outputs:
  - ui/assets/town/hd/layers/town/ground.png
  - ui/assets/town/hd/layers/town/<prop>.png (crisp alpha, tight-cropped)
  - ui/assets/town/hd/layers/town/manifest.json (world coords & footY for Y-sort)
  - ui/assets/town/hd/layers/_verify/town_cutouts_sheet.png
  - ui/assets/town/hd/layers/_verify/town_recomposed.png
"""
from __future__ import annotations

import json
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageStat

ROOT = Path(__file__).resolve().parent.parent
HD_DIR = ROOT / "ui" / "assets" / "town" / "hd"
RAW_DIR = HD_DIR / "raw_layers"
OUT_TOWN = HD_DIR / "layers" / "town"
OUT_VERIFY = HD_DIR / "layers" / "_verify"

ART_W, ART_H = 1536, 1152  # 48x36 tiles @ 32 art px/tile (world = 768x576 @ 16px/tile)

GROUND_SRC = RAW_DIR / "Gemini_Generated_Image_4a3k084a3k084a3k.jpeg"
MASTER_REF = RAW_DIR / "Gemini_Generated_Image_n5y4min5y4min5y4.jpeg"

# Source sprites (filename, optional 2x2 quadrant: None | 'TL' | 'TR' | 'BL' | 'BR')
SPRITE_SOURCES: dict[str, tuple[str, str | None]] = {
    # North row (5 buildings)
    "whale_loft":        ("Gemini_Generated_Image_4a3k084a3k084a3k.png", None),
    "cafe_red":          ("Gemini_Generated_Image_4a3k084a3k084a3k (1).png", None),
    "bookstore_green":   ("Gemini_Generated_Image_4a3k084a3k084a3k (2).png", None),
    "post_office_tea":   ("Gemini_Generated_Image_4a3k084a3k084a3k (3).png", None),
    "north_right_shop":  ("Gemini_Generated_Image_4a3k084a3k084a3k (4).png", None),
    # Plaza & East/South landmarks
    "fountain":          ("Gemini_Generated_Image_9d8xb19d8xb19d8x.png", None),
    "bulletin":          ("Gemini_Generated_Image_gagzx6gagzx6gagz (1).png", None),
    "shop_red":          ("Gemini_Generated_Image_gagzx6gagzx6gagz (4).png", None),
    "vinyl_dark":        ("Gemini_Generated_Image_gagzx6gagzx6gagz.png", None),
    "neighbor2_yellow":  ("Gemini_Generated_Image_gagzx6gagzx6gagz (3).png", None),
    "neighbor1_green":   ("Gemini_Generated_Image_gagzx6gagzx6gagz (2).png", None),
    "lighthouse":        ("Gemini_Generated_Image_gagzx6gagzx6gagz (6).png", None),
    # 2x2 Sheet A (gagzx6 (5)): campfire, oak_tree, streetlamp, stall_red
    "campfire":          ("Gemini_Generated_Image_gagzx6gagzx6gagz (5).png", "TL"),
    "oak_tree":          ("Gemini_Generated_Image_gagzx6gagzx6gagz (5).png", "TR"),
    "streetlamp":        ("Gemini_Generated_Image_gagzx6gagzx6gagz (5).png", "BL"),
    "stall_red":         ("Gemini_Generated_Image_gagzx6gagzx6gagz (5).png", "BR"),
    # 2x2 Sheet B (4a3k08 (5)): east_arch, stall_blue, bench, hydrangea_planters
    "east_arch":         ("Gemini_Generated_Image_4a3k084a3k084a3k (5).png", "TL"),
    "stall_blue":        ("Gemini_Generated_Image_4a3k084a3k084a3k (5).png", "TR"),
    "bench":             ("Gemini_Generated_Image_4a3k084a3k084a3k (5).png", "BL"),
    "hydrangea_planters": ("Gemini_Generated_Image_4a3k084a3k084a3k (5).png", "BR"),
    # 2x2 Sheet C (sx4nev): hydrangea_pot, log_seat, log_crate, flower_bush
    "hydrangea_pot":     ("Gemini_Generated_Image_sx4nevsx4nevsx4n.png", "TL"),
    "log_seat":          ("Gemini_Generated_Image_sx4nevsx4nevsx4n.png", "TR"),
    "log_crate":         ("Gemini_Generated_Image_sx4nevsx4nevsx4n.png", "BL"),
    "flower_bush":       ("Gemini_Generated_Image_sx4nevsx4nevsx4n.png", "BR"),
    # 2x2 Sheet D (wuazhd): stump_stool, log_bench, daisy_bowl, lavender_barrel
    "stump_stool":       ("Gemini_Generated_Image_wuazhdwuazhdwuaz.png", "TL"),
    "log_bench":         ("Gemini_Generated_Image_wuazhdwuazhdwuaz.png", "TR"),
    "daisy_bowl":        ("Gemini_Generated_Image_wuazhdwuazhdwuaz.png", "BL"),
    "lavender_barrel":   ("Gemini_Generated_Image_wuazhdwuazhdwuaz.png", "BR"),
}

# Export resolution cap per sprite (art px, preserving aspect ratio)
SPRITE_MAX_EXPORT: dict[str, tuple[int, int]] = {
    "whale_loft":         (270, 260),
    "cafe_red":           (210, 246),
    "bookstore_green":    (210, 246),
    "post_office_tea":    (234, 254),
    "north_right_shop":   (234, 254),
    "fountain":           (242, 238),
    "bulletin":           (148, 148),
    "shop_red":           (248, 300),
    "vinyl_dark":         (232, 244),
    "neighbor2_yellow":   (194, 238),
    "neighbor1_green":    (194, 238),
    "lighthouse":         (212, 278),
    "campfire":           (110,  94),
    "oak_tree":           (174, 206),
    "streetlamp":         ( 48, 112),
    "stall_red":          (144, 150),
    "east_arch":          (192, 174),
    "stall_blue":         (144, 146),
    "bench":              (124,  80),
    "hydrangea_planters": (110,  90),
    "hydrangea_pot":      ( 78,  86),
    "log_seat":           ( 54,  88),
    "log_crate":          ( 96,  72),
    "flower_bush":        ( 90,  82),
    "stump_stool":        ( 58,  52),
    "log_bench":          ( 86,  62),
    "daisy_bowl":         ( 68,  66),
    "lavender_barrel":    ( 64,  82),
}

# Town scene placements (art px in 1536x1152):
# (instance_id, sprite_key, center_x, bottom_y, max_w, max_h, foot_offset_from_bottom_px)
TOWN_PLACEMENTS: list[tuple[str, str, int, int, int, int, int]] = [
    # North row (left -> right): Whale Loft, Cafe, Bookstore, Post Office/Tea, Vinyl Pavilion (Plan A)
    ("whale_loft",       "whale_loft",       348, 286, 266, 256, 14),
    ("cafe_red",         "cafe_red",         584, 354, 202, 238, 12),
    ("bookstore_green",  "bookstore_green",  774, 354, 204, 240, 12),
    ("post_office_tea",  "post_office_tea",  984, 355, 228, 248, 12),
    ("vinyl_dark",       "vinyl_dark",      1226, 355, 224, 242, 12),
    # East archway
    ("east_arch",        "east_arch",       1416, 430, 188, 170, 10),
    # Plaza & mid band (varied planters, no repetitive hydrangea clones)
    ("pot_nw_daisy",     "daisy_bowl",       518, 460,  64,  62, 12),
    ("bulletin",         "bulletin",         444, 592, 144, 144, 10),
    ("fountain",         "fountain",         812, 622, 240, 236, 22),
    ("pot_se_lavender",  "lavender_barrel",  934, 620,  60,  76, 14),
    ("shop_red",         "shop_red",        1132, 646, 246, 298, 16),
    ("east_oak_tree",    "oak_tree",        1302, 574, 150, 176, 18),
    # SW campfire park (natural tree-stump stool + horizontal log bench)
    ("bench_sw",         "bench",            452, 716, 120,  78, 10),
    ("stump_left",       "stump_stool",      238, 788,  54,  48, 12),
    ("campfire",         "campfire",         316, 796, 108,  92, 20),
    ("log_bench_right",  "log_bench",        410, 798,  82,  58, 14),
    ("sw_lamp",          "streetlamp",       590, 796,  44, 102,  8),
    ("sw_big_tree",      "oak_tree",         516, 902, 166, 198, 18),
    # South stalls (breathing gap between blue & red stalls) + East Street Neighbor Cottages #1 & #2
    ("east_lamp",        "streetlamp",      1118, 746,  46, 108,  8),
    ("stall_blue",       "stall_blue",       882, 848, 132, 134, 10),
    ("stall_red",        "stall_red",       1036, 848, 132, 138, 10),
    ("neighbor1_green",  "neighbor1_green", 1222, 856, 190, 234, 14),
    ("neighbor2_yellow", "neighbor2_yellow", 1408, 856, 190, 234, 14),
    # SE lighthouse islet
    ("lighthouse",       "lighthouse",      1388, 1138, 208, 274, 24),
]


def load_clean_sprite(filename: str, quadrant: str | None) -> Image.Image:
    im = Image.open(RAW_DIR / filename).convert("RGBA")
    if quadrant is not None:
        w, h = im.size
        mx, my = w // 2, h // 2
        qmap = {
            "TL": (0, 0, mx, my),
            "TR": (mx, 0, w, my),
            "BL": (0, my, mx, h),
            "BR": (mx, my, w, h),
        }
        im = im.crop(qmap[quadrant])
    # Tight-crop on crisp alpha > 24
    a = im.getchannel("A")
    bb = a.point(lambda v: 255 if v > 24 else 0).getbbox()
    if bb:
        im = im.crop(bb)
    return im


def resize_pixel_sprite(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    sw, sh = im.size
    scale = min(max_w / max(1, sw), max_h / max(1, sh))
    nw = max(1, int(round(sw * scale)))
    nh = max(1, int(round(sh * scale)))
    # Premultiply-safe downscale: resize RGBA with LANCZOS then harden alpha for crisp pixel silhouette
    resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
    r, g, b, al = resized.split()
    al_crisp = al.point(lambda v: 255 if v >= 132 else 0)
    out = Image.merge("RGBA", (r, g, b, al_crisp))
    # Final tight crop after alpha hardening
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


def main() -> None:
    OUT_TOWN.mkdir(parents=True, exist_ok=True)
    OUT_VERIFY.mkdir(parents=True, exist_ok=True)

    # Clean stale PNGs in OUT_TOWN from earlier diff-based runs
    keep_names = {"ground.png", "manifest.json"} | {f"{k}.png" for k in SPRITE_SOURCES}
    for p in OUT_TOWN.glob("*.png"):
        if p.name not in keep_names:
            p.unlink()

    # 1. Save 1536x1152 clean empty ground (no center terrace, no extra trees)
    gnd = Image.open(GROUND_SRC).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    gnd.save(OUT_TOWN / "ground.png", optimize=True)

    # 2. Extract and save every unique sprite PNG
    raw_sprites: dict[str, Image.Image] = {}
    exported_sprites: list[tuple[str, Image.Image]] = []
    for key, (fn, quad) in SPRITE_SOURCES.items():
        raw_im = load_clean_sprite(fn, quad)
        raw_sprites[key] = raw_im
        mw, mh = SPRITE_MAX_EXPORT[key]
        exp_im = resize_pixel_sprite(raw_im, mw, mh)
        exp_im.save(OUT_TOWN / f"{key}.png", optimize=True)
        exported_sprites.append((key, exp_im))
        print(f"[SPRITE] {key:20s} raw={raw_im.size[0]:4d}x{raw_im.size[1]:<4d} -> export={exp_im.size[0]:3d}x{exp_im.size[1]:<3d}")

    # 3. Compose placements onto ground in Y-sort order and write manifest.json
    props_manifest = []
    placed_for_compose = []
    for inst_id, sprite_key, cx, bottom_y, mw, mh, foot_off in TOWN_PLACEMENTS:
        spr = resize_pixel_sprite(raw_sprites[sprite_key], mw, mh)
        sw, sh = spr.size
        x0 = cx - sw // 2
        y0 = bottom_y - sh
        abs_bb = (x0, y0, x0 + sw, y0 + sh)
        foot_y_world = round((bottom_y - foot_off) / 2, 2)
        entry = {
            "id": inst_id,
            "sprite": sprite_key,
            "file": f"assets/town/hd/layers/town/{sprite_key}.png",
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

    recomposed.convert("RGB").save(OUT_VERIFY / "town_recomposed.png", optimize=True)

    # Side-by-side comparison vs master reference (for quick visual QA)
    master_ref = Image.open(MASTER_REF).convert("RGB").resize((ART_W, ART_H), Image.Resampling.LANCZOS)
    overall_diff = round(
        sum(ImageStat.Stat(ImageChops.difference(recomposed.convert("RGB"), master_ref)).mean) / 3, 2
    )
    print(f"[RECOMPOSE] Placed {len(props_manifest)} props on clean ground; global mean diff vs master ref = {overall_diff}")

    manifest = {
        "scene": "town",
        "sourceGround": f"assets/town/hd/raw_layers/{GROUND_SRC.name}",
        "worldWidthPx": ART_W,
        "worldHeightPx": ART_H,
        "artPxPerTile": 32,
        "ground": "assets/town/hd/layers/town/ground.png",
        "props": props_manifest,
    }
    (OUT_TOWN / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 4. Build visual cutout contact sheet on checkerboard background
    cols = 4
    cell_w, cell_h = 280, 290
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
        draw.text((ox + 8, oy + 5), f"{key}  ({sw}x{sh})", fill=(242, 207, 139, 255))
        draw.rectangle((ox, oy, ox + cell_w - 1, oy + cell_h - 1), outline=(120, 82, 56, 255), width=1)
    sheet.save(OUT_VERIFY / "town_cutouts_sheet.png", optimize=True)


if __name__ == "__main__":
    main()
