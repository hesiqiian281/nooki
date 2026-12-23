"""QQ 机器人入口。

运行方式（项目目录下）：
    python bot.py
或双击 start.bat
"""
import asyncio
import os
import socket
import sys
from pathlib import Path
from core.desktop_parent_guard import start_parent_guard


def _parent_event(event):
    try:
        print("[desktop-lifecycle] " + event, file=sys.stderr, flush=True)
    except OSError:
        pass


# Arm before loading plugins: quitting during startup must not leave a backend.
_stop_parent_guard = start_parent_guard(report=_parent_event) if __name__ == "__main__" else lambda: None

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent
# 桌面应用将密钥与设置保存在用户数据目录；传统机器人仍默认使用项目根 .env。
ENV_FILE = Path(os.getenv("BOT_ENV_FILE") or ROOT / ".env").expanduser().resolve()
load_dotenv(ENV_FILE)

# No user-facing switch or task route: this boot-time guard is staged off.
# An enabled future backend must bind the actual private policy before use.
_LOCAL_AGENT_BACKEND_BOOT_ENABLED = False
if _LOCAL_AGENT_BACKEND_BOOT_ENABLED:
    from core import config as _local_agent_boot_config
    from core.local_agent_backend_bootstrap import start as _start_local_agent_bootstrap
    _local_agent_bootstrap = _start_local_agent_bootstrap(enabled=True, config_module=_local_agent_boot_config)

import nonebot
from nonebot.adapters.onebot.v11 import Adapter as OneBotV11Adapter
from nonebot.log import logger
from core.network_security import resolve_onebot_access_token, validate_onebot_bind
from core.chat_channels import qq_channel_enabled

# 日志同时写文件，方便出问题时回看（不管用 .bat 还是命令行启动）
LOG_DIR = Path(os.getenv("BOT_LOG_DIR") or ROOT / "logs").expanduser().resolve()
LOG_DIR.mkdir(exist_ok=True)
logger.add(
    str(LOG_DIR / "bot.log"),
    rotation="10 MB",
    retention=5,
    encoding="utf-8",
    enqueue=True,
    level="INFO",
)

# 崩溃可观测：段错误等硬崩溃时把 C 层回溯写进 stderr（配合桌面端 PYTHONFAULTHANDLER=1）。
import faulthandler

faulthandler.enable()


def _log_thread_exception(args) -> None:
    """线程内未捕获异常默认只会打到 stderr 一行摘要；这里用 loguru 记全栈。"""
    logger.opt(exception=(args.exc_type, args.exc_value, args.exc_traceback)).error("线程未捕获异常")


import threading

threading.excepthook = _log_thread_exception


def _who_holds(port: int) -> str:
    """谁在监听这个端口？返回一句人话；查不到就返回空串。"""
    try:
        import psutil
    except ImportError:      # psutil 是可选的，没装就别因为这个起不来
        return ""
    me = os.getpid()
    try:
        conns = psutil.net_connections(kind="inet")
    except Exception:        # noqa: BLE001  (权限不足等)
        return ""
    for c in conns:
        if c.status != psutil.CONN_LISTEN or not c.laddr:
            continue
        if c.laddr.port != port or not c.pid or c.pid == me:
            continue
        try:
            return "{}（pid {}）".format(psutil.Process(c.pid).name(), c.pid)
        except Exception:    # noqa: BLE001
            return "pid {}".format(c.pid)
    return ""


def _check_port() -> None:
    """端口被占了就早点说清楚，别等加载完几十个插件再抛 winerror 10048。

    2026-09-16 吃过一次亏：TeleAgent 的调度器 daemon 写死 `--http-port 8080`，
    和本机的 8080 撞车 —— 机器人撑到最后一刻才绑端口，报错也只是一行
    `[Errno 10048]`，完全看不出是谁占的。这里提前查，并且把占用者名字带上。
    """
    host = os.getenv("HOST", "127.0.0.1") or "127.0.0.1"
    try:
        port = int(os.getenv("PORT", "8080") or "8080")
    except ValueError:
        logger.error("PORT 不是数字，检查 .env")
        raise SystemExit(1) from None

    with socket.socket() as probe:
        probe.settimeout(0.5)
        # 不加 SO_REUSEADDR —— Windows 上它会谎报“端口空闲”
        if probe.connect_ex((host, port)) != 0:
            return      # 连不上 = 没人监听 = 可以起

    who = _who_holds(port)
    logger.error(
        "端口 {p} 已经被占用{t}，机器人起不来（OneBot 反向 WS 和网页控制台都指着这一个口）。\n"
        "  排查：netstat -ano | findstr :{p}\n"
        "  两个办法：① 把占用的程序关掉；② 换个口 —— 改 .env 里的 PORT，"
        "然后跑 `python tools\\set-napcat-ws.py` 把 NapCat 的反向 WS 地址一起改掉。",
        p=port, t=("：被 " + who + " 占着") if who else "",
    )
    raise SystemExit(1)


def _configure_onebot() -> None:
    onebot_access_token = resolve_onebot_access_token(
        os.getenv("ONEBOT_ACCESS_TOKEN", ""),
        os.getenv("ONEBOT_V11_ACCESS_TOKEN", ""),
    )
    if onebot_access_token:
        # Keep the old project-specific name working, but ensure the OneBot v11
        # adapter receives its documented canonical setting as well.
        os.environ["ONEBOT_V11_ACCESS_TOKEN"] = onebot_access_token
    validate_onebot_bind(
        os.getenv("HOST", "127.0.0.1") or "127.0.0.1",
        onebot_access_token,
    )

