"""Offline real-entry/ASGI check: no listening server, models or NapCat.

All files and environment settings are isolated before importing the engine.
The real bot entry loads its plugins, but nonebot.run/startup schedulers do not
run. Only the desktop API mounting hook is invoked, with a fake initializer.
"""
import asyncio
import importlib
import json
import os
from pathlib import Path
import runpy
import shutil
import socket
import sys
import tempfile
from unittest.mock import AsyncMock, patch


def main():
    source_engine = Path(__file__).resolve().parent.parent / "engine"
    previous_cwd = Path.cwd()
    with tempfile.TemporaryDirectory(prefix="whale-direct-entry-", ignore_cleanup_errors=True) as directory:
        # NoneBot resolves plugins relative to cwd. Copy only code/UI trees,
        # never checkout credentials/data; then its dotenv search is isolated.
        engine = Path(directory) / "engine"
        engine.mkdir()
        shutil.copyfile(source_engine / "bot.py", engine / "bot.py")
        for name in ("core", "plugins", "webadmin"):
            shutil.copytree(source_engine / name, engine / name,
                ignore=shutil.ignore_patterns(".env*", "__pycache__", "*.pyc", "data", "logs", ".venv", "backups"))
        sys.path.insert(0, str(engine))
        os.chdir(engine)
        os.environ.clear()
        os.environ.update({"HOST": "127.0.0.1", "PORT": "18181", "PYTHONUTF8": "1",
            "USERPROFILE": directory, "APPDATA": directory, "LOCALAPPDATA": directory,
            "BOT_ENV_FILE": str(Path(directory) / "empty.env"),
            "BOT_DATA_DIR": str(Path(directory) / "data"),
            "BOT_LOG_DIR": str(Path(directory) / "logs"),
            "BOT_STICKER_DIR": str(Path(directory) / "stickers"),
            "DESKTOP_APP_MODE": "1", "DESKTOP_QQ_ENABLED": "0",
            "DESKTOP_APP_TOKEN": "offline-test-token"})
        import nonebot
        try:
            with patch.object(nonebot, "run") as server_run, \
                    patch.object(socket.socket, "connect_ex", return_value=10061):
                runpy.run_path(str(engine / "bot.py"), run_name="__main__")
                server_run.assert_called_once_with()
            driver = nonebot.get_driver()
            assert not nonebot.get_adapters(), "Desktop-only entry registered a QQ adapter"
            app = importlib.import_module("plugins.desktop_app")
            asyncio.run(check_api(driver.server_app, app))
            print(json.dumps({"ok": True, "adapters": [], "chat_channel": "desktop-direct",
                "http": "in-process ASGI, no listening server", "model": "synthetic only"}))
        finally:
            from nonebot.log import logger
            logger.remove()  # Close the entry's temporary log sink on Windows.
            os.chdir(previous_cwd)


async def check_api(server, app):
    import httpx
    from core.chat_service import ChatResponse
    with patch.object(app.desktop_background_tasks.manager, "initialize", AsyncMock()), \
            patch.object(app.napcat, "_client", side_effect=AssertionError("NapCat must not be accessed")), \
            patch.object(app, "get_bots", side_effect=AssertionError("QQ must not be accessed")), \
            patch.object(app._CHAT_SERVICE, "generate", AsyncMock(
                return_value=ChatResponse("离线测试回复", "desktop", "desktop:local-user"))) as model, \
            patch.object(app.chat_compaction, "schedule_if_needed"):
        await app._mount_desktop_api()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=server),
                base_url="http://offline.test", headers={"Authorization": "Bearer offline-test-token"}) as client:
            status = (await client.get("/app/api/status")).json()
            assert status["chat_channel"] == "desktop-direct" and not status["qq_enabled"]
            assert not (await client.get("/app/api/napcat/status")).json()["enabled"]
            assert (await client.get("/app/api/napcat/qrcode")).status_code == 409
            result = await client.post("/app/api/chat", json={"text": "你好", "request_id": "offline-entry-1"})
            assert result.status_code == 200 and result.json()["ok"], result.text
            model.assert_awaited_once()
            assert model.await_args.args[0].channel == "desktop"
            history = (await client.get("/app/api/history")).json()
            assert len(history["messages"]) == 2
            assert (await client.post("/app/api/chat", json={"text": "你好"},
                headers={"Authorization": "Bearer wrong-token"})).status_code == 401
        await app.desktop_memory.shutdown()


if __name__ == "__main__":
    main()
