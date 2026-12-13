import ast
import asyncio
import hmac
import json
from pathlib import Path
import time
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.responses import JSONResponse
from core import config, computer_assist_agent as agent, computer_model_config, computer_web_service as web
from core import owned_draft_service, desktop_tool_model, desktop_media
from core.computer_run_budget import ComputerRunBudget
from test_computer_public_content import content_packet

URL = "https://docs.github.com/"
GOAL = "查看公开链接"


def packet(name="web_navigate", generation=1, *, deadline=None, ref="b"):
    now = int(time.time() * 1000); deadline = deadline or now + 30000
    expiry = min(deadline, now + 12000) if name == "web_observe" else deadline
    return {"ok": True, "tool": name, "generation": generation, "url": URL if generation == 1 else URL + "guide",
        "snapshotRef": "e" * 48 if name == "web_observe" else None, "expiresAtMs": expiry,
        "elements": [{"ref": 1, "kind": "link", "name": "guide"}] if name == "web_observe" else [],
        "hostReceipt": {"version": 1, "source": "electron-main", "ref": ref * 48, "tool": name,
            "kind": "observation_available" if name == "web_observe" else "document_loaded", "generation": generation,
            "capturedAtMs": now - 1, "expiresAtMs": min(expiry, now + 60000)}}


def plan():
    return {"goal": GOAL, "route": "browser-semantic", "planRevision": 1, "missingInformation": [], "nextDecision": "observe",
        "subgoals": [{"id": "load", "title": "获取文档", "tool": "web_navigate", "successCriteria": "document_loaded"},
            {"id": "links", "title": "观察链接", "tool": "web_observe", "successCriteria": "observation_available"},
            {"id": "follow", "title": "查看链接", "tool": "web_follow", "successCriteria": "document_loaded"}]}


def read_context():
    return web.ComputerWebContext(packet("web_navigate"), session_id="a" * 48, origin=URL.rstrip("/"),
        deadline=int(time.time() * 1000) + 30000, revision="a" * 64, public_content=True)


def call(name, args):
    return {"content": "公开步骤", "tool_calls": [{"id": "synthetic", "type": "function", "function": {
        "name": name, "arguments": json.dumps(args)}}]}


