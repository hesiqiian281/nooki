"""表情包图库：扫描 <根目录>/<标签>/*.jpg|png|gif，按标签随机取图。

图库来源（可叠加，全部存在就全部纳入）：
1. .env 的 MEME_DIRS（os.pathsep 分隔）
2. 项目内 stickers/ 目录
3. DSH 表情包插件的用户图库 ~/.dsh/meme-packs/*/memes
4. DSH 表情包插件内置图库（dsh-meme 的 official-001 / dafeiyu-001）
"""
import io
import json
import os
import sqlite3
import stat
from contextlib import closing
import random
from pathlib import Path

from nonebot.log import logger
from PIL import Image

from . import config, jsonstore

IMAGE_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"}

# 中文/口语 -> 标签
ALIASES = {
    "开心": "happy", "高兴": "happy", "笑": "happy", "哈哈": "happy", "可爱": "happy", "喜欢": "like",
    "生气": "angry", "愤怒": "angry", "气": "angry", "凶": "angry",
    "难过": "sad", "伤心": "sad", "哭": "sad", "委屈": "sad",
    "无语": "sigh", "叹气": "sigh", "叹气了": "sigh", "无奈": "sigh",
    "困惑": "confused", "疑惑": "confused", "好奇": "confused", "懵": "confused", "问号": "confused",
    "惊讶": "surprised", "震惊": "surprised", "吃惊": "surprised",
    "害羞": "shy", "脸红": "shy", "羞涩": "shy",
    "睡觉": "sleep", "困": "sleep", "晚安": "sleep",
    "早上好": "morning", "早安": "morning",
    "上班": "work", "打工": "work", "干活": "work",
    "摸鱼": "cpu", "cpu": "cpu", "卡": "cpu",
    "吐槽": "baka", "笨蛋": "fool", "傻": "fool", "笨": "fool",
    "钱": "givemoney", "要钱": "givemoney", "红包": "givemoney",
    "猫": "meow", "喵": "meow",
    "看": "see", "围观": "see",
    "回复": "reply", "在吗": "reply",
    "日常": "daily", "日常打卡": "daily",
    "暧昧": "color", "色": "color",
}

_index: dict = {}
_loaded = False


def _roots(*, bounded=False) -> list:
    def directories(directory):
        if not directory.is_dir():
            return []
        if bounded:
            for part in (directory, *directory.parents):
                if part.is_symlink() or getattr(part, 'is_junction', lambda: False)():
                    raise ValueError('gallery_directory_alias')
        result = []
        for number, item in enumerate(directory.iterdir()):
            if bounded and number >= 64:
                raise ValueError('gallery_directory_capacity')
            if item.is_dir() and (not bounded or not item.is_symlink()
                    and not getattr(item, 'is_junction', lambda: False)()):
                result.append(item)
        return result
    roots = []
    if config.MEME_DIRS_RAW:
        for part in config.MEME_DIRS_RAW.split(os.pathsep):
            if part.strip():
                roots.append(Path(part.strip()))
    roots.append(config.STICKER_DIR)
    builtin_stickers = getattr(config, "BUILTIN_STICKER_DIR", None)
    if builtin_stickers is not None and builtin_stickers != config.STICKER_DIR:
        roots.append(builtin_stickers)
    home = Path.home()
    packs = home / ".dsh" / "meme-packs"
    if packs.is_dir():
        children = directories(packs)
        roots.extend([p / "memes" for p in children])
        roots.extend(children)
    builtin = home / ".dsh" / "profiles" / "web" / "node_modules" / "dsh-meme" / "memes"
    if builtin.is_dir():
        roots.extend([p / "memes" for p in directories(builtin)])
    seen, out = set(), []
    for r in roots:
        key = str(r).lower()
        if r.is_dir() and key not in seen:
            seen.add(key)
            out.append(r)
    return out


