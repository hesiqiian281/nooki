"""Explicit owned offline test server: real bridge/agent, synthetic model only."""
import ast
import asyncio
import hmac
import json
import os
from pathlib import Path
import socket
import sys
import threading

if sys.argv[1:] != ["--authorized-offline-fixture"] or not os.environ.get("WHALE_SITE_FIXTURE_TOKEN"):
    raise SystemExit("Explicit fixture flag and isolated parent configuration required")

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from core import config, computer_model_config, computer_web_service, computer_assist_agent as agent
from core import desktop_tool_model, owned_draft_service

config.BASE_URL = "https://synthetic.provider.org/v1"
config.VISION_MODEL = "synthetic-tools"
config.API_KEY = "not-a-real-key"
agent.llm.usage.budget = lambda: 0
turns = 0
public_plan = None
searching = os.environ.get('WHALE_SITE_FIXTURE_MODE') == 'search'
page_variant = os.environ.get('WHALE_SITE_FIXTURE_PAGE', 'dynamic')
if page_variant not in {'dynamic', 'launcher'}:
    raise SystemExit('Unsupported owned page fixture')
launcher_page = page_variant == 'launcher'
submitting = os.environ.get('WHALE_SITE_FIXTURE_MODE') == 'submit'
editing = submitting or os.environ.get('WHALE_SITE_FIXTURE_MODE') == 'input'
plan_failure = os.environ.get('WHALE_SITE_FIXTURE_PLAN_FAILURE', '')
if plan_failure not in {'', 'goal', 'route', 'revision', 'tool', 'criterion', 'missing'}:
    raise SystemExit('Unsupported owned plan fixture')
field_name = 'Item' if launcher_page else 'Display name'
goal = ("在独立受控浏览器" + ('提交' if submitting else '填写') + f"动态页面 https://example.com/ 将{field_name}填写为Whale，将Notes填写为Hello" if editing
    else "在独立受控浏览器观察动态页面 https://example.com/")
if searching:
    goal = '帮我用Bing搜索 Playwright official documentation'


actual_turns = 0
early_prose = os.environ.get('WHALE_SITE_FIXTURE_EARLY_PROSE') == '1'
information_prose = os.environ.get('WHALE_SITE_FIXTURE_INFORMATION_PROSE') == '1'
information_reconciled = False


async def synthetic(messages, tools, **kwargs):
    global actual_turns, public_plan, information_reconciled
    actual_turns += 1
    if early_prose and actual_turns == 4:
        # Reproduce the real stop after the first verified write, without replaying it.
        assert submitting and turns == 3
        return {'content': '普通字段已填写，任务结束，尚未提交。'}
    if early_prose and actual_turns == 5:
        assert '本次仅提醒一次' in messages[-1]['content']
        if information_prose:
            assert '不猜填' in messages[-1]['content']
            public_plan = {**public_plan, 'planRevision': 2, 'missingInformation': [], 'nextDecision': 'observe'}
            information_reconciled = True
            return {'content': '提交确认不是缺失的字段信息', 'tool_calls': [{'id': 'fixture', 'type': 'function',
                'function': {'name': 'computer_update_plan', 'arguments': json.dumps(public_plan)}}]}
    result = await synthetic_step(messages, tools, **kwargs)
    if information_prose and turns == 1:
        public_plan = {**public_plan, 'missingInformation': ['最终提交确认'], 'nextDecision': 'ask_user'}
        result['tool_calls'][0]['function']['arguments'] = json.dumps(public_plan)
    return result


