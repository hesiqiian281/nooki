"""Offline 16-bit Pixel-Art Weather Snow Overlay Baker for 「栖隅 · Nooki」.

Generates zero-getImageData transparent RGBA snow overlays for all 3 outdoor scenes
(town, west_peninsula, sandbox) and all 19 sandbox buildable blueprints (front/side/back):
  1. ui/assets/town/hd/layers/<scene>/weather_snow_ground.png
     - Transparent RGBA winter ground snow blanket (rendered at alpha 0.30 / 0.68 / 1.0
       for light / moderate / heavy snow).
  2. ui/assets/town/hd/layers/weather_snow/{light,heavy}/<key>.png
     - Crisp 2x-grid pixel-art roof & tree-canopy snow caps with glowing-window protection,
       3-tone shading, contact shadow, and heavy-snow eave icicles.

Usage:
  engine\\.venv\\Scripts\\python.exe scripts/bake-weather-overlays.py
"""
from __future__ import annotations

import json
import math
from pathlib import Path
from PIL import Image, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
UI_ROOT = REPO_ROOT / "ui"
LAYERS_ROOT = UI_ROOT / "assets" / "town" / "hd" / "layers"
SNOW_OUT_ROOT = LAYERS_ROOT / "weather_snow"

OUTDOOR_SCENES = ("town", "west_peninsula", "sandbox")

# Skip synthetic foreground-cut masks and fire props
SKIP_STEMS = {
    "stargaze_deck_front",
    "campfire_camp",
    "campfire_camp_side",
    "campfire_camp_back",
    "campfire",
}

ROOF_KEYWORDS = (
    "loft", "cafe", "bookstore", "post_office", "vinyl", "arch", "shop",
    "neighbor", "bulletin", "stall", "lighthouse", "stargaze", "cottage",
    "onsen", "windmill", "greenhouse", "gazebo", "pergola", "well", "bridge",
    "fountain", "pier", "bench", "mailbox",
)
TREE_KEYWORDS = ("tree", "oak", "pine", "bush", "foliage", "hedge", "shrub", "flower")


def snow_overlay_key(rel_from_layers: str) -> str:
    """Deterministic flat key matching JS `snowOverlayPath(fileRel, tier)`."""
    clean = rel_from_layers.replace("\\", "/").strip("/")
    if clean.startswith("assets/town/hd/layers/"):
        clean = clean[len("assets/town/hd/layers/"):]
    return clean.replace("/", "__")


def _hash2d(ix: int, iy: int, seed: int) -> float:
    n = (ix * 374761393 + iy * 668265263 + seed * 1442695041) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    return ((n ^ (n >> 16)) & 0xFFFFFFFF) / 4294967296.0


def _smoothstep(t: float) -> float:
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * (3.0 - 2.0 * t)


def _make_fbm_grid(w: int, h: int, seed: int = 108) -> list[list[float]]:
    """Fast, strictly non-periodic 3-octave 2D value noise in [0, 1] at 4px stride.
    Eliminates sine-wave stripes and 2x2 Bayer checkerboard Moire under Windows DPI scaling.
    """
    sw = (w + 3) // 4 + 1
    sh = (h + 3) // 4 + 1
    grid = [[0.0] * sw for _ in range(sh)]

    octaves = ((210.0, 0.56, seed + 1), (92.0, 0.30, seed + 17), (40.0, 0.14, seed + 53))
    for scale, weight, s in octaves:
        inv = 4.0 / scale
        for gy in range(sh):
            fy = gy * inv
            iy = int(math.floor(fy))
            ty = _smoothstep(fy - iy)
            row = grid[gy]
            for gx in range(sw):
                fx = gx * inv
                ix = int(math.floor(fx))
                tx = _smoothstep(fx - ix)
                v00 = _hash2d(ix, iy, s)
                v10 = _hash2d(ix + 1, iy, s)
                v01 = _hash2d(ix, iy + 1, s)
                v11 = _hash2d(ix + 1, iy + 1, s)
                top = v00 + (v10 - v00) * tx
                bot = v01 + (v11 - v01) * tx
                row[gx] += (top + (bot - top) * ty) * weight
    return grid


