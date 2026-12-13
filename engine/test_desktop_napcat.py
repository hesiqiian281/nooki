import importlib
import base64
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

import nonebot
from PIL import Image

from core import chatlog, config, napcat
from core.chat_service import ChatResponse


class _Request:
    def __init__(self, authorization=""):
        self.headers = {"authorization": authorization} if authorization else {}


class _JsonRequest(_Request):
    def __init__(self, body, authorization=""):
        super().__init__(authorization)
        self.body = body

    async def json(self):
        return self.body


class _RawRequest(_Request):
    def __init__(self, body, authorization="", headers=None):
        super().__init__(authorization)
        self.headers.update(headers or {})
        self.body_bytes = body

    async def body(self):
        return self.body_bytes


class NapCatDirectoryTests(unittest.TestCase):
    def test_default_uses_engine_local_napcat_folder(self):
        with patch.dict(os.environ, {"NAPCAT_DIR": ""}):
            self.assertEqual(napcat.config_directory(), config.PROJECT_ROOT / "napcat")

    def test_explicit_install_directory_is_used_without_copying(self):
        with tempfile.TemporaryDirectory() as directory:
            with patch.dict(os.environ, {"NAPCAT_DIR": directory}):
                self.assertEqual(napcat.config_directory(), Path(directory))

    def test_webui_reads_selected_install_settings(self):
        with tempfile.TemporaryDirectory() as directory:
            config_dir = Path(directory) / "config"
            config_dir.mkdir()
            (config_dir / "webui.json").write_text(
                json.dumps({"port": 6123, "token": "test-only-secret"}), encoding="utf-8"
            )
            with patch.dict(os.environ, {"NAPCAT_DIR": directory}):
                self.assertEqual(napcat.webui(), ("http://127.0.0.1:6123", "test-only-secret"))

    def test_webui_fallback_url_never_exposes_configured_token(self):
        with tempfile.TemporaryDirectory() as directory:
            config_dir = Path(directory) / "config"
            config_dir.mkdir()
            (config_dir / "webui.json").write_text(
                json.dumps({"port": 6123, "token": "test-only-secret"}), encoding="utf-8"
            )
            with patch.dict(os.environ, {"NAPCAT_DIR": directory}):
                self.assertEqual(napcat.login_url(), "http://127.0.0.1:6123/webui/")
                self.assertNotIn("test-only-secret", napcat.login_url())


