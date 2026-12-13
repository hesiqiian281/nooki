"""触发词解析（问DSH / 问Agent 共用一套规则）。

容忍用户实际会打出来的各种写法：
    问dsh：这是我的课表        （全角冒号）
    问 DSH 帮我看看            （中间有空格）
    dsh：看看这个文件          （不带「问」字）
    ds: 写个排序 / /ds 写个排序
    问问dsh 天气 / 叫dsh 干活

带「问 / 叫」的触发词后面不要求分隔符（问DSH帮我看看 也算）；
光秃秃的 dsh / ds 则要求后面是空格、冒号或结尾，避免误伤 dsp 之类的词。

以前这里的正则是**导入时**按 DSH_TRIGGERS 编译死的 —— 加第二个 agent 通道
（TeleAgent）时改成 `strip_with(text, triggers)`，谁传谁的词表，互不干扰；
而且按词表缓存，控制台改了触发词**不用重启**就生效。
"""
import re

from . import config


def build(triggers) -> list:
    """把一份触发词表编译成正则列表。"""
    out = []
    for trig in triggers or ():
        chars = [c for c in (trig or "") if not c.isspace()]
        if not chars:
            continue
        body = r"\s*".join(re.escape(c) for c in chars)
        body = body.replace(re.escape(":"), "[:：]")
        soft = any(c in trig for c in "问叫")
        tail = "" if soft else r"(?=[\s:：,，、!！?？]|$)"
        out.append(re.compile(r"^\s*" + body + tail, re.I))
    return out


# 兼容旧名字（老代码/测试用的是 _build）
_build = build

_CACHE: dict = {}


def res_for(triggers) -> list:
    """按词表取编译结果，带缓存（控制台改完立刻生效，不用重启）。"""
    key = tuple(triggers or ())
    hit = _CACHE.get(key)
    if hit is None:
        _CACHE.clear()          # 只留最近一份，别让它无限涨
        hit = build(key)
        _CACHE[key] = hit
    return hit


def strip_with(text: str, triggers):
    """按给定词表解析。返回 (是否触发, 去掉触发词后的正文)。"""
    t = (text or "").strip()
    for rx in res_for(triggers):
        m = rx.match(t)
        if m:
            return True, t[m.end():].lstrip(" :：,，、")
    return False, ""


def strip(text: str):
    """问DSH 用的那套（读 config.DSH_TRIGGERS）。"""
    return strip_with(text, config.DSH_TRIGGERS)