def bake_snow_ground_overlay(ground_path: Path, out_path: Path, seed: int = 108) -> None:
    """Bake zero-Moire transparent RGBA winter ground snow blanket (rendered at alpha 0.30 / 0.68 / 1.0)."""
    ground = Image.open(ground_path).convert("RGBA")
    w, h = ground.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    src = ground.load()
    dst = overlay.load()
    fbm = _make_fbm_grid(w, h, seed=seed)

    snow_hi = (245, 250, 255)
    snow_mid = (227, 238, 251)
    snow_shd = (200, 219, 240)
    path_frost = (234, 240, 248)
    cobble_frost = (232, 241, 251)

    for y in range(h):
        frow = fbm[y >> 2]
        for x in range(w):
            r, g, b, a = src[x, y]
            if a < 10:
                continue
            # Leave open water crisp & blue
            if b > r + 18 and b > 92:
                continue

            lum = 0.299 * r + 0.587 * g + 0.114 * b
            sat = max(r, g, b) - min(r, g, b)
            n = frow[x >> 2]

            if n >= 0.55:
                k = min(1.0, (n - 0.55) / 0.28)
                cr = int(snow_mid[0] + (snow_hi[0] - snow_mid[0]) * k)
                cg = int(snow_mid[1] + (snow_hi[1] - snow_mid[1]) * k)
                cb = int(snow_mid[2] + (snow_hi[2] - snow_mid[2]) * k)
            else:
                k = max(0.0, min(1.0, (n - 0.22) / 0.33))
                cr = int(snow_shd[0] + (snow_mid[0] - snow_shd[0]) * k)
                cg = int(snow_shd[1] + (snow_mid[1] - snow_shd[1]) * k)
                cb = int(snow_shd[2] + (snow_mid[2] - snow_shd[2]) * k)

            is_foliage = (
                g > b + 12
                and g >= r - 24
                and lum > 38
                and not (r > 175 and g < r - 26)
            )
            is_dirt = (
                not is_foliage
                and r >= 132
                and g >= 98
                and r >= g - 4
                and g >= b + 10
                and (r - g) < 76
                and lum >= 108
            )
            is_cobble = (not is_foliage and not is_dirt and sat <= 42 and 78 <= lum <= 228)

            if is_foliage:
                t_lum = max(0.0, min(1.0, (lum - 48.0) / 96.0))
                alpha_f = 0.34 + 0.58 * (t_lum ** 0.70)
                alpha_f = min(0.95, alpha_f * (0.93 + 0.09 * n))
                dst[x, y] = (cr, cg, cb, int(round(alpha_f * 255)))
            elif is_dirt:
                t_bright = max(0.0, min(1.0, (lum - 115.0) / 95.0))
                alpha_f = (0.34 + 0.32 * t_bright) * (0.90 + 0.14 * n)
                dst[x, y] = (path_frost[0], path_frost[1], path_frost[2], int(round(min(0.70, alpha_f) * 255)))
            elif is_cobble:
                is_seam = lum < 136
                alpha_f = (0.34 if is_seam else 0.22) * (0.88 + 0.18 * n)
                dst[x, y] = (cobble_frost[0], cobble_frost[1], cobble_frost[2], int(round(min(0.52, alpha_f) * 255)))

    r_ch, g_ch, b_ch, a_ch = overlay.split()
    a_soft = a_ch.filter(ImageFilter.GaussianBlur(radius=0.8))
    overlay = Image.merge("RGBA", (r_ch, g_ch, b_ch, a_soft))

    # Downsample smooth fBm snow ground overlay to 1/2 dimensions (1/4 RGBA RAM & VRAM, visually seamless!)
    half_w = max(1, w // 2)
    half_h = max(1, h // 2)
    overlay = overlay.resize((half_w, half_h), Image.Resampling.BILINEAR)

    out_path.parent.mkdir(parents=True, exist_ok=True)
    overlay.save(out_path, optimize=True)


def is_window_or_trim(r: int, g: int, b: int) -> bool:
    if r > 182 and g > 136 and b < 132:
        return True
    if r > 158 and g > 125 and b > 75 and (r - b) > 36 and (r - g) < 42:
        return True
    return False


def is_roof_shingle_pixel(r: int, g: int, b: int) -> bool:
    lum = 0.299 * r + 0.587 * g + 0.114 * b
    if lum < 44 or lum > 224 or is_window_or_trim(r, g, b):
        return False
    if r > 175 and g > 158 and b > 122 and abs(r - g) < 28:
        return False
    if b >= r + 6 and b >= g - 4 and lum >= 54:
        return True
    if r >= g + 22 and r >= b + 32 and g < 132 and lum >= 52:
        return True
    if g >= r + 8 and g >= b + 4 and lum >= 50:
        return True
    sat = max(r, g, b) - min(r, g, b)
    if sat <= 22 and 54 <= lum <= 138:
        return True
    return False


def bake_prop_snow_png(prop_path: Path, stem: str, intensity: str) -> Image.Image:
    prop_img = Image.open(prop_path).convert("RGBA")
    w, h = prop_img.size
    overlay = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    lid = stem.lower()
    if lid in SKIP_STEMS or "campfire" in lid or "fire" in lid:
        return overlay

    src = prop_img.load()
    is_tree = any(k in lid for k in TREE_KEYWORDS)
    is_building = (any(k in lid for k in ROOF_KEYWORDS) or w >= 120) and not is_tree

    # Adaptive grid cell size (2px for 2x sprites up to ~320px; 3-4px for oversized 512px blueprint assets)
    cell = 2 if max(w, h) <= 340 else (4 if max(w, h) >= 620 else 3)
    gw = (w + cell - 1) // cell
    gh = (h + cell - 1) // cell
    mask = [[0] * gw for _ in range(gh)]

    # Protect warm lit windows & their frames
    win_cells = [[False] * gw for _ in range(gh)]
    if is_building:
        for gy in range(gh):
            py = min(h - 1, gy * cell)
            for gx in range(gw):
                px_x = min(w - 1, gx * cell)
                r, g, b, a = src[px_x, py]
                if a >= 140 and r > 208 and g > 158 and b < 128:
                    for oy in range(-3, 4):
                        for ox in range(-3, 4):
                            ny, nx = gy + oy, gx + ox
                            if 0 <= ny < gh and 0 <= nx < gw:
                                win_cells[ny][nx] = True

    top_cy = [-1] * gw
    for gx in range(gw):
        px_x = min(w - 1, gx * cell)
        for gy in range(gh):
            py = min(h - 1, gy * cell)
            if src[px_x, py][3] >= 140:
                top_cy[gx] = gy
                break

    cap_cells = 1.4 if intensity == "light" else 4.6
    if not is_building and not is_tree:
        cap_cells = max(1.0, cap_cells * 0.6)

    for gx in range(gw):
        ty = top_cy[gx]
        if ty < 0 or ty > int(gh * 0.72):
            continue
        xl = max(0, gx - 2)
        xr = min(gw - 1, gx + 2)
        yl = top_cy[xl] if top_cy[xl] >= 0 else ty
        yr = top_cy[xr] if top_cy[xr] >= 0 else ty
        slope = abs(yr - yl) / max(1, xr - xl)
        if slope > 2.2:
            continue
        wave = math.sin(gx * 0.28) * 0.35 + math.sin(gx * 0.62 + 1.1) * 0.22
        thick = max(1, int(round(cap_cells * (0.82 + 0.26 * wave) * (0.65 if slope > 1.25 else 1.0))))
        for dy in range(thick):
            gy = ty + dy
            if gy >= gh or win_cells[gy][gx]:
                break
            r, g, b, a = src[min(w - 1, gx * cell), min(h - 1, gy * cell)]
            if a < 130 or is_window_or_trim(r, g, b):
                break
            mask[gy][gx] = 2

    if (is_building or is_tree) and intensity == "heavy":
        limit_gy = int(gh * (0.44 if is_building else 0.56))
        for gy in range(limit_gy):
            for gx in range(gw):
                if mask[gy][gx] > 0 or win_cells[gy][gx]:
                    continue
                ty = top_cy[gx]
                if ty < 0 or gy < ty:
                    continue
                r, g, b, a = src[min(w - 1, gx * cell), min(h - 1, gy * cell)]
                if a < 140:
                    continue
                if is_tree:
                    if not (g > b + 14 and g >= r - 14 and r < 205):
                        continue
                else:
                    if not is_roof_shingle_pixel(r, g, b):
                        continue
                depth = (gy - ty) / max(10.0, limit_gy * 0.72)
                if depth > 1.0:
                    continue
                drift = 0.5 + 0.5 * math.sin(gx * 0.22 + gy * 0.14) * math.cos(gx * 0.09 - gy * 0.20)
                score = (1.0 - depth * 0.78) * 0.65 + drift * 0.45
                if score > 0.45:
                    mask[gy][gx] = 1

        cleaned = [row[:] for row in mask]
        for gy in range(1, gh - 1):
            for gx in range(1, gw - 1):
                if win_cells[gy][gx]:
                    cleaned[gy][gx] = 0
                    continue
                nb = (
                    (mask[gy - 1][gx] > 0) + (mask[gy + 1][gx] > 0)
                    + (mask[gy][gx - 1] > 0) + (mask[gy][gx + 1] > 0)
                )
                if mask[gy][gx] == 1 and nb <= 1:
                    cleaned[gy][gx] = 0
                elif mask[gy][gx] == 0 and nb >= 3:
                    r, g, b, a = src[min(w - 1, gx * cell), min(h - 1, gy * cell)]
                    if a >= 140 and (is_tree or is_roof_shingle_pixel(r, g, b)):
                        cleaned[gy][gx] = 1
        mask = cleaned

    c_hi = (250, 253, 255, 248)
    c_mid = (232, 243, 254, 238)
    c_shd = (182, 210, 238, 232)
    c_rim = (76, 104, 136, 88)
    c_ice = (218, 242, 255, 215)

    dst = overlay.load()
    for gy in range(gh):
        for gx in range(gw):
            val = mask[gy][gx]
            if val == 0:
                continue
            above = mask[gy - 1][gx] > 0 if gy > 0 else False
            below = mask[gy + 1][gx] > 0 if gy + 1 < gh else False
            if not above:
                col = c_hi
            elif not below:
                col = c_shd
            else:
                col = c_mid if val == 2 else (c_mid[0], c_mid[1], c_mid[2], int(c_mid[3] * 0.90))
            for dx in range(cell):
                px_x = gx * cell + dx
                if px_x >= w:
                    continue
                for dy in range(cell):
                    px_y = gy * cell + dy
                    if px_y < h and src[px_x, px_y][3] >= 120:
                        dst[px_x, px_y] = col

            if not below and gy + 1 < gh:
                ny = (gy + 1) * cell
                nx = gx * cell
                if ny < h and nx < w and src[nx, ny][3] >= 120 and dst[nx, ny][3] == 0:
                    for dx in range(cell):
                        if nx + dx < w:
                            dst[nx + dx, ny] = c_rim
                if intensity == "heavy" and is_building and val == 2 and not win_cells[gy + 1][gx] and (gx % 9 == 2) and gy + 2 < gh:
                    iy = (gy + 1) * cell
                    ic_h = cell * (2 if gx % 18 == 2 else 1)
                    for k in range(ic_h):
                        if iy + k < h and src[nx, iy + k][3] >= 120:
                            dst[nx, iy + k] = c_ice

    return overlay


def main() -> None:
    prop_files: dict[str, Path] = {}

    # 1. Bake winter ground overlays & collect outdoor layered prop files
    scene_seeds = {"town": 42, "west_peninsula": 77, "sandbox": 108}
    for scene_id in OUTDOOR_SCENES:
        manifest_path = LAYERS_ROOT / scene_id / "manifest.json"
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        ground_path = UI_ROOT / manifest["ground"]
        out_ground = LAYERS_ROOT / scene_id / "weather_snow_ground.png"
        bake_snow_ground_overlay(ground_path, out_ground, seed=scene_seeds.get(scene_id, 108))
        for p in manifest.get("props", []):
            rel = str(p.get("file") or "").replace("\\", "/")
            if not rel:
                continue
            fpath = UI_ROOT / rel
            if fpath.exists() and fpath.stem.lower() not in SKIP_STEMS:
                prop_files[rel] = fpath

    # 2. Collect all sandbox buildable blueprints (buildings + props, 4-way S/E/N/W files)
    for sub in ("buildings", "props"):
        sub_dir = LAYERS_ROOT / "sandbox" / sub
        if not sub_dir.exists():
            continue
        for fpath in sorted(sub_dir.glob("*.png")):
            if fpath.stem.lower() in SKIP_STEMS:
                continue
            rel = f"assets/town/hd/layers/sandbox/{sub}/{fpath.name}"
            prop_files[rel] = fpath

    # 3. Bake light & heavy transparent snow cap overlays
    for tier in ("light", "heavy"):
        (SNOW_OUT_ROOT / tier).mkdir(parents=True, exist_ok=True)

    baked_count = 0
    total_bytes = 0
    for rel, fpath in sorted(prop_files.items()):
        key = snow_overlay_key(rel)
        for tier in ("light", "heavy"):
            out_file = SNOW_OUT_ROOT / tier / key
            ov = bake_prop_snow_png(fpath, fpath.stem, tier)
            ov.save(out_file, optimize=True)
            total_bytes += out_file.stat().st_size
        baked_count += 1

    ground_bytes = sum((LAYERS_ROOT / s / "weather_snow_ground.png").stat().st_size for s in OUTDOOR_SCENES)
    print(
        f"BAKE_WEATHER_SNOW_OK scenes={len(OUTDOOR_SCENES)} props={baked_count} "
        f"ground_kb={ground_bytes / 1024:.1f} props_kb={total_bytes / 1024:.1f}"
    )


if __name__ == "__main__":
    main()
