"""轻量本地电脑管家监测器：内存 / CPU / 磁盘 / 电量异常连续防抖与温和提醒。

设计原则：
1. 零管理员权限、零驱动依赖：仅用 psutil 做低开销采样（跳过需 UAC 提权的温度探测）。
2. 持续防抖不误报：内存持续 >= 阈值 6 次（约 2 分钟）、CPU 持续 >= 阈值 9 次（约 3 分钟）才提醒，瞬间抖动不打扰。
3. 独立冷却与可控：同类异常独立冷却，支持 2 小时临时静音与 CPU 高占用进程白名单。
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import json
import os
import re
import sys
import threading
import time
import urllib.request
import uuid
from datetime import datetime
from pathlib import Path
from typing import Any

from nonebot.log import logger

from . import companion_memory, config, deepseek, life, personas, runtime

try:
    import psutil
except ImportError:  # pragma: no cover - optional fallback if psutil unavailable
    psutil = None  # type: ignore[assignment]

_RT_ENABLED = "system_monitor_enabled"
_RT_MEM_PCT = "system_monitor_mem_pct"
_RT_CPU_PCT = "system_monitor_cpu_pct"
_RT_DISK_GB = "system_monitor_disk_gb"
_RT_BATTERY_PCT = "system_monitor_battery_pct"
_RT_WHITELIST = "system_monitor_whitelist"
_RT_MUTED_UNTIL = "system_monitor_muted_until"
_RT_ACTIVITY_AWARENESS = "system_monitor_activity_awareness"
_RT_PEEK_ON_MENTION = "system_monitor_peek_on_mention"
_RT_PEEK_HOTKEY = "system_monitor_peek_hotkey"
_RT_GAME_WATCH = "system_monitor_game_watch"

_PRIVACY_TITLE_RE = re.compile(
    r"(password|1password|bitwarden|keepass|lastpass|bank|alipay|网银|支付|收银台|付款|账单|信用卡|"
    r"无痕|incognito|inprivate|private\s+browsing|login|signin|sign\s*up|登录|注册|验证|2fa|otp|oauth|"
    r"密钥|token|secret|钱包|身份证|社保|医保|病历|病例|处方|私信|收件箱|\binbox\b|"
    r"mail\.google|qq邮箱|163邮箱|网易邮箱|outlook|成人|\bporn\b|\bhentai\b|\bnsfw\b)",
    re.IGNORECASE,
)

_BROWSER_PROCS = frozenset({
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe",
    "arc.exe", "vivaldi.exe", "360chrome.exe", "360se.exe", "qqbrowser.exe", "quark.exe",
})

_BROWSER_SUFFIX_RE = re.compile(
    r"(?:\s+(?:和另外\s*\d+\s*个页面|and\s+\d+\s+more\s+pages?))*"
    r"(?:\s*[-–—|]\s*(?:个人|工作|Personal|Work|Profile\s*\d+|Guest|访客))*"
    r"\s*[-–—|]\s*(?:Google\s*Chrome|Chrome|Microsoft\s*Edge|Edge|Mozilla\s*Firefox|Firefox|"
    r"Brave|Opera|Arc|Vivaldi|360安全浏览器|360极速浏览器|QQ浏览器|夸克浏览器)\s*$",
    re.IGNORECASE,
)
_IDE_SUFFIX_RE = re.compile(
    r"\s*[-–—]\s*(?:Visual\s*Studio\s*Code|VS\s*Code|Cursor|Antigravity|Windsurf|"
    r"PyCharm|IntelliJ\s*IDEA|WebStorm|Rider|Microsoft\s*Visual\s*Studio)\s*$",
    re.IGNORECASE,
)
_OFFICE_SUFFIX_RE = re.compile(
    r"\s*[-–—]\s*(?:WPS\s*Office|WPS\s*文字|WPS\s*表格|WPS\s*演示|Microsoft\s*Word|Word|"
    r"Microsoft\s*Excel|Excel|Microsoft\s*PowerPoint|PowerPoint|Obsidian|Typora|Notion)\s*$",
    re.IGNORECASE,
)
_LEADING_BADGE_RE = re.compile(r"^(?:\(\d+\+?\)|\[\d+\+?\]|【\d+\+?】)\s*")
_LOCAL_PORT_RE = re.compile(r"(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|:\d{4,5}\b)", re.IGNORECASE)
_GENERIC_TITLES = frozenset({
    "新标签页", "new tab", "扩展程序", "extensions", "设置", "settings",
    "下载", "downloads", "历史记录", "history", "书签", "bookmarks",
    "无标题", "untitled", "空白页", "about:blank", "哔哩哔哩", "bilibili",
    "youtube", "知乎", "github", "google", "bing", "百度一下",
})

_LOCAL_DEV_CUES = (
    "localhost", "127.0.0.1", "0.0.0.0", "devtools", "开发者工具", "swagger",
    "openapi", "redoc", "storybook", "vite", "next.js", "nuxt", "webpack",
    "grafana", "prometheus", "kibana", "phpmyadmin", "pgadmin", "adminer",
    "jupyter", "colab", "codespaces", "codepen", "codesandbox", "stackblitz",
)
_DEV_PLATFORM_CUES = (
    "gitee", "gitlab", "bitbucket", "vercel", "netlify", "cloudflare",
    "supabase", "firebase", "figma", "mastergo", "即时设计", "蓝湖",
    "huggingface", "modelscope", "魔搭", "npmjs", "pypi", "docker hub",
)
_AI_WORKBENCH_CUES = (
    "gemini", "chatgpt", "openai", "claude", "deepseek", "kimi", "moonshot",
    "通义千问", "qwen", "豆包", "doubao", "grok", "perplexity", "ai studio",
    "aistudio", "coze", "扣子", "dify",
)
_STUDY_DOC_CUES = (
    "mdn", "stack overflow", "stackoverflow", "csdn", "掘金", "juejin",
    "博客园", "cnblogs", "思否", "segmentfault", "leetcode", "力扣",
    "洛谷", "luogu", "牛客", "nowcoder", "arxiv", "知网", "cnki",
    "google scholar", "overleaf", "notion", "飞书文档", "飞书云文档",
    "语雀", "yuque", "腾讯文档", "金山文档", "石墨文档", "wolai",
    "documentation", "api reference", "维基百科", "wikipedia",
    "慕课", "mooc", "coursera", "雨课堂", "学习通", "超星",
)


def _clean_window_title(window_title: str, *, kind: str = "browser", max_len: int = 28) -> str:
    """去掉浏览器/软件尾巴并做二次隐私脱敏，返回适合注入实况的短标题。"""
    raw = " ".join(str(window_title or "").split())[:160]
    if not raw or _PRIVACY_TITLE_RE.search(raw):
        return ""
    cleaned = _LEADING_BADGE_RE.sub("", raw).strip()
    if kind == "browser":
        cleaned = _BROWSER_SUFFIX_RE.sub("", cleaned).strip()
    elif kind == "ide":
        cleaned = _IDE_SUFFIX_RE.sub("", cleaned).strip()
        if " - " in cleaned:
            parts = [p.strip() for p in cleaned.split(" - ") if p.strip()]
            if len(parts) >= 2:
                cleaned = parts[-1]
    elif kind == "office":
        cleaned = _OFFICE_SUFFIX_RE.sub("", cleaned).strip()
    # 去掉 URL 查询参数或裸露路径，避免带入 token / 杂乱参数
    cleaned = re.sub(r"\?[^\s]{4,}", "", cleaned).strip(" -–—|·•")
    if not cleaned or _PRIVACY_TITLE_RE.search(cleaned):
        return ""
    if cleaned.lower() in _GENERIC_TITLES or len(cleaned) < 2:
        return ""
    if len(cleaned) > max_len:
        return cleaned[: max_len - 1].rstrip() + "…"
    return cleaned

_GAME_RULES: tuple[tuple[tuple[str, ...], str], ...] = (
    (("deltaforce", "dfm", "三角洲行动", "三角洲"), "《三角洲行动》"),
    (("valorant", "无畏契约"), "《无畏契约》"),
    (("leagueoflegends", "league of legends", "英雄联盟"), "《英雄联盟》"),
    (("yuanshen", "genshinimpact", "genshin", "原神"), "《原神》"),
    (("starrail", "崩坏：星穹铁道", "星穹铁道"), "《崩坏：星穹铁道》"),
    (("zenlesszonezero", "绝区零"), "《绝区零》"),
    (("cs2.exe", "counter-strike", "cs2"), "《CS2》"),
    (("narakabladepoint", "永劫无间"), "《永劫无间》"),
    (("b1-win64", "blackmyth", "黑神话"), "《黑神话：悟空》"),
    (("stardew valley", "stardewvalley", "星露谷"), "《星露谷物语》"),
    (("minecraft", "我的世界"), "《我的世界》"),
    (("eldenring", "艾尔登法环"), "《艾尔登法环》"),
    (("r5apex", "apex legends", "apex"), "《Apex 英雄》"),
    (("tslgame", "pubg", "绝地求生"), "《绝地求生》"),
    (("dota2",), "《Dota 2》"),
    (("overwatch", "守望先锋"), "《守望先锋》"),
    (("honkai", "崩坏3"), "《崩坏3》"),
    (("wuthering", "鸣潮"), "《鸣潮》"),
    (("palworld", "幻兽帕鲁"), "《幻兽帕鲁》"),
)

# ── 零额外内存四层原生 Win32 游戏探测规则 ──────────────────────────────────
_GAME_WINDOW_CLASSES = frozenset({
    "unitywndclass",   # Unity 引擎（绝大多数独立/联机/Steam 3D&2D 游戏）
    "unrealwindow",    # Unreal Engine 4 / 5
    "valve001",        # Source / Source 2 引擎
    "sdl_app",         # SDL 游戏（大量独立/跨平台游戏）
    "glfw30",          # GLFW 游戏（Minecraft 等）
    "lwjgl",           # LWJGL 游戏
    "cryengine",       # CryEngine
    "grcwindow",       # Rockstar RAGE (GTA / RDR2)
    "frostbite",       # EA Frostbite
    "renpy",           # Ren'Py 视觉小说
})

_GAME_STORE_DIR_RE = re.compile(
    r"[\\/](?:steamapps[\\/]common|epic\s*games|wegameapps|riot\s*games|"
    r"xboxgames|gog\s*galaxy[\\/]games|ubisoft\s*game\s*launcher[\\/]games)[\\/]([^\\/]+)",
    re.IGNORECASE,
)
_GAME_EXE_SUFFIX_RE = re.compile(r"(?:-win64-shipping|-win32-shipping|_be)\.exe$", re.IGNORECASE)
_GAME_TITLE_NOISE_RE = re.compile(
    r"(?:\s*\((?:64-bit|32-bit|dx11|dx12|vulkan|opengl|shipping|win64)[^)]*\)|\s*-\s*(?:directx\s*\d+|dx\d+|vulkan)\s*)$",
    re.IGNORECASE,
)
_GENERIC_GAME_TITLES = frozenset({
    "game", "unity", "ue4game", "ue5game", "unreal", "unrealwindow", "client", "launcher",
    "application", "window", "main", "bootstrap", "steam", "wegame",
})

_EMULATOR_PROCS = frozenset({
    "mumuplayer.exe", "mumunxmain.exe", "nemudplayer.exe", "dnplayer.exe",
    "ldplayer.exe", "hd-player.exe", "bluestacks.exe", "nox.exe", "memu.exe",
})
_EMULATOR_SUFFIX_RE = re.compile(
    r"(?:\s*[-–—|]\s*)?(?:mumu模拟器\d*|mumu\s*player\s*\d*|mumu安卓设备|雷电模拟器\d*|"
    r"ldplayer\s*\d*|bluestacks\s*app\s*player|蓝叠模拟器|夜神模拟器|逍遥模拟器).*$",
    re.IGNORECASE,
)

_MEDIA_PLAYER_PROCS = frozenset({
    "potplayermini64.exe", "potplayermini.exe", "vlc.exe", "mpv.exe",
    "wmplayer.exe", "video.ui.exe", "bilibili.exe", "iqiyiclient.exe",
    "qqlive.exe", "youkumedia.exe", "cloudmusic.exe", "qqmusic.exe", "spotify.exe",
})
_NON_GAME_UTILITY_PROCS = frozenset({
    "wallpaper32.exe", "wallpaper64.exe", "webwallpaper32.exe", "losslessscaling.exe",
    "soundpad.exe", "sharex.exe", "snipaste.exe", "mstsc.exe", "todesk.exe",
    "sunloginclient.exe", "parsec.exe", "moonlight.exe", "unity.exe",
    "unrealeditor.exe", "ue4editor.exe", "godot.exe", "taskmgr.exe",
})


_STEAM_COMMON_RE = re.compile(r"^(.*?[\\/]steamapps)[\\/]common[\\/]([^\\/]+)", re.IGNORECASE)
_ACF_APPID_RE = re.compile(r'"appid"\s*"(\d+)"', re.IGNORECASE)
_ACF_NAME_RE = re.compile(r'"name"\s*"([^"]+)"', re.IGNORECASE)
_ACF_INSTALLDIR_RE = re.compile(r'"installdir"\s*"([^"]+)"', re.IGNORECASE)

_STEAM_CACHE_LOCK = threading.Lock()
_STEAM_MANIFEST_INDEX: dict[str, dict[str, tuple[str, str]]] = {}
_STEAM_META_CACHE: dict[str, dict[str, Any]] | None = None
_STEAM_FETCH_ATTEMPTED: set[str] = set()
STEAM_CACHE_FILE: Path | None = None  # Overridable in tests


def _steam_cache_path() -> Path:
    if STEAM_CACHE_FILE is not None:
        return STEAM_CACHE_FILE
    base = Path(getattr(config, "DATA_DIR", Path(__file__).resolve().parent.parent / "data"))
    return base / "steam_game_cache.json"


def _load_steam_cache_locked() -> dict[str, dict[str, Any]]:
    global _STEAM_META_CACHE
    if _STEAM_META_CACHE is not None:
        return _STEAM_META_CACHE
    p = _steam_cache_path()
    try:
        if p.is_file():
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                _STEAM_META_CACHE = {
                    str(k): v for k, v in raw.items()
                    if str(k).isdigit() and isinstance(v, dict)
                }
                return _STEAM_META_CACHE
    except Exception:  # noqa: BLE001
        pass
    _STEAM_META_CACHE = {}
    return _STEAM_META_CACHE


def _save_steam_cache_locked(cache: dict[str, dict[str, Any]]) -> None:
    p = _steam_cache_path()
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, p)
    except Exception:  # noqa: BLE001
        pass


def _resolve_steam_manifest(exe_path: str) -> tuple[str, str]:
    """从本地 steamapps/appmanifest_*.acf 读取纯数字 AppID 与游戏名（每库仅扫一次）。"""
    m = _STEAM_COMMON_RE.match(str(exe_path or ""))
    if not m:
        return "", ""
    steamapps_dir = m.group(1)
    folder_low = m.group(2).strip().lower()
    if not folder_low:
        return "", ""
    norm_root = os.path.normcase(os.path.normpath(steamapps_dir))
    with _STEAM_CACHE_LOCK:
        index = _STEAM_MANIFEST_INDEX.get(norm_root)
    if index is None:
        built: dict[str, tuple[str, str]] = {}
        try:
            root_path = Path(steamapps_dir)
            if root_path.is_dir():
                for acf in root_path.glob("appmanifest_*.acf"):
                    try:
                        txt = acf.read_text(encoding="utf-8", errors="ignore")[:8192]
                        m_id = _ACF_APPID_RE.search(txt)
                        m_dir = _ACF_INSTALLDIR_RE.search(txt)
                        if not (m_id and m_dir):
                            continue
                        m_name = _ACF_NAME_RE.search(txt)
                        built[m_dir.group(1).strip().lower()] = (
                            m_id.group(1).strip(),
                            m_name.group(1).strip() if m_name else "",
                        )
                    except Exception:  # noqa: BLE001
                        continue
        except Exception:  # noqa: BLE001
            pass
        with _STEAM_CACHE_LOCK:
            _STEAM_MANIFEST_INDEX[norm_root] = built
            index = built
    return index.get(folder_low, ("", ""))


def _fetch_steam_store_meta_sync(appid: str) -> dict[str, Any] | None:
    """只向 Steam 官方商店公开接口发送纯数字 AppID，获取官方中文名与类型标签。"""
    if not str(appid).isdigit():
        return None
    url = f"https://store.steampowered.com/api/appdetails?appids={appid}&l=schinese"
    req = urllib.request.Request(url, headers={"User-Agent": "Nooki/0.2.4"})
    with urllib.request.urlopen(req, timeout=6.0) as resp:  # noqa: S310 - fixed https Steam store endpoint
        raw = json.loads(resp.read(256 * 1024).decode("utf-8", errors="ignore"))
    entry = raw.get(str(appid)) if isinstance(raw, dict) else None
    if not isinstance(entry, dict) or not entry.get("success"):
        return None
    data = entry.get("data") if isinstance(entry.get("data"), dict) else {}
    name_zh = str(data.get("name") or "").strip()[:48]
    tags: list[str] = []
    for g in data.get("genres") or []:
        desc = str(g.get("description") or "").strip() if isinstance(g, dict) else ""
        if desc and desc not in tags:
            tags.append(desc)
    for c in data.get("categories") or []:
        desc = str(c.get("description") or "").strip() if isinstance(c, dict) else ""
        if desc in {"多人", "合作", "在线合作", "局域网合作", "跨平台多人", "单人", "玩家对战"} and desc not in tags:
            tags.append(desc)
            if len(tags) >= 4:
                break
    if not name_zh and not tags:
        return None
    return {"name_zh": name_zh, "tags": tags[:4], "ts": int(time.time())}


def _schedule_steam_meta_fetch(appid: str) -> None:
    if not str(appid).isdigit():
        return
    with _STEAM_CACHE_LOCK:
        if appid in _STEAM_FETCH_ATTEMPTED:
            return
        _STEAM_FETCH_ATTEMPTED.add(appid)

    def _worker() -> None:
        try:
            meta = _fetch_steam_store_meta_sync(appid)
            if meta:
                with _STEAM_CACHE_LOCK:
                    cache = _load_steam_cache_locked()
                    cache[appid] = meta
                    _save_steam_cache_locked(cache)
                clear_reality_cache()
        except Exception:  # noqa: BLE001
            pass

    threading.Thread(target=_worker, name=f"steam-meta-{appid}", daemon=True).start()


def lookup_steam_game_meta(exe_path: str, *, allow_fetch: bool = True) -> dict[str, Any]:
    """读取 Steam 游戏本地缓存中文名与类型标签（零阻塞，首次未命中后台静默补全）。"""
    appid, manifest_name = _resolve_steam_manifest(exe_path)
    if not appid:
        return {}
    with _STEAM_CACHE_LOCK:
        cache = _load_steam_cache_locked()
        cached = cache.get(appid)
    if isinstance(cached, dict):
        return {
            "appid": appid,
            "name_zh": str(cached.get("name_zh") or manifest_name or "").strip(),
            "tags": [str(t) for t in (cached.get("tags") or []) if str(t)][:4],
        }
    if allow_fetch:
        _schedule_steam_meta_fetch(appid)
    return {"appid": appid, "name_zh": manifest_name, "tags": []}


def _clean_game_title(raw_title: str, exe_path: str = "") -> str:
    """从窗口标题或 Steam/Epic/WeGame 安装目录中提取干净的游戏显示名（严守隐私过滤）。"""
    title = _LEADING_BADGE_RE.sub("", " ".join(str(raw_title or "").split())).strip()
    title = _GAME_TITLE_NOISE_RE.sub("", title).strip(" -–—|·•")
    if title and not _PRIVACY_TITLE_RE.search(title):
        tlow = title.lower()
        if len(title) >= 2 and tlow not in _GENERIC_GAME_TITLES and tlow not in _GENERIC_TITLES:
            return title[:32].rstrip() + ("…" if len(title) > 32 else "")

    m = _GAME_STORE_DIR_RE.search(str(exe_path or ""))
    if m:
        folder = m.group(1).strip()
        if folder and not _PRIVACY_TITLE_RE.search(folder) and folder.lower() not in _GENERIC_GAME_TITLES:
            pretty = re.sub(r"[_]+", " ", folder).strip()
            return pretty[:32].rstrip() + ("…" if len(pretty) > 32 else "")
    return ""


def classify_foreground_activity(
    proc_name: str,
    window_title: str = "",
    *,
    window_class: str = "",
    exe_path: str = "",
    is_d3d_fullscreen: bool = False,
) -> dict[str, Any]:
    """将前台进程、窗口类名、路径与 D3D 全屏态安全分类为自然语言状态（绝不泄露私密/聊天/网银标题）。"""
    pname = str(proc_name or "").strip()
    title = " ".join(str(window_title or "").split())[:160]
    wcls = str(window_class or "").strip().lower()
    epath = str(exe_path or "").strip()
    plow = pname.lower()
    tlow = title.lower()
    if not plow and not tlow:
        return {"label": "", "category": "unknown", "is_gaming": False, "process": ""}

    if _PRIVACY_TITLE_RE.search(title) or _PRIVACY_TITLE_RE.search(pname):
        return {"label": "", "category": "private", "is_gaming": False, "process": ""}

    if plow in {"wechat.exe", "weixin.exe", "qq.exe", "tim.exe", "discord.exe", "telegram.exe", "feishu.exe", "dingtalk.exe"}:
        return {"label": "在看聊天软件", "category": "chat", "is_gaming": False, "process": pname}

    if plow not in _BROWSER_PROCS:
        if "栖隅" in title or "nooki" in tlow:
            return {"label": "正在看栖隅", "category": "companion", "is_gaming": False, "process": pname}
        if "鲸鱼娘工作台" in title:
            return {"label": "正在看鲸鱼娘工作台", "category": "companion", "is_gaming": False, "process": pname}

    if plow in _BROWSER_PROCS:
        clean_title = _clean_window_title(title, kind="browser")
        ct_low = clean_title.lower()
        if _LOCAL_PORT_RE.search(title) or any(k in tlow for k in _LOCAL_DEV_CUES):
            label = f"在浏览器里调试项目（{clean_title}）" if clean_title else "在浏览器里调试本地项目"
            return {"label": label, "category": "dev", "is_gaming": False, "process": pname, "title": clean_title}
        if "github" in tlow:
            label = f"在看 GitHub（{clean_title}）" if clean_title and ct_low != "github" else "在看 GitHub"
            return {"label": label, "category": "dev", "is_gaming": False, "process": pname, "title": clean_title}
        if any(k in tlow for k in _DEV_PLATFORM_CUES):
            label = f"在看开发平台（{clean_title}）" if clean_title else "在看开发平台"
            return {"label": label, "category": "dev", "is_gaming": False, "process": pname, "title": clean_title}
        if any(k in tlow for k in _AI_WORKBENCH_CUES):
            label = f"在用网页端 AI 工具（{clean_title}）" if clean_title else "在用网页端 AI 工具"
            return {"label": label, "category": "work", "is_gaming": False, "process": pname, "title": clean_title}
        if any(k in tlow for k in _STUDY_DOC_CUES) or any(k in clean_title for k in ("文档", "教程", "指南", "报告", "论文", "课件")):
            label = f"在浏览器查资料或写文档（{clean_title}）" if clean_title else "在浏览器查资料或写文档"
            return {"label": label, "category": "study", "is_gaming": False, "process": pname, "title": clean_title}
        if "bilibili" in tlow or "哔哩哔哩" in title:
            label = f"在看 B 站（{clean_title}）" if clean_title and "哔哩哔哩" not in clean_title else "在看 B 站"
            return {"label": label, "category": "media", "is_gaming": False, "process": pname, "title": clean_title}
        if "youtube" in tlow:
            label = f"在看 YouTube（{clean_title}）" if clean_title and ct_low != "youtube" else "在看 YouTube"
            return {"label": label, "category": "media", "is_gaming": False, "process": pname, "title": clean_title}
        if "douyu" in tlow or "虎牙" in title or "twitch" in tlow:
            return {"label": "在看直播", "category": "media", "is_gaming": False, "process": pname, "title": clean_title}
        if "知乎" in title or "zhihu" in tlow:
            label = f"在逛知乎（{clean_title}）" if clean_title and "知乎" not in clean_title else "在逛知乎"
            return {"label": label, "category": "leisure", "is_gaming": False, "process": pname, "title": clean_title}
        if any(k in tlow for k in ("weibo", "微博", "xiaohongshu", "小红书", "douyin", "抖音", "贴吧", "tieba", "reddit")):
            label = f"在刷社区（{clean_title}）" if clean_title else "在刷社区网页"
            return {"label": label, "category": "leisure", "is_gaming": False, "process": pname, "title": clean_title}
        if clean_title:
            return {"label": f"在浏览器打开了「{clean_title}」", "category": "browser", "is_gaming": False, "process": pname, "title": clean_title}
        return {"label": "在用浏览器看页面", "category": "browser", "is_gaming": False, "process": pname, "title": ""}

    # 中文名美化直通（热门大作）
    haystack = f"{plow} {tlow}"
    for keywords, game_title in _GAME_RULES:
        if any(k in haystack for k in keywords):
            return {"label": f"正在玩{game_title}", "category": "game", "is_gaming": True, "process": pname}

    if plow in {"steam.exe", "steamwebhelper.exe", "wegame.exe", "tgp_daemon.exe", "epicgameslauncher.exe", "battlenet.exe", "eadesktop.exe", "upc.exe"}:
        return {"label": "在逛游戏平台", "category": "launcher", "is_gaming": False, "process": pname}

    if plow in {"code.exe", "cursor.exe", "antigravity.exe", "pycharm64.exe", "idea64.exe", "devenv.exe", "windsurf.exe", "webstorm64.exe", "rider64.exe"}:
        proj = _clean_window_title(title, kind="ide")
        label = f"在用开发工具写代码（{proj}）" if proj else "在用开发工具写代码"
        return {"label": label, "category": "dev", "is_gaming": False, "process": pname, "title": proj}

    if plow in {"windowsterminal.exe", "powershell.exe", "pwsh.exe", "cmd.exe", "wt.exe"}:
        return {"label": "在终端里敲命令", "category": "dev", "is_gaming": False, "process": pname}

    if plow in {"photoshop.exe", "blender.exe", "jianyingpro.exe", "adobe premiere pro.exe", "afterfx.exe", "obs64.exe", "figma.exe", "aseprite.exe"}:
        return {"label": "在做设计或视频剪辑", "category": "creative", "is_gaming": False, "process": pname}

    if plow in {"wps.exe", "winword.exe", "excel.exe", "powerpnt.exe", "obsidian.exe", "notion.exe", "typora.exe"}:
        doc = _clean_window_title(title, kind="office")
        label = f"在看文档或写笔记（{doc}）" if doc else "在看文档或写笔记"
        return {"label": label, "category": "office", "is_gaming": False, "process": pname, "title": doc}

    if plow in _MEDIA_PLAYER_PROCS:
        return {"label": "在看视频或听音乐", "category": "media", "is_gaming": False, "process": pname}

    if plow in {"explorer.exe", "shellexperiencehost.exe", "searchhost.exe", "lockapp.exe"}:
        return {"label": "在看桌面或文件夹", "category": "desktop", "is_gaming": False, "process": pname}

    # 层 4：主流手游模拟器
    if plow in _EMULATOR_PROCS:
        emu_game = _EMULATOR_SUFFIX_RE.sub("", title).strip(" -–—|·•")
        if emu_game and not _PRIVACY_TITLE_RE.search(emu_game) and len(emu_game) >= 2:
            emu_clean = emu_game[:28].rstrip() + ("…" if len(emu_game) > 28 else "")
            return {"label": f"在用模拟器玩《{emu_clean}》", "category": "game", "is_gaming": True, "process": pname, "title": emu_clean}
        return {"label": "在用模拟器玩游戏", "category": "game", "is_gaming": True, "process": pname}

    # 排除壁纸/游戏引擎编辑器/远控等非游玩全屏程序
    if plow in _NON_GAME_UTILITY_PROCS:
        return {"label": "", "category": "other", "is_gaming": False, "process": pname}

    # 层 1：游戏引擎原生窗口类名（Unity / Unreal / Source / SDL / GLFW / LWJGL 等）
    is_engine_window = wcls in _GAME_WINDOW_CLASSES
    # 层 2：Steam / Epic / WeGame / Xbox / GOG 等平台游戏安装路径 或 UE Shipping 进程
    is_store_game = bool(_GAME_STORE_DIR_RE.search(epath)) or bool(_GAME_EXE_SUFFIX_RE.search(plow))
    # 层 3：Windows 原生 Direct3D 全屏态兜底（SHQueryUserNotificationState）
    if is_engine_window or is_store_game or is_d3d_fullscreen:
        steam_meta = lookup_steam_game_meta(epath) if epath else {}
        game_name = str(steam_meta.get("name_zh") or "").strip() or _clean_game_title(title, epath)
        tags = [str(t) for t in (steam_meta.get("tags") or []) if str(t)][:3]
        tag_suffix = f"（{' · '.join(tags)}）" if tags else ""
        label = f"正在玩《{game_name}》{tag_suffix}" if game_name else "正在玩游戏"
        out: dict[str, Any] = {
            "label": label,
            "category": "game",
            "is_gaming": True,
            "process": pname,
            "title": game_name,
        }
        if steam_meta.get("appid"):
            out["steam_appid"] = steam_meta["appid"]
        if tags:
            out["tags"] = tags
        return out

    return {"label": "", "category": "other", "is_gaming": False, "process": pname}


def _query_win32_exe_path(pid: int) -> str:
    """用原生 kernel32 QueryFullProcessImageNameW 读取单进程完整路径（零 psutil 进程扫描，几乎 0 KB 内存）。"""
    if pid <= 0 or sys.platform != "win32":
        return ""
    kernel32 = ctypes.windll.kernel32
    h_proc = kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
    if not h_proc:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(1024)
        size = wintypes.DWORD(1024)
        if kernel32.QueryFullProcessImageNameW(h_proc, 0, buf, ctypes.byref(size)):
            return buf.value or ""
        return ""
    finally:
        kernel32.CloseHandle(h_proc)


def _is_win32_d3d_fullscreen() -> bool:
    """用原生 shell32 SHQueryUserNotificationState 检测 Direct3D 全屏态（QUNS_RUNNING_D3D_FULL_SCREEN = 3）。"""
    if sys.platform != "win32":
        return False
    try:
        quns = wintypes.DWORD(0)
        res = ctypes.windll.shell32.SHQueryUserNotificationState(ctypes.byref(quns))
        return res == 0 and quns.value == 3
    except Exception:  # noqa: BLE001
        return False


class _MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


def _is_win32_window_fullscreen(hwnd: int) -> bool:
    """检测前台窗口是否占满所在显示器全屏尺寸（覆盖浏览器全屏看剧/本地播放器，零隐私读取）。"""
    if not hwnd or sys.platform != "win32":
        return False
    try:
        user32 = ctypes.windll.user32
        cls_buf = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(int(hwnd), cls_buf, 64)
        if cls_buf.value in ("Progman", "WorkerW", "Shell_TrayWnd"):
            return False
        wrect = wintypes.RECT()
        if not user32.GetWindowRect(int(hwnd), ctypes.byref(wrect)):
            return False
        hmon = user32.MonitorFromWindow(int(hwnd), 2)  # MONITOR_DEFAULTTONEAREST
        if not hmon:
            return False
        mi = _MONITORINFO()
        mi.cbSize = ctypes.sizeof(_MONITORINFO)
        if not user32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            return False
        mw = max(1, mi.rcMonitor.right - mi.rcMonitor.left)
        mh = max(1, mi.rcMonitor.bottom - mi.rcMonitor.top)
        ww = wrect.right - wrect.left
        wh = wrect.bottom - wrect.top
        return ww >= int(mw * 0.98) and wh >= int(mh * 0.98)
    except Exception:  # noqa: BLE001
        return False


_VIDEO_PLAYER_PROCS = frozenset({
    "potplayermini64.exe", "potplayermini.exe", "potplayer64.exe", "potplayer.exe",
    "mpv.exe", "vlc.exe", "mpc-hc64.exe", "mpc-hc.exe", "mpc-be64.exe", "mpc-be.exe",
    "bilibili.exe", "qqlive.exe", "qqvideo.exe", "iqiyiclient.exe", "youkumedia.exe",
    "kodi.exe", "wmplayer.exe", "microsoft.media.player.exe",
})
_BROWSER_PROCS = frozenset({
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe",
    "vivaldi.exe", "arc.exe", "360chrome.exe", "360chromex.exe", "qqbrowser.exe",
})


def _extract_safe_game_name(info: dict[str, Any]) -> str:
    raw = str(info.get("game_name") or info.get("title") or "").strip()
    if not raw:
        lbl = str(info.get("label") or "").strip()
        for prefix in ("正在玩", "在用模拟器玩"):
            if lbl.startswith(prefix):
                lbl = lbl[len(prefix):].strip()
        lbl = lbl.split("（", 1)[0].strip()
        raw = lbl.strip("《》「」 ")
    if raw in {"游戏", "一款游戏"}:
        return ""
    return raw.strip("《》「」 ")[:36]


def probe_desktop_reaction_signals() -> dict[str, Any]:
    """Phase 3 零隐私脱敏桌面信号采样：仅返回窗口大类、进程名（隐私窗口置空）、全屏标志、游戏名与电池状态，严禁读取原始标题或剪贴板。"""
    info = probe_foreground_activity()
    cat = str(info.get("category") or "other").strip().lower()
    raw_proc = str(info.get("process") or "").strip().lower()
    is_private = cat in {"private", "chat", "disabled", "unsupported", "none", "error"}
    proc = "" if is_private else raw_proc[:48]
    hwnd = int(info.get("hwnd") or 0)
    is_gaming = bool(info.get("is_gaming"))
    game_name = _extract_safe_game_name(info) if is_gaming else ""
    is_win_fs = bool(_is_win32_window_fullscreen(hwnd) or _is_win32_d3d_fullscreen()) if not is_private else False
    is_video_player = bool(proc in _VIDEO_PLAYER_PROCS)
    is_browser = bool(proc in _BROWSER_PROCS)

    batt_pct: int | None = None
    plugged: bool | None = None
    if psutil is not None:
        try:
            batt = psutil.sensors_battery()
            if batt is not None and batt.percent is not None:
                batt_pct = max(0, min(100, int(round(float(batt.percent)))))
                plugged = None if batt.power_plugged is None else bool(batt.power_plugged)
        except Exception:  # noqa: BLE001
            pass

    return {
        "ok": True,
        "category": "private" if is_private else cat,
        "process": proc,
        "is_gaming": is_gaming,
        "game_name": game_name,
        "is_window_fullscreen": is_win_fs,
        "is_video_player": is_video_player,
        "is_browser": is_browser,
        "battery_pct": batt_pct,
        "power_plugged": plugged,
    }


def probe_foreground_activity() -> dict[str, Any]:
    """零管理员权限、零全量进程扫描、毫秒级读取 Windows 前台窗口与四层游戏特征并安全分类。"""
    if not bool(runtime.get(_RT_ACTIVITY_AWARENESS, True)):
        return {"label": "", "category": "disabled", "is_gaming": False, "process": ""}
    if sys.platform != "win32":
        return {"label": "", "category": "unsupported", "is_gaming": False, "process": ""}
    try:
        user32 = ctypes.windll.user32
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return {"label": "", "category": "none", "is_gaming": False, "process": ""}
        buf = ctypes.create_unicode_buffer(256)
        user32.GetWindowTextW(hwnd, buf, 256)
        title = buf.value or ""
        cls_buf = ctypes.create_unicode_buffer(128)
        user32.GetClassNameW(hwnd, cls_buf, 128)
        window_class = cls_buf.value or ""
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        exe_path = _query_win32_exe_path(int(pid.value)) if pid.value else ""
        proc_name = os.path.basename(exe_path) if exe_path else ""
        if not proc_name and pid.value and psutil is not None:
            try:
                proc_name = psutil.Process(int(pid.value)).name() or ""
            except Exception:  # noqa: BLE001
                proc_name = ""
        info = classify_foreground_activity(
            proc_name,
            title,
            window_class=window_class,
            exe_path=exe_path,
            is_d3d_fullscreen=_is_win32_d3d_fullscreen(),
        )
        info["hwnd"] = int(hwnd)
        info["pid"] = int(pid.value) if pid.value else 0
        if not info.get("title") and info.get("category") not in {"private", "chat"}:
            info["window_title"] = title[:120]
        else:
            info["window_title"] = str(info.get("title") or "")[:120]
        _remember_external_activity(info)
        return info
    except Exception:  # noqa: BLE001
        return {"label": "", "category": "error", "is_gaming": False, "process": ""}

_MEM_STREAK_REQ = 6
_CPU_STREAK_REQ = 9
_ALERT_COOLDOWN_SEC = 45 * 60
_DISK_COOLDOWN_SEC = 24 * 3600
_LAST_EXTERNAL_TTL_SEC = 300.0

_STATE: dict[str, Any] = {
    "mem_streak": 0,
    "cpu_streak": 0,
    "last_alert_at": {},
}
_REALITY_CACHE: dict[str, Any] = {"ts": 0.0, "text": ""}
_LAST_EXTERNAL_ACTIVITY: dict[str, Any] = {
    "ts": 0.0,
    "label": "",
    "category": "",
    "hwnd": 0,
    "pid": 0,
    "process": "",
    "title": "",
    "window_title": "",
    "is_gaming": False,
}


def _remember_external_activity(info: dict[str, Any], *, now_ts: float | None = None) -> None:
    """记住最近 5 分钟内切换回栖隅前的上一个外部前台活动（隐私/聊天窗口绝不缓存）。"""
    if not isinstance(info, dict):
        return
    cat = str(info.get("category") or "")
    label = str(info.get("label") or "").strip()
    if cat in {"companion", "private", "chat", "disabled", "unsupported", "none", "error", "unknown", "other"} or not label:
        return
    _LAST_EXTERNAL_ACTIVITY["ts"] = time.time() if now_ts is None else float(now_ts)
    _LAST_EXTERNAL_ACTIVITY["label"] = label
    _LAST_EXTERNAL_ACTIVITY["category"] = cat
    _LAST_EXTERNAL_ACTIVITY["hwnd"] = int(info.get("hwnd") or 0)
    _LAST_EXTERNAL_ACTIVITY["pid"] = int(info.get("pid") or 0)
    _LAST_EXTERNAL_ACTIVITY["process"] = str(info.get("process") or "")
    _LAST_EXTERNAL_ACTIVITY["title"] = str(info.get("title") or "")
    _LAST_EXTERNAL_ACTIVITY["window_title"] = str(info.get("window_title") or info.get("title") or "")
    _LAST_EXTERNAL_ACTIVITY["is_gaming"] = bool(info.get("is_gaming"))


def get_peek_target(*, require_gaming: bool = False, now_ts: float | None = None) -> dict[str, Any]:
    """返回可供无感精准抓窗的目标窗口信息（物理阻断隐私/私聊/栖隅自身窗口）。"""
    now = time.time() if now_ts is None else float(now_ts)
    cur = probe_foreground_activity()
    cur_cat = str(cur.get("category") or "")
    blocked_cats = {"private", "chat", "disabled", "unsupported", "none", "error", "unknown"}

    if cur_cat not in blocked_cats and cur_cat != "companion":
        if require_gaming and not cur.get("is_gaming"):
            return {"ok": True, "eligible": False, "reason": "not_gaming", "current": cur, "target": None}
        if cur.get("hwnd") or cur.get("label"):
            return {
                "ok": True,
                "eligible": True,
                "source": "current",
                "current": cur,
                "target": {
                    "hwnd": int(cur.get("hwnd") or 0),
                    "pid": int(cur.get("pid") or 0),
                    "process": str(cur.get("process") or ""),
                    "title": str(cur.get("title") or cur.get("window_title") or ""),
                    "label": str(cur.get("label") or ""),
                    "category": cur_cat,
                    "is_gaming": bool(cur.get("is_gaming")),
                },
            }

    if not require_gaming and cur_cat == "companion":
        ts = float(_LAST_EXTERNAL_ACTIVITY.get("ts") or 0.0)
        if ts > 0 and 0 <= (now - ts) <= _LAST_EXTERNAL_TTL_SEC and _LAST_EXTERNAL_ACTIVITY.get("label"):
            return {
                "ok": True,
                "eligible": True,
                "source": "recent_external",
                "current": cur,
                "target": {
                    "hwnd": int(_LAST_EXTERNAL_ACTIVITY.get("hwnd") or 0),
                    "pid": int(_LAST_EXTERNAL_ACTIVITY.get("pid") or 0),
                    "process": str(_LAST_EXTERNAL_ACTIVITY.get("process") or ""),
                    "title": str(_LAST_EXTERNAL_ACTIVITY.get("title") or _LAST_EXTERNAL_ACTIVITY.get("window_title") or ""),
                    "label": str(_LAST_EXTERNAL_ACTIVITY.get("label") or ""),
                    "category": str(_LAST_EXTERNAL_ACTIVITY.get("category") or ""),
                    "is_gaming": bool(_LAST_EXTERNAL_ACTIVITY.get("is_gaming")),
                },
            }

    reason = "private_or_chat" if cur_cat in {"private", "chat"} else ("not_gaming" if require_gaming else "no_external_window")
    return {"ok": True, "eligible": False, "reason": reason, "current": cur, "target": None}


def _recent_external_label(now: float) -> str:
    label = str(_LAST_EXTERNAL_ACTIVITY.get("label") or "").strip()
    ts = float(_LAST_EXTERNAL_ACTIVITY.get("ts") or 0.0)
    if label and ts > 0 and 0 <= (now - ts) <= _LAST_EXTERNAL_TTL_SEC:
        return label
    return ""


def clear_reality_cache() -> None:
    """清空客观实况缓存（供单元测试或隔离刷新使用）。"""
    _REALITY_CACHE["ts"] = 0.0
    _REALITY_CACHE["text"] = ""
    _LAST_EXTERNAL_ACTIVITY["ts"] = 0.0
    _LAST_EXTERNAL_ACTIVITY["label"] = ""
    _LAST_EXTERNAL_ACTIVITY["category"] = ""
    _LAST_EXTERNAL_ACTIVITY["hwnd"] = 0
    _LAST_EXTERNAL_ACTIVITY["pid"] = 0
    _LAST_EXTERNAL_ACTIVITY["process"] = ""
    _LAST_EXTERNAL_ACTIVITY["title"] = ""
    _LAST_EXTERNAL_ACTIVITY["window_title"] = ""
    _LAST_EXTERNAL_ACTIVITY["is_gaming"] = False


def _format_uptime(seconds: float) -> str:
    sec = max(0, int(seconds))
    if sec < 60:
        return "刚开机不到 1 分钟"
    if sec < 3600:
        return f"已开机约 {sec // 60} 分钟"
    if sec < 86400:
        hrs = sec // 3600
        mins = (sec % 3600) // 60
        return f"已开机约 {hrs} 小时" + (f" {mins} 分钟" if mins > 0 else "")
    days = sec // 86400
    hrs = (sec % 86400) // 3600
    return f"已开机约 {days} 天 {hrs} 小时"


def brief_reality_snapshot(*, ttl_sec: float = 20.0, now_ts: float | None = None) -> str:
    """返回极简客观电脑实况（带短缓存），用于聊天与主动搭话防幻觉接地。"""
    if psutil is None:
        return ""
    now = time.time() if now_ts is None else float(now_ts)
    if (
        now_ts is None
        and _REALITY_CACHE["text"]
        and 0 <= (now - float(_REALITY_CACHE["ts"] or 0.0)) < ttl_sec
    ):
        return str(_REALITY_CACHE["text"])
    try:
        uptime_sec = max(0.0, now - float(psutil.boot_time()))
        uptime_text = _format_uptime(uptime_sec)
        cpu_pct = round(float(psutil.cpu_percent(interval=None) or 0.0), 1)
        mem_pct = round(float(psutil.virtual_memory().percent), 1)
        if cpu_pct < 35.0:
            load_text = "负载平稳（无明显高占用）"
        else:
            _, top_cpu = _top_processes(2)
            top_name = ""
            if top_cpu and float(top_cpu[0].get("cpu_pct") or 0.0) >= 15.0:
                top_name = str(top_cpu[0].get("name") or "").strip()
            prefix = "高负载" if cpu_pct >= 70.0 else "中等负载"
            load_text = f"{prefix}（{top_name}）" if top_name else prefix
        batt_text = ""
        try:
            batt = psutil.sensors_battery()
            if batt is not None:
                batt_text = f"电量 {round(float(batt.percent))}%（{'充电中' if batt.power_plugged else '未插电'}）"
        except Exception:  # noqa: BLE001
            batt_text = ""
        fg_info = probe_foreground_activity()
        fg_label = str(fg_info.get("label") or "").strip()
        fg_cat = str(fg_info.get("category") or "")
        if fg_cat in {"companion", "other", "none", "unknown"}:
            prev_ext = _recent_external_label(now)
            if prev_ext:
                fg_label = f"{fg_label}（切过来前刚在：{prev_ext}）" if fg_label else f"刚才在：{prev_ext}"
        text = (
            f"【此刻电脑客观实况】{uptime_text}｜CPU {cpu_pct}%｜内存 {mem_pct}%｜{load_text}"
            + (f"｜{batt_text}" if batt_text else "")
            + (f"｜当前前台：{fg_label}" if fg_label else "")
            + "。严禁凭空编造风扇狂转、机箱发热、用户在打游戏、悠闲摸鱼看网页或盯着壁纸发呆等未在实况或本轮对话出现的场景；"
            "当前前台有明确标注时可自然知晓，普通网页未写明娱乐时不要臆测用户在摸鱼；"
            "若实况中显示用户在玩某款你不认识或不确定玩法的游戏，严禁硬编玩法或剧情，自然顺嘴问他是什么类型的游戏即可；"
            "用户纠正现状时以用户当下说法和实况为准。"
        )
        if now_ts is None:
            _REALITY_CACHE["ts"] = now
            _REALITY_CACHE["text"] = text
        return text
    except Exception:  # noqa: BLE001
        return ""


def reset_state() -> None:
    """重置内存防抖状态（供单元测试或重启后重置）。"""
    _STATE["mem_streak"] = 0
    _STATE["cpu_streak"] = 0
    _STATE["last_alert_at"] = {}
    clear_reality_cache()


def _clamp_int(val: Any, lo: int, hi: int, default: int) -> int:
    try:
        return max(lo, min(hi, int(float(val))))
    except (TypeError, ValueError):
        return default


def _norm_whitelist(raw: Any) -> list[str]:
    if not isinstance(raw, (list, tuple, set)):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        name = str(item or "").strip()[:64]
        low = name.lower()
        if name and low not in seen:
            seen.add(low)
            out.append(name)
    return out[:40]


def get_settings() -> dict:
    muted_until = 0.0
    try:
        muted_until = max(0.0, float(runtime.get(_RT_MUTED_UNTIL, 0.0) or 0.0))
    except (TypeError, ValueError):
        muted_until = 0.0
    return {
        "enabled": bool(runtime.get(_RT_ENABLED, True)),
        "mem_pct": _clamp_int(runtime.get(_RT_MEM_PCT, 90), 50, 99, 90),
        "cpu_pct": _clamp_int(runtime.get(_RT_CPU_PCT, 90), 50, 99, 90),
        "disk_gb": _clamp_int(runtime.get(_RT_DISK_GB, 10), 1, 200, 10),
        "battery_pct": _clamp_int(runtime.get(_RT_BATTERY_PCT, 15), 5, 50, 15),
        "whitelist": _norm_whitelist(runtime.get(_RT_WHITELIST, [])),
        "muted_until": muted_until,
        "activity_awareness": bool(runtime.get(_RT_ACTIVITY_AWARENESS, True)),
        "screen_peek_on_mention": bool(runtime.get(_RT_PEEK_ON_MENTION, True)),
        "screen_peek_hotkey": str(runtime.get(_RT_PEEK_HOTKEY, "Alt+Shift+S") or "").strip()[:32],
        "game_watch_enabled": bool(runtime.get(_RT_GAME_WATCH, False)),
    }


def save_settings(**kw: Any) -> dict:
    cur = get_settings()
    if "enabled" in kw and kw["enabled"] is not None:
        runtime.put(_RT_ENABLED, bool(kw["enabled"]))
    if "mem_pct" in kw and kw["mem_pct"] is not None:
        runtime.put(_RT_MEM_PCT, _clamp_int(kw["mem_pct"], 50, 99, cur["mem_pct"]))
    if "cpu_pct" in kw and kw["cpu_pct"] is not None:
        runtime.put(_RT_CPU_PCT, _clamp_int(kw["cpu_pct"], 50, 99, cur["cpu_pct"]))
    if "disk_gb" in kw and kw["disk_gb"] is not None:
        runtime.put(_RT_DISK_GB, _clamp_int(kw["disk_gb"], 1, 200, cur["disk_gb"]))
    if "battery_pct" in kw and kw["battery_pct"] is not None:
        runtime.put(_RT_BATTERY_PCT, _clamp_int(kw["battery_pct"], 5, 50, cur["battery_pct"]))
    if "whitelist" in kw and kw["whitelist"] is not None:
        runtime.put(_RT_WHITELIST, _norm_whitelist(kw["whitelist"]))
    if kw.get("add_whitelist"):
        name = str(kw["add_whitelist"]).strip()[:64]
        if name:
            wl = _norm_whitelist([*cur["whitelist"], name])
            runtime.put(_RT_WHITELIST, wl)
    if kw.get("remove_whitelist"):
        target = str(kw["remove_whitelist"]).strip().lower()
        wl = [x for x in cur["whitelist"] if x.lower() != target]
        runtime.put(_RT_WHITELIST, wl)
    if kw.get("mute_minutes") is not None:
        mins = _clamp_int(kw["mute_minutes"], 0, 1440, 120)
        runtime.put(_RT_MUTED_UNTIL, time.time() + mins * 60.0 if mins > 0 else 0.0)
    if kw.get("unmute"):
        runtime.put(_RT_MUTED_UNTIL, 0.0)
    if "activity_awareness" in kw and kw["activity_awareness"] is not None:
        runtime.put(_RT_ACTIVITY_AWARENESS, bool(kw["activity_awareness"]))
        clear_reality_cache()
    if "screen_peek_on_mention" in kw and kw["screen_peek_on_mention"] is not None:
        runtime.put(_RT_PEEK_ON_MENTION, bool(kw["screen_peek_on_mention"]))
    if "screen_peek_hotkey" in kw and kw["screen_peek_hotkey"] is not None:
        hk = str(kw["screen_peek_hotkey"] or "").strip()[:32]
        runtime.put(_RT_PEEK_HOTKEY, hk)
    if "game_watch_enabled" in kw and kw["game_watch_enabled"] is not None:
        runtime.put(_RT_GAME_WATCH, bool(kw["game_watch_enabled"]))
    return get_settings()


def _top_processes(limit: int = 3) -> tuple[list[dict], list[dict]]:
    if psutil is None:
        return [], []
    rows_mem: list[dict] = []
    rows_cpu: list[dict] = []
    try:
        cpus = max(1, psutil.cpu_count() or 1)
        for proc in psutil.process_iter(["pid", "name", "memory_info", "cpu_percent"]):
            try:
                info = proc.info
                pname = str(info.get("name") or "").strip()
                if not pname or pname.lower() in {"system idle process", "idle"}:
                    continue
                mem_info = info.get("memory_info")
                mem_mb = round((mem_info.rss if mem_info else 0) / (1024 * 1024), 1)
                cpu_val = round(float(info.get("cpu_percent") or 0.0) / cpus, 1)
                rows_mem.append({"name": pname, "pid": info.get("pid"), "mem_mb": mem_mb})
                rows_cpu.append({"name": pname, "pid": info.get("pid"), "cpu_pct": cpu_val})
            except Exception:  # noqa: BLE001
                continue
    except Exception:  # noqa: BLE001
        return [], []
    rows_mem.sort(key=lambda r: r["mem_mb"], reverse=True)
    rows_cpu.sort(key=lambda r: r["cpu_pct"], reverse=True)
    return rows_mem[:limit], rows_cpu[:limit]


def _monitored_mounts() -> list[str]:
    roots: list[str] = []
    seen: set[str] = set()
    candidates = []
    sys_drive = os.environ.get("SystemDrive") or os.environ.get("SYSTEMDRIVE")
    if sys_drive:
        candidates.append(sys_drive + os.sep)
    else:
        candidates.append(str(Path(config.DATA_DIR).anchor or Path.home().anchor or os.sep))
    data_anchor = str(Path(config.DATA_DIR).resolve().anchor or "")
    if data_anchor:
        candidates.append(data_anchor)
    for item in candidates:
        norm = item.rstrip("\\/").lower()
        if item and norm not in seen and Path(item).exists():
            seen.add(norm)
            roots.append(item)
    return roots


def sample_metrics() -> dict:
    """采集当前 CPU / 内存 / 磁盘 / 电量快照（毫秒级非阻塞）。"""
    now = time.time()
    if psutil is None:
        return {
            "available": False,
            "ts": now,
            "cpu_pct": 0.0,
            "mem_pct": 0.0,
            "mem_used_gb": 0.0,
            "mem_total_gb": 0.0,
            "disks": [],
            "battery": None,
            "top_mem": [],
            "top_cpu": [],
        }
    vm = psutil.virtual_memory()
    cpu = round(float(psutil.cpu_percent(interval=None) or 0.0), 1)
    disks: list[dict] = []
    for mount in _monitored_mounts():
        try:
            du = psutil.disk_usage(mount)
            disks.append({
                "mount": mount.rstrip("\\"),
                "free_gb": round(du.free / (1024 ** 3), 1),
                "total_gb": round(du.total / (1024 ** 3), 1),
                "pct_used": round(float(du.percent), 1),
                "free_pct": round(100.0 - float(du.percent), 1),
            })
        except OSError:
            continue
    batt_out = None
    try:
        batt = psutil.sensors_battery()
        if batt is not None:
            batt_out = {
                "percent": round(float(batt.percent), 1),
                "plugged": bool(batt.power_plugged),
            }
    except Exception:  # noqa: BLE001
        batt_out = None
    top_mem, top_cpu = _top_processes(3)
    return {
        "available": True,
        "ts": now,
        "cpu_pct": cpu,
        "mem_pct": round(float(vm.percent), 1),
        "mem_used_gb": round(vm.used / (1024 ** 3), 1),
        "mem_total_gb": round(vm.total / (1024 ** 3), 1),
        "disks": disks,
        "battery": batt_out,
        "top_mem": top_mem,
        "top_cpu": top_cpu,
        "foreground": probe_foreground_activity(),
    }


def _cooldown_ready(key: str, cooldown_sec: float, now: float) -> bool:
    last = _STATE["last_alert_at"].get(key)
    if last is None:
        return True
    return (now - float(last)) >= cooldown_sec


def evaluate_tick(
    *,
    metrics: dict | None = None,
    now_ts: float | None = None,
    force_test: bool = False,
) -> dict | None:
    """用连续防抖与冷却逻辑评估当前电脑健康状态；正常则返回 None。"""
    now = time.time() if now_ts is None else float(now_ts)
    cfg = get_settings()
    snap = metrics if metrics is not None else sample_metrics()

    if force_test:
        top_mem_proc = (snap.get("top_mem") or [{}])[0]
        pname = str(top_mem_proc.get("name") or "")
        return {
            "category": "health_check",
            "severity": "info",
            "summary": (
                f"当前内存占用 {snap.get('mem_pct', 0)}%（{snap.get('mem_used_gb', 0)}/{snap.get('mem_total_gb', 0)} GB），"
                f"CPU {snap.get('cpu_pct', 0)}%"
                + (f"，内存最高：{pname}" if pname else "")
            ),
            "top_process": pname,
            "suggested_agent_prompt": "帮我检查一下当前电脑上内存和 CPU 占用较高的进程，以及各磁盘剩余空间情况（只读排查，不要随意结束进程）。",
            "metrics": snap,
        }

    if not cfg["enabled"] or not snap.get("available"):
        return None
    if cfg["muted_until"] > now:
        return None

    wl = {x.lower() for x in cfg["whitelist"]}

    # 1. 内存持续高占（连续 _MEM_STREAK_REQ 次达标）
    mem_pct = float(snap.get("mem_pct") or 0.0)
    if mem_pct >= cfg["mem_pct"]:
        _STATE["mem_streak"] += 1
    else:
        _STATE["mem_streak"] = 0
    if _STATE["mem_streak"] >= _MEM_STREAK_REQ and _cooldown_ready("memory", _ALERT_COOLDOWN_SEC, now):
        top_list = [p for p in (snap.get("top_mem") or []) if str(p.get("name") or "").lower() not in wl]
        if top_list or not wl:
            _STATE["last_alert_at"]["memory"] = now
            top_name = str((top_list or snap.get("top_mem") or [{}])[0].get("name") or "")
            top_desc = "、".join(
                f"{p.get('name')}({round(float(p.get('mem_mb') or 0) / 1024, 1)}GB)"
                for p in (top_list or snap.get("top_mem") or [])[:2]
                if p.get("name")
            )
            return {
                "category": "memory",
                "severity": "warn",
                "summary": f"内存占用已连续偏高（{mem_pct}%，{snap.get('mem_used_gb')}/{snap.get('mem_total_gb')} GB）"
                + (f"，前排进程：{top_desc}" if top_desc else ""),
                "top_process": top_name,
                "suggested_agent_prompt": f"我电脑内存占用达到 {mem_pct}%（前排：{top_desc or '未知'}），请用只读方式帮我排查哪些进程异常吃内存以及可能原因，不要直接强杀进程。",
                "metrics": snap,
            }

    # 2. CPU 持续高占
    cpu_pct = float(snap.get("cpu_pct") or 0.0)
    non_wl_cpu = [p for p in (snap.get("top_cpu") or []) if str(p.get("name") or "").lower() not in wl]
    if cpu_pct >= cfg["cpu_pct"] and (non_wl_cpu or not snap.get("top_cpu")):
        _STATE["cpu_streak"] += 1
    else:
        _STATE["cpu_streak"] = 0
    if _STATE["cpu_streak"] >= _CPU_STREAK_REQ and _cooldown_ready("cpu", _ALERT_COOLDOWN_SEC, now):
        _STATE["last_alert_at"]["cpu"] = now
        top_name = str((non_wl_cpu or [{}])[0].get("name") or "")
        return {
            "category": "cpu",
            "severity": "warn",
            "summary": f"CPU 已连续偏高（{cpu_pct}%）" + (f"，主要占用：{top_name}" if top_name else ""),
            "top_process": top_name,
            "suggested_agent_prompt": f"我电脑 CPU 连续占满到 {cpu_pct}%（占用较高进程：{top_name or '未知'}），帮我只读排查一下是哪个后台任务在跑满，先不要结束进程。",
            "metrics": snap,
        }

    # 3. 磁盘剩余空间告急（每盘每天最多 1 次）
    for d in snap.get("disks") or []:
        free_gb = float(d.get("free_gb") or 0.0)
        free_pct = float(d.get("free_pct") or 100.0)
        mount = str(d.get("mount") or "")
        if mount and (free_gb < cfg["disk_gb"] or free_pct < 5.0):
            key = f"disk:{mount.lower()}"
            if _cooldown_ready(key, _DISK_COOLDOWN_SEC, now):
                _STATE["last_alert_at"][key] = now
                return {
                    "category": "disk",
                    "severity": "warn",
                    "summary": f"{mount} 盘剩余空间只剩 {free_gb} GB（剩余 {free_pct}%）",
                    "top_process": "",
                    "suggested_agent_prompt": f"我电脑 {mount} 盘剩余空间只剩 {free_gb} GB，请只读分析一下常见大目录（如下载、缓存、临时文件）的占用分布并给清理建议，不要直接删除任何文件。",
                    "metrics": snap,
                }

    # 4. 电池低电量（插电自动重置冷却，拔电低于阈值触发）
    batt = snap.get("battery")
    if isinstance(batt, dict):
        if batt.get("plugged"):
            _STATE["last_alert_at"].pop("battery", None)
        elif float(batt.get("percent") or 100.0) <= cfg["battery_pct"]:
            if _cooldown_ready("battery", _ALERT_COOLDOWN_SEC, now):
                _STATE["last_alert_at"]["battery"] = now
                pct = batt.get("percent")
                return {
                    "category": "battery",
                    "severity": "warn",
                    "summary": f"笔记本当前未插电，电量只剩 {pct}%",
                    "top_process": "",
                    "suggested_agent_prompt": "",
                    "metrics": snap,
                }

    return None


def status() -> dict:
    cfg = get_settings()
    now = time.time()
    muted_rem = max(0.0, round((cfg["muted_until"] - now) / 60.0, 1)) if cfg["muted_until"] > now else 0.0
    return {
        "ok": True,
        "settings": cfg,
        "muted_remaining_min": muted_rem,
        "metrics": sample_metrics(),
    }


def _fallback_alert_text(finding: dict) -> str:
    cat = finding.get("category")
    summary = finding.get("summary") or ""
    if cat == "health_check":
        return f"帮你看了一眼电脑状态：{summary}。目前都在线盯着呢。"
    if cat == "memory":
        return f"顺手提醒一句，{summary}，要不要让 Agent 帮你只读排查一下？"
    if cat == "cpu":
        return f"电脑这边 {summary}，风扇要开始起飞啦，需要我帮你看下吗？"
    if cat == "disk":
        return f"留意到 {summary}，抽空可以顺手清一下缓存或大文件喔。"
    if cat == "battery":
        return f"提醒一下，{summary}，记得顺手接上电源呀。"
    return f"电脑状态提醒：{summary}。"


async def check_and_report(
    persona_id: str = "",
    *,
    scope: str = "",
    metrics: dict | None = None,
    now_ts: float | None = None,
    force_test: bool = False,
    model_call=None,
) -> dict:
    """采样并评估电脑状态；触发异常（或手动体检）时生成自然人设提醒。"""
    finding = evaluate_tick(metrics=metrics, now_ts=now_ts, force_test=force_test)
    if not finding:
        return {"ok": True, "action": "ok", "metrics": metrics or sample_metrics()}

    pid = life._resolve(persona_id)
    persona_obj = personas.get(pid) if pid else None
    persona_name = str((persona_obj or {}).get("name") or life.persona_label(pid) or "鲸鱼娘")
    persona_style = (
        personas.desktop_voice_anchor(persona_snapshot=persona_obj, limit=280)
        if persona_obj
        else ""
    ) or " ".join(str((persona_obj or {}).get("text") or "").split())[:260]
    text = ""
    if config.API_KEY or model_call is not None:
        chosen_model = companion_memory.utility_model()
        sys_prompt = (
            f"你是「{persona_name}」，正顺便替主人盯着电脑健康状况。\n"
            "请把下面客观监测到的电脑状态用 1–2 句自然口语化中文转告用户（15–65 字）：\n"
            "1. 保留关键数字和进程/磁盘信息，不要虚构未测出的数值；\n"
            "2. 禁止自称 AI、禁止感叹号轰炸、禁止照抄报警术语。"
        )
        if persona_style:
            sys_prompt += f"\n角色说话风格参考：{persona_style}"
        user_msg = f"监测结果：{finding['summary']}\n当前时刻：{datetime.now().strftime('%H:%M')}"
        try:
            if model_call is not None:
                raw = await model_call(
                    [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_msg}],
                    model=chosen_model,
                )
            else:
                raw = await deepseek.chat_text(
                    [{"role": "system", "content": sys_prompt}, {"role": "user", "content": user_msg}],
                    max_tokens=1024,
                    model=chosen_model,
                )
            clean = " ".join(str(raw or "").strip().strip("\"'“”「」").split())
            if 6 <= len(clean) <= 130:
                text = clean[:90]
        except Exception as exc:  # noqa: BLE001
            logger.debug("电脑管家提醒润色回退直出：{}", type(exc).__name__)

    if not text:
        text = _fallback_alert_text(finding)

    alert_id = "sys_" + uuid.uuid4().hex[:10]
    return {
        "ok": True,
        "action": "alert",
        "alert_id": alert_id,
        "category": finding["category"],
        "severity": finding["severity"],
        "text": text,
        "emotion": "neutral" if finding["category"] == "health_check" else "calm",
        "top_process": finding.get("top_process") or "",
        "suggested_agent_prompt": finding.get("suggested_agent_prompt") or "",
        "metrics": finding.get("metrics") or {},
    }
