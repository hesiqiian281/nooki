"""轻量本地电脑管家监测器：内存 / CPU / 磁盘 / 电量异常连续防抖与温和提醒。

设计原则：
1. 零管理员权限、零驱动依赖：仅用 psutil 做低开销采样（跳过需 UAC 提权的温度探测）。
2. 持续防抖不误报：内存持续 >= 阈值 6 次（约 2 分钟）、CPU 持续 >= 阈值 9 次（约 3 分钟）才提醒，瞬间抖动不打扰。
3. 独立冷却与可控：同类异常独立冷却，支持 2 小时临时静音与 CPU 高占用进程白名单。
"""
from __future__ import annotations

import ctypes
import os
import re
import sys
import time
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


def classify_foreground_activity(proc_name: str, window_title: str = "") -> dict[str, Any]:
    """将前台进程与窗口标题安全分类为自然语言状态（绝不泄露私密/聊天/网银标题）。"""
    pname = str(proc_name or "").strip()
    title = " ".join(str(window_title or "").split())[:160]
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

    haystack = f"{plow} {tlow}"
    for keywords, game_title in _GAME_RULES:
        if any(k in haystack for k in keywords):
            return {"label": f"正在玩{game_title}", "category": "game", "is_gaming": True, "process": pname}

    if plow in {"steam.exe", "steamwebhelper.exe", "wegame.exe", "tgp_daemon.exe", "epicgameslauncher.exe", "battlenet.exe"}:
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

    if plow in {"explorer.exe", "shellexperiencehost.exe", "searchhost.exe", "lockapp.exe"}:
        return {"label": "在看桌面或文件夹", "category": "desktop", "is_gaming": False, "process": pname}

    return {"label": "", "category": "other", "is_gaming": False, "process": pname}


def probe_foreground_activity() -> dict[str, Any]:
    """零管理员权限毫秒级读取 Windows 前台窗口与进程并安全分类。"""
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
        pid = ctypes.c_ulong(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        proc_name = ""
        if pid.value and psutil is not None:
            try:
                proc_name = psutil.Process(int(pid.value)).name() or ""
            except Exception:  # noqa: BLE001
                proc_name = ""
        info = classify_foreground_activity(proc_name, title)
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
_LAST_EXTERNAL_ACTIVITY: dict[str, Any] = {"ts": 0.0, "label": "", "category": ""}


def _remember_external_activity(info: dict[str, Any], *, now_ts: float | None = None) -> None:
    """记住最近 5 分钟内切换回栖隅前的上一个外部前台活动（隐私窗口绝不缓存）。"""
    if not isinstance(info, dict):
        return
    cat = str(info.get("category") or "")
    label = str(info.get("label") or "").strip()
    if cat in {"companion", "private", "disabled", "unsupported", "none", "error", "unknown", "other"} or not label:
        return
    _LAST_EXTERNAL_ACTIVITY["ts"] = time.time() if now_ts is None else float(now_ts)
    _LAST_EXTERNAL_ACTIVITY["label"] = label
    _LAST_EXTERNAL_ACTIVITY["category"] = cat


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
            "当前前台有明确标注时可自然知晓，普通网页未写明娱乐时不要臆测用户在摸鱼，用户纠正现状时以用户当下说法和实况为准。"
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