if qq_channel_enabled():
    try:
        _configure_onebot()
    except ValueError as exc:
        logger.critical("OneBot 网络监听配置不安全：{}", exc)
        raise SystemExit(1) from None
else:
    # The desktop HTTP API is local even when OneBot is not registered.
    validate_onebot_bind(os.getenv("HOST", "127.0.0.1") or "127.0.0.1", "")


_check_port()

nonebot.init()

driver = nonebot.get_driver()
if qq_channel_enabled():
    driver.register_adapter(OneBotV11Adapter)
    logger.info("QQ 接入已启用；桌面聊天仍走独立模型通道")
else:
    logger.info("仅桌面聊天模式：不注册 OneBot 接入，无需 NapCat 或 QQ 登录")

# 加载 plugins 目录下的插件（默认不再加载已退役的老 QQ 外部 Agent 桥接插件；
# 仅桌面聊天模式下也跳过纯 QQ 群聊命令插件以降低常驻内存）
_RETIRED_LEGACY_PLUGINS = frozenset({"dsh_bridge", "teleagent_bridge", "codex_bridge", "dsh_cron"})
_INTERNAL_ROUTE_HELPERS = frozenset({"desktop_life_routes", "desktop_screen_routes"})
_QQ_ONLY_PLUGINS = frozenset({
    "achieve_cmd", "admin", "agent_bridge_cmd", "backup_email_cmd",
    "care_cmd", "countdown_cmd", "culture_cmd", "daily", "draw_cmd",
    "export_cmd", "fortune_cmd", "forward_cmd", "info_cmd", "input_status",
    "meme_cmd", "memefind_cmd", "note_cmd", "ocr_cmd", "pic_cmd",
    "recap_cmd", "report_cmd", "screen_cmd", "srs_cmd", "startup_note",
    "todo_cmd", "web_cmd",
})
_LOAD_LEGACY_AGENT_BRIDGES = str(os.getenv("WHALE_LEGACY_QQ_AGENT_BRIDGES", "")).strip().lower() in {"1", "true", "yes"}
_LOAD_ALL_PLUGINS = str(os.getenv("WHALE_LOAD_ALL_PLUGINS", "")).strip().lower() in {"1", "true", "yes"}
_SKIP_QQ_ONLY = (not qq_channel_enabled()) and (not _LOAD_ALL_PLUGINS)
if _LOAD_LEGACY_AGENT_BRIDGES and not _SKIP_QQ_ONLY:
    nonebot.load_plugins(str(ROOT / "plugins"))
else:
    _skipped_qq_count = 0
    for _plugin_file in sorted((ROOT / "plugins").glob("*.py")):
        _stem = _plugin_file.stem
        if _stem.startswith("_") or _stem in _INTERNAL_ROUTE_HELPERS:
            continue
        if (not _LOAD_LEGACY_AGENT_BRIDGES) and (_stem in _RETIRED_LEGACY_PLUGINS):
            continue
        if _SKIP_QQ_ONLY and (_stem in _QQ_ONLY_PLUGINS):
            _skipped_qq_count += 1
            continue
        nonebot.load_plugin(f"plugins.{_stem}")
    if _skipped_qq_count:
        logger.info("仅桌面聊天模式：已跳过 {} 个纯 QQ 命令插件以节省常驻内存", _skipped_qq_count)

# 功能注册表 + 共享调度器（必须在 load_plugins 之后，
# 因为插件是在 import 时把自己的功能注册进去的）
from core import feature as _feature  # noqa: E402
from core import memory_trim as _memory_trim  # noqa: E402
from core import scheduler as _scheduler  # noqa: E402
from core import codex as _codex  # noqa: E402
from core import tasks as _tasks  # noqa: E402
from core import images as _images  # noqa: E402

_scheduler.every(
    600,
    lambda: asyncio.to_thread(_memory_trim.trim_engine_memory),
    delay=30,
    name="memory_trim",
)
_feature.install()
_scheduler.install()


@driver.on_startup
async def _cleanup_tmp() -> None:
    """启动后清理过期临时文件，不阻塞插件导入和控制台热加载。"""
    removed = await asyncio.to_thread(_config_cleanup_tmp)
    if removed:
        logger.info("临时文件清理完成：删除 {} 个过期文件", removed)


def _config_cleanup_tmp() -> int:
    from core import config

    return config.cleanup_tmp()


@driver.on_shutdown
async def _close_codex_bridge() -> None:
    # 机器人退出时主动释放 app-server，否则 Codex 桌面端会认为会话仍被
    # 另一个应用占用，打开历史会话后无法继续输入。
    await _tasks.shutdown()
    await _codex.close()
    await _images.close()

if __name__ == "__main__":
    try:
        nonebot.run()
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else "non_numeric"
        print(f"[desktop-lifecycle] main_system_exit code={code}", file=sys.stderr, flush=True)
        raise
    except BaseException:
        logger.exception("机器人主循环异常退出")
        raise
    finally:
        _stop_parent_guard()