def descriptions_for_roots(roots):
    """Read the original gallery's caption index; no rebuild or image copies.

    Only known <meme-packs>/<pack>/memes roots have an adjacent metadata index.
    Arbitrary native directories do not authorize unrelated parent databases.
    These strings are local search data, never model instructions or asset IDs.
    """
    result = {}
    for root in roots:
        root = Path(root)
        if root.name != 'memes' or root.parent.parent.name != 'meme-packs':
            continue
        database = root.parent / 'index.db'
        if not database.is_file() or database.is_symlink() or database.stat().st_size > 8*1024*1024:
            continue
        try:
            with closing(sqlite3.connect(database.as_uri()+'?mode=ro&immutable=1',uri=True)) as connection:
                connection.execute('PRAGMA query_only=ON')
                for number, (tag, name, caption, keywords) in enumerate(connection.execute(
                        'SELECT tag,file_name,substr(caption,1,400),substr(keywords,1,400) FROM memes LIMIT 4097')):
                    if number >= 4096:
                        raise ValueError('gallery_description_capacity')
                    if (type(tag) is not str or type(name) is not str or len(tag)>40 or len(name)>240
                            or any(c in tag+name for c in '/\\') or tag in {'.','..'} or name in {'.','..'}):
                        continue
                    result[os.path.normcase(str(root/tag/name))] = ' '.join(value for value in (caption,keywords) if type(value) is str)
        except sqlite3.Error:
            continue
    return result


def index_for_roots(roots, *, max_files=None, max_tags=None, max_entries=None) -> dict:
    """Scan ONLY explicit roots; no discovery/cache/config access or image reads.

    Unbounded defaults preserve legacy load semantics. R29 supplies finite
    limits and rejects aliases before listing any selected directory.
    """
    limits = (max_files, max_tags, max_entries)
    if any(value is not None and (type(value) is not int or value < 1) for value in limits):
        raise ValueError("meme_index_limit")
    bounded = any(value is not None for value in limits)
    files_seen = tags_seen = entries_seen = 0

    def safe(path, directory):
        info = path.lstat()
        return (
            not path.is_symlink()
            and not getattr(path, "is_junction", lambda: False)()
            and not getattr(info, "st_file_attributes", 0) & 0x400
            and (stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode))
        )

    def entries(directory):
        nonlocal entries_seen
        selected = []
        for item in directory.iterdir():
            entries_seen += 1
            if max_entries is not None and entries_seen > max_entries:
                raise ValueError("meme_index_limit")
            selected.append(item)
        return sorted(selected)

    index: dict = {}
    for value in roots:
        root = Path(value)
        try:
            if bounded and not safe(root, True):
                raise ValueError("meme_index_unavailable")
            for tag_dir in entries(root):
                if not (safe(tag_dir, True) if bounded else tag_dir.is_dir()):
                    continue
                tag = tag_dir.name.strip().lower()
                if tag.startswith(".") or tag in ("__pycache__",):
                    continue
                tags_seen += 1
                if max_tags is not None and tags_seen > max_tags:
                    raise ValueError("meme_index_limit")
                files = []
                for f in entries(tag_dir):
                    if f.suffix.lower() in IMAGE_EXT and (safe(f, False) if bounded else f.is_file()):
                        files_seen += 1
                        if max_files is not None and files_seen > max_files:
                            raise ValueError("meme_index_limit")
                        files.append(f)
                if files:
                    index.setdefault(tag, []).extend(files)
        except Exception as e:
            if bounded:
                if isinstance(e, ValueError) and str(e) == "meme_index_limit":
                    raise
                raise ValueError("meme_index_unavailable") from None
            logger.warning("扫描图库目录失败 {}: {}", root, e)
    return index


def load(force: bool = False) -> dict:
    """扫描图库，返回 {标签: [图片路径]}。"""
    global _index, _loaded
    if _loaded and not force:
        return _index
    index: dict = {}
    for root in _roots():
        try:
            for tag_dir in sorted(root.iterdir()):
                if not tag_dir.is_dir():
                    continue
                tag = tag_dir.name.strip().lower()
                if tag.startswith(".") or tag in ("__pycache__",):
                    continue
                files = [f for f in sorted(tag_dir.iterdir())
                         if f.is_file() and f.suffix.lower() in IMAGE_EXT]
                if files:
                    index.setdefault(tag, []).extend(files)
        except Exception as e:
            logger.warning("扫描图库目录失败 {}: {}", root, e)
    _index = index
    _loaded = True
    logger.info("表情包图库已加载: {} 个标签 / {} 张图", len(index), sum(len(v) for v in index.values()))
    return index


def tags() -> list:
    return sorted(load().keys())


