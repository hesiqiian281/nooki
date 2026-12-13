"""语音指令插件。

- 语音 你好呀 / 用语音说 你好呀   -> 合成并发送语音
- 语音模式 / 语音模式 开 / 关       -> 开关「回复自动转语音」
- 音色                             -> 列出可用中文音色
- 音色 zh-CN-YunxiNeural           -> 换音色
- 语音模型 / 语音模型 small          -> 本地语音识别的模型（听你说话那一路）
"""
import asyncio
import re

from nonebot.log import logger

from core import config, runtime, scheduler, state, tts
from core.feature import ORDER_ACTION, Setting, feature

# 「读一下 URL」由网页摘要功能处理；语音保留更明确的「念一下」。
_SAY_RE = re.compile(r"^(?:语音|用语音说|念一下)\s*[:：]?\s*(.+)$", re.S)
_MODE_RE = re.compile(r"^语音模式\s*(开|开启|打开|on|关|关闭|off|切换|toggle)?$", re.I)
_VOICE_RE = re.compile(r"^(?:音色|换音色|设置音色)\s*(\S*)$")
_ASR_RE = re.compile(r"^(?:语音模型|识别模型|听写模型)\s*(\S*)$")

FEATURE = feature(
    "voice",
    title="语音",
    order=ORDER_ACTION,
    help="语音 你好呀 / 语音模式 开 / 音色",
    patterns=[_SAY_RE, _MODE_RE, _VOICE_RE, _ASR_RE],
    settings=[
        Setting("TTS_PROVIDER", "select", "edge", "语音引擎；MiMo 需要 MIMO_API_KEY",
                choices=(("edge", "edge-tts（原有）"),
                         ("mimo", "MiMo-V2.5-TTS（预置音色）"),
                         ("mimo_clone", "MiMo 音频克隆（需授权样本）")),
                env="TTS_PROVIDER"),
        Setting("TTS_VOICE", "voice", "zh-CN-XiaoxiaoNeural", "默认音色", env="TTS_VOICE"),
        Setting("TTS_RATE", "text", "+8%", "语速，如 +8%", env="TTS_RATE"),
        Setting("TTS_VOLUME", "text", "+0%", "音量，如 +0%", env="TTS_VOLUME"),
        Setting("TTS_MAX_CHARS", "number", 300, "单条语音最多念多少字", env="TTS_MAX_CHARS"),
        Setting("VOICE_ALWAYS", "bool", False, "所有回复都用语音念一遍",
                env="VOICE_ALWAYS", runtime_key="voice_always"),
        Setting("MIMO_API_KEY", "password", "", "MiMo API Key（只保存在本机 .env，不要发到聊天）",
                env="MIMO_API_KEY"),
        Setting("MIMO_TTS_BASE_URL", "text", "https://api.xiaomimimo.com/v1",
                "MiMo TTS API 地址（默认官方地址；代理或自建兼容服务可修改）",
                env="MIMO_TTS_BASE_URL"),
        Setting("MIMO_TTS_MODEL", "text", "mimo-v2.5-tts",
                "MiMo TTS 模型；内置音色用 mimo-v2.5-tts", env="MIMO_TTS_MODEL"),
        Setting("MIMO_TTS_VOICE", "text", "冰糖",
                "MiMo 音色：冰糖 / 茉莉 / 苏打 / 白桦", env="MIMO_TTS_VOICE"),
        Setting("MIMO_TTS_STYLE", "text", "自然、亲切、像熟人聊天；语气有一点情绪变化，不要播报腔，不要夸张。",
                "MiMo 默认语气；也可在后续按心情动态覆盖", env="MIMO_TTS_STYLE"),
        Setting("MIMO_TTS_TIMEOUT", "number", 60, "MiMo 单次合成超时（秒），建议 30~90",
                env="MIMO_TTS_TIMEOUT"),
        Setting("TTS_FALLBACK", "bool", True, "MiMo 失败时回退到 edge-tts", env="TTS_FALLBACK"),
        Setting("ASR_MODEL", "text", "small",
                "本地语音识别模型：small 准（默认，约480M）/ base 够用但短语音常听错"
                " / tiny 最快最糊 / medium 更准但慢",
                runtime_key="asr_model"),
        Setting("ASR_TIMEOUT", "number", 120,
                "语音识别/首次加载最多等待多少秒（建议 60~180）",
                env="ASR_TIMEOUT"),
    ],
)


async def _warm_asr() -> None:
    """启动后先把语音识别模型加载好。

    ⚠️ `core/asr.py` 里的 `warmup()` 以前**从来没人调用**（只在 scheduler 的文档
    注释里出现过），于是第一条语音才现加载 —— 实测卡了 87 秒，用户以为它坏了。
    """
    from core import asr

    await asr.warmup()


