"""数据备份 / 恢复。

`data/` 里的 json 是**攒出来的东西**（记忆、待办、提醒、人设、对话日志…），
丢了很心疼，而且以前只有「导出记忆」一个口子，其它的完全裸奔。

这里把 data/ 下所有状态文件打包成一个 zip（图片/语音这类可再生的不打包），
并能从 zip 恢复 —— 恢复前会先把当前状态另存一份，恢复错了还能回去。
"""
import base64
import io
import json
import os
import stat
import tempfile
import time
import uuid
import zipfile

from nonebot.log import logger

from . import config

# 打包哪些：data 下这些小文件才是「攒出来的」，图片/语音/收件箱是缓存，不要
PATTERNS = ("*.json", "*.txt", "*.txt.bak")
EXCLUDE = {"tmp", "export", "inbox", "images", "tts"}
# 管理员认证文件包含控制台凭据哈希/会话材料，绝不能通过邮箱备份外发。
# 其它状态文件仍保留在本地备份中，避免为了修一个泄露点误删用户数据。
EXCLUDE_FILES = {"admins.json", "console_secret.key"}
_EXCLUDE_FILE_KEYS = {name.casefold().rstrip(" .") for name in EXCLUDE_FILES}
MAX_ARCHIVE_BYTES = 48 * 1024 * 1024
MAX_ENTRIES = 2000
MAX_EXPANDED_BYTES = 128 * 1024 * 1024
MAX_ENTRY_BYTES = 32 * 1024 * 1024


def _files() -> list:
    """要打包的文件：data 下平铺的状态文件 + 收藏夹里的原件。

    收藏夹是**用户自己存进去的东西**（图片/文件），删了找不回来，
    所以它虽然是个子目录，也要一起打包（和 images/inbox 那种缓存不一样）。
    """
    out = []
    if not config.DATA_DIR.exists():
        return out
    for pat in PATTERNS:
        for p in sorted(config.DATA_DIR.glob(pat)):
            if (p.is_file() and p.parent.name not in EXCLUDE
                    and p.name.casefold().rstrip(" .") not in _EXCLUDE_FILE_KEYS | {"_backup.json"}):
                out.append(p)
    fav = config.DATA_DIR / "favorites"
    if fav.is_dir():
        out.extend(sorted(p for p in fav.iterdir() if p.is_file()))
    return out


def _arcname(p) -> str:
    """包里的路径：平铺的状态文件用文件名，收藏夹用 favorites/xxx（恢复时要能还原）。"""
    if p.parent.name == "favorites":
        return "favorites/" + p.name
    return p.name


def make_zip() -> tuple:
    """打一个备份包，返回 (bytes, 说明)。"""
    buf = io.BytesIO()
    files = _files()
    if len(files) + 1 > MAX_ENTRIES:
        raise ValueError("状态文件过多，无法生成可恢复的备份")
    expanded = 0
    written = []
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        for p in files:
            size = p.stat().st_size
            expanded += size
            if size > MAX_ENTRY_BYTES or expanded > MAX_EXPANDED_BYTES:
                raise ValueError("状态文件超过备份大小上限")
            # runtime.json can contain provider credentials from older versions;
            # export only non-sensitive settings.
            if p.name == "runtime.json":
                try:
                    value = json.loads(p.read_text(encoding="utf-8"))
                    value = {k: v for k, v in value.items()
                             if not any(x in str(k).lower()
                                        for x in ("key", "token", "secret", "password"))}
                    z.writestr(_arcname(p), json.dumps(value, ensure_ascii=False, indent=2))
                    written.append(_arcname(p))
                    continue
                except Exception as e:  # noqa: BLE001
                    logger.warning("备份运行时配置脱敏失败，跳过 {}: {}", p, e)
                    continue
            z.write(p, _arcname(p))
            written.append(_arcname(p))
        meta = {"created": time.time(), "created_text": time.strftime("%Y-%m-%d %H:%M:%S"),
                "files": written}
        z.writestr("_backup.json", json.dumps(meta, ensure_ascii=False, indent=2))
    data = buf.getvalue()
    if len(data) > MAX_ARCHIVE_BYTES:
        raise ValueError("备份压缩包超过大小上限")
    logger.info("备份打包完成：{} 个文件 / {} 字节", len(written), len(data))
    return data, "包含 " + str(len(written)) + " 个文件：" + "、".join(written)