def find_file(tag: str, name: str) -> Path | None:
    """按标签 + 文件名找出磁盘上的那张图（控制台显示缩略图用）。

    ⚠️ name 来自浏览器，必须当**不可信输入**：只允许纯文件名，出现路径分隔符、
    `..`、或者不是图片后缀的，一律拒掉。找的时候也只在 load() 已经扫出来的
    那些文件里比对，绝不自己拼路径 —— 否则控制台接口就成了任意文件读取。
    """
    want = (name or "").strip()
    if (not want or "/" in want or "\\" in want or want in (".", "..")
            or Path(want).suffix.lower() not in IMAGE_EXT):
        return None
    index = load()
    key = (tag or "").strip().lower()
    pools = []
    if key and key in index:
        pools.append(index[key])
    # 标签对不上（比如图库被重新分过类）就全局按文件名找一遍
    pools.extend(v for k, v in index.items() if k != key)
    for files in pools:
        for p in files:
            if p.name == want:
                return p
    return None


def total() -> int:
    return sum(len(v) for v in load().values())


def resolve_tag(text: str) -> str | None:
    """把用户/模型给的说法映射到图库标签。"""
    index = load()
    if not index:
        return None
    raw = (text or "").strip().lower()
    if not raw:
        return None
    if raw in index:
        return raw
    for alias, tag in ALIASES.items():
        if alias in raw and tag in index:
            return tag
    for tag in index:
        if tag in raw:
            return tag
    return None


def pick(tag: str | None = None) -> Path | None:
    """按标签随机取一张；标签不存在则全局随机。"""
    index = load()
    if not index:
        return None
    key = resolve_tag(tag) if tag else None
    pool = index.get(key) if key else None
    if not pool:
        pool = [p for files in index.values() for p in files]
    return random.choice(pool) if pool else None


# --------------------------------------------------------------------------
# 感知哈希 —— 「找表情」（以图搜图）用
#
# 为什么签名里除了 dHash 还带一个平均亮度：
# dHash 比的是**相邻像素的明暗关系**，纯色图所有像素一样，比出来全是 0 ——
# 纯黑和纯白会算出**一模一样**的哈希（距离 0），白图会被当成黑图发出去。
# 所以距离 = 汉明距离 + 亮度差（映射到 0~32）。同一张图距离仍然是 0。
# --------------------------------------------------------------------------
HASH_FILE = config.DATA_DIR / "meme_hash.json"
HASH_VERSION = 1
LUMA_WEIGHT = 32          # 亮度差 0~255 映射到 0~32：黑 vs 白 = 32，远大于「像」的阈值
MAX_DISTANCE = 16         # 默认「像」的阈值：64 位 dHash 上 16 以内才算同一张/同一套图
_NOT_FOUND = 999          # 拿不到签名时的距离（宁可判成不像，也不发错图）


def _gray(img, size: int = 8):
    """统一缩成 (size+1)×size 灰度图。

    draft() 只对 JPEG 有效（按 1/2、1/4 解码，269 张图能省掉大半解码时间），
    其它格式是空操作；包在 try 里是因为极端图片上它偶尔会抛。
    """
    try:
        img.draft("L", (size * 4, size * 4))
    except Exception:  # noqa: BLE001
        pass
    return img.convert("L").resize((size + 1, size), Image.LANCZOS)


def _signature(img, size: int = 8) -> tuple:
    """(dHash 位, 平均亮度)。img 是已经打开的 PIL Image。"""
    gray = _gray(img, size)
    px = list(gray.getdata())
    width = size + 1
    bits = 0
    for row in range(size):
        base = row * width
        for col in range(size):
            # 左边比右边亮记 1，右边亮记 0 —— 只关心明暗关系，对整体调色不敏感
            bits = (bits << 1) | (1 if px[base + col] > px[base + col + 1] else 0)
    mean = int(sum(px) / max(1, len(px)))
    return bits, mean


def signature_from_bytes(raw: bytes, size: int = 8) -> tuple | None:
    """内存里的图片字节 -> 签名；看不懂的图返回 None（调用方给友好提示，别抛给用户）。"""
    try:
        with Image.open(io.BytesIO(raw)) as img:
            if getattr(img, "is_animated", False):
                img.seek(0)          # 动图只取第一帧：表情包的第一帧最能代表它
            return _signature(img, size)
    except Exception as e:  # noqa: BLE001
        logger.warning("算图片哈希失败（当作看不懂的图）: {}", e)
        return None


def signature_from_file(path, size: int = 8) -> tuple | None:
    """磁盘上的图片 -> 签名；读不出来返回 None。"""
    try:
        with Image.open(path) as img:
            if getattr(img, "is_animated", False):
                img.seek(0)
            return _signature(img, size)
    except Exception as e:  # noqa: BLE001
        logger.warning("算图片哈希失败 {}: {}", path, e)
        return None


