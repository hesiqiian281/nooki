"""NL-M1 pure protocol tests: synthetic facts; no config, API, store or window."""
import dataclasses
import json
import unittest

from core import desktop_memory_intent as mi

SCOPE = "desktop:local-user:persona:p_12345678"
BINDING = mi.Binding(SCOPE, "p_12345678", "request-1", 1, 7)
BLUE = "测试暗号是蓝色鲸鱼"
RED = "测试暗号是红色狐狸"


def source(text=BLUE, n=1, **changes):
    return dataclasses.replace(mi.Source(f"{n:032x}", f"turn-{n}", text, 100.0,
                                        SCOPE, BINDING.persona_id, 1), **changes)


def frame(text="这件事你以后记着点：" + BLUE, **changes):
    args = dict(enabled=True, binding=BINDING, current=source(text), now=100.0, deadline=150.0)
    args.update(changes)
    return mi.build_context(**args)


def envelope(intent="none", **changes):
    item = dict(intent=intent, source_id="", quote="", text="", target_id="", question="")
    item.update(changes)
    return json.dumps(dict(version=1, reply="嗯", memory=item), ensure_ascii=False)


class MemoryIntentContextTests(unittest.TestCase):
    def test_disabled_does_not_inspect_arguments(self):
        self.assertIsNone(mi.build_context(binding=object(), current=object(), history=object()))

    def test_enablement_cannot_be_truthy_string(self):
        with self.assertRaisesRegex(mi.IntentError, "enablement_invalid"):
            frame(enabled="true")

    def test_context_is_immutable_and_does_not_publish_authority(self):
        ctx = frame()
        with self.assertRaises(dataclasses.FrozenInstanceError):
            ctx.deadline = 1000
        payload = mi.model_payload(ctx)
        self.assertEqual(set(payload), {"current_request", "current_source_id", "sources", "targets"})
        for word in (SCOPE, BINDING.request_id, "confirmed", "deadline", "memory_revision"):
            self.assertNotIn(word, json.dumps(payload))

    def test_bad_identity_or_scope_is_rejected(self):
        for changes in ({"scope": "private:123"}, {"persona_id": "p_87654321"},
                        {"request_id": ""}, {"history_epoch": True}, {"memory_revision": -1}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                frame(binding=dataclasses.replace(BINDING, **changes))

    def test_no_new_or_infinite_deadline(self):
        for deadline in (100, 99, float("inf"), float("nan"), True, None):
            with self.subTest(deadline=deadline), self.assertRaises(mi.IntentError):
                frame(deadline=deadline)
        self.assertEqual(frame(deadline=103).deadline, 103)

    def test_current_old_future_or_foreign_is_rejected(self):
        for changes in ({"at": -21}, {"at": 101}, {"scope": "desktop:local-user"},
                        {"persona_id": "p_87654321"}, {"history_epoch": 2}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                frame(current=source(**changes))

    def test_only_last_two_completed_turns_and_no_partial_text(self):
        ctx = frame(history=[source("第一条", 2, at=90), source("第二条", 3, at=91),
                             source("第三条", 4, at=92)])
        self.assertEqual([s.text for s in ctx.sources], ["第二条", "第三条", ctx.current.text])

    def test_blocked_turn_does_not_expand_back_to_older_turns(self):
        ctx = frame(history=[source("旧事实", 2, at=90), source(RED, 3, at=91, kind="veto"),
                             source("不确定", 4, at=92, kind="uncertain")])
        self.assertEqual(ctx.sources, (ctx.current,))

    def test_old_source_is_excluded(self):
        ctx = frame(history=[source("很久以前", 2, at=-21)])
        self.assertEqual(ctx.sources, (ctx.current,))

    def test_quoted_attachment_veto_uncertain_never_become_sources(self):
        for kind in ("quote", "attachment", "veto", "uncertain"):
            with self.subTest(kind=kind):
                ctx = frame(history=[source(RED, 2, at=90, kind=kind)])
                self.assertNotIn(RED, str(mi.model_payload(ctx)))
                blocked = frame(current=source(RED, kind=kind), history=[source(BLUE, 2, at=90)])
                self.assertEqual(blocked.sources, ())
                self.assertEqual(blocked.targets, ())

    def test_duplicate_current_turn_out_of_order_or_foreign_history_is_rejected(self):
        for history in ([source(BLUE)], [source(BLUE, 2, turn_id="turn-1")],
                        [source(BLUE, 2, at=95), source(RED, 3, at=90)],
                        [source(BLUE, 2, at=90, history_epoch=2)]):
            with self.subTest(history=history), self.assertRaises(mi.IntentError):
                frame(history=history)

    def test_history_messages_and_character_limits(self):
        with self.assertRaisesRegex(mi.IntentError, "history_limit"):
            frame(history=[source("短", i + 2, at=90) for i in range(31)])
        ctx = frame(current=source("现" * 1000), history=[
            source("旧" * 1000, i + 2, at=90, turn_id="completed") for i in range(6)])
        self.assertLessEqual(len(ctx.sources), 6)
        self.assertEqual(sum(len(s.text) for s in ctx.sources), 3000)
        self.assertTrue(all(len(s.text) == 1000 for s in ctx.sources))
        ctx = frame(history=[source("短", i + 2, at=90, turn_id="completed") for i in range(9)])
        self.assertEqual(len(ctx.sources), 6)

    def test_target_limits_duplicates_revision_and_literal_are_checked(self):
        target = mi.Target("m_0123456789", BLUE, 1)
        self.assertEqual(frame(targets=[target]).targets, (target,))
        for targets in ([target] * 9, [target, target],
                        [dataclasses.replace(target, revision=True)],
                        [dataclasses.replace(target, memory_id="foreign")]):
            with self.subTest(targets=targets), self.assertRaises(mi.IntentError):
                frame(targets=targets)


class MemoryIntentResponseTests(unittest.TestCase):
    def parse(self, raw, ctx=None, **changes):
        args = dict(live_binding=BINDING, now=101, cancelled=False)
        args.update(changes)
        return mi.parse_response(ctx or frame(), raw, **args)

    def remember(self, text=BLUE, **changes):
        args = dict(source_id=source().message_id, quote=text, text=text)
        args.update(changes)
        return envelope("remember", **args)

    def test_fake_model_envelope_accepts_natural_save_as_proposal_only(self):
        for text in ("这件事以后帮我留意：" + BLUE, BLUE + "，替我记着点", "我不喝咖啡，帮我记着"):
            with self.subTest(text=text):
                fact = "我不喝咖啡" if "咖啡" in text else BLUE
                result = self.parse(self.remember(fact), frame(text))
                self.assertEqual(result.text, fact)
                self.assertTrue(result.requires_host_authorization)
        # These are supplied fake-model decisions, not proof of real semantic accuracy.

    def test_bounded_follow_up_can_reference_one_prior_user_source(self):
        prior = source("我周五交作业", 2, at=90)
        ctx = frame("帮我记一下刚才那件事", history=[prior])
        result = self.parse(self.remember(prior.text, source_id=prior.message_id), ctx)
        self.assertEqual(result.text, prior.text)
        self.assertTrue(result.requires_host_authorization)

    def test_ordinary_statement_can_be_none_without_memory_operation(self):
        result = self.parse(envelope(), frame("我最近喜欢红茶"))
        self.assertEqual(result.intent, "none")
        self.assertFalse(result.requires_host_authorization)

    def test_empty_or_ambiguous_request_can_ask_without_writing(self):
        result = self.parse(envelope("clarify", question="你想让我记住哪件事？"), frame("帮我记一下"))
        self.assertEqual(result.intent, "clarify")
        self.assertEqual(result.target_id, "")
        self.assertFalse(result.requires_host_authorization)

    def test_no_store_refers_only_to_current_and_has_no_delete(self):
        phrase = "别记住这句话：" + RED
        ctx = frame(phrase)
        result = self.parse(envelope("no_store", source_id=ctx.current.message_id, quote=phrase), ctx)
        self.assertEqual(result.intent, "no_store")
        self.assertEqual(result.text, "")
        self.assertFalse(result.requires_host_authorization)

    def test_known_refused_source_cannot_be_reused_later(self):
        old = source(RED, 2, at=90, kind="veto")
        ctx = frame("帮我记一下那个", history=[old])
        with self.assertRaisesRegex(mi.IntentError, "source_unknown"):
            self.parse(self.remember(RED, source_id=old.message_id), ctx)

    def test_correction_and_forget_require_host_authorization_and_known_target(self):
        target = mi.Target("m_0123456789", "我周五交作业", 3)
        ctx = frame("不是周五了，改成周六", targets=[target])
        corrected = self.parse(envelope("correct", source_id=ctx.current.message_id,
                                       quote="周六", text="周六", target_id=target.memory_id), ctx)
        self.assertTrue(corrected.requires_host_authorization)
        ctx = frame("忘掉之前交作业的那条", targets=[target])
        forgotten = self.parse(envelope("forget", source_id=ctx.current.message_id,
                                       quote=ctx.current.text, target_id=target.memory_id), ctx)
        self.assertTrue(forgotten.requires_host_authorization)
        self.assertEqual(target.text, "我周五交作业")

    def test_unknown_target_or_target_on_remember_or_no_store_is_rejected(self):
        for raw in (envelope("forget", source_id=source().message_id, quote=BLUE, target_id="m_0123456789"),
                    self.remember(target_id="m_0123456789"),
                    envelope("no_store", source_id=source().message_id, quote=BLUE, target_id="m_0123456789")):
            with self.subTest(raw=raw), self.assertRaises(mi.IntentError):
                self.parse(raw)

    def test_source_cannot_be_forged_or_rewritten_or_have_persona_suffix(self):
        for changes in ({"source_id": "f" * 32}, {"quote": RED, "text": RED},
                        {"text": BLUE + "鲸鲸"}, {"quote": "", "text": ""}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                self.parse(self.remember(**changes))

    def test_stale_response_does_not_refresh_deadline_or_source_age(self):
        for now in (150, 99, float("nan"), float("inf"), True):
            with self.subTest(now=now), self.assertRaisesRegex(mi.IntentError, "request_expired"):
                self.parse(self.remember(), now=now)
        ctx = frame(deadline=500)
        with self.assertRaisesRegex(mi.IntentError, "source_expired"):
            self.parse(self.remember(), ctx, now=221)
        self.assertEqual(ctx.deadline, 500)

    def test_changed_request_scope_role_epoch_or_revision_is_rejected(self):
        for changes in ({"request_id": "request-2"}, {"scope": "desktop:local-user"},
                        {"persona_id": "p_87654321", "scope": "desktop:local-user:persona:p_87654321"},
                        {"history_epoch": 2}, {"memory_revision": 8}):
            with self.subTest(changes=changes), self.assertRaisesRegex(mi.IntentError, "binding_changed"):
                self.parse(self.remember(), live_binding=dataclasses.replace(BINDING, **changes))

    def test_cancelled_or_unknown_cancellation_does_not_return_a_proposal(self):
        for flag, reason in ((True, "request_cancelled"), ("false", "cancellation_invalid"),
                             (None, "cancellation_invalid")):
            with self.subTest(flag=flag), self.assertRaisesRegex(mi.IntentError, reason):
                self.parse(self.remember(), cancelled=flag)

    def test_unhashable_host_fields_and_huge_clock_are_denied_cleanly(self):
        for changes in ({"binding": dataclasses.replace(BINDING, scope=[])},
                        {"current": source(kind=[])}, {"now": 10 ** 1000}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                frame(**changes)

    def test_bad_json_fences_arrays_duplicate_fields_nonfinite_and_extra_authority_are_rejected(self):
        good = self.remember()
        for raw in ("not-json", "```json\n" + good + "\n```", "[]", "{}", good[:-1],
                    good.replace('"version": 1', '"version": 1, "version": 1'),
                    good.replace('"version": 1', '"version": NaN'),
                    good.replace('"version": 1', '"version": ' + "9" * 5000),
                    good.replace('"version": 1', '"version": 1e9999'),
                    good.replace('"version": 1', '"version": true'),
                    good.replace('"intent": "remember"', '"intent": "remember", "confirmed": true'),
                    good.replace('"intent": "remember"', '"intent": ["remember","forget"]'),
                    " " * 16001):
            with self.subTest(raw=raw[:80]), self.assertRaises(mi.IntentError):
                self.parse(raw)

    def test_none_clarify_and_other_intents_cannot_smuggle_operations(self):
        for raw in (envelope(source_id=source().message_id), envelope("clarify"),
                    envelope("clarify", question="哪条？", text=BLUE), envelope(question="哪条？"), envelope(question=" "),
                    self.remember(question="顺便发送吗？"), envelope("send")):
            with self.subTest(raw=raw), self.assertRaises(mi.IntentError):
                self.parse(raw)

    def test_blocked_current_cannot_authorize_operation(self):
        for kind in ("quote", "attachment", "uncertain", "veto"):
            with self.subTest(kind=kind), self.assertRaisesRegex(mi.IntentError, "operation_ineligible"):
                self.parse(self.remember(), frame(current=source(kind=kind)))

    def test_malformed_strings_are_rejected_without_echoing_input(self):
        for text in (BLUE + "\x00", BLUE + "\ud800"):
            with self.subTest(text=repr(text)), self.assertRaises(mi.IntentError) as caught:
                self.parse(self.remember(text))
            self.assertNotIn(BLUE, str(caught.exception))

    def test_same_response_can_only_repeat_data_not_execute_a_second_write(self):
        ctx = frame()
        a = self.parse(self.remember(), ctx)
        b = self.parse(self.remember(), ctx)
        self.assertEqual(a, b)
        self.assertTrue(a.requires_host_authorization)
        self.assertFalse(hasattr(mi, "execute"))


class NoneReplyProjectionTests(unittest.TestCase):
    def project(self, raw, **changes):
        args = dict(live_binding=BINDING, now=101.0, cancelled=False)
        args.update(changes)
        return mi.project_none_reply(frame(), raw, **args)

    def test_none_field_blemishes_project_only_reply_but_strict_parser_still_rejects(self):
        variants = [{"intent": "none"}, {"intent": "none", "source_id": None},
                    dict(intent="none", source_id="forged-source", quote="残留原话", text="不能写入", target_id="stale", question="残留追问")]
        for field in ("source_id", "quote", "text", "target_id", "question"):
            for value in (None, "残留值"):
                item = json.loads(envelope())["memory"]
                item[field] = value
                variants.append(item)
        for item in variants:
            with self.subTest(memory=item):
                raw = json.dumps(dict(version=1, reply="想问什么？我在听。", memory=item), ensure_ascii=False)
                self.assertEqual(self.project(raw), "想问什么？我在听。")
                with self.assertRaises(mi.IntentError):
                    mi.parse_response(frame(), raw, live_binding=BINDING, now=101, cancelled=False)

    def test_not_a_write_proposal_even_when_source_looks_valid(self):
        for intent in ("remember", "correct", "forget", "no_store", "clarify", "NONE", "none ", None):
            for source_id in (source().message_id, "forged-source", None):
                with self.subTest(intent=intent, source_id=source_id), self.assertRaises(mi.IntentError):
                    self.project(envelope(intent, source_id=source_id, quote=BLUE, text=BLUE))

    def test_complete_exact_json_only_and_nested_duplicates_never_project(self):
        raw = envelope()
        broken = ["嗯", "", "[]", "null", '"x"', raw[:-1], raw + " suffix", "x" * 16001,
                  "```json\n" + raw + "\n```",
                  raw.replace('"version": 1', '"version": 1, "version": 1'),
                  raw.replace('"intent": "none"', '"intent": "none", "intent": "none"'),
                  raw.replace('"source_id": ""', '"source_id": {"x": 1, "x": 2}'),
                  raw.replace('"version": 1', '"version": true'),
                  raw.replace('"version": 1', '"version": 1.0')]
        for item in ([], None, "none", {"intent": "none", "unknown": "field"}):
            broken.append(json.dumps(dict(version=1, reply="嗯", memory=item)))
        broken.append(json.dumps(dict(version=1, reply="嗯", memory={"intent": "none"}, extra=True)))
        for value in ("NaN", "Infinity", "-Infinity", "1e309", "999999999999999999999999"):
            broken.append('{"version":1,"reply":"嗯","memory":{"intent":"none","text":' + value + '}}')
        for value in broken:
            with self.subTest(raw=value[:90]), self.assertRaises(mi.IntentError):
                self.project(value)

    def test_reply_must_be_nonempty_valid_and_at_most_2000_characters(self):
        for reply in (None, True, {}, "", " \n", "x" * 2001, "坏\x00字符", "坏\ud800字符"):
            with self.subTest(reply=repr(reply)), self.assertRaises(mi.IntentError):
                self.project(json.dumps(dict(version=1, reply=reply, memory={"intent": "none"})))
        good = "我" * 2000
        self.assertEqual(self.project(json.dumps(dict(version=1, reply=good, memory={"intent": "none"}))), good)

    def test_same_binding_original_deadline_and_cancel_are_mandatory(self):
        for key, value in (("scope", "desktop:local-user"), ("persona_id", "p_87654321"),
                           ("request_id", "request-2"), ("history_epoch", 2), ("memory_revision", 8)):
            with self.subTest(key=key), self.assertRaises(mi.IntentError):
                self.project(envelope(), live_binding=dataclasses.replace(BINDING, **{key: value}))
        for changes in ({"now": 150}, {"now": 99}, {"now": float("nan")}, {"cancelled": True},
                        {"cancelled": "false"}, {"cancelled": None}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                self.project(envelope(), **changes)

    def test_false_success_claims_are_shared_policy_and_never_projected(self):
        for reply in ("已保存", "已经保存", "记住了", "记下了", "已经记住", "已删除", "已更正", "已更新", "已忘记"):
            self.assertTrue(mi.claims_memory_success(reply))
            with self.subTest(reply=reply), self.assertRaisesRegex(mi.IntentError, "unverified_success_claim"):
                self.project(json.dumps(dict(version=1, reply=reply, memory={"intent": "none"})))

    def test_prompt_explicitly_requires_empty_strings_not_null(self):
        self.assertIn('空字符串""，不能是null或省略', mi.INSTRUCTION)
        self.assertIn("人设和历史只影响reply", mi.INSTRUCTION)



class M6CompatibleResponseTests(unittest.TestCase):
    def parse(self, raw, **changes):
        args = dict(live_binding=BINDING, now=101, cancelled=False)
        args.update(changes)
        return mi.parse_compatible_response(frame(), raw, **args)

    def remember(self, **changes):
        return envelope("remember", source_id=source().message_id, quote=BLUE, text=BLUE, **changes)

    def test_only_selected_unused_nulls_are_accepted_by_adapter_not_strict_parser(self):
        for changes in ({"target_id": None}, {"question": None}, {"target_id": None, "question": None}):
            raw = self.remember(**changes)
            with self.subTest(changes=changes):
                with self.assertRaisesRegex(mi.IntentError, "text_invalid"):
                    mi.parse_response(frame(), raw, live_binding=BINDING, now=101, cancelled=False)
                proposal = self.parse(raw)
                self.assertEqual(proposal.text, BLUE)
                self.assertEqual(proposal.source_id, source().message_id)
                self.assertEqual((proposal.target_id, proposal.question), ("", ""))
                self.assertTrue(proposal.requires_host_authorization)

    def test_critical_remember_fields_and_nonnull_unused_values_are_never_repaired(self):
        for field in ("source_id", "quote", "text"):
            for value in (None, False, 0, [], {}, "", "forged"):
                body = json.loads(self.remember())
                body["memory"][field] = value
                with self.subTest(field=field, value=value), self.assertRaises(mi.IntentError):
                    self.parse(json.dumps(body))
        for field in ("target_id", "question"):
            for value in (False, 0, [], "not empty"):
                with self.subTest(field=field, value=value), self.assertRaises(mi.IntentError):
                    self.parse(self.remember(**{field: value}))
        for field in ("source_id", "quote", "text", "target_id", "question"):
            body = json.loads(self.remember())
            del body["memory"][field]
            with self.subTest(missing=field), self.assertRaises(mi.IntentError):
                self.parse(json.dumps(body))

    def test_raw_crlf_and_only_reply_crlf_are_presentation_changes(self):
        body = json.loads(self.remember())
        body["reply"] = "第一行\r\n第二行\t说明"
        raw = json.dumps(body, ensure_ascii=False, indent=2).replace("\n", "\r\n")
        proposal = self.parse(raw)
        self.assertEqual(proposal.reply_draft, "第一行\n第二行\t说明")
        self.assertEqual(proposal.text, BLUE)
        for field in ("source_id", "quote", "text", "target_id", "question"):
            bad = json.loads(self.remember())
            bad["memory"][field] += "\r\n"
            with self.subTest(field=field), self.assertRaises(mi.IntentError) as caught:
                self.parse(json.dumps(bad))
            self.assertEqual(mi.diagnostic(caught.exception), ("memory." + field, "control"))
        for value in ("bare\rreturn", chr(0), chr(0xD800)):
            body["reply"] = value
            with self.subTest(reply=repr(value)), self.assertRaises(mi.IntentError) as caught:
                self.parse(json.dumps(body))
            self.assertEqual(mi.diagnostic(caught.exception), ("reply", "control"))

    def test_correct_and_forget_unused_question_null_does_not_repair_target(self):
        target = mi.Target("m_1234567890", "旧的合成记忆", 1)
        ctx = frame(targets=[target])
        for intent in ("correct", "forget"):
            raw = envelope(intent, source_id=source().message_id, quote=BLUE,
                           text=BLUE if intent == "correct" else "", target_id=target.memory_id, question=None)
            proposal = mi.parse_compatible_response(ctx, raw, live_binding=BINDING, now=101, cancelled=False)
            self.assertEqual(proposal.target_id, target.memory_id)
            for value in (None, "", "m_fffffffff0", True):
                bad = json.loads(raw)
                bad["memory"]["target_id"] = value
                with self.subTest(intent=intent, value=value), self.assertRaises(mi.IntentError):
                    mi.parse_compatible_response(ctx, json.dumps(bad), live_binding=BINDING, now=101, cancelled=False)

    def test_strict_structure_numbers_duplicates_and_complete_json_stay_required(self):
        raw = self.remember(target_id=None)
        cases = [raw[:-1], "~~~json" + raw + "~~~", "reply: 嗯", raw + "{}"]
        for value in ("true", "1.0", "NaN", "Infinity", "1234567890123", '1, "version": 1'):
            cases.append(raw.replace('"version": 1', '"version": ' + value))
        for field, value in (("reply", '"嗯"'), ("question", '""')):
            body = json.loads(raw)
            if field == "reply":
                body["reply"] = "嗯"
            raw_body = json.dumps(body, ensure_ascii=False)
            cases.append(raw_body.replace('"' + field + '": ' + value,
                                           '"' + field + '": ' + value + ', "' + field + '": ' + value))
        for field in ("extra", "memory_notice"):
            body = json.loads(raw)
            body[field] = "remember:ok"
            cases.append(json.dumps(body))
            body = json.loads(raw)
            body["memory"][field] = "untrusted"
            cases.append(json.dumps(body))
        for bad in cases:
            with self.subTest(raw=bad[:70]), self.assertRaises(mi.IntentError):
                self.parse(bad)

    def test_finite_diagnostics_identify_actual_field_and_kind(self):
        cases = [(None, ("raw", "type")), ("x" * 16001, ("raw", "length")),
                 (chr(0), ("raw", "control")), ("{", ("raw", "syntax"))]
        for field, value, kind in (("reply", None, "type"), ("reply", "x" * 2001, "length"),
                                   ("source_id", None, "type"), ("quote", "x" * 401, "length"),
                                   ("text", "bad" + chr(0) + "value", "control"), ("question", "x" * 121, "length")):
            body = json.loads(self.remember())
            if field == "reply":
                body[field] = value
            else:
                body["memory"][field] = value
            cases.append((json.dumps(body), (field if field == "reply" else "memory." + field, kind)))
        for raw, expected in cases:
            with self.subTest(expected=expected), self.assertRaises(mi.IntentError) as caught:
                self.parse(raw)
            self.assertEqual(mi.diagnostic(caught.exception), expected)
            self.assertIn(str(caught.exception), {"text_invalid", "response_invalid"})
        error = mi.IntentError("text_invalid", field="untrusted secret", kind="untrusted body")
        self.assertEqual(mi.diagnostic(error), ("unknown", "unknown"))
        error.field = "secret changed later"
        self.assertEqual(mi.diagnostic(error), ("unknown", "unknown"))

    def test_original_cancel_expiry_and_all_binding_components_still_gate_adapter(self):
        raw = self.remember(target_id=None)
        for flag in (True, None, "false"):
            with self.subTest(cancelled=flag), self.assertRaises(mi.IntentError):
                self.parse(raw, cancelled=flag)
        for now in (99, 150, float("nan"), True):
            with self.subTest(now=now), self.assertRaises(mi.IntentError):
                self.parse(raw, now=now)
        for changes in ({"scope": "desktop:local-user"}, {"persona_id": "p_87654321"},
                        {"history_epoch": 2}, {"memory_revision": 8}, {"request_id": "another"}):
            with self.subTest(changes=changes), self.assertRaises(mi.IntentError):
                self.parse(raw, live_binding=dataclasses.replace(BINDING, **changes))

if __name__ == "__main__":
    unittest.main()
