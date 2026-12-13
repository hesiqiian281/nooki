"""Literal fallback only: owned text and fake QQ sends, never execute code."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import config, qqfmt, send

FLAT = (
    '浅拷贝。```python a = [[1]];  b = a.copy(); text = "**literal**"```深拷贝。',
    '~~~python x = "**literal**"~~~ 后续解释',
    '```python x = 1```',
    '说明\r\n```python x = 1```\r\n结论',
    '```py\n    value = 1\n```\n接下来 ```py value = 2```',
)


class LiteralFallbackTests(unittest.TestCase):
    def test_malformed_inline_fences_preserve_the_whole_original_in_both_format_modes(self):
        for text in FLAT:
            for formatter in (qqfmt.to_qq, qqfmt.code_to_qq):
                with self.subTest(text=text, formatter=formatter.__name__):
                    self.assertEqual(formatter(text), text)

    def test_fence_like_strings_inside_valid_code_remain_code_not_a_fallback(self):
        code = '    value = "``` ~~ **literal**"\n\n'
        self.assertEqual(qqfmt.to_qq('**说明**\n```py\n' + code + '```'), '说明\n' + code)


class LiteralDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_private_and_group_send_literal_flat_text_once_without_repair_or_split(self):
        group = send.GroupMessageEvent.model_construct(message_id=1, group_id=2, user_id=3)
        for event in (SimpleNamespace(), group):
            for plain in (True, False):
                for text in FLAT:
                    bot = SimpleNamespace(send=AsyncMock())
                    with (patch.object(config, 'QQ_PLAIN_FORMAT', plain),
                          patch.object(config, 'MAX_REPLY_LEN', 4000),
                          patch.object(send, '_human_bool', return_value=False)):
                        result = await send.send_text(bot, event, text, mode='hybrid')
                    self.assertEqual(bot.send.await_count, 1)
                    self.assertEqual(bot.send.call_args.args[1].extract_plain_text(), text)
                    self.assertEqual(result.delivered_text, text)
                    self.assertTrue(result.complete)