async def synthetic_step(messages, tools, **kwargs):
    global turns, public_plan
    turns += 1
    print(json.dumps({'fixtureTurn': turns, 'toolNames': [row['function']['name'] for row in tools]}), flush=True)
    if searching:
        if turns == 1:
            assert 'web_read_search_results' in {row['function']['name'] for row in tools}
            return {'content': '读取已批准查询的合成结果', 'tool_calls': [{'id': 'fixture', 'type': 'function',
                'function': {'name': 'web_read_search_results', 'arguments': '{}'}}]}
        assert turns == 2
        read = next(json.loads(row['content']) for row in messages if row['role'] == 'tool'
            and json.loads(row['content']).get('tool') == 'web_read_search_results')
        assert read['searchResults']['query'] == 'Playwright official documentation'
        assert read['searchResults']['externalNavigation'] is False
        assert read['searchResults']['results'][0]['url'] == 'https://playwright.dev/'
        return {'content': json.dumps({'searchSelection': {'sourceRef': read['hostReceipt']['ref'], 'resultIndices': [0]}})}
    expected = {"web_observe", "computer_update_plan"} | ({'web_fill_site'} if editing and turns in [3, 5] else set())
    if submitting and turns in [5, 7]: expected |= {'web_fill_site', 'web_prepare_site_submit'}
    if submitting and turns in [8, 9]: expected = {'computer_update_plan'}
    if submitting and turns == 1: expected = {'computer_update_plan'}
    assert {row["function"]["name"] for row in tools} == expected
    assert "受限动态页面" in messages[0]["content"]
    assert '【公开计划字段合同】' in messages[0]['content']
    schema = next(row for row in tools if row['function']['name'] == 'computer_update_plan')['function']['parameters']['properties']
    assert schema['goal']['enum'] == [goal]
    assert schema['route']['enum'] == ['browser-semantic']
    expected_revision = (None if turns == 9 else [3]) if information_reconciled else [1 if turns == 1 else 3 if submitting and turns == 9 else 2]
    assert schema['planRevision'].get('enum') == expected_revision
    if submitting:
        assert 'site-completion-v3' in messages[0]['content']
        assert 'tool_choice' not in kwargs
        if turns == 1:
            assert schema['nextDecision']['enum'] == ['observe', 'act', 'ask_user']
        elif turns == 8:
            assert schema['nextDecision']['enum'] == ['finish', 'ask_user']
        elif not information_prose or information_reconciled:
            assert schema['nextDecision']['enum'] == ['ask_user']
    if turns == 1:
        name = "computer_update_plan"
        arguments = {"goal": goal, "route": "browser-semantic", "planRevision": 1,
            "missingInformation": [], "nextDecision": "observe", "subgoals": [
                {"id": "load", "title": "加载合成动态页面", "tool": "web_navigate", "successCriteria": "document_loaded"},
                {"id": "observe", "title": "观察普通链接", "tool": "web_observe", "successCriteria": "observation_available"}]}
        if editing:
            arguments['subgoals'] += [
                {'id': 'fill_name', 'title': '填写普通姓名', 'tool': 'web_fill_site', 'successCriteria': 'site_field_filled'},
                {'id': 'fill_notes', 'title': '填写普通备注', 'tool': 'web_fill_site', 'successCriteria': 'site_field_filled'}]
        if submitting:
            arguments['subgoals'].append({'id': 'prepare', 'title': '准备精确事务但不发送',
                'tool': 'web_prepare_site_submit', 'successCriteria': 'site_transaction_prepared'})
        public_plan = json.loads(json.dumps(arguments))
        if plan_failure == 'goal': arguments['goal'] = 'OWNED_INVALID_PLAN_GOAL'
        elif plan_failure == 'route': arguments['route'] = 'native-app'
        elif plan_failure == 'revision': arguments['planRevision'] = 2
        elif plan_failure == 'tool': arguments['subgoals'][0]['tool'] = 'OWNED_UNAVAILABLE_TOOL'
        elif plan_failure == 'criterion': arguments['subgoals'][0]['successCriteria'] = 'OWNED_UNAVAILABLE_CRITERION'
        elif plan_failure == 'missing': name, arguments = 'web_observe', {}
    elif turns == 2 or editing and turns == 4 or submitting and turns == 6:
        name, arguments = "web_observe", {}
    elif editing and turns in [3, 5]:
        observation = next(json.loads(row['content']) for row in reversed(messages)
            if row['role'] == 'tool' and json.loads(row['content']).get('tool') == 'web_observe')
        fields = [{'ref': 1 if launcher_page else 2, 'kind': 'field', 'name': f'Contact / {field_name}'},
            {'ref': 2 if launcher_page else 3, 'kind': 'field', 'name': 'Contact / Notes'}]
        assert observation['elements'] == ([] if launcher_page else [{'ref': 1, 'kind': 'link', 'name': 'Owned dynamic guide'}]) + fields
        arguments = {'snapshotRef': observation['snapshotRef'], 'ref': (1 if turns == 3 else 2) if launcher_page else (2 if turns == 3 else 3),
            'text': 'Whale' if turns == 3 else 'Hello'}
        name = 'web_fill_site'
    elif submitting and turns == 7:
        name, arguments = 'web_prepare_site_submit', {}
    elif submitting and turns == 8:
        packets = [json.loads(row['content']) for row in messages if row['role'] == 'tool']
        assert len([row for row in packets if row.get('tool') == 'web_fill_site']) == 2
        prepared = [row for row in packets if row.get('tool') == 'web_prepare_site_submit']
        assert len(prepared) == 1
        assert prepared[0]['sitePreparation'] == {'fieldCount': 2, 'formVersion': 2, 'networkFrozen': True,
            'prepared': True, 'submitted': False, 'goalVerified': False}
        assert not {'body', 'bodyDigest', 'revision', 'transactionId', 'action'} & set(prepared[0]['sitePreparation'])
        assert 'OWNED_FIELD_VALUE' not in json.dumps(messages)
        name, arguments = 'computer_update_plan', {**public_plan, 'planRevision': 3 if information_reconciled else 2, 'nextDecision': 'finish'}
    else:
        assert turns == (9 if submitting else 6 if editing else 3)
        packets = [json.loads(row["content"]) for row in messages if row["role"] == "tool"]
        print(json.dumps({'fixtureFinalTools': [row.get('tool') for row in packets]}), flush=True)
        observation = next(row for row in reversed(packets) if row.get("tool") == "web_observe")
        if not editing:
            assert observation["elements"] == [{"ref": 1, "kind": "link", "name": "Owned dynamic guide"},
                {"ref": 2, "kind": "field", "name": "Contact / Display name"}, {"ref": 3, "kind": "field", "name": "Contact / Notes"}]
        else:
            assert observation['elements'] == [] and observation['snapshotRef'] is None
        assert observation["hostReceipt"]["kind"] == "observation_available"
        assert "OWNED_FIELD_VALUE" not in json.dumps(messages)
        if editing:
            writes = [row for row in packets if row.get('tool') == 'web_fill_site']
            assert len(writes) == 2 and all(row['hostReceipt']['kind'] == 'site_field_filled' for row in writes)
        if submitting:
            prepared = [row for row in packets if row.get('tool') == 'web_prepare_site_submit']
            assert len(prepared) == 1
            assert prepared[0]['sitePreparation'] == {'fieldCount': 2, 'formVersion': 2, 'networkFrozen': True,
                'prepared': True, 'submitted': False, 'goalVerified': False}
            assert not {'body', 'bodyDigest', 'revision', 'transactionId', 'action'} & set(prepared[0]['sitePreparation'])
            return {'content': '精确事务已准备，尚未批准或发送。'}
        return {"content": "合成输入结束；未保存或提交。" if editing else "合成观察结束；未填写或提交。"}
    return {"content": "合成公开步骤", "tool_calls": [{"id": "fixture", "type": "function",
        "function": {"name": name, "arguments": json.dumps(arguments)}}]}