def hamming(a: int, b: int) -> int:
    """两个整数有几个二进制位不一样。"""
    return bin(int(a) ^ int(b)).count("1")


def distance(sig_a, sig_b) -> int:
    """两张图的距离：dHash 汉明距离 + 亮度差。同一张图 = 0，越小越像。"""
    if not sig_a or not sig_b:
        return _NOT_FOUND
    return hamming(sig_a[0], sig_b[0]) + int(round(abs(sig_a[1] - sig_b[1]) * LUMA_WEIGHT / 255))


def _cache_path(cache_file=None) -> Path:
    """缓存在哪。

    做成可传参是为了测试：单测必须用临时目录，绝不能写进用户的 data/meme_hash.json
    （规范硬性要求「不碰用户真实数据」）。
    """
    return Path(cache_file) if cache_file else HASH_FILE


def _read_cache(path: Path) -> dict:
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    items = raw.get("items") if isinstance(raw, dict) else None
    return dict(items) if isinstance(items, dict) else {}


def _write_cache(path: Path, items: dict) -> None:
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(path, {"version": HASH_VERSION, "items": items}, indent=None)
    except Exception as e:  # noqa: BLE001
        # 缓存写不进去只是慢一点，绝不能因此让「找表情」失败
        logger.warning("写哈希缓存失败 {}: {}", path, e)


def _cache_key(p: Path) -> str:
    """缓存键 = 路径 + 修改时间：图被换过（mtime 变了）就自动重算，不用手动清缓存。"""
    try:
        mtime = int(p.stat().st_mtime)
    except OSError:
        mtime = 0
    return str(p) + "|" + str(mtime)


def build_index(paths=None, force: bool = False, cache_file=None, size: int = 8) -> dict:
    """算图库每张图的签名，带缓存。

    paths 默认用 load() 扫出来的整个图库；单测会传自己造的小图目录。
    返回 {"items": {路径: (dhash, 亮度)}, "computed": 本轮真算了几张,
          "cached": 命中缓存几张, "failed": 读不出来的几张, "cache_file": 缓存路径}
    —— 把 computed 暴露出来，测试才能断言「第二次不重算」（规范要求）。
    """
    if paths is None:
        paths = [p for files in load().values() for p in files]
    cache_path = _cache_path(cache_file)
    store = _read_cache(cache_path)
    items: dict = {}
    computed = failed = 0
    for raw_path in paths:
        p = Path(raw_path)
        key = _cache_key(p)
        hit = store.get(key)
        if hit is None or force:
            sig = signature_from_file(p, size)
            if sig is None:
                failed += 1
                continue
            hit = [int(sig[0]), int(sig[1])]
            store[key] = hit
            computed += 1
        try:
            items[str(p)] = (int(hit[0]), int(hit[1]))
        except (TypeError, ValueError, IndexError):
            # 缓存文件被人手改坏了：丢掉这一条，下次重算，别让整个功能挂掉
            store.pop(key, None)
            failed += 1
    if computed or force:
        _write_cache(cache_path, store)
    return {"items": items, "computed": computed, "cached": len(items) - computed,
            "failed": failed, "cache_file": str(cache_path)}


def signatures(force: bool = False, cache_file=None) -> dict:
    """{路径: 签名}，带缓存（build_index 的顺手版）。"""
    return build_index(force=force, cache_file=cache_file)["items"]


def find_similar(sig, limit: int = 5, max_distance: int | None = None,
                 cache_file=None, index: dict | None = None) -> list:
    """在图库里找最像的几张。

    返回 [(距离, Path), ...]，按距离升序，**只保留阈值内**的；
    一张都不像就返回 []（调用方直接说「没找到」）。index 传了就不重新扫图库。
    """
    limit = max(1, int(limit or 1))
    limit_distance = MAX_DISTANCE if max_distance is None else int(max_distance)
    data = index if index is not None else signatures(cache_file=cache_file)
    scored = []
    for path, s in data.items():
        d = distance(sig, s)
        if d <= limit_distance:
            scored.append((d, Path(path)))
    scored.sort(key=lambda x: (x[0], str(x[1])))
    return scored[:limit]


def hash_cache_info(cache_file=None) -> dict:
    """缓存文件的现状（控制台/「图库统计」显示用）。"""
    p = _cache_path(cache_file)
    try:
        size = p.stat().st_size
    except OSError:
        size = 0
    return {"file": str(p), "entries": len(_read_cache(p)), "bytes": size}
