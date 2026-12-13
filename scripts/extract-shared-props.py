#!/usr/bin/env python3
"""
Extract the 18 reusable pixel-art outdoor & coastal props from the two 3x3
transparent sprite sheets into ui/assets/town/hd/layers/props/ for shared use
across west_peninsula, sandbox, town, and future buildable mods.

Outputs:
  - ui/assets/town/hd/layers/props/<prop_id>.png
  - ui/assets/town/hd/layers/props/manifest.json
  - ui/assets/town/hd/layers/_verify/shared_props_sheet.png
"""
from __future__ import annotations

import json
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
HD_DIR = ROOT / "ui" / "assets" / "town" / "hd"
RAW_DIR = HD_DIR / "raw_layers"
OUT_PROPS = HD_DIR / "layers" / "props"
OUT_VERIFY = HD_DIR / "layers" / "_verify"

SHEET_1 = RAW_DIR / "Gemini_Generated_Image_w6rtt0w6rtt0w6rt.png"
SHEET_2 = RAW_DIR / "Gemini_Generated_Image_w6rtt0w6rtt0w6rt (1).png"

# (sheet_path, row, col, prop_id, max_w, max_h, alpha_thresh, category)
# Sizes are in 2x art pixels (32 art px = 1 tile; character height ~64 art px)
PROP_SPECS: list[tuple[Path, int, int, str, int, int, int, str]] = [
    # Sheet 1: Coastal & Camping Lifestyle Props
    (SHEET_1, 0, 0, "easel_lighthouse",     48, 76, 136, "prop"),
    (SHEET_1, 0, 1, "park_bench",           80, 56, 136, "prop"),
    (SHEET_1, 0, 2, "coastal_signpost",     48, 72, 136, "prop"),
    (SHEET_1, 1, 0, "garden_lantern",       34, 72, 185, "light"),
    (SHEET_1, 1, 1, "fishing_basket",       68, 46, 136, "prop"),
    (SHEET_1, 1, 2, "camping_lantern_book", 48, 54, 185, "light"),
    (SHEET_1, 2, 0, "camp_chair",           46, 62, 136, "prop"),
    (SHEET_1, 2, 1, "coastal_mailbox",      40, 62, 136, "prop"),
    (SHEET_1, 2, 2, "guitar_stump",         56, 66, 136, "prop"),
    # Sheet 2: Garden Plants, Fences & Zero-Collision Ground Micro-Details
    (SHEET_2, 0, 0, "hydrangea_barrel",     46, 50, 136, "plant"),
    (SHEET_2, 0, 1, "wildflower_pot",       38, 46, 136, "plant"),
    (SHEET_2, 0, 2, "low_fence",            72, 48, 136, "prop"),
    (SHEET_2, 1, 0, "blossom_shrub",        54, 48, 136, "plant"),
    (SHEET_2, 1, 1, "coastal_rocks_flowers",66, 52, 136, "plant"),
    (SHEET_2, 1, 2, "mushroom_stump",       50, 40, 136, "plant"),
    (SHEET_2, 2, 0, "beach_shells",         56, 36, 128, "ground_decor"),
    (SHEET_2, 2, 1, "stepping_stones",      66, 48, 128, "ground_decor"),
    (SHEET_2, 2, 2, "wildflower_tuft",      46, 38, 128, "ground_decor"),
]


def extract_grid_cell(sheet: Image.Image, row: int, col: int, alpha_thresh: int) -> Image.Image:
    w, h = sheet.size
    cw, ch = w // 3, h // 3
    cell = sheet.crop((col * cw, row * ch, (col + 1) * cw, (row + 1) * ch)).convert("RGBA")
    # Remove soft outer glow / halo pixels below alpha_thresh before tight crop
    r, g, b, a = cell.split()
    a_clean = a.point(lambda v: 255 if v >= alpha_thresh else 0)
    cleaned = Image.merge("RGBA", (r, g, b, a_clean))
    bb = a_clean.getbbox()
    return cleaned.crop(bb) if bb else cleaned


