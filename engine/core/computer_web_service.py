"""MAIN-private bridge into the existing computer_assist_agent loop.

This service never executes browser tools. Every model dispatch needs a fresh
MAIN permit. Every navigation/observation is proposed on a distinct one-slot
channel, not the ordinary Windows tool broker. No transcript is persisted.
"""
import asyncio
import copy
import hmac
import json
import re
import secrets
import time

from . import computer_model_config, llm
from .computer_run_budget import ComputerBudgetExceeded
from .computer_web_protocol import browser_tools, validate_browser_action, validate_web_packet, validate_public_content, validate_search_results, valid_search_url
from .desktop_tool_model import DesktopToolProtocolError, ToolExecutionUncertain, WebProtocolError, WEB_PROTOCOL_CODES
from .computer_web_capabilities import PREPARE, MANIFEST
from .computer_task_state import MAX_REVISIONS, PLAN_TOOL, PlanValidationError


def failure_code(error):
    # Only exception TYPES become finite diagnostic codes. Provider messages,
    # response bodies, keys and user/page content never cross the private bridge.
    if isinstance(error, ComputerBudgetExceeded): return "web_budget_exceeded"
    if isinstance(error, ToolExecutionUncertain): return "web_execution_uncertain"
    if isinstance(error, WebProtocolError) and error.code in WEB_PROTOCOL_CODES: return error.code
    if isinstance(error, DesktopToolProtocolError): return "web_protocol_denied"
    if isinstance(error, llm.LLMError): return "web_model_failed"
    if isinstance(error, asyncio.TimeoutError): return "web_time_limit"
    if isinstance(error, ValueError): return "web_configuration_denied"
    return "web_coordinator_stopped"


def exact(raw, keys):
    return isinstance(raw, dict) and set(raw) == set(keys)


def token(raw):
    return isinstance(raw, str) and re.fullmatch(r"[a-f0-9]{48}", raw) is not None


# A read is billed when the content actually arrives (accept), never when the request is issued:
# a refused or timed-out read delivers nothing and must not eat one of the two reads. Failed
# attempts are still capped so a failure cannot become an unbounded retry loop — each of the two
# permitted reads may be retried once after a failure, and nothing beyond that.
MAX_PUBLIC_READ_ATTEMPTS = 4
PUBLIC_READ_TOOLS = frozenset(('web_read_public_content', 'web_read_search_results'))


