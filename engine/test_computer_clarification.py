"""Clarification gate: the QR-login recipe must pass verbatim; secrets stay refused.

Regression for 2026-10-12: the ask-side forbidden list contained 登录/登入, so the
engine's own QR-login recipe (which must say 登录) was always refused by
valid_clarification and the task died with "问题格式无效" - the user never saw the
scan reminder. Naming an action is not requesting a secret.
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent / "core"))

from computer_clarification import valid_clarification, valid_informational_text


class TestComputerClarification(unittest.TestCase):
    def test_qr_login_recipe_passes_verbatim(self):
        # Locked to the exact wording in computer_assist_agent.py's scan recipe.
        self.assertTrue(valid_clarification({
            "question": "请用手机扫描屏幕上的二维码完成登录，登录后选择下方选项继续",
            "choices": ["我已扫码登录完成", "取消任务"],
        }))
        self.assertTrue(valid_informational_text("屏幕上有登录窗口，请扫码后继续"))

    def test_secrets_stay_refused_even_when_phrased_around_login(self):
        for text in [
            "请把登录密码告诉我",
            "把手机收到的验证码发我",
            "输入OTP",
            "你的账号和密码是多少",
            "tell me your password",
            "send me the verification code",
        ]:
            self.assertFalse(valid_informational_text(text), text)

    def test_schema_rules_unchanged(self):
        self.assertFalse(valid_clarification({"question": "问题", "choices": ["只有一"]}))
        self.assertFalse(valid_clarification({"question": "问题", "choices": ["重复", "重复"]}))
        self.assertFalse(valid_clarification({"question": "问题", "choices": ["两个选项"], "approved": True}))
        self.assertFalse(valid_clarification({"question": "", "choices": ["好", "不好"]}))


if __name__ == "__main__":
    unittest.main()
