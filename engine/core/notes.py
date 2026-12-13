"""速记 + 收藏夹：私聊里随手存的东西，不跟长期记忆混在一起。

    记一下 灵感：把控制台做成插件市场
    我的速记 / 删速记 灵感
    收藏 那张图的备注            （把刚发/引用的图片或文件存进收藏夹）
    收藏夹 / 发我 报表.xlsx      （再发一次）

两件事**故意分开**：

- **速记（note）**：纯文字，我随手记的，长期记忆（`core/memory.py`）那条线
  是「机器人记住关于你的事」，这里反过来是「我让机器人替我存着的东西」。
  不让它们混，是因为记忆会被 AI 拿去合成日记、被注入提示词，
  而速记应该**原样躺着**，要的时候原样拿出来。
- **收藏（fav）**：文件 / 图片。存 data/favorites/，记录在 data/notes.json。

按会话存（`scope`），私聊的速记不会出现在群里。
"""
import re
import shutil
import time
import uuid
from pathlib import Path

from nonebot.log import logger

from . import config, jsonstore

FILE = config.DATA_DIR / "notes.json"
FAV_DIR = config.DATA_DIR / "favorites"
IMG_EXT = {".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"}
_cache: dict | None = None

MAX_ITEMS = 500
_BAD = re.compile(r"[^\w\u4e00-\u9fff.\-]+")


def _load() -> dict:
    global _cache
    if _cache is None:
        raw = jsonstore.load(FILE, {})
        _cache = raw if isinstance(raw, dict) else {}
    items = _cache.get("items")
    _cache["items"] = items if isinstance(items, list) else []
    return _cache


def _save() -> None:
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        jsonstore.dump(FILE, _load(), indent=2)
    except Exception as e:  # noqa: BLE001
        logger.warning("速记保存失败: {}", e)


def reload() -> None:
    global _cache
    _cache = None


def safe_name(name: str, fallback: str = "file") -> str:
    base = Path(str(name or "")).name
    return (_BAD.sub("_", base).strip("._") or fallback)[:80]


# --------------------------- 速记 ---------------------------
def add_note(scope: str, text: str, tags=None) -> dict | None:
    clean = (text or "").strip()
    if not clean:
        return None
    clean = clean[:2000]
    data = _load()
    for it in data["items"]:                  # 一模一样的不重复存
        if (it.get("scope") == scope and it.get("kind") == "note"
                and (it.get("text") or "").strip() == clean):
            it["updated"] = time.time()
            _save()
            return it
    mine = [i for i in data["items"] if i.get("scope") == scope and i.get("kind") == "note"]
    if len(mine) >= MAX_ITEMS:
        data["items"].remove(min(mine, key=lambda i: i.get("updated") or 0))
    now = time.time()
    item = {"id": "n_" + uuid.uuid4().hex[:10], "scope": scope, "kind": "note",
            "text": clean, "tags": [str(t)[:16] for t in (tags or [])][:5],
            "created": now, "updated": now}
    data["items"].append(item)
    _save()
    logger.info("速记 +1 [{}] {}", scope, clean[:40])
    return item


# --------------------------- 收藏 ---------------------------
def add_fav(scope: str, src, name: str = "", note: str = "") -> dict | None:
    """把一个已经落盘的文件/图片收进收藏夹（复制一份，原文件删了也不丢）。"""
    src = Path(src)
    if not src.is_file():
        return None
    FAV_DIR.mkdir(parents=True, exist_ok=True)
    base = safe_name(name or src.name, "收藏")
    if not Path(base).suffix:
        base += src.suffix or ".bin"
    target = FAV_DIR / (time.strftime("%Y%m%d_") + uuid.uuid4().hex[:4] + "_" + base)
    try:
        shutil.copy2(src, target)
    except OSError as e:
        logger.warning("收藏文件失败: {}", e)
        return None
    data = _load()
    now = time.time()
    mine = [i for i in data["items"] if i.get("kind") == "fav"]
    if len(mine) >= MAX_ITEMS:
        old = min(mine, key=lambda i: i.get("updated") or 0)
        data["items"].remove(old)
        try:                                   # 顺手把磁盘上那份也清了
            Path(old.get("path") or "").unlink(missing_ok=True)
        except OSError:
            pass
    item = {"id": "f_" + uuid.uuid4().hex[:10], "scope": scope, "kind": "fav",
            "name": base, "path": str(target), "note": (note or "")[:200],
            "image": target.suffix.lower() in IMG_EXT,
            "size": target.stat().st_size,
            "created": now, "updated": now}
    data["items"].append(item)
    _save()
    logger.info("收藏 +1 [{}] {}（{} 字节）", scope, base, item["size"])
    return item


# --------------------------- 查 / 删 ---------------------------
def items(scope: str = "", kind: str | None = None) -> list:
    out = [i for i in _load()["items"]
           if (not scope or i.get("scope") == scope)
           and (kind is None or i.get("kind") == kind)]
    out.sort(key=lambda i: i.get("created") or 0, reverse=True)
    return out


def find(scope: str, keyword: str, kind: str | None = None) -> list:
    """按关键词找（名字、正文、备注都搜）。"""
    kw = (keyword or "").strip().lower()
    if not kw:
        return []
    out = []
    for i in items(scope, kind):
        hay = " ".join([str(i.get("name") or ""), str(i.get("text") or ""),
                        str(i.get("note") or "")]).lower()
        if kw in hay:
            out.append(i)
    return out


def remove(scope: str, keyword: str, kind: str | None = None) -> int:
    kw = (keyword or "").strip().lower()
    data = _load()
    keep, n = [], 0
    for i in data["items"]:
        if i.get("scope") != scope or (kind and i.get("kind") != kind):
            keep.append(i)
            continue
        hay = " ".join([str(i.get("name") or ""), str(i.get("text") or ""),
                        str(i.get("note") or "")]).lower()
        if not kw or kw in hay:
            if i.get("kind") == "fav":
                try:
                    Path(i.get("path") or "").unlink(missing_ok=True)
                except OSError:
                    pass
            n += 1
            continue
        keep.append(i)
    data["items"] = keep
    if n:
        _save()
        logger.info("速记/收藏 -{} [{}] {}", n, scope, kw or "全部")
    return n


def delete(item_id: str) -> int:
    """按 id 删一条（控制台用）；收藏的文件一并从磁盘清掉。"""
    if not item_id:
        return 0
    data = _load()
    n = 0
    keep = []
    for i in data["items"]:
        if i.get("id") != item_id:
            keep.append(i)
            continue
        n += 1
        if i.get("kind") == "fav":
            try:
                Path(i.get("path") or "").unlink(missing_ok=True)
            except OSError:
                pass
    data["items"] = keep
    if n:
        _save()
        logger.info("速记/收藏按 id 删除: {}", item_id)
    return n


def clear(scope: str, kind: str | None = None) -> int:
    return remove(scope, "", kind)


def stats() -> dict:
    out: dict = {}
    for i in _load()["items"]:
        sc = i.get("scope") or "?"
        d = out.setdefault(sc, {"note": 0, "fav": 0})
        d[i.get("kind", "note")] = d.get(i.get("kind", "note"), 0) + 1
    return out
