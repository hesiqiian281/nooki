import os
import unittest
from unittest.mock import patch

from core import adminauth


class DesktopConsoleAuthTests(unittest.TestCase):
    def test_per_launch_desktop_bearer_token_is_accepted(self):
        with patch.dict(os.environ, {"DESKTOP_APP_TOKEN": "current-run-token"}):
            self.assertTrue(adminauth.desktop_authorized("Bearer current-run-token"))

    def test_missing_or_invalid_desktop_bearer_token_is_rejected(self):
        with patch.dict(os.environ, {"DESKTOP_APP_TOKEN": "current-run-token"}):
            for header in ("", "Bearer", "Basic current-run-token",
                           "Bearer previous-run-token", "Bearer current-run-token ",
                           "Bearer 非ASCII令牌"):
                with self.subTest(header=header):
                    self.assertFalse(adminauth.desktop_authorized(header))

    def test_no_configured_app_token_never_bypasses_console_login(self):
        with patch.dict(os.environ, {"DESKTOP_APP_TOKEN": ""}):
            self.assertFalse(adminauth.desktop_authorized("Bearer current-run-token"))


if __name__ == "__main__":
    unittest.main()