def _archive_payloads(raw: bytes) -> dict:
    """Read/check every bounded member before any current file is changed."""
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        infos = z.infolist()
        if len(infos) > MAX_ENTRIES:
            raise ValueError("备份文件数量过多")
        expanded, seen, payloads = 0, set(), {}
        for info in infos:
            name = str(info.filename or "")
            parts = name.replace("\\", "/").split("/")
            mode = (info.external_attr >> 16) & 0xFFFF
            if (not name or name.startswith(("/", "\\")) or ":" in name
                    or any(p in ("", ".", "..") for p in parts) or stat.S_ISLNK(mode)):
                raise ValueError("备份包含不安全路径")
            if len(parts) == 1 and parts[0].casefold().rstrip(" .") in _EXCLUDE_FILE_KEYS:
                raise ValueError("备份包含不允许恢复的认证文件")
            if any(p != p.rstrip(" .") or any(c in p for c in '<>"|?*')
                   or p.split(".")[0].casefold() in {"con", "prn", "aux", "nul", *[f"com{i}" for i in range(1, 10)], *[f"lpt{i}" for i in range(1, 10)]}
                   for p in parts):
                raise ValueError("备份包含不安全文件名")
            canonical = "/".join(parts).casefold()
            if canonical in seen:
                raise ValueError("备份包含重复路径")
            seen.add(canonical)
            if not (len(parts) == 1 and name.casefold().endswith((".json", ".txt", ".txt.bak"))
                    or len(parts) == 2 and parts[0] == "favorites" and "\\" not in name):
                raise ValueError("备份包含不支持的状态文件")
            if info.file_size > MAX_ENTRY_BYTES:
                raise ValueError("备份单个文件过大")
            expanded += int(info.file_size or 0)
            if expanded > MAX_EXPANDED_BYTES:
                raise ValueError("备份解压后过大")
            data = z.read(info)  # Includes CRC/encryption/compression validation.
            if len(parts) == 1 and name.casefold().endswith(".json"):
                json.loads(data.decode("utf-8-sig"))
            payloads[name] = data
        if "_backup.json" not in payloads:
            raise ValueError("这不像本项目的备份包（缺 _backup.json）")
        if not any(name != "_backup.json" for name in payloads):
            raise ValueError("备份包里没有数据文件")
        return {name: data for name, data in payloads.items() if name != "_backup.json"}


def _replace_bytes(target, data: bytes) -> None:
    """Own unique staging file; never overwrite a previous request's temp."""
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=target.parent, prefix=".whale-restore-", delete=False) as out:
            temporary = out.name
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, target)
    finally:
        if temporary is not None and os.path.exists(temporary):
            try:
                os.unlink(temporary)
            except OSError as cleanup_error:
                logger.warning("恢复临时文件清理失败: {}", cleanup_error)


def restore_zip(raw: bytes) -> tuple:
    """从 zip 恢复。返回 (是否成功, 说明)。会先把当前状态另存一份。"""
    if not isinstance(raw, (bytes, bytearray)) or len(raw) > MAX_ARCHIVE_BYTES:
        return False, "备份文件过大"
    try:
        payloads = _archive_payloads(raw)
    except Exception as e:  # noqa: BLE001
        return False, "备份校验失败：" + str(e)[:100]

    # 先备份当前状态，恢复错了还能回去
    try:
        old, _ = make_zip()
        stamp = time.strftime("%Y%m%d_%H%M%S")
        out_dir = config.DATA_DIR / "export"
        out_dir.mkdir(parents=True, exist_ok=True)
        recovery_file = out_dir / ("恢复前备份_" + stamp + "_" + uuid.uuid4().hex + ".zip")
        with recovery_file.open("xb") as out:
            out.write(old)
            out.flush()
            os.fsync(out.fileno())
    except Exception as e:  # noqa: BLE001
        logger.warning("恢复前备份失败（已停止恢复）: {}", e)
        return False, "恢复前备份失败，未覆盖现有数据：" + str(e)[:80]

    done = []
    try:
        from . import cache_registry, media_usage

        # 显式加载并暂停多模态计数：恢复期间的新遥测不能用旧缓存覆盖恢复文件。
        media_usage.prepare_restore()
        # 再停掉其它模块的延迟写盘，避免恢复文件刚写完就被旧内存覆盖。
        cache_registry.prepare_restore(strict=True)
        for n, data in payloads.items():
            # 只认「平铺的状态文件」和「favorites/xxx」，别的一律不落地（防 zip 里塞怪路径）
            if n.startswith("favorites/"):
                if "/" in n[len("favorites/"):] or "\\" in n:
                    continue
                target = config.DATA_DIR / "favorites" / n[len("favorites/"):]
                target.parent.mkdir(parents=True, exist_ok=True)
            else:
                target = config.DATA_DIR / n
                if target.parent != config.DATA_DIR:
                    continue
            _replace_bytes(target, data)
            done.append(n)
            if target.suffix.casefold() == ".json":
                from . import jsonstore
                # 恢复后的主文件和 .bak 必须属于同一版本；否则下一次解析失败
                # 时会悄悄回退到恢复前的数据。
                backup_path = target.with_name(target.name + ".bak")
                _replace_bytes(backup_path, data)
                jsonstore.clear_corrupt(target)
    except Exception as e:  # noqa: BLE001
        logger.warning("恢复过程中出错: {}", e)
        # 即使只恢复了一部分，也不能让旧内存缓存随后把磁盘上的部分结果
        # 覆盖掉；失败路径同样重新从当前磁盘状态建立缓存。
        try:
            cache_registry.reload_loaded(strict=True)
        except Exception as reload_error:  # noqa: BLE001
            logger.warning("恢复失败后的缓存刷新也失败: {}", reload_error)
        return False, "恢复中途出错：" + str(e)[:100] + "（已恢复 " + str(len(done)) + " 个）"

    # 让已加载模块的内存缓存失效。未加载模块下次 import 时会直接读恢复后的文件；
    # 不再维护一份容易漏项的手写清单。
    try:
        refreshed = cache_registry.reload_loaded(strict=True)
        logger.info("恢复后已刷新 {} 个已加载缓存", len(refreshed))
    except Exception as e:  # noqa: BLE001
        logger.warning("恢复后刷新缓存失败: {}", e)
        return False, "文件已写入，但缓存刷新失败，请重启工作台后核对；恢复前备份已保留：" + str(e)[:80]

    logger.info("已从备份恢复 {} 个文件：{}", len(done), "、".join(done))
    return True, "已恢复 " + str(len(done)) + " 个文件：" + "、".join(done)


def to_b64(raw: bytes) -> str:
    return base64.b64encode(raw).decode("ascii")