scheduler.once_in(90, _warm_asr, name="语音识别模型预热")


@FEATURE.on_message
async def handle(ctx) -> None:
    # 和聊天主流程保持同一条会话线；群聊按人隔离，不能把 A 的语音模式
    # 读成整个群的开关，也不能因为 key 不同导致开了却不生效。
    key = ctx.hist_key

    # 本地语音识别模型（听你说话那一路用的）
    m = _ASR_RE.search(ctx.text)
    if m:
        from core import asr

        want = (m.group(1) or "").strip().lower()
        if not want:
            cur = asr.model_size()
            ready = "（已下载）" if asr.downloaded(cur) else "（还没下载，第一次用会先下）"
            have = "· faster-whisper 已装 ✅" if asr.available() else "· ⚠️ 没装 faster-whisper"
            await ctx.finish(
                "🎧 本地语音识别模型：" + cur + ready + "\n"
                "· small 准（默认）　· base 够用但短语音常听错　· tiny 最快最糊\n"
                + have + "\n"
                "换一个：发「语音模型 base」/「语音模型 medium」（大的更准但慢）。\n"
                "（QQ 自己的语音转文字能用时优先用它的，这个只做兜底）")
        if want not in asr.SIZES:
            await ctx.finish("只能选：" + "、".join(asr.SIZES))
        runtime.put("asr_model", want)
        await ctx.finish("✅ 本地语音识别模型 → " + want
                         + "（下一条语音生效；第一次用会先下载模型）")

    # 音色
    m = _VOICE_RE.search(ctx.text)
    if m:
        name = (m.group(1) or "").strip()
        if not name:
            if config.TTS_PROVIDER == "mimo_clone":
                status = tts.clone_sample_status()
                await ctx.finish("🎙 当前是 MiMo 音频克隆音色。"
                                 + ("已上传授权样本。" if status["uploaded"] else "尚未上传样本。")
                                 + "请在控制台「语音」页管理和试听。")
            rows = await tts.voices()
            cur = state.voice_of.get(key) or config.TTS_VOICE
            lines = ["🎙 当前音色：" + cur, "", "可用的女声（都是免费的）："]
            for v in rows[:12]:
                desc = ("　" + v["desc"]) if v.get("desc") else ""
                lines.append("· " + v["name"] + "（" + v["id"] + "）" + desc)
            lines.append("")
            lines.append("换音色：发「音色 晓伊」或者「音色 zh-CN-XiaoyiNeural」")
            lines.append("想听效果去控制台「语音」页，每个音色都有试听按钮。")
            await ctx.finish("\n".join(lines))
        # 允许直接发中文名（晓伊 / 曉佳 / Ava），省得记那一长串
        try:
            for v in await tts.voices():
                if name in (v["name"], v["id"]):
                    name = v["id"]
                    break
        except Exception:  # noqa: BLE001
            pass
        if config.TTS_PROVIDER == "mimo_clone":
            await ctx.finish("当前使用 MiMo 音频克隆音色；请在控制台「语音」页上传授权样本并试听。")
        state.voice_of[key] = name
        try:
            path = await asyncio.wait_for(
                tts.synth("换好音色啦，你听听这个声音怎么样。", name), timeout=90,
            )
            await ctx.send_voice(path)
        except Exception as e:  # noqa: BLE001
            logger.warning("试听失败: {}", e)
            await ctx.finish("🎙 音色已设为 " + name + "，不过试听没成功，你发条语音试试。")
        return

    # 语音模式
    m = _MODE_RE.search(ctx.text)
    if m:
        arg = (m.group(1) or "").lower()
        if arg in ("开", "开启", "打开", "on"):
            state.voice_mode[key] = True
        elif arg in ("关", "关闭", "off"):
            state.voice_mode[key] = False
        else:
            state.voice_mode[key] = not state.voice_mode.get(key, False)
        if state.voice_mode[key]:
            await ctx.finish("🔊 语音模式开啦，接下来我的回复会用语音念给你听。")
        await ctx.finish("🔇 语音模式关了，还是打字聊吧。")

    # 指定内容合成语音
    m = _SAY_RE.search(ctx.text)
    if m:
        content = m.group(1).strip()
        try:
            path = await asyncio.wait_for(
                tts.synth(content, state.voice_of.get(key)), timeout=90,
            )
            await ctx.send_voice(path)
        except Exception as e:  # noqa: BLE001
            logger.warning("语音合成失败: {}", e)
            await ctx.finish("😵 语音合成失败了：" + str(e)[:80])
