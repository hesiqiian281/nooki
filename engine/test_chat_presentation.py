"""Synthetic replies and owned temporary stores; never a real model/QQ call."""
import asyncio
import importlib
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import nonebot
from core import chat_presentation as presentation, chatlog, config, prompt, send
from core.chat_service import ChatResponse
from test_desktop_memory import MemoryFixture
from test_desktop_relation import Request, A, B, SCOPE

TEXT = "终于下课啦。\n\n先缓一缓，今天课很满吗？"


class ParagraphTests(unittest.TestCase):
    def test_desktop_sentence_split_preserves_every_character_and_work_stays_whole(self):
        text = "这老师的进度也太快了吧，零基础的人根本就跟不上。刚听懂一点就让做题，谁能不累啊。"
        parts = presentation.desktop_messages(text)
        self.assertEqual(len(parts), 2)
        self.assertEqual("".join(parts), text)
        for value in (text, "解释：https://example.invalid/a。继续说明。", "```python\nprint('x')\n```", "1. 第一步。\n2. 第二步。"):
            self.assertEqual(presentation.desktop_messages(value, mode="work"), [value])
        self.assertEqual(presentation.desktop_messages("短句。另一句。"), ["短句。另一句。"])

    def test_batch_history_round_trip_and_invalid_lengths_fail_closed(self):
        parts = ["第一条\n内容", "第二条😀", "最后一条"]
        text = "\n\n".join(parts)
        self.assertEqual(presentation.user_batch(text, parts), parts)
        self.assertEqual(presentation.batch_history(text, presentation.batch_style(parts)), parts)
        for style in ("1,2", "3,4,5,6,7,8,9,10,11", None, "0,2", "-1,3"):
            self.assertEqual(presentation.batch_history(text, style), [])
        for value in (["a"], ["a", " b"], ["a", 2], ["x"] * 9):
            with self.assertRaises(ValueError): presentation.user_batch(text, value)
    def test_short_explicit_paragraphs_do_not_need_sixty_characters(self):
        self.assertLess(len(TEXT), 60)
        self.assertEqual(presentation.paragraph_messages(TEXT), TEXT.split("\n\n"))
        self.assertEqual(send._natural_chunks(TEXT), TEXT.split("\n\n"))

    def test_one_sentence_single_newlines_and_punctuation_are_not_artificially_split(self):
        for text in ("在呢。", "下课啦，辛苦了。想先休息吗？", "第一句\n第二句", "嗯\n\n好的"):
            self.assertEqual(presentation.paragraph_messages(text), [text])

    def test_three_bubbles_limit_keeps_every_character(self):
        text = "\n\n".join(["第一件事情", "第二件事情", "第三件事情", "第四件事情", "第五件事情"])
        parts = presentation.paragraph_messages(text)
        self.assertEqual(len(parts), 3)
        self.assertEqual("\n\n".join(parts), text)

    def test_work_long_structured_code_urls_and_blank_noise_stay_intact(self):
        self.assertEqual(presentation.paragraph_messages(TEXT, mode="work"), [TEXT])
        for text in ("长" * 601 + "\n\n后段", "代码\n\n```js\nalert(1)\n```", "说明\n\n1. 第一步",
                     "说明\n\n- 项目", "说明\n\n| 表格 |", "说明\n\nhttps://example.invalid/a",
                     "第一句\n\n\n\n第二句", "第一句\r\n\r\n第二句"):
            self.assertEqual(presentation.paragraph_messages(text), [text])

    def test_explicit_paragraphs_split_up_to_600_while_single_paragraph_stays_280(self):
        p1 = "确实是 4060 在跑，而且左上角写着“65 fps / 无限制 fps”，连垂直同步都没开。"
        p2 = (
            "问题出在右边那几个数字：你是 2560×1600 的 2K 满分辨率在硬扛光影，而且这片全是大海，"
            "水面反射和体积云是最吃显卡的。更奇怪的是你 4060 的 GPU 使用率才 67%，都没跑满——八成是"
            "你笔记本自带的控制台（比如狂暴模式或者独显直连）没切到最高性能档，功耗被限制了，加上你玩的"
            "还是“秘法浪纪”整合包，Forge 一堆模组在后台抢你 i9 的单核性能。"
        )
        p3 = (
            "想提帧数最省事的就是去光影设置里把“渲染质量”或者“阴影质量”从 1x 调低到 0.7x 左右，"
            "肉眼几乎看不出区别，帧数能直接往上蹿一截；再顺手看一眼笔记本性能模式开没开满。"
        )
        reply = "\n\n".join((p1, p2, p3))
        self.assertGreater(len(reply), 280)
        self.assertLessEqual(len(reply), 600)
        self.assertEqual(presentation.paragraph_messages(reply, mode="hybrid"), [p1, p2, p3])
        self.assertEqual(presentation.desktop_messages(reply, mode="hybrid"), [p1, p2, p3])
        self.assertEqual(presentation.history_parts(reply, "chat-v2"), [p1, p2, p3])

        four = "\n\n".join(["第" + str(i) + "段：" + "聊" * 105 for i in range(1, 5)])
        self.assertGreater(len(four), 400)
        self.assertLessEqual(len(four), 600)
        merged = presentation.paragraph_messages(four, mode="hybrid")
        self.assertEqual(len(merged), 3)
        self.assertEqual("\n\n".join(merged), four)

        single_long = "这句很长。" * 56 + "多"
        self.assertEqual(len(single_long), 281)
        self.assertEqual(presentation.desktop_messages(single_long, mode="hybrid"), [single_long])

        # Multi-paragraph chat reply ending with an explicitly requested source URL still splits naturally
        with_url = "搜了一圈，确实没找到什么新模型。\n\n除了早期那个旧向量模型，大厂最近压根没发这号代号。\n\nhttps://example.invalid/source"
        self.assertEqual(
            presentation.desktop_messages(with_url, mode="hybrid"),
            ["搜了一圈，确实没找到什么新模型。", "除了早期那个旧向量模型，大厂最近压根没发这号代号。", "https://example.invalid/source"],
        )

    def test_persisted_style_never_replaces_original_visible_text(self):
        for style in (None, "text", ["篡改", "内容"], [TEXT], [1, 2]):
            self.assertEqual(presentation.history_parts(TEXT, style), [TEXT])
        self.assertEqual(presentation.history_parts(TEXT, "paragraph-v1"), TEXT.split("\n\n"))

    def test_private_non_work_prompt_only_and_style_gate_stays_last(self):
        with patch.object(prompt.memes, "tags", return_value=[]):
            for mode in ("work", "companion", "hybrid"):
                for group in (False, True):
                    system = prompt.system_prompt(mode=mode, is_group=group, desktop=True, persona_text="")
                    self.assertEqual(prompt._CHAT_RHYTHM_GUIDE in system, mode != "work" and not group)
                    self.assertTrue(system.endswith(prompt._STYLE_GATE))

    def test_vision_file_citation_artifacts_are_scrubbed_before_bubble_split(self):
        from core import reply as reply_protocol
        raw = (
            "有自己的想法反而是好事，老师最怕千篇一律的模板词1. file.jpg\n2. file.jpg。\n\n"
            "把大白话收一收就挺好1. file.jpg\n2. file.jpg。"
        )
        cleaned = reply_protocol.strip_for_display(raw)
        self.assertEqual(cleaned, "有自己的想法反而是好事，老师最怕千篇一律的模板词。\n\n把大白话收一收就挺好。")
        parts = presentation.desktop_messages(cleaned, mode="hybrid")
        self.assertEqual(len(parts), 2)
        self.assertEqual(parts, cleaned.split("\n\n"))

        four_pics = "这种交互式学习效率极高1. file.jpg\n2. file.jpg\n3. file.jpg\n4. file.jpg。"
        self.assertEqual(reply_protocol.strip_for_display(four_pics), "这种交互式学习效率极高。")

        # Legitimate prose and fenced code blocks stay untouched.
        prose = "请把 file.jpg 放到桌面后再试试。"
        self.assertEqual(reply_protocol.strip_for_display(prose), prose)
        fenced = "```text\n1. file.jpg\n2. file.jpg\n```"
        self.assertEqual(reply_protocol.strip_for_display(fenced), fenced)

    def test_desktop_prompt_slims_noise_and_extracts_free_text_voice_anchor(self):
        from core import personas
        snap = {
            "name": "鲸鱼娘",
            "text": (
                "# 角色设定\n你自称「本鲸」，叫对方「主人」。\n你懒，但不笨；真需要看清楚时你比谁都清醒。\n\n"
                "# 说话示例\n主人：早饭吃啥好\n鲸鱼娘：米饭。别问，问就是米饭\n\n"
                "主人：团员评定能写专科志愿时长吗\n鲸鱼娘：能写，200多小时都是你自己跑出来的，先看一眼表头年份。"
            ),
        }
        casual = prompt.system_prompt(
            mode="hybrid", desktop=True,
            trigger_text="在团员评定可以写我之前在专科的事迹吗",
            persona_snapshot=snap,
        )
        self.assertNotIn(prompt._SOCIAL_EXAMPLES, casual)
        self.assertNotIn(prompt._VISUAL_CONTEXT_GUIDE, casual)
        self.assertNotIn(prompt._REWRITE_VOICE_GUIDE, casual)
        self.assertTrue(casual.endswith(prompt._STYLE_GATE))

        rewrite = prompt.system_prompt(
            mode="hybrid", desktop=True,
            trigger_text="帮我润色一下这份结课报告",
            persona_snapshot=snap, has_media=True,
        )
        self.assertIn(prompt._REWRITE_VOICE_GUIDE, rewrite)
        self.assertIn(prompt._VISUAL_CONTEXT_GUIDE, rewrite)

        anchor = personas.desktop_voice_anchor("", "在团员评定可以写专科志愿时长吗", persona_snapshot=snap)
        self.assertIn("鲸鱼娘", anchor)
        self.assertIn("200多小时", anchor)


class PrivateDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def deliver(self, bot, text=TEXT):
        with (patch.object(config, "QQ_PLAIN_FORMAT", False),
              patch.object(send, "_human_bool", return_value=False)):
            return await send.send_text(bot, SimpleNamespace(), text)

    async def test_private_delivers_two_short_messages_not_two_model_turns(self):
        bot = SimpleNamespace(send=AsyncMock())
        result = await self.deliver(bot)
        self.assertEqual(bot.send.await_count, 2)
        self.assertEqual([str(call.args[1]) for call in bot.send.await_args_list], TEXT.split("\n\n"))
        self.assertTrue(result.complete)

    async def test_second_send_failure_reports_only_delivered_part_without_retry(self):
        bot = SimpleNamespace(send=AsyncMock(side_effect=[None, RuntimeError("owned failure")]))
        result = await self.deliver(bot)
        self.assertEqual(bot.send.await_count, 2)
        self.assertFalse(result.complete)
        self.assertEqual(result.delivered_text, TEXT.split("\n\n")[0])

    async def test_cancellation_does_not_continue_remaining_sends(self):
        bot = SimpleNamespace(send=AsyncMock(side_effect=asyncio.CancelledError()))
        with self.assertRaises(asyncio.CancelledError):
            await self.deliver(bot)
        self.assertEqual(bot.send.await_count, 1)

    async def test_group_short_paragraphs_share_private_presentation_when_enabled(self):
        self.assertEqual(send._natural_chunks(TEXT, group=True), TEXT.split("\n\n"))
        self.assertEqual(send._natural_chunks(TEXT, group=True, mode="work"), [TEXT])

    async def test_formatting_code_does_not_turn_it_into_short_chat_bubbles(self):
        text = "示例代码\n\n```python\nprint('owned')\n```"
        bot = SimpleNamespace(send=AsyncMock())
        with (patch.object(config, "QQ_PLAIN_FORMAT", True),
              patch.object(send, "_human_bool", return_value=False)):
            result = await send.send_text(bot, SimpleNamespace(), text)
        self.assertEqual(bot.send.await_count, 1)
        self.assertTrue(result.complete)


