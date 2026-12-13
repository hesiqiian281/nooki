"""Opposite-channel projection against temporary, owned stores; no app/API/env."""
import copy
import tempfile
import time
import unittest
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from core import chatlog, config, desktop_memory, desktop_memory_natural, desktop_relation, jsonstore
from core import memory, persona_chat_context as context, persona_memory_link as links
from core import personas, relation, runtime, trash

A, B = "p_12345678", "p_87654321"
DESKTOP = "desktop:local-user:persona:" + A
QQ = "private:12345"


class PersonaChatContextTests(unittest.TestCase):
    def setUp(self):
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.root = Path(self.stack.enter_context(tempfile.TemporaryDirectory()))
        for module in (chatlog, memory, personas, relation, runtime, trash):
            self.stack.enter_context(patch.object(module, "FILE", self.root / (module.__name__ + ".json")))
            self.stack.enter_context(patch.object(module, "_cache", None))
        self.stack.enter_context(patch.object(config, "DATA_DIR", self.root))
        self.stack.enter_context(patch.object(config, "CHATLOG_ENABLED", True))
        self.stack.enter_context(patch.object(personas, "LEGACY", self.root / "absent-persona.txt"))
        self.stack.enter_context(patch.object(chatlog, "_SAVE_TIMER", None))
        self.stack.enter_context(patch.object(chatlog, "_SAVE_PENDING", False))
        self.stack.enter_context(patch.object(memory, "_RECALL_STATE", {}))
        self.stack.enter_context(patch.object(desktop_memory_natural, "pending", desktop_memory_natural.PendingProposals()))
        self.stack.callback(chatlog.prepare_restore)
        self.now = time.mktime((2026, 11, 4, 12, 0, 0, 0, 0, -1))
        self.stack.enter_context(patch.object(context.time, "time", side_effect=lambda: self.now))
        self.identity = desktop_relation.Identity(DESKTOP, A, "鲸", (A,), {"id": A, "name": "鲸"})
        self.save(personas, {"current": A, "bindings": {DESKTOP: A, QQ: A}, "items": [
            {"id": A, "name": "鲸", "text": "角色A", "keywords": ["鲸鲸"]},
            {"id": B, "name": "猫", "text": "角色B", "keywords": ["猫猫"]},
        ]})
        data = {"facts": []}
        desktop_memory._state(data)["qq_links"] = {}
        self.save(memory, data)
        self.save(relation, {"records": [], "desktop_receipts": {}})
        self.save(chatlog, {})

    def save(self, module, data):
        jsonstore.dump(module.FILE, data)
        module._cache = None

    def bind(self, mode="unified-v1", user="12345"):
        data = copy.deepcopy(memory._load())
        row = {"qq_user": user, "persona_id": A}
        if mode is not None:
            row["pool_mode"] = mode
        data["desktop_memory"]["qq_links"][DESKTOP] = row
        self.save(memory, data)

    def row(self, text, role="user", *, ago=60, pid=A, kind=None, **meta):
        if pid is not None:
            meta["persona_id"] = pid
        return {"role": role, "content": text, "ts": self.now - ago, "kind": kind, "meta": meta}

    def store(self, rows, scope=QQ, **slot):
        data = copy.deepcopy(chatlog._load())
        data[scope] = {"messages": rows, "summary": "MUST_NOT_IMPORT_SUMMARY", **slot}
        self.save(chatlog, data)

    def project(self, *, qq=False):
        return context.for_qq(QQ, "12345", persona_id=A) if qq else context.for_desktop(self.identity)

    def test_legacy_missing_and_unknown_modes_are_disabled_without_history_read(self):
        for mode in (None, "", "facts-v1", "unified-v2", True):
            self.bind(mode)
            with self.subTest(mode=mode), patch.object(chatlog, "recent") as recent:
                self.assertEqual(self.project(), "")
                self.assertEqual(self.project(qq=True), "")
                recent.assert_not_called()
        self.bind()
        data = copy.deepcopy(memory._load())
        data["desktop_memory"]["qq_links"].clear()
        self.save(memory, data)
        self.assertEqual(self.project(), "")
        self.assertEqual(self.project(qq=True), "")

    def test_bidirectional_projection_reads_only_opposite_canonical_scope(self):
        self.bind()
        self.store([self.row("QQ原话"), self.row("QQ回答", "assistant", ago=59)])
        self.store([self.row("桌面原话", pid=None), self.row("桌面回答", "assistant", ago=59, pid=None)], DESKTOP)
        self.store([self.row("旧默认容器")], "desktop:local-user")
        desktop, qq = self.project(), self.project(qq=True)
        self.assertIn("用户：QQ原话", desktop)
        self.assertIn("我：QQ回答", desktop)
        self.assertNotIn("桌面原话", desktop)
        self.assertIn("用户：桌面原话", qq)
        self.assertIn("我：桌面回答", qq)
        self.assertNotIn("QQ原话", qq)
        self.assertNotIn("旧默认容器", qq)
        self.assertNotIn("MUST_NOT_IMPORT_SUMMARY", desktop + qq)

    def test_unlink_immediately_removes_access_and_relink_has_no_projection_cache(self):
        self.bind()
        self.store([self.row("旧QQ")])
        self.assertIn("旧QQ", self.project())
        data = copy.deepcopy(memory._load())
        data["desktop_memory"]["qq_links"].clear()
        self.save(memory, data)
        self.assertEqual(self.project(), "")
        self.bind(user="12346")
        self.store([self.row("新QQ")], "private:12346")
        self.assertIn("新QQ", self.project())
        self.assertNotIn("旧QQ", self.project())
        self.assertEqual(context.for_qq(QQ, "12345", persona_id=A), "")

    def test_group_other_actor_other_persona_and_default_container_are_rejected(self):
        self.bind()
        self.store([self.row("不得跨界")], DESKTOP)
        for scope, uid, pid in (("group:12345", "12345", A), (QQ, "12346", A),
                                ("private:12346", "12346", A), (QQ, "12345", B)):
            with self.subTest(scope=scope, uid=uid, pid=pid):
                self.assertEqual(context.for_qq(scope, uid, persona_id=pid), "")
        other = desktop_relation.Identity("desktop:local-user:persona:" + B, B, "猫", (B,), {})
        default = desktop_relation.Identity("desktop:local-user", A, "鲸", (A,), {})
        self.assertEqual(context.for_desktop(other), "")
        self.assertEqual(context.for_desktop(default), "")

    def test_qq_untagged_and_wrong_persona_rows_cannot_cross_or_supply_parent(self):
        self.bind()
        self.store([self.row("合法未回复"), self.row("无tag", pid=None),
                    self.row("无tag的回答", "assistant", ago=59),
                    self.row("错角色", pid=B), self.row("错角色的回答", "assistant", ago=58),
                    self.row("新合法", ago=57), self.row("错tag回答", "assistant", ago=56, pid=B)])
        value = self.project()
        self.assertIn("合法未回复", value)
        self.assertIn("新合法", value)
        for text in ("无tag", "错角色", "错tag回答"):
            self.assertNotIn(text, value)

    def test_raw_text_routing_and_explicit_persona_are_distinct(self):
        self.bind()
        self.store([self.row("来自桌面")], DESKTOP)
        data = copy.deepcopy(personas._load())
        data["bindings"].pop(QQ)
        self.save(personas, data)
        self.assertEqual(context.for_qq(QQ, "12345", "猫猫"), "")
        self.assertIn("来自桌面", context.for_qq(QQ, "12345", "鲸鲸"))
        self.assertIn("来自桌面", context.for_qq(QQ, "12345", "猫猫", persona_id=A))

    def test_recalled_veto_invalid_and_host_rows_are_pairing_barriers(self):
        self.bind()
        rejected = [
            self.row("撤回原文", desktop_recalled=True),
            self.row("veto元数据", desktop_memory_veto=True),
            self.row("不要保存到长期记忆：红色狐狸"),
            self.row("无效用户", desktop_memory_intent="invalid"),
            self.row("主机命令", desktop_memory_command=True),
            self.row("记住：只属于记忆命令"),
        ]
        for qq in (False, True):
            for bad in rejected:
                with self.subTest(qq=qq, bad=bad["content"]):
                    self.store([self.row("保留失败输入"), bad,
                                self.row("不得移接的回答", "assistant", ago=59)], DESKTOP if qq else QQ,
                               desktop_recall_edits={"private": {"text": "不得读取journal"}})
                    value = self.project(qq=qq)
                    self.assertIn("保留失败输入", value)
                    self.assertNotIn(bad["content"], value)
                    self.assertNotIn("不得移接", value)
                    self.assertNotIn("不得读取journal", value)
        self.store([self.row("待回复"), self.row("主机失败", "assistant", desktop_chat_failure=True),
                    self.row("主机回执", "assistant", desktop_memory_notice="remember:ok")])
        value = self.project()
        self.assertIn("待回复", value)
        self.assertNotIn("主机失败", value)
        self.assertNotIn("主机回执", value)

    def test_attachments_quotes_and_non_chat_kinds_do_not_cross(self):
        self.bind()
        rows = []
        for kind in ("forward", "pic", "sticker", "media", "proactive", "care", "system"):
            rows.extend([self.row("排除kind=" + kind, kind=kind), self.row("排除回答", "assistant")])
        for key in ("desktop_quote_id", "desktop_media_ids", "desktop_attachment_ids"):
            rows.extend([self.row("排除meta=" + key, **{key: "owned"}), self.row("排除回答", "assistant")])
        for marker in ("原话 ｜引用原文：别人的话", "[用户发了一张图片] 原话",
                       "[附带了文件：owned.txt]", "原话 [附带视频；未读取内容]", "[CQ:image,file=owned]"):
            rows.extend([self.row(marker), self.row("排除回答", "assistant")])
        rows.append(self.row("普通保留"))
        self.store(rows)
        self.assertEqual(len(self.project().splitlines()[1:]), 1)
        self.assertTrue(self.project().splitlines()[1].startswith("用户：普通保留 ［来源时间："))

    def test_unanswered_users_remain_but_orphan_or_second_assistant_does_not(self):
        self.bind()
        self.store([self.row("开头孤立回复", "assistant"),
                    self.row("模型失败留下的原话", desktop_input_pending="digest", desktop_memory_source="ineligible"),
                    self.row("继续原话", ago=59), self.row("实际回复", "assistant", ago=58),
                    self.row("第二个孤立回复", "assistant", ago=57)])
        value = self.project()
        self.assertIn("模型失败留下的原话", value)
        self.assertIn("用户：继续原话", value)
        self.assertIn("我：实际回复", value)
        self.assertNotIn("孤立回复", value)
        self.assertNotIn("ineligible", value)
        self.assertNotIn("digest", value)

    def test_dates_reuse_model_projection_and_24_hour_window_is_strict(self):
        self.bind()
        yesterday = self.row("昨日原话", ago=13 * 3600)
        self.store([self.row("过期", ago=context.MAX_AGE + 1), self.row("未来", ago=-1),
                    yesterday, self.row("今天原话", ago=60)])
        value = self.project()
        expected = chatlog.model_history_message(yesterday, now=self.now, include_time=False)["content"]
        self.assertIn("用户：" + expected, value)
        self.assertIn("来源时间：2026-11-03 23:00:00", value)
        self.assertNotIn("（昨天", value)
        self.assertIn("用户：今天原话", value)
        self.assertNotIn("过期", value)
        self.assertNotIn("未来", value)
        for stamp in (None, True, "0", float("inf"), float("nan")):
            bad = self.row("坏日期"); bad["ts"] = stamp
            self.store([bad, self.row("没有父输入的回复", "assistant")])
            self.assertEqual(self.project(), "")

    def test_scan_and_message_limits_preserve_complete_latest_pairs(self):
        self.bind()
        rows = []
        for i in range(60):
            rows.extend([self.row(f"U{i:02d}", ago=120 - 2*i),
                         self.row(f"A{i:02d}", "assistant", ago=119 - 2*i)])
        self.store(rows)
        with patch.object(chatlog, "recent", wraps=chatlog.recent) as recent:
            value = self.project()
        recent.assert_called_once_with(QQ, limit=100, for_model=False,
                                       include_meta=True, include_recalled=True)
        lines = value.splitlines()[1:]
        self.assertEqual(len(lines), 24)
        self.assertTrue(lines[0].startswith("用户：U48 ［来源时间："))
        self.assertTrue(lines[-1].startswith("我：A59 ［来源时间："))
        self.store([self.row("被窗口裁掉的父输入"), self.row("窗口孤立回复", "assistant")]
                   + [self.row("旧无tag", pid=None) for _ in range(99)])
        self.assertEqual(self.project(), "")

    def test_character_budget_includes_header_labels_dates_and_pair_parent(self):
        self.bind()
        self.store([self.row("可用旧输入", ago=80), self.row("可用旧回复", "assistant", ago=79),
                    self.row("长" * 3000, ago=70), self.row("不得孤立跨入", "assistant", ago=69),
                    self.row("新" * 1200, ago=60), self.row("答" * 1200, "assistant", ago=59)])
        value = self.project()
        self.assertLessEqual(len(value), 3000)
        self.assertIn("可用旧输入", value)
        self.assertIn("新" * 1200, value)
        self.assertIn("答" * 1200, value)
        self.assertNotIn("不得孤立跨入", value)
        self.store([self.row("长" * 4000)])
        self.assertEqual(self.project(), "")

    def test_projection_never_writes_mutates_or_exports_source_authority(self):
        self.bind()
        self.store([self.row("失败仍可聊", desktop_memory_source="ineligible", desktop_message_id="a" * 32),
                    self.row("收到", "assistant", ago=59)])
        self.store([self.row("桌面仍可聊", desktop_memory_source="eligible:owned", desktop_message_id="b" * 32)], DESKTOP)
        # Warm read-only stores before recording both their bytes and live state.
        memory._load(); personas._load(); chatlog._load()
        before_cache = [copy.deepcopy(m._cache) for m in (memory, personas, chatlog)]
        before_files = {p.name: p.read_bytes() for p in self.root.iterdir()}
        with (patch.object(jsonstore, "dump", side_effect=AssertionError("projection wrote a store")),
              patch.object(chatlog, "append", side_effect=AssertionError("projection appended history")),
              patch.object(chatlog, "summary", side_effect=AssertionError("projection read a summary")),
              patch.object(desktop_memory, "enqueue", side_effect=AssertionError("projection proposed memory")),
              patch.object(chatlog, "_desktop_model_row", wraps=chatlog._desktop_model_row) as model_row,
              patch.object(chatlog, "model_history_message", wraps=chatlog.model_history_message) as model_message):
            values = self.project() + self.project(qq=True)
        self.assertEqual(model_row.call_count, 3)
        self.assertEqual(model_message.call_count, 3)
        self.assertEqual(before_cache, [m._cache for m in (memory, personas, chatlog)])
        self.assertEqual(before_files, {p.name: p.read_bytes() for p in self.root.iterdir()})
        for secret in ("eligible:owned", "ineligible", "a" * 32, "b" * 32, "MUST_NOT_IMPORT_SUMMARY"):
            self.assertNotIn(secret, values)

    def test_live_received_text_crosses_before_disk_flush_and_dates_both_ends(self):
        self.bind()
        # Actual append/cache metadata encoding, rather than hand-written rows.
        # Disk publication isn't required before the next endpoint's request.
        with patch.object(chatlog, '_save') as save:
            chatlog.append(QQ, 'user', 'Python任务跑着，正在做角色模型', meta={'persona_id': A}, defer=True)
            chatlog.append(DESKTOP, 'user', '桌面刚聊到晚饭', kind='chat', defer=True)
            self.assertTrue(save.call_args.kwargs['defer'])
            self.assertIn('正在做角色模型', self.project())
            self.assertIn('桌面刚聊到晚饭', self.project(qq=True))
        stamp = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(self.now))
        self.assertIn('来源时间：' + stamp, self.project())
        self.assertIn('来源时间：' + stamp, self.project(qq=True))
        report = context.status(self.identity)
        self.assertEqual(report['reason'], 'ready')
        self.assertEqual(report['qq']['selected'], 1)
        self.assertEqual(report['desktop']['selected'], 1)
        self.assertNotIn('晚饭', str(report))
        self.assertNotIn('角色模型', str(report))

    def test_status_explains_missing_upgrade_route_and_filters_without_text(self):
        for mode, reason in ((None, 'upgrade_required'), ('unified-v1', 'ready')):
            self.bind(mode)
            with patch.object(chatlog, 'recent', wraps=chatlog.recent) as recent:
                self.assertEqual(context.status(self.identity)['reason'], reason)
                self.assertEqual(recent.call_count, 0 if mode is None else 2)
        self.store([self.row('UNTAGGED_PRIVATE', pid=None), self.row('WRONG_ROLE_PRIVATE', pid=B),
                    self.row('VETO_PRIVATE', desktop_memory_veto=True), self.row('RIGHT_ROLE_PRIVATE')])
        personas._load()['bindings'][QQ] = B
        report = context.status(self.identity)
        self.assertEqual(report['reason'], 'route_mismatch')
        self.assertEqual({k: report['qq'][k] for k in ('untagged', 'other_role', 'excluded', 'selected')},
                         dict(untagged=1, other_role=1, excluded=1, selected=1))
        self.assertNotIn('PRIVATE', str(report))
        with patch.object(config, 'CHATLOG_ENABLED', False), patch.object(chatlog, 'recent') as recent:
            self.assertEqual(context.status(self.identity)['reason'], 'history_disabled')
            recent.assert_not_called()

    def test_clear_and_reload_cannot_recover_summary_journal_or_prior_projection(self):
        self.bind()
        for qq in (False, True):
            self.now += 120
            scope = DESKTOP if qq else QQ
            self.store([self.row("清空前的原话"), self.row("清空前的回复", "assistant", ago=59)], scope,
                       desktop_recall_edits={"a" * 32: {"text": "journal原文"}})
            self.assertIn("清空前", self.project(qq=qq))
            chatlog.clear(scope)
            chatlog.reload()
            self.assertEqual(self.project(qq=qq), "")
            self.assertEqual(self.project(qq=qq), "")

    def test_disabled_chatlog_and_missing_resolver_support_fail_closed(self):
        self.bind()
        self.store([self.row("不可读取")])
        with patch.object(config, "CHATLOG_ENABLED", False), patch.object(chatlog, "recent") as recent:
            self.assertEqual(self.project(), "")
            self.assertEqual(self.project(qq=True), "")
            recent.assert_not_called()
        with patch.object(links, "unified", None, create=True):
            self.assertEqual(self.project(), "")
        with patch.object(links, "for_qq", None, create=True):
            self.assertEqual(self.project(qq=True), "")

    def test_pool_mode_alone_cannot_bypass_resolver_or_canonical_identity(self):
        self.bind()
        self.store([self.row("不得绕过")])
        with patch.object(links, "unified", return_value=False, create=True):
            self.assertEqual(self.project(), "")
        wrong = desktop_relation.Identity("desktop:local-user:persona:" + B, B, "猫", (B,), {})
        with patch.object(links, "for_qq", return_value=wrong, create=True):
            self.assertEqual(self.project(qq=True), "")


if __name__ == "__main__":
    unittest.main()