class ComputerWebContext:
    def __init__(self, packet, *, session_id, origin, deadline, revision, public_content=False, search_results=False, form_draft=False, site_observation=False, site_fields=False, site_input=False, site_submit=False):
        if type(site_observation) is not bool or site_observation and (public_content or search_results or form_draft):
            raise DesktopToolProtocolError("动态观察目录无效。")
        self.site_observation = site_observation
        if type(site_fields) is not bool or site_fields and not site_observation:
            raise DesktopToolProtocolError("普通字段标签必须属于动态观察目录。")
        self.site_fields = site_fields
        if type(site_input) is not bool or site_input and not (site_fields and site_observation):
            raise DesktopToolProtocolError("动态普通输入必须属于独立输入目录。")
        self.site_input = site_input
        if type(site_submit) is not bool or site_submit and not site_input: raise DesktopToolProtocolError('事务准备必须属于独立输入任务。')
        self.site_submit = site_submit
        self.site_writes = 0
        self.site_prepared = False
        if type(form_draft) is not bool or form_draft and (public_content or search_results): raise DesktopToolProtocolError("草稿目录无效。")
        self.form_draft = form_draft
        if type(public_content) is not bool: raise DesktopToolProtocolError("正文回传标志无效。")
        if type(search_results) is not bool or search_results and public_content: raise DesktopToolProtocolError("搜索回传标志无效。")
        self.search_results = search_results
        self.search_url = packet.get("url") if isinstance(packet, dict) and search_results else None
        if search_results and not valid_search_url(self.search_url): raise DesktopToolProtocolError("搜索范围不是精确Bing查询。")
        self.public_content = public_content
        self.public_reads = 0            # settled reads: the content reached the model
        self.public_read_attempts = 0    # issued requests, successful or not
        self.public_chars = self.public_bytes = 0
        self.read_generations = set()
        self.session_id, self.origin, self.deadline, self.revision = session_id, origin, deadline, revision
        self.packet = validate_web_packet(packet, origin=origin, deadline=deadline, now_ms=time.time() * 1000,
            allow_public_content=public_content, allow_search_results=search_results, search_url=self.search_url, form_draft=form_draft, site_fields=self.site_fields, site_input=self.site_input, site_submit=self.site_submit)
        self.queue = asyncio.Queue(maxsize=1)
        self.pending = None
        self.closed = False
        self.questions = 0
        self.progress_sequence = 0

    def tools(self):
        if self.site_observation:
            result = browser_tools(site_observation=True, site_input=self.site_input, site_submit=self.site_submit, allow_prepare=self.can_prepare(),
                allow_fill=not self.site_prepared and self.site_input and self.packet['tool'] == 'web_observe' and self.packet['snapshotRef'] is not None
                    and time.time() * 1000 < self.packet['expiresAtMs'] and any(row['kind'] == 'field' for row in self.packet['elements']))
            return [row for row in result if row['function']['name'] == 'computer_update_plan'] if self.site_prepared else result
        if self.form_draft:
            return browser_tools(form_draft=True, allow_fill=self.packet["tool"] == "web_observe_draft"
                and self.packet["snapshotRef"] is not None and time.time() * 1000 < self.packet["expiresAtMs"])
        return browser_tools(allow_follow=not self.search_results and self.packet["snapshotRef"] is not None
            and time.time() * 1000 < self.packet["expiresAtMs"], allow_public_content=not self.search_results and self.can_read(),
            search_mode=self.search_results, allow_search_results=self.search_results and self.can_read())

    def can_read(self):
        return (not self.closed and time.time() * 1000 < self.deadline and (self.public_content or self.search_results)
            and self.public_reads < 2 and self.public_read_attempts < MAX_PUBLIC_READ_ATTEMPTS
            and len(self.read_generations) < 2 and self.packet["generation"] not in self.read_generations)

    def can_prepare(self):
        return (self.site_submit and not self.site_prepared and not self.closed and self.site_writes > 0
            and self.packet['tool'] == 'web_observe' and self.packet['snapshotRef'] is not None
            and time.time() * 1000 < min(self.deadline, self.packet['expiresAtMs']))

    def submit_plan_decisions(self, plan):
        """Reserve a final revision; progress is already recorded from real receipts."""
        if not self.site_submit:
            return None
        if self.site_prepared:
            return ['finish', 'ask_user']
        if not plan or (plan['planRevision'] < MAX_REVISIONS - 1
                        and (plan.get('missingInformation') or plan.get('nextDecision') == 'ask_user')):
            return ['observe', 'act', 'ask_user']
        return ['ask_user']

    def bind_submit_tools(self, tools, plan):
        if not self.site_submit:
            return tools
        result = copy.deepcopy(tools)
        if plan and plan['planRevision'] >= MAX_REVISIONS:
            return [row for row in result if row['function']['name'] != PLAN_TOOL]
        if not plan:
            result = [row for row in result if row['function']['name'] == PLAN_TOOL]
        decisions = self.submit_plan_decisions(plan)
        for row in result:
            function = row['function']
            if function['name'] == PLAN_TOOL:
                properties = function['parameters']['properties']
                properties['nextDecision']['enum'] = decisions
                if decisions == ['ask_user']:
                    properties['missingInformation']['minItems'] = 1
                function['description'] += (' 本任务的观察/写入回执自动记录进度，不为每步进展修订计划。'
                    '最多3版，预留一版给准备成功后的finish；只有真实缺内容才ask_user并填missingInformation。')
            elif function['name'] == 'web_observe':
                function['description'] += ' 普通字段写后必须重新观察，再核对原任务尚未完成的字段；不要用文字结束。'
            elif function['name'] == 'web_fill_site':
                function['description'] += ' 只填写原任务尚未完成的字段；成功后下一步重新观察，不重复已核验写入。'
            elif function['name'] == PREPARE['name']:
                function['description'] += ' 全部原任务字段完成后调用一次；成功后只更新公开计划finish，等待主机原生核对。'
        return result

    def validate_submit_plan(self, raw, plan):
        if not self.site_submit or not isinstance(raw, dict):
            return
        decision, missing = raw.get('nextDecision'), raw.get('missingInformation')
        # Ordinary shape/identity errors retain the existing task-state diagnostics.
        if not isinstance(decision, str) or decision not in {'observe', 'act', 'ask_user', 'finish'} or not isinstance(missing, list):
            return
        if (decision not in self.submit_plan_decisions(plan)
                or decision == 'ask_user' and not missing
                or decision in {'observe', 'act', 'finish'} and missing):
            raise PlanValidationError('web_plan_decision_denied')

    def workflow_prompt(self, plan):
        if not self.site_submit or self.closed or time.time() * 1000 >= self.deadline:
            return ''
        revision = plan['planRevision'] if plan else 0
        phase = self.completion_reason(plan)
        return (f'\n【本轮提交阶段 site-completion-v3】阶段={phase}；已核验写入次数={self.site_writes}；'
                f'公开计划={revision}/{MAX_REVISIONS}版，剩余{MAX_REVISIONS - revision}次。'
                '观察和写入工具回执会自动记录进展，不要为每次观察/填写调用computer_update_plan。'
                '写入次数不证明原任务所有字段已完成；结合原任务与先前回执核对，只填尚未完成的字段。'
                '首次计划之后的修订只用于真实缺信息、必要的信息纠正，以及准备成功后的最终finish。'
                '最后一版必须留给finish；已有计划第2版时，若原任务信息其实已明确，继续现有允许工具，'
                '在准备后的finish修订中统一清除过时缺信息，不先消耗最后一版报告进展。'
                '真正缺内容或有歧义时明确停止并说明，不能为了继续而猜填。'
                '准备未核验前不得finish；准备成功后只调用computer_update_plan，保留所有原子目标，'
                'nextDecision=finish且missingInformation为空。主机接受后会结束协调并独立核对提交，'
                '无需再请求一轮总结。文字“已填好”不代替工具步骤；没有授权不发送、不重复填写、不续预算。'
                + (self.completion_hint(plan) if plan else '本轮只调用computer_update_plan建立原任务计划。'))

    def completion_hint(self, plan):
        """Host-validated workflow facts, never permission or automatic actions."""
        if not self.site_submit or self.closed or time.time() * 1000 >= self.deadline:
            return ''
        if not plan:
            return ''
        information = ('公开计划仍标记缺信息或ask_user：先核对它是否只是工具选择或最终提交确认。'
                       '这两者由现有目录和主机核对处理，不是用户任务参数缺失。'
                       '若确实缺少字段内容或有歧义，不猜填，保留missingInformation、nextDecision=ask_user并说明未完成；'
                       '若信息已在原任务中明确，按本轮目录继续，保留准备后的finish修订，不反复报告进度。'
                       if plan.get('missingInformation') or plan.get('nextDecision') == 'ask_user' else '')
        if self.site_prepared:
            return '' if plan.get('nextDecision') == 'finish' and not information else (information +
                '主机已核验事务准备成功，但尚未提交。仅调用computer_update_plan保留全部原子目标，'
                '按目录要求递增planRevision并将nextDecision设为finish，然后结束；不得重复准备或填写。')
        if not self.site_writes:
            return ''
        observe = ('当前写后观察有效，直接核对原任务所有字段；' if self.can_prepare()
                   else '先web_observe取得写后新鲜字段引用，核对原任务所有字段；')
        return (information + '主机已核验普通字段写入，但提交事务尚未准备，不能以文字结束代替剩余流程。'
                + observe + '只填写尚未完成字段，不重复已成功写入。'
                '全部字段完成且观察仍有效时调用web_prepare_site_submit（空参数），'
                '准备成功后computer_update_plan保留全部原子目标、递增planRevision、nextDecision=finish，再结束。'
                '准备不是发送；最终提交仍由主机独立核对批准。失败、拒绝或不确定立即停止，不重试动作。')

    def completion_reason(self, plan):
        if not self.site_submit: return 'not_submit'
        if self.closed or time.time() * 1000 >= self.deadline: return 'inactive'
        if not plan: return 'no_plan'
        if not self.site_prepared and not self.site_writes: return 'no_verified_write'
        if plan.get('missingInformation') or plan.get('nextDecision') == 'ask_user': return 'information_pending'
        if self.site_prepared:
            return 'prepared_finished' if plan.get('nextDecision') == 'finish' else 'prepared_plan_pending'
        return 'verified_input_prepare' if self.can_prepare() else 'verified_input_observe'

    def validate(self, name, args):
        if self.site_prepared: raise DesktopToolProtocolError('事务已准备，仅可结束或更新公开计划，不继续输入或重复准备。')
        return validate_browser_action(name, args, approved_urls=[self.packet["url"]],
            snapshot_ref=self.packet["snapshotRef"] if time.time() * 1000 < self.packet["expiresAtMs"] else None,
            allow_public_content=not self.search_results and self.can_read(), search_mode=self.search_results,
            allow_search_results=self.search_results and self.can_read(), form_draft=self.form_draft, site_observation=self.site_observation, site_input=self.site_input,
            site_submit=self.site_submit, allow_prepare=self.can_prepare())

    def accept(self, name, result, generation, arguments=None):
        packet = validate_web_packet(result, origin=self.origin, deadline=self.deadline, now_ms=time.time() * 1000,
            allow_public_content=self.public_content, allow_search_results=self.search_results, search_url=self.search_url, form_draft=self.form_draft, site_fields=self.site_fields, site_input=self.site_input, site_submit=self.site_submit)
        if self.site_observation and name not in (({"web_observe", "web_fill_site"} if self.site_input else {"web_observe"}) | ({PREPARE['name']} if self.site_submit else set())): raise DesktopToolProtocolError("动态观察收到目录外回执。")
        if (packet["tool"] != name or (name in {"web_observe", "web_ask_user", "web_read_public_content", "web_read_search_results", "web_observe_draft", "web_fill_draft", "web_fill_site", PREPARE['name']} and packet["generation"] != generation)
                or (name in {"web_navigate", "web_follow"} and packet["generation"] <= generation)):
            raise DesktopToolProtocolError("浏览器回执文档代次不一致，没有继续。")
        if name == "web_ask_user" and packet["selected"] not in [item.strip() for item in arguments["choices"]]:
            raise DesktopToolProtocolError("浏览器答复不是本次已展示的选项。")
        if name == "web_fill_draft":
            if (self.packet["tool"] != "web_observe_draft" or not any(row["ref"] == arguments["ref"] for row in self.packet["elements"])
                    or packet["draft"]["textUnits"] != len(arguments["text"].encode("utf-16-le")) // 2):
                raise DesktopToolProtocolError("草稿回执不是本次字段或文字长度。")
        if name == 'web_fill_site':
            if (self.packet['tool'] != 'web_observe' or not arguments or arguments.get('snapshotRef') != self.packet['snapshotRef']
                    or not any(row['kind'] == 'field' and row['ref'] == arguments.get('ref') for row in self.packet['elements'])
                    or packet['siteInput']['textUnits'] != len(arguments['text'].encode('utf-16-le')) // 2):
                raise DesktopToolProtocolError('动态输入回执不是当前字段或文字长度。')
            self.site_writes += 1
        if name == PREPARE['name']:
            if not self.can_prepare() or packet[PREPARE['resultKey']]['formVersion'] != self.site_writes:
                raise DesktopToolProtocolError('事务准备回执不是本任务编辑版本。')
            self.site_prepared = True
        if name in {"web_read_public_content", "web_read_search_results"}:
            validator = validate_search_results if name == "web_read_search_results" else validate_public_content
            chars, size = validator(packet["searchResults" if name == "web_read_search_results" else "publicContent"], url=packet["url"], generation=generation,
                deadline=self.deadline, now_ms=time.time() * 1000)
            if (generation in self.read_generations or len(self.read_generations) >= 2
                    or self.public_chars + chars > 8000 or self.public_bytes + size > 24000):
                raise DesktopToolProtocolError("正文重复读取或累计回传超界，没有继续。")
            self.read_generations.add(generation); self.public_reads += 1
            self.public_chars += chars; self.public_bytes += size
        self.packet = packet
        return packet

    def compact(self, transcript):
        # Prior observations remain facts but no longer retain stale full link
        # lists. Only the latest approved metadata reaches the next model turn.
        if self.closed or time.time() * 1000 >= self.packet["expiresAtMs"]:
            self.packet.pop("publicContent", None)
            self.packet.pop("searchResults", None)
        for row in transcript:
            if row.get("role") == "tool":
                value = json.loads(row["content"])
                if value.get("tool") in {"web_navigate", "web_observe", "web_follow", "web_observe_draft"} and (self.closed
                        or value.get("hostReceipt", {}).get("ref") != self.packet["hostReceipt"]["ref"]
                        or time.time() * 1000 >= value.get("expiresAtMs", 0)):
                    value["elements"] = []
                    value["snapshotRef"] = None
                    row["content"] = json.dumps(value, ensure_ascii=False)
                if value.get("tool") == "web_read_public_content" and (self.closed or self.packet["tool"] != "web_read_public_content"
                        or value.get("generation") != self.packet["generation"] or time.time() * 1000 >= value.get("expiresAtMs", 0)):
                    value.pop("publicContent", None)
                    row["content"] = json.dumps(value, ensure_ascii=False)
                if value.get("tool") == "web_read_search_results" and (self.closed or self.packet["tool"] != "web_read_search_results"
                        or value.get("hostReceipt", {}).get("ref") != self.packet["hostReceipt"]["ref"]
                        or time.time() * 1000 >= value.get("expiresAtMs", 0)):
                    value.pop("searchResults", None)
                    row["content"] = json.dumps(value, ensure_ascii=False)

    def answer_selection(self, text):
        # Optional final selection, not arbitrary model prose or an action.
        # MAIN repeats provenance, actual-document and lifetime checks.
        if not text.lstrip().startswith("{"): return None
        if len(text) > 512: raise DesktopToolProtocolError("原文摘录选择超长。")
        def unique(pairs):
            value = {}
            for key, item in pairs:
                if key in value: raise ValueError("duplicate field")
                value[key] = item
            return value
        try: raw = json.loads(text, object_pairs_hook=unique)
        except (ValueError, TypeError): raise DesktopToolProtocolError("原文摘录选择不是严格JSON。")
        if not exact(raw, ["answerSelection"]): raise DesktopToolProtocolError("原文摘录含模型文字或额外字段。")
        selection = raw["answerSelection"]
        if (self.closed or not self.public_content or not self.packet or self.packet["tool"] != "web_read_public_content"
                or "publicContent" not in self.packet or time.time() * 1000 >= min(self.deadline, self.packet["expiresAtMs"])
                or not exact(selection, ["sourceRef", "blockIndices"]) or selection["sourceRef"] != self.packet["hostReceipt"]["ref"]
                or not isinstance(selection["blockIndices"], list) or not 1 <= len(selection["blockIndices"]) <= 6
                or any(type(index) is not int or not 0 <= index < len(self.packet["publicContent"]["blocks"])
                    or (i and index <= selection["blockIndices"][i - 1]) for i, index in enumerate(selection["blockIndices"]))):
            raise DesktopToolProtocolError("原文摘录来源、序号或期限无效。")
        return copy.deepcopy(selection)

    async def progress(self, task_state, generation):
        self.progress_sequence += 1
        response = await self._request("progress", self.progress_sequence, "", {
            "coordination": task_state.finish("", reason="public_progress")}, generation)
        if not exact(response, ["ok"]) or response["ok"] is not True:
            raise DesktopToolProtocolError("公开计划回执未核实，没有继续。")

    def search_selection(self, text):
        if not text.lstrip().startswith("{"): return None
        if len(text) > 512: raise DesktopToolProtocolError("搜索摘要选择超长。")
        def unique(pairs):
            value = {}
            for key, item in pairs:
                if key in value: raise ValueError("duplicate field")
                value[key] = item
            return value
        try: raw = json.loads(text, object_pairs_hook=unique)
        except (ValueError, TypeError): raise DesktopToolProtocolError("搜索摘要不是严格JSON。")
        if not exact(raw, ["searchSelection"]): raise DesktopToolProtocolError("搜索摘要含模型文字或额外字段。")
        selection = raw["searchSelection"]
        if (self.closed or not self.search_results or not self.packet or self.packet["tool"] != "web_read_search_results"
                or "searchResults" not in self.packet or time.time() * 1000 >= min(self.deadline, self.packet["expiresAtMs"])
                or not exact(selection, ["sourceRef", "resultIndices"]) or selection["sourceRef"] != self.packet["hostReceipt"]["ref"]
                or not isinstance(selection["resultIndices"], list) or not 1 <= len(selection["resultIndices"]) <= 6
                or any(type(index) is not int or not 0 <= index < len(self.packet["searchResults"]["results"])
                    or (i and index <= selection["resultIndices"][i - 1]) for i, index in enumerate(selection["resultIndices"]))):
            raise DesktopToolProtocolError("搜索摘要来源、序号或期限无效。")
        return copy.deepcopy(selection)

    async def _request(self, kind, sequence, tool, args, generation, thinking=""):
        if self.closed or self.pending or time.time() * 1000 >= self.deadline:
            raise DesktopToolProtocolError("浏览器桥已停止、并发或过期。")
        future = asyncio.get_running_loop().create_future()
        event = {"requestId": secrets.token_hex(24), "kind": kind, "sequence": sequence,
            "tool": tool, "args": copy.deepcopy(args), "generation": generation, "thinking": (thinking or "")[:350]}
        self.pending = {"event": event, "future": future, "delivered": False}
        self.queue.put_nowait(event)
        try:
            return await asyncio.wait_for(asyncio.shield(future), max(0.001, (self.deadline - time.time() * 1000) / 1000))
        finally:
            self.pending = None
            if not future.done(): future.cancel()

    async def permit(self, sequence, generation):
        result = await self._request("permit", sequence, "", {}, generation)
        if (not exact(result, ["ok", "requestId", "sequence", "revision"]) or result["ok"] is not True
                or not token(result["requestId"]) or result["sequence"] != sequence
                or result["revision"] != self.revision or self.revision != computer_model_config.revision()):
            raise DesktopToolProtocolError("本轮模型许可或实际接收方无效，没有请求模型。")

    async def request(self, run_id, step_id, name, args, *, generation, thinking=None, timeout=None):
        self.validate(name, args)
        if name == "web_ask_user":
            if self.questions >= 2: raise DesktopToolProtocolError("普通信息提问已达两次上限。")
            self.questions += 1
        # The request only books an attempt; the read itself is settled in accept(), where the
        # receipt proves content arrived. A refusal or a timeout leaves public_reads untouched.
        if name in PUBLIC_READ_TOOLS: self.public_read_attempts += 1
        if run_id != self.session_id or not re.fullmatch(r"step-[1-9][0-9]*", step_id):
            raise DesktopToolProtocolError("浏览器桥任务不一致。")
        return await self._request("tool", int(step_id.split("-")[1]), name, args, generation, thinking)

    def cancel_run(self, run_id):
        if run_id != self.session_id: return 0
        self.closed = True
        if self.packet:
            self.packet.pop("publicContent", None); self.packet.pop("searchResults", None)
        if self.pending and not self.pending["future"].done():
            self.pending["future"].cancel()
        return 1

    async def next(self):
        try:
            event = await asyncio.wait_for(self.queue.get(), 0.25)
        except asyncio.TimeoutError:
            return None
        if not self.pending or self.pending["future"].done() or self.pending["delivered"]:
            return None
        self.pending["delivered"] = True
        return copy.deepcopy(event)

    def respond(self, request_id, result):
        pending = self.pending
        if (self.closed or not pending or not pending["delivered"] or pending["future"].done()
                or pending["event"]["requestId"] != request_id or time.time() * 1000 >= self.deadline):
            raise DesktopToolProtocolError("浏览器回应过期、重放或并非当前请求。")
        if not isinstance(result, dict) or len(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8")) > 32768:
            raise DesktopToolProtocolError("浏览器回应超出字节范围。")
        if pending["event"]["kind"] == "permit" and result.get("requestId") != request_id:
            raise DesktopToolProtocolError("模型许可标识不一致。")
        pending["future"].set_result(copy.deepcopy(result))


class ComputerWebService:
    def __init__(self, *, acquire, release, model_call=None):
        self.acquire, self.release, self.model_call = acquire, release, model_call
        self.active = None
        self.retired = set()
        self.closed = False

    def _owned(self, raw):
        if not token(raw.get("sessionId")) or not token(raw.get("bridgeId")):
            raise DesktopToolProtocolError("私有浏览器桥标识无效。")
        job = self.active
        if not job or job["id"] != raw["sessionId"] or not hmac.compare_digest(job["bridgeId"], raw["bridgeId"]):
            raise DesktopToolProtocolError("私有浏览器桥未登记或不匹配。")
        return job

    async def start(self, raw):
        from . import computer_assist_agent as agent
        fields = ["sessionId", "bridgeId", "task", "url", "expiresAtMs", "maxSteps", "maxDurationSeconds", "recipient", "initial"]
        if isinstance(raw, dict) and "publicContent" in raw: fields.append("publicContent")
        if isinstance(raw, dict) and "searchResults" in raw: fields.append("searchResults")
        if isinstance(raw, dict) and "formDraft" in raw: fields.append("formDraft")
        if isinstance(raw, dict) and "siteObservation" in raw: fields.append("siteObservation")
        if isinstance(raw, dict) and "siteFields" in raw: fields.append("siteFields")
        if isinstance(raw, dict) and "siteInput" in raw: fields.append("siteInput")
        if isinstance(raw, dict) and 'siteSubmit' in raw: fields.append('siteSubmit')
        if isinstance(raw, dict) and 'capabilityManifest' in raw: fields.append('capabilityManifest')
        if (not exact(raw, fields) or ("publicContent" in raw and type(raw["publicContent"]) is not bool)
                or ('siteSubmit' in raw and (type(raw['siteSubmit']) is not bool or raw['siteSubmit'] and raw.get('siteInput') is not True))
                or (raw.get('siteSubmit') is True and (not exact(raw.get('capabilityManifest'), ['version', 'sha256'])
                    or type(raw['capabilityManifest']['version']) is not int or raw['capabilityManifest'] != MANIFEST))
                or ('capabilityManifest' in raw and raw.get('siteSubmit') is not True)
                or ("siteFields" in raw and (type(raw["siteFields"]) is not bool or raw["siteFields"] and raw.get("siteObservation") is not True))
                or ("siteInput" in raw and (type(raw["siteInput"]) is not bool or raw["siteInput"] and (raw.get('siteFields') is not True or raw.get('siteObservation') is not True)))
                or ("siteObservation" in raw and (type(raw["siteObservation"]) is not bool
                    or raw["siteObservation"] and (raw.get("publicContent") or raw.get("searchResults") or raw.get("formDraft"))))
                or ("searchResults" in raw and type(raw["searchResults"]) is not bool)
                or ("formDraft" in raw and (type(raw["formDraft"]) is not bool or raw["formDraft"] and (raw.get("searchResults") or raw.get("publicContent"))))
                or raw.get("searchResults") is True and raw.get("publicContent") is True
                or self.closed or not token(raw["bridgeId"])
                or not agent._safe_session_arguments(raw["sessionId"], raw["maxSteps"], raw["maxDurationSeconds"])
                or type(raw["expiresAtMs"]) is not int
                or not isinstance(raw["task"], str) or not raw["task"].strip() or len(raw["task"]) > 1000
                or raw["task"] != raw["task"].strip() or not isinstance(raw["url"], str)
                or not exact(raw["recipient"], ["configured", "recipient", "model", "revision"])):
            raise DesktopToolProtocolError("私有浏览器启动合同无效。")
        expected = {k: v for k, v in computer_model_config.summary().items() if k != "vision_tools"}
        if raw["recipient"]["configured"] is not True or raw["recipient"] != expected or expected["configured"] is not True:
            raise DesktopToolProtocolError("浏览器实际接收方未配置或已变化。")
        raw = copy.deepcopy(raw)
        agent._remaining_start_budget(raw["expiresAtMs"], raw["maxDurationSeconds"])
        if (self.active and not self.active["owner"].done()) or raw["sessionId"] in self.retired or len(self.retired) >= 4096:
            raise DesktopToolProtocolError("浏览器任务并发、重放或额度已用完。")
        from urllib.parse import urlsplit
        url = urlsplit(raw["url"])
        origin = "https://" + url.netloc
        context = ComputerWebContext(raw["initial"], session_id=raw["sessionId"], origin=origin,
            deadline=raw["expiresAtMs"], revision=expected["revision"], public_content=raw.get("publicContent", False),
            search_results=raw.get("searchResults", False), form_draft=raw.get("formDraft", False), site_observation=raw.get("siteObservation", False), site_fields=raw.get("siteFields", False), site_input=raw.get("siteInput", False), site_submit=raw.get('siteSubmit', False))
        if context.packet["url"] != raw["url"] or context.packet["tool"] != "web_navigate" or context.packet["generation"] != 1:
            raise DesktopToolProtocolError("浏览器首文档不属于本次目标。")
        if not self.acquire():
            raise DesktopToolProtocolError("已有屏幕或模型任务占用。")
        job = {"id": raw["sessionId"], "bridgeId": raw["bridgeId"], "context": context, "result": None}
        self.retired.add(job["id"]); self.active = job
        async def run():
            try:
                coordination = await agent.run_computer_assist("", raw["task"], "独立受控浏览器", job["id"],
                    raw["maxSteps"], raw["maxDurationSeconds"], broker=context, web_context=context,
                    configuration_revision=expected["revision"], structured_coordination=True,
                    expires_at_ms=raw["expiresAtMs"], model_call=self.model_call)
                job["result"] = {"ok": True, "coordination": coordination}
            except asyncio.CancelledError:
                job["result"] = {"ok": False, "code": "cancelled", "goalVerified": False}
            except Exception as error:
                job["result"] = {"ok": False, "code": failure_code(error), "goalVerified": False}
            finally:
                context.cancel_run(job["id"])
                # Cancellation-resistant providers keep the shared backend
                # lock until their actual promises settle. No early retry.
                pending = tuple(agent._MODEL_TASKS)
                if pending: await asyncio.gather(*pending, return_exceptions=True)
                context.packet = None
                self.release()
        job["owner"] = asyncio.create_task(run())
        return {"ok": True}

    async def handle(self, operation, raw):
        if operation == "start": return await self.start(raw)
        fields = ["sessionId", "bridgeId", "requestId", "result"] if operation == "respond" else ["sessionId", "bridgeId"]
        if not exact(raw, fields): raise DesktopToolProtocolError("浏览器桥请求形状无效。")
        job = self._owned(raw)
        if operation == "cancel":
            from . import computer_assist_agent as agent
            job["context"].cancel_run(job["id"])
            agent.cancel_computer_assist(job["id"])
        elif operation == "respond":
            job["context"].respond(raw["requestId"], raw["result"])
            return {"ok": True}
        elif operation not in {"next", "state"}:
            raise DesktopToolProtocolError("浏览器桥操作未开放。")
        event = await job["context"].next() if operation == "next" and not job["owner"].done() else None
        return {"ok": True, "known": True, "settling": not job["owner"].done(),
            "event": event, "result": job["result"] if job["owner"].done() else None}

    def shutdown(self):
        self.closed = True
        if self.active:
            from . import computer_assist_agent as agent
            self.active["context"].cancel_run(self.active["id"])
            agent.cancel_computer_assist(self.active["id"])
