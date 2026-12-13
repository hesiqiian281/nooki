"""Owned code text only; never execute model/user code or send to real QQ."""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from core import config, qqfmt, send

CODE = 'def count(values):\n    result = {}\n    for value in values:\n        result[value] = result.get(value, 0) + 1\n    return result\n'


class CodeFormatTests(unittest.TestCase):
    def test_indented_fences_preserve_body_in_both_qq_format_modes(self):
        body = '    def owned():\n\treturn "**literal** <br>"\n\n'
        for indent in ('    ', '\t', '        '):
            text = '说明\n' + indent + '```python\n' + body + indent + '```\n结束'
            for formatter in (qqfmt.to_qq, qqfmt.code_to_qq):
                with self.subTest(indent=repr(indent), formatter=formatter.__name__):
                    self.assertEqual(formatter(text), '说明\n' + body + '结束')

    def test_plain_formatter_preserves_code_whitespace_and_markdown_literals(self):
        code = '    text = "**literal** | <br> __name__"\n\treturn text\n\n\n'
        formatted = qqfmt.to_qq('**示例**\n```python\n' + code + '```\n结尾')
        self.assertEqual(formatted, '示例\n' + code + '结尾')

    def test_non_plain_code_conversion_changes_only_fence_lines(self):
        text = '**说明**\n~~~~python\n' + CODE + '~~~~\n**结束**'
        self.assertEqual(qqfmt.code_to_qq(text), '**说明**\n' + CODE + '**结束**')

    def test_mixed_or_shorter_fence_is_literal_and_unclosed_body_is_preserved(self):
        for marker, middle in [('````', '```'), ('~~~~', '~~~'), ('```', '~~~')]:
            code = '  print("owned")\n' + middle + '\n    next_line'
            text = marker + 'python\n' + code
            self.assertEqual(qqfmt.to_qq(text), code)

    def test_ordinary_markdown_keeps_existing_format_and_inline_backticks(self):
        self.assertEqual(qqfmt.to_qq('# 标题\n- **文字**\n`value`'), '【标题】\n· 文字\nvalue')
        self.assertEqual(qqfmt.code_to_qq('普通 `value` 和 **文字**'), '普通 `value` 和 **文字**')

    def test_hard_limit_never_removes_leading_indentation_or_reorders_bytes(self):
        code = '    first\n\tsecond\n\n    last\n'
        chunks = send.split_text(code, 9, preserve_whitespace=True)
        self.assertEqual(''.join(chunks), code)
        self.assertTrue(all(0 < len(part) <= 9 for part in chunks))

    def test_legacy_unfenced_examples_use_existing_code_guard_without_cleaning(self):
        text = '旧回复中的代码\n' + CODE.replace('result = {}', 'result = {"**key**": 0}')
        self.assertEqual(qqfmt.to_qq(text), text)

    def test_two_blocks_and_surrounding_table_do_not_reinterpret_code_as_markdown(self):
        text = '# 结果\n| 项 | 值 |\n| --- | --- |\n| A | B |\n\n```py\n    x = "| A | B |"\n```\n\n~~~js\n  const t = "**x**";\n~~~'
        value = qqfmt.to_qq(text)
        self.assertIn('【结果】\n· A｜值：B', value)
        self.assertIn('    x = "| A | B |"\n', value)
        self.assertTrue(value.endswith('  const t = "**x**";\n'))


class CodeDeliveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_private_and_group_keep_code_in_one_send_with_either_format_setting(self):
        group = send.GroupMessageEvent.model_construct(message_id=1, group_id=2, user_id=3)
        for event in (SimpleNamespace(), group):
            for plain in (True, False):
                with self.subTest(group=isinstance(event, send.GroupMessageEvent), plain=plain):
                    bot = SimpleNamespace(send=AsyncMock())
                    text = '示例\n```python\n' + CODE + '```\n说明'
                    expected = '示例\n' + CODE + '说明'
                    with (patch.object(config, 'QQ_PLAIN_FORMAT', plain),
                          patch.object(config, 'MAX_REPLY_LEN', 4000),
                          patch.object(send, '_human_bool', return_value=False)):
                        result = await send.send_text(bot, event, text, mode='hybrid')
                        self.assertEqual(send.qq_text(text).extract_plain_text(), expected)
                    self.assertEqual(bot.send.await_count, 1)
                    self.assertEqual(bot.send.call_args.args[1].extract_plain_text(), expected)
                    self.assertEqual(result.delivered_text, expected)
                    self.assertTrue(result.complete)

    async def test_failed_code_send_has_no_retry(self):
        bot = SimpleNamespace(send=AsyncMock(side_effect=RuntimeError('owned send failure')))
        with (patch.object(config, 'QQ_PLAIN_FORMAT', False),
              patch.object(send, '_human_bool', return_value=False)):
            with self.assertRaises(RuntimeError):
                await send.send_text(bot, SimpleNamespace(), '```py\n' + CODE + '```')
        self.assertEqual(bot.send.await_count, 1)

    async def test_code_send_cancellation_propagates_without_retry(self):
        import asyncio
        bot = SimpleNamespace(send=AsyncMock(side_effect=asyncio.CancelledError()))
        with (patch.object(config, 'QQ_PLAIN_FORMAT', True),
              patch.object(send, '_human_bool', return_value=False)):
            with self.assertRaises(asyncio.CancelledError):
                await send.send_text(bot, SimpleNamespace(), '```py\n' + CODE + '```')
        self.assertEqual(bot.send.await_count, 1)