class WebServiceTests(unittest.IsolatedAsyncioTestCase):
    async def run_submit_flow(self, *, early=False, repeated=False, fail_fill=False, early_after_prepare=False, information=False, early_after_second=False, progress_revision=False, exhausted_questions=False):
        from core.computer_web_capabilities import PREPARE, MANIFEST
        body = self.body()
        body.update(siteObservation=True, siteFields=True, siteInput=True, siteSubmit=True,
                    capabilityManifest=MANIFEST, maxSteps=12)
        initial_plan = plan()
        initial_plan['subgoals'] = initial_plan['subgoals'][:2] + [
            {'id': 'item', 'title': '填写Item', 'tool': 'web_fill_site', 'successCriteria': 'site_field_filled'},
            {'id': 'note', 'title': '填写Notes', 'tool': 'web_fill_site', 'successCriteria': 'site_field_filled'},
            {'id': 'prepare', 'title': '准备事务', 'tool': PREPARE['name'], 'successCriteria': PREPARE['receiptKind']}]
        finished = {**initial_plan, 'planRevision': 2, 'nextDecision': 'finish'}
        if information:
            initial_plan = {**initial_plan, 'missingInformation': ['需要确认提交权限'], 'nextDecision': 'ask_user'}
            finished['planRevision'] = 3
        turns = [call('computer_update_plan', initial_plan), call('web_observe', {}),
                 call('web_fill_site', {'snapshotRef': 'e' * 48, 'ref': 1, 'text': 'Whale'})]
        if exhausted_questions:
            turns[1:1] = [call('computer_update_plan', {**initial_plan, 'planRevision': revision,
                'nextDecision': 'ask_user', 'missingInformation': ['真实缺内容']}) for revision in [2, 3]]
        if progress_revision:
            turns.append(call('computer_update_plan', {**initial_plan, 'planRevision': 2, 'nextDecision': 'act'}))
        if early: turns.append({'content': '已填好，可以提交了'})
        if repeated:
            turns.append({'content': '不能继续，未提交'})
        else:
            if information:
                turns += [call('computer_update_plan', {**initial_plan, 'planRevision': 2,
                           'missingInformation': [], 'nextDecision': 'observe'})]
            turns += [call('web_observe', {}),
                      call('web_fill_site', {'snapshotRef': 'e' * 48, 'ref': 2, 'text': 'Hello'})]
            if early_after_second:
                turns.append({'content': '已经填完，请自行提交'})
            turns += [call('web_observe', {}), call(PREPARE['name'], {})]
            if early_after_prepare: turns.append({'content': '准备好了'})
            turns += [call('computer_update_plan', finished), {'content': '事务准备完成，尚未提交'}]
        self.model.side_effect = turns
        writes = 0
        def transform(event, value):
            nonlocal writes
            if event['kind'] != 'tool': return value
            value['hostReceipt']['ref'] = f"{event['sequence']:048x}"
            if event['tool'] == 'web_observe':
                value['elements'] = [{'ref': 1, 'kind': 'field', 'name': 'Item'},
                                     {'ref': 2, 'kind': 'field', 'name': 'Notes'}]
            if event['tool'] == 'web_fill_site':
                if fail_fill: return {'ok': False}
                writes += 1
                value['siteInput'] = {'textUnits': 5, 'networkFrozen': True, 'submitted': False, 'goalVerified': False}
                value['hostReceipt']['kind'] = 'site_field_filled'
            if event['tool'] == PREPARE['name']:
                value['expiresAtMs'] = min(body['expiresAtMs'], int(time.time() * 1000) + 12000)
                value['hostReceipt']['expiresAtMs'] = value['expiresAtMs']
                value['sitePreparation'] = {'fieldCount': 2, 'formVersion': writes, 'networkFrozen': True,
                                            'prepared': True, 'submitted': False, 'goalVerified': False}
                value['hostReceipt']['kind'] = PREPARE['receiptKind']
            return value
        await self.service.start(body)
        result, events = await self.pump(body, transform)
        return result, [e['tool'] for e in events if e['kind'] == 'tool']

    async def test_submit_early_prose_continues_once_without_replaying_verified_fields(self):
        result, tools = await self.run_submit_flow(early=True)
        self.assertTrue(result['ok'], result)
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertFalse(result['coordination']['goalVerified'])
        self.assertEqual(tools, ['web_observe', 'web_fill_site', 'web_observe', 'web_fill_site',
                                 'web_observe', 'web_prepare_site_submit'])
        self.assertEqual(self.model.await_count, 9)
        self.assertIn('本次仅提醒一次', self.model.call_args_list[4].args[0][-1]['content'])

    async def test_submit_repeated_prose_stops_bounded_without_automatic_prepare(self):
        result, tools = await self.run_submit_flow(early=True, repeated=True)
        self.assertEqual(self.model.await_count, 5)
        self.assertNotIn('web_prepare_site_submit', tools)
        self.assertEqual(tools.count('web_fill_site'), 1)
        self.assertNotEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertFalse(result['coordination']['goalVerified'])

    async def test_submit_prepared_prose_reminder_only_allows_plan_finish(self):
        result, tools = await self.run_submit_flow(early_after_prepare=True)
        self.assertTrue(result['ok'], result)
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertEqual(tools.count('web_prepare_site_submit'), 1)
        names = {t['function']['name'] for t in self.model.call_args_list[-2].args[1]}
        self.assertEqual(names, {'computer_update_plan'})

    async def test_submit_fill_failure_stops_without_reminder_or_prepare(self):
        result, tools = await self.run_submit_flow(fail_fill=True)
        self.assertFalse(result['ok'])
        self.assertEqual(self.model.await_count, 3)
        self.assertNotIn('web_prepare_site_submit', tools)

    async def test_submit_stale_missing_information_and_ask_user_cannot_silently_suppress_reminder(self):
        result, tools = await self.run_submit_flow(early=True, information=True)
        self.assertTrue(result['ok'], result)
        self.assertEqual(self.model.await_count, 10)
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertEqual(result['coordination']['plan']['missingInformation'], [])
        self.assertEqual(tools.count('web_fill_site'), 2)
        self.assertEqual(tools.count('web_prepare_site_submit'), 1)
        self.assertIn('不猜填', self.model.call_args_list[4].args[0][-1]['content'])

    async def test_submit_unresolved_information_remains_stopped_without_guessing_or_preparation(self):
        result, tools = await self.run_submit_flow(early=True, repeated=True, information=True)
        self.assertEqual(self.model.await_count, 5)
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'ask_user')
        self.assertTrue(result['coordination']['plan']['missingInformation'])
        self.assertEqual(tools, ['web_observe', 'web_fill_site'])

    async def test_submit_normal_flow_closes_on_verified_prepare_and_model_finish_without_extra_turn(self):
        result, tools = await self.run_submit_flow()
        self.assertTrue(result['ok'], result)
        self.assertEqual(self.model.await_count, 8)
        self.assertEqual(result['coordination']['plan']['planRevision'], 2)
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertFalse(result['coordination']['goalVerified'])
        self.assertEqual(tools.count('web_fill_site'), 2)
        self.assertEqual(tools.count('web_prepare_site_submit'), 1)
        for index, invocation in enumerate(self.model.call_args_list):
            catalog = {t['function']['name']: t['function'] for t in invocation.args[1]}
            self.assertIn('site-completion-v3', invocation.args[0][0]['content'])
            if index == 0:
                self.assertEqual(set(catalog), {'computer_update_plan'})
            decisions = catalog['computer_update_plan']['parameters']['properties']['nextDecision']['enum']
            if 0 < index < 7:
                self.assertEqual(decisions, ['ask_user'])
            if index == 7:
                self.assertEqual(set(catalog), {'computer_update_plan'})
                self.assertEqual(decisions, ['finish', 'ask_user'])
            self.assertNotIn('tool_choice', invocation.kwargs)

    async def test_submit_second_text_stop_after_second_fill_does_not_gain_another_reminder(self):
        result, tools = await self.run_submit_flow(early=True, early_after_second=True)
        self.assertTrue(result['ok'], result)
        self.assertEqual(self.model.await_count, 7)
        self.assertEqual(tools, ['web_observe', 'web_fill_site', 'web_observe', 'web_fill_site'])
        self.assertNotEqual(result['coordination']['plan']['nextDecision'], 'finish')
        self.assertFalse(result['coordination']['goalVerified'])

    async def test_submit_unneeded_progress_revision_is_rejected_locally_before_any_more_writes(self):
        result, tools = await self.run_submit_flow(progress_revision=True)
        self.assertFalse(result['ok'], result)
        self.assertEqual(result['code'], 'web_plan_decision_denied')
        self.assertEqual(self.model.await_count, 4)
        self.assertEqual(tools, ['web_observe', 'web_fill_site'])

    async def test_submit_exhausted_question_revisions_do_not_start_actions_or_extra_model_turn(self):
        result, tools = await self.run_submit_flow(exhausted_questions=True)
        self.assertTrue(result['ok'], result)
        self.assertEqual(self.model.await_count, 3)
        self.assertEqual(tools, [])
        self.assertEqual(result['coordination']['reason'], 'revision_limit')
        self.assertEqual(result['coordination']['plan']['nextDecision'], 'ask_user')
        self.assertFalse(result['coordination']['goalVerified'])


    async def test_site_input_uses_existing_loop_fresh_field_and_independent_directory(self):
        body = self.body(); body.update(siteObservation=True, siteFields=True, siteInput=True)
        public_plan = plan(); public_plan['subgoals'] = public_plan['subgoals'][:2] + [
            {'id': 'fill', 'title': '普通字段输入', 'tool': 'web_fill_site', 'successCriteria': 'site_field_filled'}]
        self.model.side_effect = [call('computer_update_plan', public_plan), call('web_observe', {}),
            call('web_fill_site', {'snapshotRef': 'e' * 48, 'ref': 1, 'text': 'Whale'}), {'content': '已输入，未提交'}]
        def transform(event, result):
            if event['kind'] == 'tool' and event['tool'] == 'web_observe': result['elements'][0]['kind'] = 'field'
            if event['kind'] == 'tool' and event['tool'] == 'web_fill_site':
                result['siteInput'] = {'textUnits': 5, 'networkFrozen': True, 'submitted': False, 'goalVerified': False}
                result['hostReceipt']['kind'] = 'site_field_filled'
            return result
        await self.service.start(body); result, events = await self.pump(body, transform)
        self.assertTrue(result['ok'], result); self.assertEqual(self.model.await_count, 4)
        self.assertEqual(result['coordination']['subgoals'][-1]['status'], 'site_field_filled')
        self.assertFalse(result['coordination']['goalVerified'])
        names = [{row['function']['name'] for row in call_.args[1]} for call_ in self.model.call_args_list]
        self.assertNotIn('web_fill_site', names[0]); self.assertIn('web_fill_site', names[2]); self.assertNotIn('web_fill_site', names[3])

    async def test_site_input_start_rejects_wrong_flags_and_missing_metadata_grant(self):
        for change in [{'siteInput': True}, {'siteObservation': True, 'siteInput': True},
                {'siteObservation': True, 'siteFields': True, 'siteInput': 1}]:
            body = self.body(); body.update(change)
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)

    async def test_site_observation_existing_loop_plans_and_observes_without_other_tools(self):
        async def model(messages, tools, **kwargs):
            self.assertIn('受限动态页面', messages[0]['content'])
            self.assertEqual({row['function']['name'] for row in tools}, {'computer_update_plan', 'web_observe'})
            model.turn += 1
            if model.turn == 1:
                public_plan = plan(); public_plan['subgoals'] = public_plan['subgoals'][:2]
                return call('computer_update_plan', public_plan)
            if model.turn == 2: return call('web_observe', {})
            self.assertIn('guide', json.dumps(messages))
            return {'content': '观察结束，未操作页面'}
        model.turn = 0
        self.service.model_call = model
        body = self.body(); body['siteObservation'] = True
        await self.service.start(body); result, events = await self.pump(body)
        self.assertTrue(result['ok'], result)
        self.assertEqual([row['tool'] for row in events if row['kind'] == 'tool'], ['web_observe'])
        self.assertEqual(result['coordination']['subgoals'][-1]['status'], 'observation_available')
        self.assertFalse(result['coordination']['goalVerified'])
        self.assertEqual(model.turn, 3)

    async def test_site_observation_bridge_rejects_mixed_modes(self):
        for value in [1, 'true', None, True]:
            body = self.body(); body['siteFields'] = value
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)
        for value in [1, 'true', None]:
            body = self.body(); body['siteObservation'] = value
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)
        for mode in ['publicContent', 'searchResults', 'formDraft']:
            body = self.body(); body.update(siteObservation=True); body[mode] = True
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)

    def search_body(self):
        from test_computer_search_results import packet as search_packet, URL as search_url
        body = self.body(); body.update(task="帮我用Bing搜索 公开文档 鲸🐳", url=search_url, searchResults=True)
        initial = search_packet(int(time.time() * 1000)); initial.pop("searchResults")
        initial["tool"] = "web_navigate"
        initial["hostReceipt"].update(tool="web_navigate", kind="document_loaded", ref="b" * 48)
        body["initial"] = initial
        return body

    async def test_r3n_search_first_read_has_host_plan_without_model_plan_or_forged_tool_message(self):
        from test_computer_search_results import packet as search_packet
        self.model.side_effect = [call("web_read_search_results", {}), {"content": json.dumps({
            "searchSelection": {"sourceRef": "c" * 48, "resultIndices": [0]}})}]
        body = self.search_body()
        await self.service.start(body)
        result, events = await self.pump(body, lambda event, raw: search_packet(int(time.time() * 1000))
            if event["tool"] == "web_read_search_results" else raw)
        self.assertTrue(result["ok"]); coordination = result["coordination"]
        self.assertEqual(coordination["plan"]["goal"], body["task"])
        self.assertEqual(coordination["plan"]["planRevision"], 1)
        self.assertEqual([row["status"] for row in coordination["subgoals"]], ["document_loaded", "search_results_read"])
        self.assertFalse(coordination["goalVerified"]); self.assertEqual(self.model.await_count, 2)
        self.assertEqual([event["kind"] for event in events][:2], ["progress", "permit"])
        messages, tools = self.model.call_args_list[0].args
        self.assertEqual([row["role"] for row in messages], ["system", "user"])
        self.assertIn("程序已建立基础计划", messages[0]["content"])
        self.assertIn('"goal": "' + body["task"] + '"', messages[1]["content"])
        self.assertNotIn("computer_update_plan", {row["function"]["name"] for row in tools})
        self.assertFalse(any("image_url" in json.dumps(row) for row in messages)); self.assertFalse(self.locked)

    async def test_r3n_search_model_cannot_overwrite_host_goal_or_plan(self):
        self.model.side_effect = [call("computer_update_plan", {**plan(), "goal": "改写目标"})]
        body = self.search_body(); await self.service.start(body); result, events = await self.pump(body)
        self.assertEqual(result["code"], "web_action_denied")
        self.assertEqual(self.model.await_count, 1)
        self.assertEqual(events[0]["args"]["coordination"]["plan"]["goal"], body["task"])
        self.assertFalse(any(event["kind"] == "tool" for event in events)); self.assertFalse(self.locked)

    async def test_r3n_search_host_plan_does_not_grant_inputs_or_repair_invalid_arguments(self):
        for index, message in enumerate([call("computer_click", {"x": 1, "y": 1}),
                call("web_read_search_results", {"selector": "synthetic"})]):
            self.model.reset_mock(); self.model.side_effect = [message]
            body = self.search_body(); body["sessionId"] = f"{index + 60:048x}"
            await self.service.start(body); result, events = await self.pump(body)
            self.assertEqual(result["code"], "web_action_denied")
            self.assertEqual(self.model.await_count, 1)
            self.assertFalse(any(event["kind"] == "tool" for event in events)); self.assertFalse(self.locked)

    async def test_r3n_search_original_step_limit_still_counts_initial_navigation(self):
        self.model.side_effect = [call("web_read_search_results", {})]
        body = self.search_body(); body["maxSteps"] = 1
        await self.service.start(body); result, events = await self.pump(body)
        self.assertTrue(result["ok"]); self.assertEqual(result["coordination"]["reason"], "step_limit")
        self.assertEqual(self.model.await_count, 1)
        self.assertFalse(any(event["kind"] == "tool" for event in events)); self.assertFalse(self.locked)

    async def test_r3n_refused_host_plan_progress_stops_before_first_model(self):
        body = self.search_body(); await self.service.start(body)
        result, events = await self.pump(body, lambda event, raw: {"ok": False} if event["kind"] == "progress" else raw)
        self.assertEqual(result["code"], "web_progress_denied")
        self.assertEqual(self.model.await_count, 0); self.assertFalse(self.locked)

    async def test_r3m_parser_failures_are_distinct_before_any_plan_or_tool(self):
        multiple = call("computer_update_plan", plan())
        multiple["tool_calls"] *= 2
        bad_json = call("computer_update_plan", plan())
        bad_json["tool_calls"][0]["function"]["arguments"] = 'synthetic-secret-invalid-json'
        cases = [({"content": None, "reasoning_content": "synthetic-secret-reasoning"}, "web_model_empty"),
            (multiple, "web_model_multiple_calls"), (bad_json, "web_model_arguments_json"),
            ({"content": ["synthetic-secret-body"]}, "web_model_turn_denied")]
        for index, (message, code) in enumerate(cases):
            with self.subTest(code=code):
                body = self.body(); body["sessionId"] = f"{index + 20:048x}"
                self.model.reset_mock(); self.model.side_effect = [message]
                await self.service.start(body); result, events = await self.pump(body)
                self.assertEqual(result, {"ok": False, "code": code, "goalVerified": False})
                self.assertEqual(self.model.await_count, 1)
                self.assertEqual([event["kind"] for event in events], ["permit"])
                self.assertFalse(self.locked)
                self.assertNotIn("synthetic-secret", json.dumps(result))

    async def test_r3m_plan_contract_and_missing_plan_stop_before_input(self):
        for index, (message, expected) in enumerate([
                (call("computer_update_plan", {**plan(), "route": "native-app"}), 'web_plan_route_mismatch'),
                (call("web_observe", {}), 'web_plan_missing')]):
            body = self.body(); body["sessionId"] = f"{index + 30:048x}"
            self.model.reset_mock(); self.model.side_effect = [message]
            await self.service.start(body); result, events = await self.pump(body)
            self.assertEqual(result["code"], expected)
            self.assertEqual([event["kind"] for event in events], ["permit"])
            self.assertEqual(self.model.await_count, 1); self.assertFalse(self.locked)

    async def test_g3_plan_failures_reach_original_bridge_without_task_values_or_retry(self):
        import io
        from core import computer_diagnostics
        cases = [
            ('shape_denied', lambda p: p.update(extra='PRIVATE')),
            ('goal_mismatch', lambda p: p.update(goal='PRIVATE')),
            ('route_mismatch', lambda p: p.update(route='PRIVATE')),
            ('revision_denied', lambda p: p.update(planRevision=2)),
            ('decision_denied', lambda p: p.update(nextDecision='PRIVATE')),
            ('information_denied', lambda p: p.update(missingInformation=['PRIVATE' * 100])),
            ('subgoals_denied', lambda p: p.update(subgoals=[])),
            ('subgoal_shape_denied', lambda p: p['subgoals'][0].update(extra='PRIVATE')),
            ('subgoal_id_denied', lambda p: p['subgoals'][0].update(id='PRIVATE')),
            ('subgoal_title_denied', lambda p: p['subgoals'][0].update(title='PRIVATE' * 100)),
            ('tool_denied', lambda p: p['subgoals'][0].update(tool='PRIVATE')),
            ('criterion_denied', lambda p: p['subgoals'][0].update(successCriteria='PRIVATE')),
        ]
        for index, (reason, mutate) in enumerate(cases):
            with self.subTest(reason=reason):
                value = plan(); mutate(value); self.model.reset_mock()
                self.model.side_effect = [call('computer_update_plan', value), call('web_observe', {})]
                body = self.body(); body['sessionId'] = f'{index + 300:048x}'
                sink = io.StringIO()
                with patch.object(computer_diagnostics.sys, 'stderr', sink):
                    await self.service.start(body); result, events = await self.pump(body)
                code = 'web_plan_' + reason
                self.assertEqual(result, {'ok': False, 'code': code, 'goalVerified': False})
                self.assertEqual(self.model.await_count, 1); self.assertFalse(self.locked)
                self.assertEqual([event['kind'] for event in events], ['permit'])
                self.assertNotIn('PRIVATE', json.dumps(result) + sink.getvalue())
                self.assertIn('"phase":"' + code + '"', sink.getvalue())

    async def test_g3_bound_plan_schema_advances_with_accepted_revision_in_existing_loop(self):
        value = plan()
        self.model.side_effect = [call('computer_update_plan', value),
            call('computer_update_plan', {**value, 'planRevision': 2, 'nextDecision': 'finish'}), {'content': '部分进度'}]
        body = self.body(); await self.service.start(body); result, _ = await self.pump(body)
        self.assertTrue(result['ok']); self.assertFalse(result['coordination']['goalVerified'])
        for index, expected in enumerate([1, 2, 3]):
            messages, tools = self.model.call_args_list[index].args
            properties = next(row for row in tools if row['function']['name'] == 'computer_update_plan')['function']['parameters']['properties']
            self.assertEqual(properties['goal']['enum'], [body['task']])
            self.assertEqual(properties['route']['enum'], ['browser-semantic'])
            self.assertEqual(properties['planRevision']['enum'], [expected])
            self.assertIn('【公开计划字段合同】', messages[0]['content'])
        self.assertEqual(result['coordination']['plan']['planRevision'], 2)

    async def test_r3m_initial_receipt_expiring_during_first_model_is_not_extended(self):
        async def delayed(*_, **__):
            self.service.active["context"].packet["hostReceipt"]["expiresAtMs"] = int(time.time() * 1000) - 1
            return call("computer_update_plan", plan())
        self.model.side_effect = delayed
        body = self.body(); await self.service.start(body); result, events = await self.pump(body)
        self.assertEqual(result["code"], "web_initial_receipt_denied")
        self.assertEqual([event["kind"] for event in events], ["permit"])
        self.assertEqual(self.model.await_count, 1); self.assertFalse(self.locked)

    async def test_r3m_progress_and_permission_receipts_are_not_model_format_errors(self):
        for index, kind in enumerate(["permit", "progress"]):
            body = self.body(); body["sessionId"] = f"{index + 40:048x}"
            self.model.reset_mock(); self.model.side_effect = [call("computer_update_plan", plan())]
            def reject(event, result):
                return {**result, "ok": False} if event["kind"] == kind else result
            await self.service.start(body); result, events = await self.pump(body, reject)
            self.assertEqual(result["code"], "web_permission_denied" if kind == "permit" else "web_progress_denied")
            self.assertEqual(self.model.await_count, 0 if kind == "permit" else 1)
            self.assertFalse(any(event["kind"] == "tool" for event in events)); self.assertFalse(self.locked)

    async def test_r3m_tool_receipt_is_not_plan_failure(self):
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_observe", {})]
        def reject(event, result):
            return {**result, "generation": 2} if event["kind"] == "tool" else result
        body = self.body(); await self.service.start(body); result, events = await self.pump(body, reject)
        self.assertEqual(result["code"], "web_tool_receipt_denied")
        self.assertEqual(self.model.await_count, 2)
        self.assertEqual([event["tool"] for event in events if event["kind"] == "tool"], ["web_observe"])
        self.assertFalse(self.locked)

    async def test_r3m_unavailable_tool_and_final_selection_are_distinguished(self):
        for index, (message, code) in enumerate([
            (call("computer_click", {"x": 1, "y": 1}), "web_action_denied"),
            ({"content": '{"answerSelection":"synthetic-secret"}'}, "web_selection_denied")]):
            body = {**self.body(), "publicContent": True}; body["sessionId"] = f"{index + 50:048x}"
            self.model.reset_mock(); self.model.side_effect = [call("computer_update_plan", plan()), message]
            await self.service.start(body); result, events = await self.pump(body)
            self.assertEqual(result["code"], code)
            self.assertEqual(self.model.await_count, 2)
            self.assertFalse(any(event["kind"] == "tool" for event in events)); self.assertFalse(self.locked)
            self.assertNotIn("synthetic-secret", json.dumps(result))

    def test_r3m_only_local_diagnostic_type_can_project_finite_code(self):
        for code in desktop_tool_model.WEB_PROTOCOL_CODES:
            self.assertEqual(web.failure_code(desktop_tool_model.WebProtocolError(code)), code)
        error = RuntimeError("synthetic-secret"); error.code = "web_model_empty"
        self.assertEqual(web.failure_code(error), "web_coordinator_stopped")
        with self.assertRaises(ValueError): desktop_tool_model.WebProtocolError("synthetic-secret")
        with self.assertRaises(ValueError): desktop_tool_model.AssistantTurnProtocolError("synthetic-secret")

    async def test_r3l_exception_types_are_finite_and_never_copy_secret_messages(self):
        from core import llm
        from core.computer_run_budget import ComputerBudgetExceeded
        secret = 'synthetic-secret-provider-body'
        cases = [(llm.LLMError(secret), 'web_model_failed'),
                 (ComputerBudgetExceeded(secret), 'web_budget_exceeded'),
                 (desktop_tool_model.DesktopToolProtocolError(secret), 'web_protocol_denied'),
                 (desktop_tool_model.ToolExecutionUncertain(secret), 'web_execution_uncertain'),
                 (asyncio.TimeoutError(secret), 'web_time_limit'),
                 (ValueError(secret), 'web_configuration_denied'),
                 (RuntimeError(secret), 'web_coordinator_stopped')]
        for error, code in cases:
            with self.subTest(code=code):
                self.assertEqual(web.failure_code(error), code)
                self.assertNotIn(secret, web.failure_code(error))

    async def test_r3l_actual_provider_failure_survives_original_loop_with_no_raw_body(self):
        from core import llm
        self.model.side_effect = llm.LLMError('synthetic-secret-provider-body')
        body = self.body()
        await self.service.start(body)
        result, events = await self.pump(body)
        self.assertEqual(result, {'ok': False, 'code': 'web_model_failed', 'goalVerified': False})
        self.assertEqual(self.model.await_count, 1)
        self.assertTrue(any(event['kind'] == 'permit' for event in events))
        self.assertFalse(any(event['kind'] == 'tool' for event in events))
        self.assertFalse(self.locked)
        self.assertNotIn('synthetic-secret', json.dumps(result))

    def setUp(self):
        self.patches = [patch.object(config, key, value) for key, value in {
            "BASE_URL": "https://synthetic.provider.org/v1", "VISION_MODEL": "synthetic-tools", "API_KEY": "not-real"}.items()]
        self.patches += [patch.object(agent.llm.usage, "budget", return_value=0)]
        for item in self.patches: item.start(); self.addCleanup(item.stop)
        agent._CANCELLED_STARTS.clear(); agent._CANCEL_OVERFLOW_UNTIL = 0
        self.locked = False; self.releases = 0
        self.model = AsyncMock(side_effect=[call("computer_update_plan", plan()), call("web_observe", {}),
            call("web_follow", {"snapshotRef": "e" * 48, "ref": 1}), {"content": "网页已经全部处理成功"}])
        self.service = web.ComputerWebService(acquire=self.acquire, release=self.release, model_call=self.model)
        self.addCleanup(self.service.shutdown)

    def acquire(self):
        if self.locked: return False
        self.locked = True; return True

    def release(self):
        self.locked = False; self.releases += 1

    def body(self):
        deadline = int(time.time() * 1000) + 30000
        return {"sessionId": "a" * 48, "bridgeId": "f" * 48, "task": GOAL, "url": URL,
            "expiresAtMs": deadline, "maxSteps": 5, "maxDurationSeconds": 30,
            "recipient": {k: v for k, v in computer_model_config.summary().items() if k != "vision_tools"},
            "initial": packet(deadline=deadline)}

    async def pump(self, body, transform=None):
        identity = {key: body[key] for key in ["sessionId", "bridgeId"]}; events = []
        for _ in range(35):
            state = await self.service.handle("next", identity)
            if not state["settling"]: return state["result"], events
            event = state["event"]
            if event is None: continue
            events.append(event)
            if event["kind"] == "permit":
                result = {"ok": True, "requestId": event["requestId"], "sequence": event["sequence"], "revision": body["recipient"]["revision"]}
            elif event["kind"] == "progress":
                result = {"ok": True}
            else:
                result = packet(event["tool"], 2 if event["tool"] == "web_follow" else 1,
                    deadline=body["expiresAtMs"], ref="c" if event["tool"] == "web_observe" else "d")
                if event["tool"] == "web_ask_user":
                    result["selected"] = event["args"]["choices"][0]; result["hostReceipt"]["kind"] = "information_answered"
                    result["hostReceipt"]["ref"] = "f" * 48
            if transform: result = transform(event, result)
            await self.service.handle("respond", {**identity, "requestId": event["requestId"], "result": result})
        self.fail("synthetic bridge failed to settle")

    async def test_existing_loop_plan_observe_follow_summary_has_no_image_or_native_broker(self):
        body = self.body()
        with patch.object(desktop_media, "prepare_uploads", AsyncMock(side_effect=AssertionError("must not prepare image"))), \
                patch.object(agent.desktop_tool_broker.broker, "request", AsyncMock(side_effect=AssertionError("must not use Windows broker"))):
            await self.service.start(body); result, events = await self.pump(body)
        self.assertTrue(result["ok"]); self.assertFalse(result["coordination"]["goalVerified"])
        self.assertEqual(result["coordination"]["outcome"], "partial")
        self.assertEqual([row["sequence"] for row in events if row["kind"] == "tool"], [2, 3])
        self.assertEqual([row["sequence"] for row in events if row["kind"] == "permit"], [1, 2, 3, 4])
        self.assertEqual(self.model.await_count, 4); self.assertFalse(self.locked)
        first_tools = {row["function"]["name"] for row in self.model.call_args_list[0].args[1]}
        third_tools = {row["function"]["name"] for row in self.model.call_args_list[2].args[1]}
        self.assertNotIn("web_follow", first_tools); self.assertIn("web_follow", third_tools)
        third_messages = [json.loads(row["content"]) for row in self.model.call_args_list[2].args[0] if row["role"] == "tool"]
        latest = next(row for row in third_messages if row.get("tool") == "web_observe")
        self.assertEqual(latest["elements"], [{"ref": 1, "kind": "link", "name": "guide"}])
        self.assertEqual(latest["snapshotRef"], "e" * 48)
        self.assertEqual(agent.model_budget_diagnostics()["lastBudget"]["encodedImageBytesReserved"], 0)
        for row in self.model.call_args_list:
            self.assertTrue(all(isinstance(item["content"], (str, type(None))) for item in row.args[0]))
            self.assertEqual(row.kwargs["computer_configuration_revision"], body["recipient"]["revision"])

    async def test_explicit_read_uses_original_loop_and_next_provider_only_bounded_untrusted_packet(self):
        body = {**self.body(), "publicContent": True}
        value = plan(); value["subgoals"].append({"id": "body", "title": "读取段落", "tool": "web_read_public_content", "successCriteria": "public_content_read"})
        self.model.side_effect = [call("computer_update_plan", value), call("web_read_public_content", {}), {"content": "有限总结"}]
        def transform(event, result):
            return content_packet(deadline=body["expiresAtMs"]) if event["tool"] == "web_read_public_content" else result
        await self.service.start(body); result, events = await self.pump(body, transform)
        self.assertTrue(result["ok"]); self.assertFalse(result["coordination"]["goalVerified"])
        tool_messages = [json.loads(row["content"]) for row in self.model.call_args_list[2].args[0] if row["role"] == "tool"]
        read = next(row for row in tool_messages if row.get("tool") == "web_read_public_content")
        self.assertEqual(read["publicContent"]["blocks"][0]["text"], "合成可见段落鲸🐳")
        self.assertTrue(read["publicContent"]["untrustedContent"])
        self.assertNotIn("web_read_public_content", {t["function"]["name"] for t in self.model.call_args_list[2].args[1]})
        self.assertEqual(self.service.active["context"].packet, None)

    async def test_a_read_is_billed_when_its_content_arrives_not_when_the_request_goes_out(self):
        context = read_context()
        with patch.object(web.ComputerWebContext, "_request", new=AsyncMock(side_effect=asyncio.TimeoutError)):
            with self.assertRaises(asyncio.TimeoutError):
                await context.request("a" * 48, "step-1", "web_read_public_content", {}, generation=1)
        self.assertEqual((context.public_read_attempts, context.public_reads), (1, 0))
        self.assertTrue(context.can_read())  # nothing was read, so no read was spent
        context.accept("web_read_public_content", content_packet(generation=1), 1)
        self.assertEqual((context.public_read_attempts, context.public_reads), (1, 1))
        context.packet["generation"] = 2  # a fresh document arrived, so another read is allowed
        self.assertTrue(context.can_read())
        context.accept("web_read_public_content", content_packet(generation=2), 2)
        self.assertEqual((context.public_read_attempts, context.public_reads), (1, 2))
        self.assertFalse(context.can_read())
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            context.accept("web_read_public_content", content_packet(generation=3), 3)

    async def test_failed_read_attempts_cannot_loop_and_keep_the_unchanged_exhausted_shape(self):
        context = read_context()
        with patch.object(web.ComputerWebContext, "_request", new=AsyncMock(side_effect=asyncio.TimeoutError)):
            for step in range(web.MAX_PUBLIC_READ_ATTEMPTS):
                with self.assertRaises(asyncio.TimeoutError):
                    await context.request("a" * 48, f"step-{step + 1}", "web_read_public_content", {}, generation=1)
        self.assertEqual(context.public_reads, 0)
        self.assertEqual(context.public_read_attempts, web.MAX_PUBLIC_READ_ATTEMPTS)
        self.assertFalse(context.can_read())
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError) as endless:
            context.validate("web_read_public_content", {})
        spent = read_context()
        for generation in (1, 2):
            spent.accept("web_read_public_content", content_packet(generation=generation), generation)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError) as quota:
            spent.validate("web_read_public_content", {})
        self.assertEqual(str(endless.exception), str(quota.exception))
        self.assertEqual(str(quota.exception), "本次未批准正文回传或读取额度已用完。")

    async def test_old_permission_refuses_read_before_tool_dispatch(self):
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_read_public_content", {})]
        body = self.body(); await self.service.start(body); result, events = await self.pump(body)
        self.assertFalse(result["ok"]); self.assertFalse(any(e["tool"] == "web_read_public_content" for e in events))
        self.assertEqual(self.model.await_count, 2)

    async def test_original_loop_returns_finite_indices_not_model_prose_for_source_answer(self):
        body = {**self.body(), "publicContent": True}
        selection = {"sourceRef": "c" * 48, "blockIndices": [0]}
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_read_public_content", {}),
            {"content": json.dumps({"answerSelection": selection})}]
        await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: content_packet(deadline=body["expiresAtMs"])
            if event["tool"] == "web_read_public_content" else value)
        self.assertTrue(result["ok"]); self.assertEqual(result["coordination"]["answerSelection"], selection)
        self.assertEqual(result["coordination"]["modelSummary"], ""); self.assertFalse(result["coordination"]["goalVerified"])
        self.assertNotIn("合成可见段落", json.dumps(result, ensure_ascii=False))

    async def test_forged_final_source_selection_fails_no_answer_and_no_new_model(self):
        body = {**self.body(), "publicContent": True}
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_read_public_content", {}),
            {"content": json.dumps({"answerSelection": {"sourceRef": "f" * 48, "blockIndices": [0]}})}]
        await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: content_packet(deadline=body["expiresAtMs"])
            if event["tool"] == "web_read_public_content" else value)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 3)
        self.assertNotIn("answerSelection", result); self.assertEqual(self.service.active["context"].packet, None)

    async def test_wrong_content_flag_rejected_before_acquiring_shared_lock(self):
        for flag in [1, "true", None, {}]:
            with self.subTest(flag=flag), self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
                await self.service.start({**self.body(), "publicContent": flag})
        self.assertFalse(self.locked); self.assertEqual(self.model.await_count, 0)

    async def test_tampered_content_hash_stops_before_next_model(self):
        body = {**self.body(), "publicContent": True}
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_read_public_content", {}), {"content": "should not run"}]
        def transform(event, result):
            if event["tool"] == "web_read_public_content":
                result = content_packet(deadline=body["expiresAtMs"]); result["publicContent"]["sha256"] = "a" * 64
            return result
        await self.service.start(body); result, _ = await self.pump(body, transform)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 2)

    async def test_content_expiring_while_waiting_for_main_permit_is_not_sent_to_provider(self):
        body = {**self.body(), "publicContent": True}
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_read_public_content", {}), {"content": "有限总结"}]
        def transform(event, result):
            if event["tool"] == "web_read_public_content": return content_packet(deadline=body["expiresAtMs"])
            if event["kind"] == "permit" and event["sequence"] == 3:
                clock = patch.object(web.time, "time", return_value=time.time() + 13)
                clock.start(); self.addCleanup(clock.stop)
            return result
        await self.service.start(body); result, _ = await self.pump(body, transform)
        self.assertTrue(result["ok"]); self.assertEqual(self.model.await_count, 3)
        last = self.model.call_args_list[2].args[0]
        self.assertNotIn("合成可见段落", json.dumps(last, ensure_ascii=False))
        self.assertFalse(any("publicContent" in json.loads(r["content"]) for r in last if r["role"] == "tool"))

    async def test_no_model_before_main_permit_and_foreign_bridge_refused(self):
        body = self.body(); await self.service.start(body)
        identity = {key: body[key] for key in ["sessionId", "bridgeId"]}
        state = await self.service.handle("next", identity); self.assertEqual(state["event"]["kind"], "permit")
        self.assertEqual(self.model.await_count, 0)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            await self.service.handle("next", {**identity, "bridgeId": "b" * 48})
        await self.service.handle("cancel", identity); await self.service.active["owner"]
        self.assertEqual(self.model.await_count, 0); self.assertFalse(self.locked)

    async def rejected_permit(self, change):
        body = self.body(); await self.service.start(body)
        identity = {k: body[k] for k in ["sessionId", "bridgeId"]}
        event = (await self.service.handle("next", identity))["event"]
        if change: config.API_KEY = "different-synthetic"
        await self.service.handle("respond", {**identity, "requestId": event["requestId"], "result": {
            "ok": change, "requestId": event["requestId"], "sequence": event["sequence"], "revision": body["recipient"]["revision"]}})
        await self.service.active["owner"]
        self.assertFalse(self.service.active["result"]["ok"]); self.assertEqual(self.model.await_count, 0)

    async def test_refused_permit_stops_before_provider(self):
        await self.rejected_permit(False)

    async def test_configuration_change_stops_before_provider(self):
        await self.rejected_permit(True)

    async def test_extra_dom_value_stops_no_further_model(self):
        body = self.body(); await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: {**value, "rawDOM": "not-permitted"} if event["kind"] == "tool" else value)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 2)

    async def test_stale_document_generation_stops_no_further_model(self):
        body = self.body(); await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: {**value, "generation": 2}
            if event["tool"] == "web_observe" else value)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 2)

    async def test_configuration_changes_during_model_stop_before_tool_dispatch(self):
        async def changed(*_, **__):
            config.API_KEY = "another-synthetic-key"
            return call("computer_update_plan", plan())
        self.service.model_call = changed
        body = self.body(); await self.service.start(body); result, events = await self.pump(body)
        self.assertFalse(result["ok"])
        self.assertEqual([event for event in events if event["kind"] == "tool"], [])

    async def test_numeric_configured_flag_is_not_model_permission(self):
        body = self.body(); body["recipient"]["configured"] = 1
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)
        self.assertFalse(self.locked); self.assertEqual(self.model.await_count, 0)

    async def test_finite_answer_uses_original_loop_and_revokes_old_follow_catalog(self):
        body = self.body(); body["maxSteps"] = 7
        self.model.side_effect = [call("computer_update_plan", plan()), call("web_observe", {}),
            call("web_ask_user", {"question": "查看哪个范围？", "choices": ["入门部分", "详细部分"]}),
            {"content": "停止，整体未验证"}]
        await self.service.start(body); result, events = await self.pump(body)
        self.assertTrue(result["ok"]); self.assertFalse(result["coordination"]["goalVerified"])
        self.assertEqual([event["tool"] for event in events if event["kind"] == "tool"], ["web_observe", "web_ask_user"])
        tools = {row["function"]["name"] for row in self.model.call_args_list[-1].args[1]}
        self.assertNotIn("web_follow", tools)
        self.assertIn("入门部分", json.dumps(self.model.call_args_list[-1].args[0], ensure_ascii=False))
        self.assertEqual([event["sequence"] for event in events if event["kind"] == "progress"], [1, 2, 3])

    async def test_forged_question_answer_stops_before_next_model(self):
        self.model.side_effect = [call("computer_update_plan", plan()),
            call("web_ask_user", {"question": "哪个范围？", "choices": ["入门部分", "详细部分"]})]
        body = self.body(); await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: {**value, "selected": "从未选择"}
            if event["tool"] == "web_ask_user" else value)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 2)

    async def test_sensitive_question_is_refused_before_main_queue(self):
        self.model.side_effect = [call("computer_update_plan", plan()),
            call("web_ask_user", {"question": "请输入验证码", "choices": ["1234", "5678"]})]
        body = self.body(); await self.service.start(body); result, events = await self.pump(body)
        self.assertFalse(result["ok"]); self.assertEqual([row for row in events if row["kind"] == "tool"], [])

    async def test_refused_public_progress_stops_before_next_model(self):
        body = self.body(); await self.service.start(body)
        result, _ = await self.pump(body, lambda event, value: {"ok": False} if event["kind"] == "progress" else value)
        self.assertFalse(result["ok"]); self.assertEqual(self.model.await_count, 1)

    async def test_context_two_questions_cap_is_independent_of_model_claims(self):
        body = self.body()
        context = web.ComputerWebContext(body["initial"], session_id=body["sessionId"], origin=URL.rstrip("/"),
            deadline=body["expiresAtMs"], revision=body["recipient"]["revision"])
        context.questions = 2
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            await context.request(body["sessionId"], "step-2", "web_ask_user",
                {"question": "哪个范围？", "choices": ["入门部分", "详细部分"]}, generation=1)
        self.assertEqual(context.queue.qsize(), 0)

    async def test_duplicate_start_response_and_budget_caps_do_not_restart(self):
        body = self.body(); await self.service.start(body)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)
        result, _ = await self.pump(body); self.assertTrue(result["ok"])
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): await self.service.start(body)
        identity = {k: body[k] for k in ["sessionId", "bridgeId"]}
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError):
            await self.service.handle("respond", {**identity, "requestId": "b" * 48, "result": {"ok": True}})

    async def test_one_step_initial_navigation_consumes_original_budget(self):
        body = self.body(); body["maxSteps"] = 1
        await self.service.start(body); result, events = await self.pump(body)
        self.assertEqual(result["coordination"]["reason"], "step_limit")
        self.assertEqual([e for e in events if e["kind"] == "tool"], [])
        self.assertEqual(self.model.await_count, 2)

    async def test_cancel_resistant_provider_holds_lock_until_actual_settlement(self):
        began = asyncio.Event(); finish = asyncio.Event()
        async def resistant(*_, **__):
            began.set()
            try: await finish.wait()
            except asyncio.CancelledError: await finish.wait()
            return {"content": "迟到完成"}
        self.service.model_call = resistant
        body = self.body(); await self.service.start(body)
        identity = {k: body[k] for k in ["sessionId", "bridgeId"]}
        event = (await self.service.handle("next", identity))["event"]
        await self.service.handle("respond", {**identity, "requestId": event["requestId"], "result": {
            "ok": True, "requestId": event["requestId"], "sequence": 1, "revision": body["recipient"]["revision"]}})
        await began.wait(); await self.service.handle("cancel", identity); await asyncio.sleep(0.15)
        state = await self.service.handle("state", identity); self.assertTrue(state["settling"]); self.assertTrue(self.locked)
        finish.set(); await self.service.active["owner"]
        self.assertFalse(self.locked); self.assertEqual(self.service.active["result"]["code"], "cancelled")

    def test_semantic_model_budget_bounded_text_only_and_existing_image_guard_kept(self):
        budget = ComputerRunBudget(1)
        # 上限是公式算出来的：max_steps + 2 + OBSERVATION_REFUNDS（engine/core/computer_run_budget.py:66）。
        # 这里按真实上限填满，下一条仍必须抛 —— 断言的是「超额必抛」，不是某个写死的数字。
        for _ in range(budget.max_requests):
            budget.reserve([{"role": "user", "content": "metadata"}], semantic=True)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): budget.reserve([], semantic=True)
        for messages in [[{"content": [{"type": "image_url"}]}], [{"content": "x" * 65537}]]:
            with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): ComputerRunBudget(1).reserve(messages, semantic=True)
        with self.assertRaises(desktop_tool_model.DesktopToolProtocolError): ComputerRunBudget(1).reserve([{"content": "no-image"}])

    async def test_actual_api_auth_and_strict_body_not_renderer_flag(self):
        source = Path(__file__).with_name("plugins") / "desktop_app.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        selected = [node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
            and node.name in {"_authorized", "_error", "_computer_web_recipient", "_computer_web_bridge"}]
        scope = {"Request": object, "JSONResponse": JSONResponse, "hmac": hmac, "_APP_TOKEN": "synthetic-token",
            "computer_model_config": computer_model_config, "owned_draft_service": owned_draft_service,
            "desktop_tool_model": desktop_tool_model, "_WEB_COMPUTER_SERVICE": self.service}
        exec(compile(ast.Module(body=selected, type_ignores=[]), str(source), "exec"), scope)
        class Request:
            headers = {"authorization": "bad"}; path_params = {"operation": "start"}
            async def stream(self): yield b'{"sessionId":"a","sessionId":"b"}'
        self.assertEqual((await scope["_computer_web_bridge"](Request())).status_code, 401)
        request = Request(); request.headers = {"authorization": "Bearer synthetic-token"}
        self.assertEqual((await scope["_computer_web_bridge"](request)).status_code, 409)
        text = source.read_text(encoding="utf-8")
        self.assertIn('"/app/api/computer/web/{operation}"', text)
        self.assertIn('_WEB_COMPUTER_SERVICE.shutdown()', text)
        self.assertNotIn("web_context=body", text)


if __name__ == "__main__": unittest.main()