lock = threading.Lock()
service = computer_web_service.ComputerWebService(acquire=lambda: lock.acquire(False), release=lock.release, model_call=synthetic)
source = Path("engine/plugins/desktop_app.py")
tree = ast.parse(source.read_text(encoding="utf-8"))
names = {"_authorized", "_error", "_computer_web_recipient", "_computer_web_bridge"}
scope = {"Request": Request, "JSONResponse": JSONResponse, "hmac": hmac,
    "_APP_TOKEN": os.environ["WHALE_SITE_FIXTURE_TOKEN"], "computer_model_config": computer_model_config,
    "owned_draft_service": owned_draft_service, "desktop_tool_model": desktop_tool_model, "_WEB_COMPUTER_SERVICE": service}
exec(compile(ast.Module(body=[node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))
    and node.name in names], type_ignores=[]), str(source), "exec"), scope)
app = FastAPI()
app.add_api_route("/app/api/computer/web/recipient", scope["_computer_web_recipient"], methods=["GET"])
app.add_api_route("/app/api/computer/web/{operation}", scope["_computer_web_bridge"], methods=["POST"])


async def main():
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    sock.listen(16)
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    serving = asyncio.create_task(server.serve(sockets=[sock]))
    print(json.dumps({"fixturePort": sock.getsockname()[1]}), flush=True)
    try:
        await asyncio.to_thread(sys.stdin.readline)
    finally:
        service.shutdown()
        server.should_exit = True
        await serving
        print(json.dumps({"syntheticModelCalls": actual_turns, "realModelCalls": 0, "fixtureStopped": True}), flush=True)


asyncio.run(main())
