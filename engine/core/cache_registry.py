"""统一刷新已加载的内存缓存。

备份恢复不只影响 ``core``：不少插件也把 JSON 状态读进了模块级缓存。
这里只刷新已经加载的模块，避免为了恢复数据而强行导入尚未启用的功能。
"""
from __future__ import annotations

import sys

from nonebot.log import logger


def prepare_restore(*, strict: bool = False) -> None:
    """在覆盖状态文件前停止已加载模块的后台写入。"""
    failures = []
    for name, module in list(sys.modules.items()):
        if not (name.startswith("core.") or name.startswith("plugins.")) or module is None:
            continue
        if name == __name__:
            continue
        fn = getattr(module, "prepare_restore", None)
        if callable(fn):
            try:
                fn()
            except Exception as exc:  # noqa: BLE001
                logger.warning("停止缓存写入失败 [{}]: {}", name, exc)
                failures.append(name)
    if strict and failures:
        raise RuntimeError("无法停止缓存写入：" + "、".join(failures))


def reload_loaded(*, strict: bool = False) -> list[str]:
    """调用已加载 core 模块的 reload()，返回成功刷新的模块名。"""
    refreshed = []
    failures = []
    for name, module in list(sys.modules.items()):
        if not (name.startswith("core.") or name.startswith("plugins.")) or module is None:
            continue
        # config.reload() 会重新执行整个配置模块，属于控制台热更新入口，
        # 不是备份恢复时要清空的业务缓存；这里不能把它当作普通缓存调用。
        if name == "core.config":
            continue
        fn = getattr(module, "reload", None)
        if not callable(fn):
            continue
        try:
            fn()
            refreshed.append(name)
        except Exception as exc:  # noqa: BLE001
            logger.warning("刷新缓存失败 [{}]: {}", name, exc)
            failures.append(name)
    if strict and failures:
        raise RuntimeError("缓存刷新未完成：" + "、".join(failures))
    return refreshed
