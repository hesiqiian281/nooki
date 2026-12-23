"""网页搜索：只搜结果；需要深入内容时再把结果链接交给网页摘要。"""
import re

from nonebot.log import logger

from core import websearch
from core.feature import ORDER_COMMAND, Setting, feature

_CMD = re.compile(r"^(?:搜索网页|搜网页|网上搜|查资料)\s*[:：,]?\s*(.+)$", re.S)


FEATURE = feature(
    "web_search", title="网页搜索", order=ORDER_COMMAND,
    help="搜索网页 xxx（只列结果，想读全文再发链接）",
    patterns=[_CMD],
    settings=[
        Setting("ENABLED", "bool", True, "开启网页搜索", env="WEB_SEARCH_ENABLED", runtime_key="web_search_enabled"),
        Setting("CHAT_LOOKUP", "bool", True, "普通聊天的有限时效查证：仅当前公开查询词，群聊需明确@；可关闭", env="WEB_SEARCH_CHAT_LOOKUP", runtime_key="web_search_chat_lookup"),
        Setting("CHAT_PROVIDER", "select", "duckduckgo_html",
                "普通聊天查证提供方；独立‘搜索网页’命令仍用原免费搜索",
                choices=(
                    ("duckduckgo_html", "DuckDuckGo（免Key）"),
                    ("deepseek", "DeepSeek Search（支持独立Key，约0.5分/次）"),
                    ("tavily", "Tavily Search（独立Key，月免1000次）"),
                ),
                runtime_key="web_search_chat_provider"),
        Setting("DEEPSEEK_PAID_ENABLED", "bool", False,
                "明确允许普通聊天使用官方DeepSeek凭据收费搜索：每轮最多1次，成功请求按文档估算$0.00075；"
                "与聊天token预算分开。默认关闭，无自动重试或切换；不启用远端Fetch。",
                runtime_key="web_search_deepseek_paid"),
        Setting("DEEPSEEK_API_KEY", "password", "",
                "独立 DeepSeek Search API Key（填后主聊天用任意模型均可单独调用 DeepSeek Search；留空则仅在主模型为官方 DeepSeek 时复用主 Key）",
                env="DEEPSEEK_SEARCH_API_KEY", runtime_key="web_search_deepseek_api_key"),
        Setting("TAVILY_API_KEY", "password", "",
                "可选 Tavily Search API Key（免费额度约 1000 次/月）",
                env="TAVILY_API_KEY", runtime_key="web_search_tavily_api_key"),
        Setting("ALLOW_PROXY", "bool", False,
                "免 Key 搜索（DuckDuckGo）允许走本机系统代理",
                env="WEB_SEARCH_ALLOW_PROXY", runtime_key="web_search_allow_proxy"),
        Setting("SELF_TRIGGER", "bool", True,
                "允许聊天模型遇到知识盲区或追问时自主举手查一次（每轮最多 1 次）",
                env="WEB_SEARCH_SELF_TRIGGER", runtime_key="web_search_self_trigger"),
        Setting("MAX_RESULTS", "number", 5, "最多显示几条结果", env="WEB_SEARCH_MAX_RESULTS"),
    ],
    enabled=lambda: FEATURE.setting("ENABLED"),
)


@FEATURE.on_message
async def handle(ctx) -> None:
    query = (_CMD.match(ctx.text).group(1) if _CMD.match(ctx.text) else "").strip()
    if not query:
        await ctx.finish("想搜什么？例如：搜索网页 小米 MiMo 语音 API")
    try:
        rows = await websearch.search(query, int(FEATURE.setting("MAX_RESULTS")))
    except Exception as e:  # noqa: BLE001
        logger.warning("网页搜索失败: {}", e)
        await ctx.finish("网页搜索暂时没回，过一会儿再试。")
    if not rows:
        await ctx.finish("没搜到合适的结果。换个关键词试试？")
    lines = ["我先翻到这些："]
    for i, row in enumerate(rows, 1):
        lines.append(f"{i}. {row['title']}\n{row['url']}"
                     + ("\n　" + row["snippet"] if row.get("snippet") else ""))
    await ctx.finish("\n".join(lines))
