"""Tests for core.surf: parsers, topic/memory scoring, token-saving comment cache,
idle autonomous surfing -> life recording, and desktop_app history surf_card projection.
"""
from __future__ import annotations

import asyncio
from datetime import datetime
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

ENGINE_DIR = Path(__file__).resolve().parent
if str(ENGINE_DIR) not in sys.path:
    sys.path.insert(0, str(ENGINE_DIR))


class SurfTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.data_dir = Path(self._tmp.name)
        from core import feed, life, memory, personas, surf

        self.surf = surf
        self.life = life
        self.memory = memory
        self.personas = personas
        self.feed = feed

        self._orig_surf_file = surf.FILE
        self._orig_life_file = life.FILE
        self._orig_mem_file = memory.FILE
        self._orig_personas_file = personas.FILE
        self._orig_feed_file = feed.FILE

        surf.FILE = self.data_dir / "surf.json"
        life.FILE = self.data_dir / "life.json"
        memory.FILE = self.data_dir / "memory.json"
        personas.FILE = self.data_dir / "personas.json"
        feed.FILE = self.data_dir / "feed.json"
        surf.reload()
        life.reset_runtime_cache()
        feed.reload()

    def tearDown(self) -> None:
        self.surf.FILE = self._orig_surf_file
        self.life.FILE = self._orig_life_file
        self.memory.FILE = self._orig_mem_file
        self.personas.FILE = self._orig_personas_file
        self.feed.FILE = self._orig_feed_file
        self.surf.reload()
        self.life.reset_runtime_cache()
        self.feed.reload()
        self._tmp.cleanup()

    def test_parsers_and_deduplication(self):
        rss_xml = """<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel><title>Test</title>
          <item>
            <title>DeepSeek R2 发布说明</title>
            <link>https://example.com/post/1?utm_source=weibo</link>
            <description><![CDATA[<p>全新推理模型支持本地部署。</p>]]></description>
            <pubDate>Fri, 05 Dec 2026 09:00:00 +0800</pubDate>
          </item>
        </channel></rss>"""
        atom_xml = """<feed xmlns="http://www.w3.org/2005/Atom">
          <entry>
            <title>Electron 44 性能实测</title>
            <link rel="alternate" href="https://example.com/atom/2"/>
            <summary>内存占用下降 20%</summary>
            <updated>2026-12-05T08:30:00+08:00</updated>
          </entry>
        </feed>"""
        src_rss = {"id": "sspai", "name": "少数派", "badge": "派", "tone": "rose", "topics": ["tech"]}
        r_items = self.surf.parse_rss_or_atom(rss_xml, src_rss)
        a_items = self.surf.parse_rss_or_atom(atom_xml, src_rss)
        self.assertEqual(len(r_items), 1)
        self.assertEqual(r_items[0]["url"], "https://example.com/post/1")
        self.assertIn("全新推理模型", r_items[0]["summary"])
        self.assertEqual(len(a_items), 1)
        self.assertEqual(a_items[0]["title"], "Electron 44 性能实测")

        v2 = self.surf.parse_v2ex_json(
            [{"id": 1001, "title": "本地 Agent 讨论", "url": "https://www.v2ex.com/t/1001", "content": "MCP 好用", "node": {"title": "分享发现"}}],
            {"id": "v2ex", "name": "V2EX", "badge": "V2", "tone": "slate", "topics": ["dev"]},
        )
        hn = self.surf.parse_hn_json(
            {"hits": [{"objectID": "99", "title": "Rust compiler optimization", "url": "https://rust-lang.org", "points": 210, "num_comments": 45}]},
            {"id": "hn", "name": "HN", "badge": "HN", "tone": "orange", "topics": ["dev"]},
        )
        bili = self.surf.parse_bilibili_json(
            {"data": {"list": [{"bvid": "BV1xx", "title": "像素小屋开源项目推荐", "owner": {"name": "UP主"}, "tname": "科技", "desc": "人机共居"}]}},
            {"id": "bilibili_hot", "name": "B站", "badge": "B站", "tone": "pink", "topics": ["hot"]},
        )
        self.assertEqual(len(v2), 1)
        self.assertIn("[分享发现]", v2[0]["summary"])
        self.assertEqual(len(hn), 1)
        self.assertIn("210 赞", hn[0]["summary"])
        self.assertEqual(len(bili), 1)
        self.assertEqual(bili[0]["url"], "https://www.bilibili.com/video/BV1xx")

    def test_custom_topics_keywords_and_memory_scoring(self):
        self.surf.update_settings({
            "topics": ["acg"],
            "sources": ["ithome", "gcores"],
            "custom_keywords": ["像素小屋"],
            "use_memory_interests": True,
        })
        item = {
            "id": "s_1",
            "title": "这个像素小屋 MCP 项目很有意思",
            "summary": "独立游戏与 AI 伴侣结合",
            "source_topics": ["acg"],
            "published_ts": datetime(2026, 12, 5, 10, 0).timestamp(),
        }
        s_cfg = self.surf._load()["settings"]
        sc, matched_topics, label = self.surf.score_item(
            item, s_cfg, memory_keywords=["智能体"], now_ts=datetime(2026, 12, 5, 10, 30).timestamp(),
        )
        self.assertGreater(sc, 7.0)
        self.assertIn("acg", matched_topics)
        self.assertIn("像素小屋", label)

        item_mem = {
            "id": "s_2",
            "title": "DeepSeek 与本地知识库联动测试",
            "summary": "分享个人工作流",
            "source_topics": ["tech"],
            "published_ts": datetime(2026, 12, 5, 10, 0).timestamp(),
        }
        _, _, mem_label = self.surf.score_item(
            item_mem, s_cfg, memory_keywords=["知识库"], now_ts=datetime(2026, 12, 5, 10, 30).timestamp(),
        )
        self.assertEqual(mem_label, "结合你的记忆 · 知识库")

    def test_refresh_ondemand_comment_cache_and_idle_surf_flow(self):
        rss_payload = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Cognition Release Notes</title>
            <link>https://example.com/cognition-1</link>
            <description>AI software engineer agent update</description>
            <pubDate>Sat, 05 Dec 2026 10:00:00 +0800</pubDate>
          </item>
          <item>
            <title>Muse Charm OLED Wearable</title>
            <link>https://example.com/muse-2</link>
            <description>2 inch OLED device for personal AI companion</description>
            <pubDate>Sat, 05 Dec 2026 09:30:00 +0800</pubDate>
          </item>
        </channel></rss>"""

        async def fake_fetch(url: str):
            return 200, "application/rss+xml", rss_payload

        self.surf.update_settings({"sources": ["ithome"], "topics": ["ai", "hardware"]})
        ref_res = asyncio.run(self.surf.refresh_feed(scope="desktop:local-user", fetcher=fake_fetch, now_ts=datetime(2026, 12, 5, 10, 15).timestamp()))
        self.assertTrue(ref_res["ok"])
        self.assertEqual(ref_res["new_count"], 2)

        view = self.surf.get_feed_view(now_dt=datetime(2026, 12, 5, 10, 20))
        self.assertEqual(len(view["items"]), 2)
        first_id = view["items"][0]["id"]

        # List refresh consumes 0 LLM calls; comment_item caches after first call
        model_calls = []

        async def fake_model(messages):
            model_calls.append(messages)
            return "估值听起来就像中奖后的笑容，先看看能不能落地再说。"

        c1 = asyncio.run(self.surf.comment_item(first_id, model_call=fake_model, now_ts=datetime(2026, 12, 5, 10, 25).timestamp()))
        c2 = asyncio.run(self.surf.comment_item(first_id, model_call=fake_model, now_ts=datetime(2026, 12, 5, 10, 26).timestamp()))
        self.assertTrue(c1["ok"])
        self.assertFalse(c1["cached"])
        self.assertTrue(c2["ok"])
        self.assertTrue(c2["cached"])
        self.assertEqual(len(model_calls), 1)

        # Event is recorded into life ("她的一天")
        life_row = self.life.get(datetime.now().strftime("%Y-%m-%d"))
        self.assertTrue(any(ev.get("source") == "surf" for ev in life_row.get("events", [])))

        # Quiet hours should skip non-forced idle surf
        self.surf.update_settings({"quiet_hours": "00:00-08:00"})
        quiet_res = asyncio.run(self.surf.idle_surf_tick(
            now_dt=datetime(2026, 12, 5, 3, 0),
            fetcher=fake_fetch,
            model_call=fake_model,
        ))
        self.assertEqual(quiet_res["action"], "skip")
        self.assertEqual(quiet_res["reason"], "quiet_hours")

        # Daytime idle tick picks the second un-commented item and emits a surf_card
        day_res = asyncio.run(self.surf.idle_surf_tick(
            now_dt=datetime(2026, 12, 5, 11, 0),
            fetcher=fake_fetch,
            model_call=fake_model,
        ))
        self.assertEqual(day_res["action"], "shared")
        self.assertIn("surf_card", day_res)
        self.assertNotEqual(day_res["surf_card"]["item_id"], first_id)

        # Subsequent tick within cooldown skips
        cd_res = asyncio.run(self.surf.idle_surf_tick(
            now_dt=datetime(2026, 12, 5, 11, 10),
            fetcher=fake_fetch,
            model_call=fake_model,
        ))
        self.assertEqual(cd_res["action"], "skip")
        self.assertEqual(cd_res["reason"], "cooldown")

    def test_history_messages_projects_desktop_surf_card(self):
        import nonebot
        from core import chatlog

        try:
            nonebot.get_driver()
        except ValueError:
            nonebot.init()
        from plugins import desktop_app

        card = {
            "item_id": "s_abc123",
            "title": "Muse Charm 发布",
            "source_name": "IT之家",
            "source_badge": "IT",
            "match_label": "你关注数码硬件",
            "url": "https://example.com/muse",
        }
        fake_rows = [{
            "role": "assistant",
            "content": "刚看到个小设备很有意思",
            "ts": 1700000000.0,
            "position": 0,
            "meta": {
                "desktop_message_id": "m_surf_1",
                "desktop_surf_card": json.dumps(card, ensure_ascii=False),
            },
        }]
        with patch.object(chatlog, "recent", return_value=fake_rows):
            msgs = desktop_app._history_messages("desktop:local-user")
        self.assertEqual(len(msgs), 1)
        self.assertEqual(msgs[0]["surf_card"]["item_id"], "s_abc123")
        self.assertEqual(msgs[0]["surf_card"]["url"], "https://example.com/muse")

    def test_check_surf_url_allows_tun_fake_ip_for_public_domain_and_blocks_lan(self):
        import socket

        with patch.object(
            socket,
            "getaddrinfo",
            return_value=[
                (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("198.18.0.147", 443)),
                (socket.AF_INET6, socket.SOCK_STREAM, 6, "", ("2001:2::8d", 443, 0, 0)),
            ],
        ):
            asyncio.run(self.surf._check_surf_url("https://www.ithome.com/rss/"))

        for bad_literal in ("http://198.18.0.147/", "http://127.0.0.1/", "http://localhost/", "http://router.local/"):
            with self.assertRaises(ValueError):
                asyncio.run(self.surf._check_surf_url(bad_literal))

        for bad_resolved in ("127.0.0.1", "192.168.1.1", "10.0.0.1", "100.64.0.1", "fe80::1"):
            with patch.object(
                socket,
                "getaddrinfo",
                return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", (bad_resolved, 443))],
            ):
                with self.assertRaises(ValueError):
                    asyncio.run(self.surf._check_surf_url("https://evil.example.com/rss"))

    def test_extract_clean_article_strips_nav_and_comments(self):
        html = """
        <html><body>
          <header><nav>首页 IT圈 最热 RSS订阅 投稿 登录</nav></header>
          <div class="post_content" id="paragraph">
            <p>第一段正文：微软宣布在最新工作流中采用新的代理调度器，显著降低开发延迟。</p>
            <p>第二段正文：实测显示大型项目的多文件重构耗时减少约四成，并支持本地调试。</p>
            <div class="comments" id="comments"><p>网友评论1：沙发！</p></div>
          </div>
          <footer>版权声明 沪ICP备</footer>
        </body></html>
        """
        cleaned = self.surf._extract_clean_article(html, limit=2600)
        self.assertIn("第一段正文", cleaned)
        self.assertIn("第二段正文", cleaned)
        self.assertIn("\n\n", cleaned)
        self.assertNotIn("RSS订阅", cleaned)
        self.assertNotIn("网友评论1", cleaned)
        self.assertNotIn("版权声明", cleaned)

    def test_summarize_item_caches_bullets(self):
        rss_payload = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Long Tech Article</title>
            <link>https://example.com/long-1</link>
            <description>Detailed report about AI hardware and battery life improvements.</description>
            <pubDate>Sat, 05 Dec 2026 11:00:00 +0800</pubDate>
          </item>
        </channel></rss>"""

        async def fake_fetch(url: str):
            return 200, "application/rss+xml", rss_payload

        asyncio.run(self.surf.refresh_feed(scope="desktop:local-user", fetcher=fake_fetch))
        item_id = self.surf.get_feed_view()["items"][0]["id"]
        calls = []

        async def fake_model(messages):
            calls.append(messages)
            return json.dumps({
                "takeaway": "AI 硬件续航显著提升。",
                "bullets": ["搭载低功耗协处理器", "日常续航达到 24 小时", "支持离线语音唤醒"],
            }, ensure_ascii=False)

        s1 = asyncio.run(self.surf.summarize_item(item_id, model_call=fake_model))
        s2 = asyncio.run(self.surf.summarize_item(item_id, model_call=fake_model))
        self.assertTrue(s1["ok"])
        self.assertFalse(s1["cached"])
        self.assertTrue(s2["ok"])
        self.assertTrue(s2["cached"])
        self.assertEqual(len(calls), 1)
        self.assertEqual(s1["ai_summary"]["takeaway"], "AI 硬件续航显著提升。")
        self.assertEqual(len(s1["ai_summary"]["bullets"]), 3)

    def test_netizen_comments_and_reply_thread_persistence(self):
        rss_payload = b"""<?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0"><channel>
          <item>
            <title>Open Source Agent Framework Update</title>
            <link>https://example.com/agent-update</link>
            <description>Summary of the new release with faster tool execution.</description>
            <pubDate>Sat, 05 Dec 2026 11:30:00 +0800</pubDate>
          </item>
        </channel></rss>"""

        comments_html = """<html><body><div class="comments" id="comments"><ul>
          <li><span class="author">路人甲</span><p>这个调度效率确实比之前稳多了</p></li>
          <li><span class="author">开发乙</span><p>期待支持更多本地模型后端</p></li>
          <li><span class="author">围观丙</span><p>文档更新也很及时而且很详细</p></li>
          <li><span class="author">路人丁</span><p>已经升级实测通过没有问题</p></li>
        </ul></div></body></html>""".encode("utf-8")

        async def fake_fetch(url: str):
            return 200, "application/rss+xml", rss_payload

        async def fake_article_fetch(url: str):
            return "text/html", "Release details for the agent framework update."

        async def fake_comment_fetch(url: str):
            return 200, "text/html", comments_html

        asyncio.run(self.surf.refresh_feed(scope="desktop:local-user", fetcher=fake_fetch))
        item_id = self.surf.get_feed_view()["items"][0]["id"]

        detail = asyncio.run(
            self.surf.get_item_detail(
                item_id,
                fetch_detail=True,
                fetcher=fake_article_fetch,
                comment_fetcher=fake_comment_fetch,
            )
        )
        self.assertTrue(detail["ok"])
        self.assertEqual(len(detail["item"]["netizen_comments"]), 4)
        self.assertTrue(detail["item"]["netizen_comments_fetched"])

        async def fake_comment_model(messages):
            return "热评区大家都在夸调度稳定，我先替你试个水。"

        c_res = asyncio.run(self.surf.comment_item(item_id, model_call=fake_comment_model))
        self.assertTrue(c_res["ok"])

        async def fake_reply_model(messages):
            return "核心改动主要在并发队列和上下文裁剪上，挺值得一试。"

        r_res = asyncio.run(self.surf.reply_thread(item_id, "@鲸鱼娘 值不值得升级？", model_call=fake_reply_model))
        self.assertTrue(r_res["ok"])
        thread_rows = r_res["item"]["thread"]
        self.assertEqual(len(thread_rows), 2)
        self.assertEqual(thread_rows[0]["kind"], "comment")
        self.assertEqual(thread_rows[1]["kind"], "chat")
        self.assertIn("核心改动", thread_rows[1]["reply_text"])

        feed_item = self.surf.get_feed_view()["items"][0]
        self.assertEqual(len(feed_item["thread"]), 2)
        self.assertEqual(feed_item["netizen_comment_count"], 4)

    def test_desktop_reminders_natural_fallback_format(self):
        from datetime import datetime
        from core import desktop_reminders

        text_ontime = desktop_reminders._natural_fallback("敷面膜", "今天 22:15", late=False)
        self.assertNotIn("⏰", text_ontime)
        self.assertNotIn("到点提醒", text_ontime)
        self.assertIn("敷面膜", text_ontime)

        text_late = desktop_reminders._natural_fallback("关灯睡觉", "每天 22:55", late=True)
        self.assertIn("关灯睡觉", text_late)
        self.assertIn("22:55", text_late)

        async def fake_model(messages):
            return "⏰ 到点提醒：快去敷面膜啦，别等脸干了才想起来。"

        composed = asyncio.run(
            desktop_reminders._compose_natural_reminder(
                "desktop:local-user",
                "",
                "敷面膜",
                "今天 22:15",
                late=False,
                now=datetime(2026, 12, 5, 22, 15),
                model_call=fake_model,
            )
        )
        self.assertFalse(composed.startswith("⏰"))
        self.assertNotIn("到点提醒：", composed)
        self.assertIn("敷面膜", composed)

        async def failing_model(messages):
            raise RuntimeError("offline")

        fell_back = asyncio.run(
            desktop_reminders._compose_natural_reminder(
                "desktop:local-user",
                "",
                "敷面膜",
                "今天 22:15",
                late=False,
                now=datetime(2026, 12, 5, 22, 15),
                model_call=failing_model,
            )
        )
        self.assertEqual(fell_back, text_ontime)


if __name__ == "__main__":
    unittest.main()