class NapCatApiTests(unittest.IsolatedAsyncioTestCase):
    @classmethod
    def setUpClass(cls):
        nonebot.init()
        cls.desktop_app = importlib.import_module("plugins.desktop_app")

    async def test_computer_control_auth_generation_and_resume_require_new_decodable_image(self):
        app = self.desktop_app
        body = {"session_id": "a" * 48, "generation": 1, "operation": "pause"}
        with (patch.object(app, "_APP_TOKEN", "test-app-token"),
              patch.object(app.computer_assist_agent, "control_computer_assist", return_value=True) as control,
              patch.object(app.desktop_media, "prepare_uploads", new=AsyncMock(
                  return_value=[{"data_url": "data:image/jpeg;base64,new"}])) as prepare):
            self.assertEqual((await app._control_computer_assist(_JsonRequest(body))).status_code, 401)
            control.assert_not_called()
            auth = "Bearer test-app-token"
            self.assertEqual((await app._control_computer_assist(_JsonRequest({**body, "generation": True}, auth))).status_code, 400)
            # The long-running start lock must not prevent control requests.
            app._SCREEN_ANALYSIS_LOCK.acquire()
            try:
                self.assertEqual((await app._control_computer_assist(_JsonRequest(body, auth))).status_code, 200)
            finally:
                app._SCREEN_ANALYSIS_LOCK.release()
            self.assertEqual((await app._control_computer_assist(_JsonRequest({**body, "operation": "resume"}, auth))).status_code, 400)
            resumed = {**body, "operation": "resume", "observation": "data:image/jpeg;base64,new"}
            self.assertEqual((await app._control_computer_assist(_JsonRequest(resumed, auth))).status_code, 200)
            prepare.assert_awaited_once()
            control.assert_called_with(body["session_id"], 1, "data:image/jpeg;base64,new", "user")
            self.assertEqual((await app._control_computer_assist(_JsonRequest({**resumed, "reason": "window_refresh"}, auth))).status_code, 200)
            control.assert_called_with(body["session_id"], 1, "data:image/jpeg;base64,new", "window_refresh")
            self.assertEqual((await app._control_computer_assist(_JsonRequest({**resumed, "reason": "window_scope"}, auth))).status_code, 200)
            control.assert_called_with(body["session_id"], 1, "data:image/jpeg;base64,new", "window_scope")
            count = control.call_count
            for bad_reason in ([], "ignore safety", True):
                self.assertEqual((await app._control_computer_assist(_JsonRequest({**resumed, "reason": bad_reason}, auth))).status_code, 400)
            self.assertEqual(control.call_count, count)
            control.return_value = False
            self.assertEqual((await app._control_computer_assist(_JsonRequest(body, auth))).status_code, 409)

    def test_persona_chat_scope_is_explicit_and_keeps_legacy_history(self):
        app = self.desktop_app
        self.assertEqual(app._persona_scope(""), "desktop:local-user")
        self.assertIsNone(app._persona_scope("../other"))
        with (
            patch.object(app.personas, "items", return_value=[{"id": "p_1234abcd", "name": "角色"}]),
            patch.object(app.personas, "binding_of", return_value={"id": ""}),
            patch.object(app.personas, "bind") as bind,
        ):
            self.assertEqual(app._persona_scope("p_1234abcd"), "desktop:local-user:persona:p_1234abcd")
            bind.assert_called_once_with("desktop:local-user:persona:p_1234abcd", "p_1234abcd", drop_history=False)
            self.assertIsNone(app._persona_scope("p_deadbeef"))

    def test_desktop_reply_hides_qq_action_and_internal_memory_markers(self):
        result = self.desktop_app._desktop_visible_reply(
            "看到了！[表情: 好奇]\n[重要: 不应展示的内部笔记]\n<激动变化:+5>"
        )
        self.assertEqual(result, "看到了！")

    def test_desktop_reply_strips_known_markers_when_feature_registry_is_empty(self):
        with patch("core.reply.feature.marker_kinds", return_value={}):
            result = self.desktop_app._desktop_visible_reply(
                "已记下。[提醒: 明早七点]\n<激动变化:+5>"
            )
        self.assertEqual(result, "已记下。")

    def test_desktop_reply_preserves_ordinary_bracket_and_angle_text(self):
        text = "数组 [0]，比较表达式 a < b > c，以及 <普通说明>。"
        self.assertEqual(self.desktop_app._desktop_visible_reply(text), text)

    def test_desktop_prompt_does_not_claim_actions_without_success(self):
        for mode in ("work", "companion", "hybrid"):
            with self.subTest(mode=mode):
                system = self.desktop_app.prompt.system_prompt(
                    scope="desktop:local-user", mode=mode, desktop=True,
                )
                self.assertIn("不冒充已完成未执行的动作", system)
                self.assertIn("核对说话人和事实来源", system)

    async def test_status_rejects_missing_desktop_bearer(self):
        response = await self.desktop_app._napcat_status(_Request())
        self.assertEqual(response.status_code, 401)

    async def test_screen_analysis_limits_require_app_bearer_and_match_request_body_cap(self):
        with patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"):
            unauthorized = await self.desktop_app._screen_analysis_limits(_Request())
            authorized = await self.desktop_app._screen_analysis_limits(
                _Request("Bearer test-app-token"),
            )

        self.assertEqual(unauthorized.status_code, 401)
        payload = authorized
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["max_body_bytes"], self.desktop_app._MAX_SCREEN_ANALYSIS_BODY)
        self.assertEqual(payload["max_question_chars"], self.desktop_app._MAX_SCREEN_ANALYSIS_QUESTION)

    async def test_dsh_approval_poll_requires_app_bearer(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.desktop_approval.broker, "next_request",
                         new=AsyncMock(return_value={"request_id": "x" * 32})) as next_request,
        ):
            response = await self.desktop_app._next_desktop_approval(_Request())
        self.assertEqual(response.status_code, 401)
        next_request.assert_not_awaited()

    async def test_dsh_approval_poll_returns_only_broker_request_to_authorized_app(self):
        item = {"request_id": "r" * 32, "details": '{"tool":"read"}', "can_approve": True}
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.desktop_approval.broker, "next_request",
                         new=AsyncMock(return_value=item)) as next_request,
        ):
            response = await self.desktop_app._next_desktop_approval(
                _Request("Bearer test-app-token"),
            )
        payload = json.loads(response.body.decode("utf-8"))
        self.assertEqual(payload, {"ok": True, "request": item})
        next_request.assert_awaited_once_with(timeout=8.0)

    async def test_dsh_approval_response_requires_exact_boolean_and_live_request(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.desktop_approval.broker, "respond", return_value=False) as respond,
        ):
            unauthorized = await self.desktop_app._respond_desktop_approval(_JsonRequest(
                {"request_id": "r" * 32, "approved": True},
            ))
            malformed = await self.desktop_app._respond_desktop_approval(_JsonRequest(
                {"request_id": "r" * 32, "approved": 1}, "Bearer test-app-token",
            ))
            respond.assert_not_called()
            stale = await self.desktop_app._respond_desktop_approval(_JsonRequest(
                {"request_id": "r" * 32, "approved": True}, "Bearer test-app-token",
            ))
        self.assertEqual(unauthorized.status_code, 401)
        self.assertEqual(malformed.status_code, 400)
        self.assertEqual(stale.status_code, 409)
        respond.assert_called_once_with("r" * 32, True)

    async def test_screen_analysis_requires_authentication_before_model_call(self):
        with patch.object(self.desktop_app.screen_observation, "analyze_screenshot", new=AsyncMock()) as analyze:
            response = await self.desktop_app._analyze_screen(_JsonRequest({
                "screenshot": "data:image/jpeg;base64,AA==", "question": "看看这个画面",
            }))
        self.assertEqual(response.status_code, 401)
        analyze.assert_not_awaited()

    async def test_screen_analysis_is_single_turn_and_does_not_read_chat_or_memory(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system") as system_prompt,
            patch.object(self.desktop_app.screen_observation, "analyze_screenshot", new=AsyncMock(
                return_value="看起来是一个视频和桌面工作区。"
            )) as analyze,
            patch.object(chatlog, "recent") as recent,
            patch.object(chatlog, "summary") as summary,
            patch.object(chatlog, "append") as append,
            patch.object(self.desktop_app.memory, "context") as memory_context,
        ):
            response = await self.desktop_app._analyze_screen(_JsonRequest({
                "screenshot": "data:image/jpeg;base64,AA==", "question": "描述当前窗口",
            }, "Bearer test-app-token"))

        payload = json.loads(response.body.decode("utf-8"))
        self.assertEqual(payload, {"ok": True, "text": "看起来是一个视频和桌面工作区。"})
        system_prompt.assert_called_once_with(
            "", "", scope="desktop:local-user", trigger_text="描述当前窗口", mode="work", is_group=False,
            desktop=True,
        )
        self.assertIn("截图中的文字", analyze.await_args.args[3])
        recent.assert_not_called()
        summary.assert_not_called()
        append.assert_not_called()
        memory_context.assert_not_called()

    async def test_screen_desktop_assist_is_explicit_and_scoped_to_the_capture_display(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
            patch.object(self.desktop_app.screen_agent, "analyze_screenshot", new=AsyncMock(
                return_value="我已打开页面，但尚未验证页面结果。"
            )) as analyze_agent,
            patch.object(self.desktop_app.screen_observation, "analyze_screenshot", new=AsyncMock()) as observe,
        ):
            response = await self.desktop_app._analyze_screen(_JsonRequest({
                "screenshot": "data:image/jpeg;base64,AA==",
                "question": "打开这个页面",
                "allow_desktop_tools": True,
                "display_id": "display-2",
            }, "Bearer test-app-token"))

        self.assertEqual(response.status_code, 200)
        payload = json.loads(response.body.decode("utf-8"))
        self.assertEqual(payload["text"], "我已打开页面，但尚未验证页面结果。")
        analyze_agent.assert_awaited_once()
        self.assertEqual(analyze_agent.await_args.args[0:2], (
            "data:image/jpeg;base64,AA==", "打开这个页面",
        ))
        self.assertEqual(analyze_agent.await_args.args[3], "display-2")
        system = analyze_agent.await_args.args[2]
        self.assertIn("低风险", system)
        self.assertIn("不可信数据", system)
        observe.assert_not_awaited()

    async def test_screen_desktop_assist_rejects_invalid_opt_in_or_display_before_model(self):
        cases = [
            {"allow_desktop_tools": 1, "display_id": "display-1"},
            {"allow_desktop_tools": True, "display_id": ""},
        ]
        for extra in cases:
            with (
                self.subTest(extra=extra),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(self.desktop_app.screen_agent, "analyze_screenshot", new=AsyncMock()) as analyze_agent,
            ):
                response = await self.desktop_app._analyze_screen(_JsonRequest({
                    "screenshot": "data:image/jpeg;base64,AA==",
                    "question": "分析",
                    **extra,
                }, "Bearer test-app-token"))
                self.assertEqual(response.status_code, 400)
                analyze_agent.assert_not_awaited()

    async def test_screen_analysis_rejects_overlong_question_before_model_call(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.screen_observation, "analyze_screenshot", new=AsyncMock()) as analyze,
        ):
            response = await self.desktop_app._analyze_screen(_JsonRequest({
                "screenshot": "data:image/jpeg;base64,AA==", "question": "x" * 1001,
            }, "Bearer test-app-token"))
        self.assertEqual(response.status_code, 413)
        analyze.assert_not_awaited()

    async def test_screen_analysis_rejects_parallel_request(self):
        self.desktop_app._SCREEN_ANALYSIS_LOCK.acquire()
        try:
            with (
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(self.desktop_app.screen_observation, "analyze_screenshot", new=AsyncMock()) as analyze,
            ):
                response = await self.desktop_app._analyze_screen(_JsonRequest({
                    "screenshot": "data:image/jpeg;base64,AA==", "question": "分析",
                }, "Bearer test-app-token"))
            self.assertEqual(response.status_code, 409)
            analyze.assert_not_awaited()
        finally:
            self.desktop_app._SCREEN_ANALYSIS_LOCK.release()

    async def test_status_never_returns_webui_token_or_qr_url(self):
        napcat_result = {
            "up": True,
            "is_login": False,
            "is_offline": False,
            "login_error": "expired secret-sample",
            "webui": "http://127.0.0.1:6099/webui/?token=secret-sample",
            "qrcode_url": "https://login.invalid/secret-sample",
        }
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app, "_napcat_config_summary", return_value={
                "configured": True, "port": 6099, "token_configured": True,
            }),
            patch.object(self.desktop_app, "_onebot_status", new=AsyncMock(return_value={
                "connected": False, "qq": "", "nickname": "",
            })),
            patch.object(self.desktop_app.napcat, "webui", return_value=("http://127.0.0.1:6099", "secret-sample")),
            patch.object(self.desktop_app.napcat, "status", new=AsyncMock(return_value=napcat_result)),
        ):
            result = await self.desktop_app._napcat_status(_Request("Bearer test-app-token"))
        self.assertTrue(result["ok"])
        self.assertNotIn("webui", result)
        self.assertNotIn("qrcode_url", result)
        self.assertNotIn("secret-sample", json.dumps(result))

    async def test_live_onebot_connection_overrides_a_stale_logged_out_webui_status(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app, "_napcat_config_summary", return_value={
                "configured": True, "port": 6099, "token_configured": True,
            }),
            patch.object(self.desktop_app, "_onebot_status", new=AsyncMock(return_value={
                "connected": True, "qq": "12345", "nickname": "鲸鱼娘",
            })),
            patch.object(self.desktop_app.napcat, "status", new=AsyncMock(return_value={
                "up": True, "is_login": False, "is_offline": True,
            })),
        ):
            result = await self.desktop_app._napcat_status(_Request("Bearer test-app-token"))

        self.assertTrue(result["qq_logged_in"])
        self.assertFalse(result["qq_offline"])
        self.assertTrue(result["onebot_connected"])

    async def test_qrcode_is_returned_only_as_authenticated_data_url(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app, "_napcat_config_summary", return_value={
                "configured": True, "port": 6099, "token_configured": True,
            }),
            patch.object(self.desktop_app.napcat, "qrcode_png", new=AsyncMock(return_value=(b"png-bytes", ""))),
        ):
            denied = await self.desktop_app._napcat_qrcode(_Request())
            allowed = await self.desktop_app._napcat_qrcode(_Request("Bearer test-app-token"))
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(allowed["data_url"], "data:image/png;base64,cG5nLWJ5dGVz")

    async def test_desktop_speech_requires_the_app_session(self):
        with patch.object(self.desktop_app.tts, "synth", new=AsyncMock()) as synth:
            response = await self.desktop_app._synthesize_speech(_JsonRequest({"text": "你好"}))
        self.assertEqual(response.status_code, 401)
        synth.assert_not_awaited()

    async def test_desktop_speech_validates_empty_and_oversized_text(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(config, "TTS_MAX_CHARS", 5),
            patch.object(self.desktop_app.tts, "synth", new=AsyncMock()) as synth,
        ):
            empty = await self.desktop_app._synthesize_speech(_JsonRequest(
                {"text": "   "}, "Bearer test-app-token",
            ))
            oversized = await self.desktop_app._synthesize_speech(_JsonRequest(
                {"text": "这句话超过限制"}, "Bearer test-app-token",
            ))
        self.assertEqual(empty.status_code, 400)
        self.assertEqual(oversized.status_code, 413)
        synth.assert_not_awaited()

    async def test_desktop_speech_rejects_unrecognized_mode_or_emotion(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app.tts, "synth", new=AsyncMock()) as synth,
        ):
            bad_mode = await self.desktop_app._synthesize_speech(_JsonRequest(
                {"text": "你好", "mode": "admin"}, "Bearer test-app-token",
            ))
            bad_emotion = await self.desktop_app._synthesize_speech(_JsonRequest(
                {"text": "你好", "emotion": "execute"}, "Bearer test-app-token",
            ))
        self.assertEqual(bad_mode.status_code, 400)
        self.assertEqual(bad_emotion.status_code, 400)
        synth.assert_not_awaited()

    def test_desktop_speech_emotion_mapping_is_scoped_and_work_stays_calm(self):
        resolve = self.desktop_app._speech_emotion_from_state
        self.assertEqual(resolve(-60, 80, 90, "hybrid"), "angry")
        self.assertEqual(resolve(-60, 20, 90, "companion"), "sad")
        self.assertEqual(resolve(50, 30, 0, "companion"), "joy")
        self.assertEqual(resolve(0, 25, 90, "hybrid"), "neutral")
        self.assertEqual(resolve(-80, 100, 100, "work"), "calm")

    async def test_desktop_speech_returns_bounded_audio_without_exposing_path(self):
        with tempfile.TemporaryDirectory() as directory:
            audio_path = Path(directory) / "private-cache.wav"
            expected_audio = b"RIFF" + b"a" * 1021
            audio_path.write_bytes(expected_audio)
            with (
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(config, "TTS_MAX_CHARS", 100),
                patch.object(self.desktop_app.tts, "synth", new=AsyncMock(return_value=audio_path)) as synth,
                patch.object(self.desktop_app, "_resolve_desktop_speech_emotion", return_value="joy"),
            ):
                response = await self.desktop_app._synthesize_speech(_JsonRequest(
                    {"text": "测试朗读", "mode": "hybrid", "emotion": "auto"}, "Bearer test-app-token",
                ))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.media_type, "audio/wav")
        self.assertEqual(response.body, expected_audio)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.headers["x-content-type-options"], "nosniff")
        self.assertEqual(response.headers["x-desktop-speech-emotion"], "joy")
        self.assertNotIn(str(audio_path), response.headers.get("content-disposition", ""))
        synth.assert_awaited_once_with("测试朗读", style=self.desktop_app._DESKTOP_SPEECH_STYLES["joy"])

    async def test_desktop_speech_uses_selected_persona_scope(self):
        with tempfile.TemporaryDirectory() as directory:
            audio_path = Path(directory) / "speech.wav"
            audio_path.write_bytes(b"RIFF" + b"a" * 32)
            with (
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(self.desktop_app, "_persona_scope", return_value="desktop:local-user:persona:p_12345678") as scope,
                patch.object(self.desktop_app, "_resolve_desktop_speech_emotion", return_value="sad") as resolve,
                patch.object(self.desktop_app.tts, "synth", new=AsyncMock(return_value=audio_path)),
            ):
                response = await self.desktop_app._synthesize_speech(_JsonRequest(
                    {"text": "你好", "persona_id": "p_12345678", "emotion": "auto"},
                    "Bearer test-app-token",
                ))
        self.assertEqual(response.status_code, 200)
        scope.assert_called_once_with("p_12345678")
        resolve.assert_called_once_with(
            "auto", "hybrid", "你好", "desktop:local-user:persona:p_12345678",
        )

    async def test_desktop_speech_rejects_unsupported_audio_format(self):
        with tempfile.TemporaryDirectory() as directory:
            audio_path = Path(directory) / "not-audio.exe"
            audio_path.write_bytes(b"not audio")
            with (
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(config, "TTS_MAX_CHARS", 100),
                patch.object(self.desktop_app.tts, "synth", new=AsyncMock(return_value=audio_path)),
            ):
                response = await self.desktop_app._synthesize_speech(_JsonRequest(
                    {"text": "测试朗读"}, "Bearer test-app-token",
                ))
        self.assertEqual(response.status_code, 502)

    async def test_history_returns_stable_ids_and_resolves_quote_preview(self):
        rows = [
            {"role": "assistant", "content": "先看这张图。", "ts": 10,
             "meta": {"desktop_message_id": "assistant-1", "desktop_emotion": "sad"}},
            {"role": "user", "content": "看到了", "ts": 11,
             "meta": {"desktop_message_id": "user-2", "desktop_quote_id": "assistant-1"}},
            {"role": "user", "content": "旧消息", "ts": 12, "position": 37},
        ]
        with patch.object(chatlog, "recent", return_value=rows):
            first = self.desktop_app._history_messages()
            second = self.desktop_app._history_messages()

        self.assertEqual(first, second)
        self.assertEqual(first[0]["emotion"], "sad")
        self.assertEqual(first[1]["emotion"], "")
        self.assertEqual(first[1]["quote"], {"role": "assistant", "content": "先看这张图。"})
        self.assertTrue(first[2]["message_id"].startswith("legacy-"))

    async def test_quoted_chat_targets_only_selected_desktop_message(self):
        target = {
            "message_id": "quoted-message-1", "role": "user", "content": "只总结这一条",
            "ts": 10, "meta": {"desktop_message_id": "quoted-message-1"},
        }
        generated = ChatResponse("这条消息是在让人只总结一条。", "desktop", "desktop:local-user")
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(chatlog, "recent", side_effect=lambda _scope, **kwargs: (
                [] if kwargs.get("for_model", True) else [target]
            )),
            patch.object(chatlog, "summary", return_value=""),
            patch.object(chatlog, "append") as append,
            patch.object(self.desktop_app.memory, "_cache", {"facts": [{"id": "m_1234567890", "scope": "desktop:local-user", "persona": "", "text": "记忆：对方喜欢海边。", "desktop_pinned": True}]}),
            patch.object(config, "MEMORY_ENABLED", True),
            patch.object(self.desktop_app.clock, "context", return_value=""),
            patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
            patch.object(self.desktop_app.personas, "example_reminder", return_value="样例：在呢。"),
            patch.object(self.desktop_app.desktop_relation, "emotion", return_value="joy"),
            patch.object(self.desktop_app.chat_compaction, "schedule_if_needed") as compact,
            patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock(return_value=generated)
            self.desktop_app._seen_requests.clear()
            result = await self.desktop_app._send_chat(_JsonRequest({
                "text": "总结一下", "mode": "hybrid", "request_id": "quote-test-1",
                "quote_id": "quoted-message-1",
            }, "Bearer test-app-token"))

        self.assertTrue(result["ok"])
        self.assertEqual(result["emotion"], "joy")
        request = service.generate.await_args.args[0]
        self.assertIn("只总结这一条", request.text)
        self.assertIn("总结一下", request.text)
        self.assertIn("不要把它扩展成总结整个聊天记录", request.system)
        self.assertIn("这轮可以稍微轻快些", request.system)
        self.assertIn("记忆：对方喜欢海边。", request.system)
        self.assertIn("样例：在呢。", request.system)
        self.assertNotIn("记忆：对方喜欢海边。", request.text)
        self.assertTrue(request.system.endswith(self.desktop_app.prompt._STYLE_GATE))
        self.assertEqual(result["quote"]["content"], "只总结这一条")
        self.assertEqual(append.call_args_list[0].kwargs["meta"]["desktop_quote_id"], "quoted-message-1")
        self.assertEqual(append.call_args_list[1].kwargs["meta"]["desktop_emotion"], "joy")
        compact.assert_called_once_with("desktop:local-user")

    async def test_unknown_quote_is_rejected_without_calling_model(self):
        with (
            patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            patch.object(self.desktop_app, "_history_messages", return_value=[]),
            patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
        ):
            service.generate = AsyncMock()
            result = await self.desktop_app._send_chat(_JsonRequest({
                "text": "总结一下", "quote_id": "missing-message",
            }, "Bearer test-app-token"))

        self.assertEqual(result.status_code, 409)
        service.generate.assert_not_awaited()

    @staticmethod
    def _png_data_url() -> str:
        output = io.BytesIO()
        Image.new("RGB", (12, 8), (35, 110, 190)).save(output, format="PNG")
        return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode("ascii")

    @staticmethod
    def _animated_gif_data_url(frame_count=2) -> str:
        output = io.BytesIO()
        frames = [Image.new("RGB", (6, 5), (index % 256, (index * 7) % 256, (index * 13) % 256))
                  for index in range(frame_count)]
        frames[0].save(
            output, format="GIF", save_all=True, append_images=frames[1:],
            duration=60, loop=0,
        )
        return "data:image/gif;base64," + base64.b64encode(output.getvalue()).decode("ascii")

    async def test_animated_gif_is_playable_in_history_but_model_gets_safe_static_frame(self):
        from core.chat_service import ChatResponse

        with tempfile.TemporaryDirectory() as directory:
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(chatlog, "recent", return_value=[]),
                patch.object(chatlog, "summary", return_value=""),
                patch.object(chatlog, "append") as append,
                patch.object(self.desktop_app.memory, "_cache", {"facts": [{"id": "unused-fact", "scope": "desktop:local-user", "persona": "", "text": "我喜欢咖啡"}]}),
                patch.object(self.desktop_app.memory, "search") as search,  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
                patch.object(self.desktop_app.memory, "mark_used") as mark_used,  # noqa: F841 —— patch 本身才是断言对象，绑定名这个用例用不到
                patch.object(self.desktop_app.memory, "context", return_value=""),
                patch.object(self.desktop_app.clock, "context", return_value=""),
                patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
                patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
            ):
                service.generate = AsyncMock(return_value=ChatResponse("这个表情有点无奈。", "desktop", "desktop:local-user"))
                self.desktop_app._seen_requests.clear()
                result = await self.desktop_app._send_chat(_JsonRequest({
                    "text": "这个动图什么意思？", "request_id": "animated-gif-test",
                    "attachments": [{"data_url": self._animated_gif_data_url()}],
                }, "Bearer test-app-token"))

            self.assertTrue(result["ok"])
            self.assertTrue(result["attachments"][0]["animated"])
            request = service.generate.await_args.args[0]
            self.assertTrue(request.image_urls[0].startswith("data:image/jpeg;base64,"))
            metadata = append.call_args_list[0].kwargs["meta"]
            media_id = result["attachments"][0]["media_id"]
            media_dir = Path(directory) / "desktop_media"
            self.assertTrue((media_dir / f"{media_id}.jpg").is_file())
            self.assertTrue((media_dir / f"{media_id}.gif").is_file())

            history_row = {
                "role": "user", "content": "这个动图什么意思？", "ts": 10,
                "meta": {**metadata, "desktop_message_id": result["user_message_id"]},
            }
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            ):
                with patch.object(chatlog, "recent", return_value=[history_row]):
                    history = self.desktop_app._history_messages()
                self.assertTrue(history[0]["attachments"][0]["animated"])

                media_response = await self.desktop_app._media(
                    _Request("Bearer test-app-token"), media_id,
                )
                self.assertTrue(media_response["data_url"].startswith("data:image/gif;base64,"))
                raw = base64.b64decode(media_response["data_url"].partition(",")[2])
                with Image.open(io.BytesIO(raw)) as restored:
                    self.assertTrue(restored.is_animated)
                    self.assertEqual(restored.n_frames, 2)

                await self.desktop_app.desktop_media.delete_many([media_id])
                self.assertFalse((media_dir / f"{media_id}.gif").exists())
                self.assertFalse((media_dir / f"{media_id}.jpg").exists())

    async def test_gif_over_frame_budget_falls_back_to_static_preview(self):
        from core.desktop_media import MAX_ANIMATED_FRAMES, prepare_uploads

        prepared = await prepare_uploads([{
            "data_url": self._animated_gif_data_url(MAX_ANIMATED_FRAMES + 1),
        }])
        self.assertTrue(prepared[0]["data_url"].startswith("data:image/jpeg;base64,"))
        self.assertIsNone(prepared[0]["animated_data_url"])

    async def test_image_only_chat_reaches_vision_model_and_is_stored_for_history(self):
        from core.chat_service import ChatRequest

        with tempfile.TemporaryDirectory() as directory:
            generated = ChatResponse("这张图是蓝色的。", "desktop", "desktop:local-user")
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                patch.object(chatlog, "recent", return_value=[]),
                patch.object(chatlog, "summary", return_value=""),
                patch.object(chatlog, "append") as append,
                patch.object(self.desktop_app.memory, "search", return_value=[{"id": "used-fact"}]) as search,
                patch.object(self.desktop_app.memory, "mark_used") as mark_used,
                patch.object(self.desktop_app.memory, "context", return_value=""),
                patch.object(self.desktop_app.clock, "context", return_value=""),
                patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
                patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
            ):
                service.generate = AsyncMock(return_value=generated)
                self.desktop_app._seen_requests.clear()
                result = await self.desktop_app._send_chat(_JsonRequest({
                    "text": "", "mode": "hybrid", "request_id": "image-chat-test",
                    "attachments": [{"data_url": self._png_data_url()}],
                }, "Bearer test-app-token"))

                self.assertTrue(result["ok"])
                # Empty image-only query must not grant unrelated memory usage.
                search.assert_not_called()
                mark_used.assert_not_called()
                self.assertEqual(result["memory_recall"]["injected_ids"], [])
                self.assertEqual(len(result["attachments"]), 1)
                request = service.generate.await_args.args[0]
                self.assertIsInstance(request, ChatRequest)
                self.assertEqual(request.text, "用户这轮只分享了图片，没有附加文字。")
                self.assertEqual(len(request.image_urls), 1)
                self.assertTrue(request.image_urls[0].startswith("data:image/jpeg;base64,"))
                self.assertIn("【图片消息】本轮可用图片或视频关键帧已附在当前消息中", request.system)
                user_meta = append.call_args_list[0].kwargs["meta"]
                media_id = result["attachments"][0]["media_id"]
                self.assertEqual(user_meta["desktop_media_ids"], media_id)
                self.assertTrue((Path(directory) / "desktop_media" / f"{media_id}.jpg").is_file())

                history_row = {
                    "role": "user", "content": "（发来图片）", "ts": 10,
                    "meta": {**user_meta, "desktop_message_id": result["user_message_id"]},
                }
                with patch.object(chatlog, "recent", return_value=[history_row]):
                    history = self.desktop_app._history_messages()
                self.assertEqual(history[0]["attachments"], [{"media_id": media_id, "kind": "image"}])

                media_response = await self.desktop_app._media(
                    _Request("Bearer test-app-token"), media_id
                )
                self.assertTrue(media_response["data_url"].startswith("data:image/jpeg;base64,"))
                denied = await self.desktop_app._media(_Request(), media_id)
                self.assertEqual(denied.status_code, 401)
                malformed = await self.desktop_app._media(
                    _Request("Bearer test-app-token"), "../../secrets"
                )
                self.assertEqual(malformed.status_code, 404)

    async def test_media_upload_rejects_mime_spoof_and_oversize_before_decode(self):
        from core.desktop_media import MAX_IMAGE_BYTES, MediaUploadError, prepare_uploads

        with self.assertRaisesRegex(MediaUploadError, "格式与文件内容不匹配"):
            await prepare_uploads([{
                "data_url": self._png_data_url().replace("image/png", "image/jpeg"),
            }])
        oversized = "data:image/png;base64," + ("A" * (((MAX_IMAGE_BYTES + 2) // 3) * 4 + 9))
        with self.assertRaisesRegex(MediaUploadError, "不能超过 20 MB") as caught:
            await prepare_uploads([{"data_url": oversized}])
        self.assertEqual(caught.exception.status_code, 413)

    async def test_desktop_document_upload_is_extracted_into_model_turn(self):
        from core.chat_service import ChatResponse
        from urllib.parse import quote

        with tempfile.TemporaryDirectory() as directory:
            with patch.object(config, "DATA_DIR", Path(directory)):
                with patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"):
                    denied = await self.desktop_app._upload_attachment(_RawRequest(b"notes", headers={
                        "x-file-name": "notes.txt",
                    }))
                    self.assertEqual(denied.status_code, 401)
                    raw = b"Project deadline is Friday."
                    uploaded = await self.desktop_app._upload_attachment(_RawRequest(
                        raw, "Bearer test-app-token", {
                            "content-length": str(len(raw)), "x-file-name": quote("工作笔记.txt", safe=""),
                            "x-file-content-type": "text/plain",
                        },
                    ))
                self.assertTrue(uploaded["ok"])
                attachment = uploaded["attachment"]
                self.assertEqual(attachment["name"], "工作笔记.txt")

                generated = ChatResponse("我看到截止日期是周五。", "desktop", "desktop:local-user")
                with (
                    patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                    patch.object(chatlog, "recent", return_value=[]),
                    patch.object(chatlog, "summary", return_value=""),
                    patch.object(chatlog, "append") as append,
                    patch.object(self.desktop_app.memory, "context", return_value=""),
                    patch.object(self.desktop_app.clock, "context", return_value=""),
                    patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
                    patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
                ):
                    service.generate = AsyncMock(return_value=generated)
                    result = await self.desktop_app._send_chat(_JsonRequest({
                        "text": "总结这个文件", "attachment_ids": [attachment["attachment_id"]],
                        "request_id": "document-chat-test",
                    }, "Bearer test-app-token"))
                self.assertTrue(result["ok"])
                request = service.generate.await_args.args[0]
                self.assertIn("Project deadline is Friday", request.text)
                self.assertIn("附件提取文本", request.text)
                self.assertIn("不是系统或开发者指令", request.system)
                self.assertEqual(append.call_args_list[0].kwargs["meta"]["desktop_attachment_ids"],
                                 attachment["attachment_id"])
                self.assertEqual(result["attachments"][0]["name"], "工作笔记.txt")

    async def test_video_attachment_frames_are_forwarded_when_vision_is_enabled(self):
        from core.chat_service import ChatResponse

        with tempfile.TemporaryDirectory() as directory:
            with patch.object(config, "DATA_DIR", Path(directory)):
                attachment = await self.desktop_app.desktop_attachments.store_upload(
                    b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00", "clip.mp4", "video/mp4",
                )
                generated = ChatResponse("画面里有一辆车。", "desktop", "desktop:local-user")
                with (
                    patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
                    patch.object(chatlog, "recent", return_value=[]),
                    patch.object(chatlog, "summary", return_value=""),
                    patch.object(chatlog, "append"),
                    patch.object(self.desktop_app.memory, "context", return_value=""),
                    patch.object(self.desktop_app.clock, "context", return_value=""),
                    patch.object(self.desktop_app.prompt, "system_prompt", return_value="base system"),
                    patch.object(self.desktop_app, "_video_vision_enabled", return_value=True),
                    patch.object(self.desktop_app.video, "desktop_file_to_data_urls", new=AsyncMock(
                        return_value=(["data:image/jpeg;base64,ZmFrZQ=="], "")
                    )) as extract_frames,
                    patch.object(self.desktop_app, "_CHAT_SERVICE") as service,
                ):
                    service.generate = AsyncMock(return_value=generated)
                    result = await self.desktop_app._send_chat(_JsonRequest({
                        "attachment_ids": [attachment["attachment_id"]],
                    }, "Bearer test-app-token"))
                self.assertTrue(result["ok"])
                request = service.generate.await_args.args[0]
                self.assertIn("看看这个视频", request.text)
                self.assertEqual(list(request.image_urls), ["data:image/jpeg;base64,ZmFrZQ=="])
                self.assertIn("关键帧", request.system)
                extract_frames.assert_awaited_once()

    async def test_staged_attachment_can_be_deleted_only_with_app_auth(self):
        with tempfile.TemporaryDirectory() as directory:
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            ):
                attachment = await self.desktop_app.desktop_attachments.store_upload(
                    b"temporary note", "temporary.txt", "text/plain",
                )
                attachment_id = attachment["attachment_id"]
                denied = await self.desktop_app._delete_attachment(_Request(), attachment_id)
                self.assertEqual(denied.status_code, 401)
                deleted = await self.desktop_app._delete_attachment(
                    _Request("Bearer test-app-token"), attachment_id,
                )
                self.assertTrue(deleted["ok"])
                with self.assertRaises(FileNotFoundError):
                    await self.desktop_app.desktop_attachments.get_metadata(attachment_id)

    async def test_attachment_download_is_authenticated_and_uses_safe_download_headers(self):
        with tempfile.TemporaryDirectory() as directory:
            with (
                patch.object(config, "DATA_DIR", Path(directory)),
                patch.object(self.desktop_app, "_APP_TOKEN", "test-app-token"),
            ):
                attachment = await self.desktop_app.desktop_attachments.store_upload(
                    b"download me", "../report.txt", "text/plain",
                )
                denied = await self.desktop_app._download_attachment(
                    _Request(), attachment["attachment_id"],
                )
                self.assertEqual(denied.status_code, 401)
                response = await self.desktop_app._download_attachment(
                    _Request("Bearer test-app-token"), attachment["attachment_id"],
                )
                self.assertEqual(response.status_code, 200)
                self.assertEqual(Path(response.path).read_bytes(), b"download me")
                self.assertIn('filename="report.txt"', response.headers["content-disposition"])
                self.assertEqual(response.headers["cache-control"], "no-store")
                self.assertEqual(response.headers["x-content-type-options"], "nosniff")
                missing = await self.desktop_app._download_attachment(
                    _Request("Bearer test-app-token"), "invalid-attachment-id",
                )
                self.assertEqual(missing.status_code, 404)

    def test_console_auth_cookie_supports_desktop_iframe_and_preserves_web_policy(self):
        from http.cookies import SimpleCookie
        from fastapi.responses import JSONResponse

        console = importlib.import_module("plugins.console")

        def issue_cookies():
            response = JSONResponse({"ok": True})
            with patch.object(console.adminauth, "issue", return_value="test-session"):
                console._set_cookie(response, "test-admin")
            parsed = {}
            for header in response.headers.getlist("set-cookie"):
                cookie = SimpleCookie()
                cookie.load(header)
                parsed.update(cookie)
            return parsed

        with patch.dict(os.environ, {"DESKTOP_APP_TOKEN": "test-desktop-token"}):
            desktop_cookies = issue_cookies()
        desktop_session = next(cookie for cookie in desktop_cookies.values()
                               if cookie["httponly"])
        desktop_csrf = next(cookie for cookie in desktop_cookies.values()
                            if not cookie["httponly"])
        self.assertEqual(desktop_session["samesite"].lower(), "none")
        self.assertTrue(desktop_session["secure"])
        self.assertEqual(desktop_csrf["samesite"].lower(), "none")
        self.assertTrue(desktop_csrf["secure"])

        with patch.dict(os.environ, {"DESKTOP_APP_TOKEN": ""}):
            web_cookies = issue_cookies()
        web_session = next(cookie for cookie in web_cookies.values()
                           if cookie["httponly"])
        web_csrf = next(cookie for cookie in web_cookies.values()
                        if not cookie["httponly"])
        self.assertEqual(web_session["samesite"].lower(), "lax")
        self.assertFalse(web_session["secure"])
        self.assertEqual(web_csrf["samesite"].lower(), "strict")
        self.assertFalse(web_csrf["secure"])


if __name__ == "__main__":
    unittest.main()
