import unittest

from core.chat_service import ChatRequest, ChatService


class ChatServiceTests(unittest.IsolatedAsyncioTestCase):
    async def test_forwards_text_context_and_preserves_raw_control_markers(self):
        calls = []

        async def model_call(*args, **kwargs):
            calls.append((args, kwargs))
            return "先这样。[表情: 开心]"

        service = ChatService(model_call)
        request = ChatRequest(
            channel="qq_group",
            conversation_id="group:123:user:456",
            actor_id="456",
            text="你好",
            history=({"role": "user", "content": "早"},),
            system="角色提示词",
            mode="hybrid",
        )

        result = await service.generate(request)

        self.assertEqual(result.content, "先这样。[表情: 开心]")
        self.assertEqual(result.channel, "qq_group")
        self.assertEqual(result.conversation_id, "group:123:user:456")
        self.assertEqual(calls, [(
            ([{"role": "user", "content": "早"}], "你好", None),
            {"system": "角色提示词"},
        )])

    async def test_forwards_images_without_changing_channel_output_contract(self):
        calls = []

        async def model_call(*args, **kwargs):
            calls.append((args, kwargs))
            return "看到了，是只蓝鲸。"

        service = ChatService(model_call)
        request = ChatRequest(
            channel="desktop",
            conversation_id="desktop:local-user",
            actor_id="local-user",
            text="这是什么？",
            image_urls=("https://example.invalid/image.png",),
        )

        result = await service.generate(request)

        self.assertEqual(result.content, "看到了，是只蓝鲸。")
        self.assertEqual(calls[0][0], ([], "这是什么？", ["https://example.invalid/image.png"]))


if __name__ == "__main__":
    unittest.main()