def resize_pixel_sprite(im: Image.Image, max_w: int, max_h: int) -> Image.Image:
    sw, sh = im.size
    scale = min(max_w / max(1, sw), max_h / max(1, sh))
    nw = max(1, int(round(sw * scale)))
    nh = max(1, int(round(sh * scale)))
    resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
    r, g, b, a = resized.split()
    a_crisp = a.point(lambda v: 255 if v >= 132 else 0)
    out = Image.merge("RGBA", (r, g, b, a_crisp))
    bb = a_crisp.getbbox()
    return out.crop(bb) if bb else out


def make_checkerboard(w: int, h: int, cell: int = 10) -> Image.Image:
    im = Image.new("RGBA", (w, h), (42, 46, 54, 255))
    dr = ImageDraw.Draw(im)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            if ((x // cell) + (y // cell)) % 2 == 0:
                dr.rectangle((x, y, x + cell - 1, y + cell - 1), fill=(58, 63, 74, 255))
    return im


def main() -> None:
    OUT_PROPS.mkdir(parents=True, exist_ok=True)
    OUT_VERIFY.mkdir(parents=True, exist_ok=True)

    loaded_sheets: dict[Path, Image.Image] = {
        SHEET_1: Image.open(SHEET_1).convert("RGBA"),
        SHEET_2: Image.open(SHEET_2).convert("RGBA"),
    }

    manifest_items = []
    exported: list[tuple[str, Image.Image]] = []

    for sheet_path, r_idx, c_idx, prop_id, mw, mh, thresh, cat in PROP_SPECS:
        raw_crop = extract_grid_cell(loaded_sheets[sheet_path], r_idx, c_idx, thresh)
        spr = resize_pixel_sprite(raw_crop, mw, mh)
        out_path = OUT_PROPS / f"{prop_id}.png"
        spr.save(out_path, optimize=True)
        exported.append((prop_id, spr))
        manifest_items.append({
            "id": prop_id,
            "category": cat,
            "file": f"assets/town/hd/layers/props/{prop_id}.png",
            "artW": spr.size[0],
            "artH": spr.size[1],
            "worldW": round(spr.size[0] / 2, 2),
            "worldH": round(spr.size[1] / 2, 2),
        })
        print(f"[PROP] {prop_id:22s} raw={raw_crop.size[0]:3d}x{raw_crop.size[1]:<3d} -> export={spr.size[0]:2d}x{spr.size[1]:<2d} ({cat})")

    manifest = {
        "library": "shared_outdoor_props",
        "artPxPerTile": 32,
        "count": len(manifest_items),
        "props": manifest_items,
    }
    (OUT_PROPS / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # 6x3 contact sheet at 2x zoom so pixel edges are easy to inspect
    cols, cw, ch = 6, 180, 196
    rows = (len(exported) + cols - 1) // cols
    sheet = make_checkerboard(cols * cw, rows * ch)
    dr = ImageDraw.Draw(sheet)
    for idx, (pid, spr) in enumerate(exported):
        ri, ci = divmod(idx, cols)
        ox, oy = ci * cw, ri * ch
        sw, sh = spr.size
        disp = spr.resize((sw * 2, sh * 2), Image.Resampling.NEAREST)
        if disp.size[0] > cw - 16 or disp.size[1] > ch - 36:
            disp.thumbnail((cw - 16, ch - 36), Image.Resampling.NEAREST)
        sheet.alpha_composite(disp, (ox + (cw - disp.size[0]) // 2, oy + 24 + (ch - 30 - disp.size[1]) // 2))
        dr.rectangle((ox, oy, ox + cw - 1, oy + 20), fill=(26, 20, 16, 235))
        dr.text((ox + 6, oy + 4), f"{pid} ({sw}x{sh})", fill=(245, 214, 140, 255))
        dr.rectangle((ox, oy, ox + cw - 1, oy + ch - 1), outline=(120, 86, 60, 255), width=1)
    sheet.convert("RGB").save(OUT_VERIFY / "shared_props_sheet.png", optimize=True)
    print(f"[VERIFY] Saved shared_props_sheet.png ({len(exported)} props)")


if __name__ == "__main__":
    main()