class DesktopPresentationTests(MemoryFixture, unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.app = importlib.import_module("plugins.desktop_app")

    def setUp(self):
        super().setUp()
        self.stack.enter_context(patch.object(self.app, "_APP_TOKEN", "test-token"))
        self.stack.enter_context(patch.object(self.app.clock, "context", return_value="owned context"))
        self.stack.enter_context(patch.object(self.app.chat_compaction, "schedule_if_needed"))
        self.generate = AsyncMock(return_value=ChatResponse(TEXT, "desktop", SCOPE))
        self.stack.enter_context(patch.object(self.app, "_CHAT_SERVICE", SimpleNamespace(generate=self.generate)))

    def request(self, **overrides):
        return Request({"text": "下课了，好累", "persona_id": A, "mode": "hybrid", "request_id": "bubbles-1", **overrides})

    async def test_batch_is_one_generation_with_exact_original_history(self):
        parts = ["刚刚下课", "老师讲得好快", "我根本跟不上"]
        result = await self.app._send_chat(self.request(text="\n\n".join(parts), user_parts=parts))
        self.assertEqual(result["text"], TEXT)
        self.generate.assert_awaited_once()
        rows = self.app._history_messages(SCOPE)
        self.assertEqual(rows[0]["content"], "\n\n".join(parts))
        self.assertEqual(rows[0]["user_parts"], parts)
        self.assertEqual(len(rows), 2)

    async def test_batch_boundary_is_part_of_idempotency_and_invalid_batch_never_generates(self):
        text = "a\n\nb\n\nc"
        await self.app._send_chat(self.request(text=text, user_parts=["a", "b\n\nc"]))
        conflict = await self.app._send_chat(self.request(text=text, user_parts=["a\n\nb", "c"]))
        self.assertEqual(conflict.status_code, 409)
        invalid = await self.app._send_chat(self.request(request_id="invalid-batch", text="a\n\nb", user_parts=["a", "changed"]))
        self.assertEqual(invalid.status_code, 400)
        self.generate.assert_awaited_once()

    async def test_response_retry_and_history_share_one_reply_and_one_generation(self):
        first = await self.app._send_chat(self.request())
        second = await self.app._send_chat(self.request())
        self.assertEqual(first, second)
        self.generate.assert_awaited_once()
        self.assertEqual(first["text"], TEXT)
        self.assertEqual(first["reply_parts"], TEXT.split("\n\n"))
        rows = self.app._history_messages(SCOPE)
        self.assertEqual([row["role"] for row in rows], ["user", "assistant"])
        self.assertEqual(rows[-1]["reply_parts"], first["reply_parts"])
        self.assertEqual(rows[-1]["message_id"], first["message_id"])

    async def test_work_keeps_single_reply_and_no_presentation_metadata(self):
        result = await self.app._send_chat(self.request(mode="work"))
        self.assertNotIn("reply_parts", result)
        self.assertNotIn("reply_parts", self.app._history_messages(SCOPE)[-1])

    async def test_disconnected_reply_is_not_committed_as_bubbles(self):
        request = Request(self.request().body, disconnected=True)
        result = await self.app._send_chat(request)
        self.assertEqual(result.status_code, 499)
        self.assertEqual(self.app._history_messages(SCOPE), [])

    async def test_other_persona_history_does_not_gain_bubbles_from_this_persona(self):
        await self.app._send_chat(self.request())
        other = f"desktop:local-user:persona:{B}"
        self.assertEqual(self.app._history_messages(other), [])

    def test_invalid_old_history_metadata_cannot_change_visible_reply(self):
        chatlog.append(SCOPE, "assistant", TEXT, meta={"desktop_message_id": "owned", "desktop_reply_parts": ["错", "内容"]})
        rows = self.app._history_messages(SCOPE)
        self.assertEqual(rows[-1]["content"], TEXT)
        self.assertNotIn("reply_parts", rows[-1])


if __name__ == "__main__":
    unittest.main()
