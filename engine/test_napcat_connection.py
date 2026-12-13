import copy
import json
import unittest
from unittest.mock import AsyncMock, patch

from core import napcat_connection as connection


def config(port=18181, token="owned", enabled=True):
    return {"network": {"websocketClients": [{"url": f"ws://127.0.0.1:{port}/onebot/v11/ws",
            "enable": enabled, "token": token, "name": "owned-client"}]}, "other": {"untouched": True}}


class ConfigTests(unittest.TestCase):
    def test_classifications_and_no_credentials_in_projection(self):
        for value, expected in [(config(), "target_mismatch"), (config(18281), "target_ready"),
                                (config(18281, enabled=False), "client_disabled"),
                                (config(token="different"), "authentication_mismatch"),
                                ({}, "no_local_client")]:
            original = copy.deepcopy(value)
            result = connection.inspect_config(value, 18281, "owned")
            self.assertEqual(result["code"], expected)
            self.assertNotIn('"token":', json.dumps(result))
            self.assertNotIn("owned", json.dumps(result))
            self.assertEqual(value, original)

    def test_remote_credentials_queries_and_name_spoofs_never_selected(self):
        for url in ["ws://127.0.0.1.attacker/onebot/v11/ws", "ws://example.invalid/onebot/v11/ws",
                    "ws://127.0.0.1:18181/onebot/v11/ws?token=private", "ws://user:password@127.0.0.1/onebot/v11/ws",
                    "file:///onebot/v11/ws", "ws://127.0.0.1:99999/onebot/v11/ws"]:
            value = config()
            value["network"]["websocketClients"][0].update(url=url, name="qq-deepseek-bot")
            result = connection.inspect_config(value, 18281, "owned")
            self.assertEqual(result["code"], "no_local_client")
            self.assertNotIn("private", str(result))

    def test_ambiguous_local_targets_refuse_automatic_choice(self):
        value = config()
        value["network"]["websocketClients"].append(copy.deepcopy(value["network"]["websocketClients"][0]))
        self.assertEqual(connection.inspect_config(value, 18281, "owned")["code"], "multiple_local_clients")


class ConnectionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        connection._pending.clear()
        self.value = config()
        self.sent = []
        self.enabled = patch.object(connection.chat_channels, "qq_channel_enabled", return_value=True)
        self.enabled.start()
        self.port = patch.object(connection, "_port", return_value=18281)
        self.port.start()
        self.token = patch.object(connection, "_token", return_value="owned")
        self.token.start()
        self.source = patch.object(connection.napcat, "config_directory", return_value="owned-fixture")
        self.source.start()
        self.read = patch.object(connection.napcat, "ob11_config", new=AsyncMock(side_effect=lambda: copy.deepcopy(self.value)))
        self.read.start()

        async def write(value):
            self.sent.append(copy.deepcopy(value))
            self.value = copy.deepcopy(value)
        self.write = patch.object(connection.napcat, "set_ob11_config", new=AsyncMock(side_effect=write))
        self.write.start()
        self.addCleanup(patch.stopall)

    async def test_probe_does_not_write_and_repair_changes_only_url_enable_once(self):
        original = copy.deepcopy(self.value)
        result = await connection.diagnose()
        self.assertEqual(self.sent, [])
        self.assertTrue((await connection.repair(result["repair_id"]))["ok"])
        expected = copy.deepcopy(original)
        expected["network"]["websocketClients"][0]["url"] = "ws://127.0.0.1:18281/onebot/v11/ws"
        self.assertEqual(self.sent, [expected])
        self.assertFalse((await connection.repair(result["repair_id"]))["ok"])
        self.assertEqual(len(self.sent), 1)

    async def test_changed_config_rejected_without_write(self):
        result = await connection.diagnose()
        self.value["other"]["untouched"] = False
        self.assertFalse((await connection.repair(result["repair_id"]))["ok"])
        self.assertEqual(self.sent, [])

    async def test_expiry_and_changed_source_or_port_reject(self):
        for field, value in [("expires", 0), ("directory", "different"), ("port", 18181)]:
            result = await connection.diagnose()
            connection._pending[result["repair_id"]][field] = value
            self.assertFalse((await connection.repair(result["repair_id"]))["ok"])
        self.assertEqual(self.sent, [])

    async def test_new_diagnostic_revokes_old_repair(self):
        first = await connection.diagnose()
        await connection.diagnose()
        self.assertFalse((await connection.repair(first["repair_id"]))["ok"])
        self.assertEqual(self.sent, [])

    async def test_disabled_channel_does_not_inspect(self):
        with patch.object(connection.chat_channels, "qq_channel_enabled", return_value=False):
            self.assertEqual((await connection.diagnose())["code"], "channel_disabled")
        connection.napcat.ob11_config.assert_not_awaited()

    async def test_lost_write_response_never_retries_and_keeps_uncertain(self):
        result = await connection.diagnose()
        connection.napcat.set_ob11_config.side_effect = TimeoutError("private credential")
        output = await connection.repair(result["repair_id"])
        self.assertFalse(output["ok"])
        self.assertNotIn("private", str(output))
        self.assertIn("未确认", output["error"])
        connection.napcat.set_ob11_config.assert_awaited_once()
        await connection.repair(result["repair_id"])
        connection.napcat.set_ob11_config.assert_awaited_once()

    async def test_readback_mismatch_not_connection_success(self):
        result = await connection.diagnose()
        connection.napcat.set_ob11_config.side_effect = lambda _value: None
        output = await connection.repair(result["repair_id"])
        self.assertFalse(output["ok"])
        self.assertIn("未确认", output["error"])

    async def test_auth_mismatch_refuses_retarget(self):
        self.value = config(token="different")
        result = await connection.diagnose()
        self.assertFalse(result["repairable"])
        self.assertNotIn("repair_id", result)
        self.assertFalse((await connection.repair("a" * 32))["ok"])
        self.assertEqual(self.sent, [])

    async def test_explicit_selection_aligns_only_selected_local_client(self):
        first = config(10880, enabled=False)['network']['websocketClients'][0]
        second = config(18181, token='old-host')['network']['websocketClients'][0]
        self.value['network']['websocketClients'] = [first, second]
        original = copy.deepcopy(self.value)
        result = await connection.diagnose()
        self.assertFalse(result['repairable'])
        self.assertNotIn('repair_id', result)
        nonce = result['targets'][1]['repair_id']
        preview = await connection.preview(nonce)
        self.assertEqual(preview['index'], 1)
        self.assertTrue(preview['align_auth'])
        self.assertNotIn('old-host', json.dumps(result))
        self.assertNotIn('owned', json.dumps(preview))
        self.assertTrue((await connection.repair(nonce))['ok'])
        expected = copy.deepcopy(original)
        expected['network']['websocketClients'][1].update(url='ws://127.0.0.1:18281/onebot/v11/ws', token='owned')
        self.assertEqual(self.sent, [expected])
        self.assertFalse((await connection.repair(result['targets'][0]['repair_id']))['ok'])
        self.assertEqual(len(self.sent), 1)

    async def test_host_auth_changed_after_preview_rejects_without_write(self):
        result = await connection.diagnose()
        with patch.object(connection, '_token', return_value='new-host-auth'):
            self.assertFalse((await connection.preview(result['repair_id']))['ok'])
            self.assertFalse((await connection.repair(result['repair_id']))['ok'])
        self.assertEqual(self.sent, [])

    async def test_selected_client_changed_while_dialog_open_does_not_write(self):
        result = await connection.diagnose()
        self.assertTrue((await connection.preview(result['repair_id']))['ok'])
        self.value['network']['websocketClients'][0]['url'] = 'ws://example.invalid/onebot/v11/ws'
        self.assertFalse((await connection.repair(result['repair_id']))['ok'])
        self.assertEqual(self.sent, [])


if __name__ == "__main__":
    unittest.main()
