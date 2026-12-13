"""AI 画图指令。

    画图 一只戴帽子的柴犬
    画图 赛博朋克风格的重庆夜景
    画图 水彩的猫

没配 key 时**明确告诉他去哪配**（别让他以为是"画不出来"）。
画失败会建议改用「搜图」—— 至少不让他空手。
"""
import re
import time

from nonebot.log import logger

from core import config, draw
from core.feature import ORDER_ACTION, Setting, feature

# 和搜图的「来张图」明确分开；单字「画」也太宽，会误伤「画风不错」。
_CMD = re.compile(r"^(?:画图|画一张|画个|生成图片|生成一张|ai画|AI画)\s*[:：,]?\s*(.+)$", re.S)

_PROVIDER_CHOICES = tuple(
    (key, info["name"])
    for key, info in draw.PROVIDERS.items()
)
_MODEL_CHOICES = tuple(
    {
        "value": model,
        "label": model + ("（" + note + "）" if note else ""),
        "provider": provider,
        "default": model == info["model"],
    }
    for provider, info in draw.PROVIDERS.items()
    for model, note in (
        draw.ZHIPU_MODELS if provider == "zhipu" else
        draw.OPENAI_MODELS if provider == "openai" else
        ((info["model"], "当前默认"),)
    )
)


def _short_enough(event) -> bool:
    t = event.get_plaintext().strip()
    return 2 < len(t) <= 200


FEATURE = feature(
    "draw",
    title="AI 画图",
    order=ORDER_ACTION,
    help="画图 一只戴帽子的柴犬 / 画图设置",
    patterns=[_CMD],
    settings=[
        Setting("SILICONFLOW_API_KEY", "password", "",
                "当前画图服务商的 API Key（按服务商分别保存；切换回来会自动恢复；也可在 .env 填对应家的 key）",
                runtime_key="draw_key"),
        Setting("PROVIDER", "select", "siliconflow",
                "服务商：siliconflow（硅基流动）/ zhipu（智谱）/ openai（GPT Image）"
                "—— GPT 默认用 gpt-image-2",
                choices=_PROVIDER_CHOICES,
                runtime_key="draw_provider"),
        Setting("MODEL", "select", "",
                "画图模型（留空=用服务商的默认：硅基流动 Kwai-Kolors/Kolors、"
                "智谱 cogview-3-flash、OpenAI gpt-image-2）",
                choices=_MODEL_CHOICES,
                runtime_key="draw_model"),
        Setting("SIZE", "text", "1024x1024",
                "出图尺寸，如 1024x1024 / 768x1344（竖版）",
                runtime_key="draw_size"),
        Setting("QUALITY", "text", "high",
                "OpenAI GPT Image 质量：auto / low / medium / high；其他服务商忽略",
                runtime_key="draw_quality"),
        Setting("DAILY", "number", 10,
                "每个会话每天最多画几张（0=不限，防手滑烧钱）",
                runtime_key="draw_daily"),
        Setting("ENHANCE", "bool", True,
                "先用文字模型把口语转成英文提示词（质量更好，几乎不花钱）",
                runtime_key="draw_enhance"),
    ],
    prompt=(
        "【AI 画图】\n"
        "- 对方说「画图 xxx」「生成图片 xxx」是让系统去画图，系统会自己画好发出来，"
        "你正常回应就行（可以说「我画画看」）。\n"
        "- 画面描述里**别写**「禁止/不要」这类负面词，只说要什么。"
    ),
)


@FEATURE.on_state
def snapshot() -> dict:
    st = draw.stats()
    rows = [
        ["状态", "已接上 ✅" if st["configured"] else "⚠️ 还没配 API Key（去下面填）"],
        ["服务商", st["provider_name"] + "（" + st["provider"] + "）"],
        ["模型", st["model"]],
        ["尺寸", st["size"]],
        ["质量", st["quality"] + "（仅 OpenAI GPT Image 生效）"],
        ["今天画了", str(st["used"]) + " 张"
         + ("（上限 " + str(st["daily_limit"]) + "）" if st["daily_limit"] else "（不限）")],
        ["提示词优化", "开" if st["enhance"] else "关"],
    ]
    lists = []
    lists.append(["三家服务商怎么选", [
        "· OpenAI：platform.openai.com 注册并充值 → 建 API key → 服务商填 openai，"
        "模型留空就是 gpt-image-2；也可以在 .env 填 OPENAI_API_KEY",
        "· 智谱（推荐先用这个）：open.bigmodel.cn 注册 → API Keys 建一个 → "
        "填进上面的 key，服务商填 zhipu，模型留空（= cogview-3-flash，**免费**）",
        "· 硅基流动：cloud.siliconflow.cn 注册 → 建 key → 服务商填 siliconflow。",
        "  ⚠️ 它的 Kolors **已经不免费用了**（实测余额为 0 会返回 402），要充值才能用",
        "· 换服务商会自动恢复之前保存的对应 key；没保存过的厂商再填一次即可",
        "· 想知道这家现在有哪些模型：在 QQ 里发「画图模型」",
        "· 充值入口（硅基流动）：" + (st.get("charge_url") or ""),
        "· 报 402 就是余额不足；充值入口见上面",
        "· GPT Image 的质量可在「质量」填 auto / low / medium / high，默认 high",
    ]])
    return {"rows": rows, "lists": lists}


@FEATURE.on_message
async def handle(ctx) -> None:
    m = _CMD.search(ctx.text)
    want = (m.group(1) if m else "").strip() if m else ""
    if not want:
        await ctx.finish("想画什么？比如「画图 一只戴帽子的柴犬」")
    if want in ("余额", "查余额"):
        # ⚠️ 余额接口官方已经废弃（/v1/user/info 返回 410 Gone，实测确认），
        # 所以别去"查" —— 直接告诉他怎么判断、去哪充。
        if not draw.configured():
            await ctx.finish("🎨 还没配 key，没得查。")
        await ctx.finish(
            "💳 " + draw.provider_info()["name"] + " 没有公开的余额查询接口（官方废弃了）。\n"
            "怎么判断缺钱：画图时报 402 = 余额不足。\n"
            "· 充值：" + (draw.charge_url() or "（去官网财务页）") + "\n"
            "· 想不花钱：服务商换成智谱、模型用 cogview-3-flash（免费）。\n"
            "· 想看有哪些模型：发「画图模型」")

    if want in ("模型", "画图模型", "有哪些模型"):
        ms = await draw.list_image_models()
        if not ms:
            await ctx.finish("🎨 查不到模型列表（key 没配，或者这家不提供这个接口）")
        lines = ["🎨 " + draw.provider_info()["name"] + " 现在能用的画图模型："]
        for mid, note in ms[:15]:
            lines.append("· " + mid + ("（" + note + "）" if note else ""))
        lines.append("")
        lines.append("换模型：控制台「AI 画图」页填「模型」那栏（照上面的名字抄）")
        lines.append("当前用的是：" + draw.model())
        await ctx.finish("\n".join(lines))

    if want in ("设置", "配置", "状态"):
        st = draw.stats()
        await ctx.finish("🎨 画图：" + ("已接上" if st["configured"] else "还没配 key")
                         + "｜模型 " + st["model"] + "｜今天 " + str(st["used"]) + " 张"
                         + "（去控制台「AI 画图」页改）")
    if not draw.configured():
        await ctx.finish("🎨 画图还没接上 —— 缺一个 API Key。\n"
                         "去控制台「AI 画图」页填（那里写了怎么拿，免费的）。")
    ok, why = draw.can_draw(ctx.key)
    if not ok:
        await ctx.finish("🎨 " + why)
    await ctx.send("🎨 画着呢，等十几秒…")
    t0 = time.time()
    try:
        prompt = await draw.enhance(want)
        urls = await draw.generate(prompt)
    except RuntimeError as e:
        logger.warning("画图失败: {}", e)
        await ctx.finish("😵 " + str(e) + "\n（不想等的话，发「搜图 " + want[:12] + "」我先给你找现成的）")
    except Exception as e:  # noqa: BLE001
        logger.exception("画图出错: {}", e)
        await ctx.finish("😵 画图出错了：" + str(e)[:80])
    draw.bump(ctx.key)
    config.TMP_DIR.mkdir(parents=True, exist_ok=True)
    sent = 0
    for i, url in enumerate(urls[:2], 1):
        raw = await draw.download(url)
        if not raw:
            continue
        out = config.TMP_DIR / ("draw_" + time.strftime("%Y%m%d_%H%M%S") + "_" + str(i) + ".png")
        try:
            out.write_bytes(raw)
        except OSError as e:
            logger.warning("画图存盘失败: {}", e)
            continue
        try:
            await ctx.send_image(out, ("🎨 " + want[:30] + "（" + str(round(time.time() - t0, 1))
                                       + "s）") if i == 1 else "")
            sent += 1
        except Exception as e:  # noqa: BLE001
            logger.warning("画图发送失败: {}", e)
    if not sent:
        await ctx.finish("😵 图画好了但没发出去（下载失败），再试一次？")
    await ctx.finish("")
