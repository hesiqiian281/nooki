"""Bounded public task plans; model statements are never host success evidence."""
import copy
import hashlib
import json
import re
import time

from .desktop_tool_model import DesktopToolProtocolError
from .computer_web_capabilities import PREPARE
from .computer_plan_diagnostics import PLAN_FAILURE_MESSAGES


class PlanValidationError(DesktopToolProtocolError):
    """Local finite category, not an exception message matched from the model."""
    def __init__(self, code):
        if not isinstance(code, str) or code not in PLAN_FAILURE_MESSAGES:
            raise ValueError('invalid plan diagnostic')
        self.code = code
        super().__init__(PLAN_FAILURE_MESSAGES[code])

PLAN_TOOL = "computer_update_plan"
MAX_REVISIONS = 3  # initial plan plus at most two changes, not fresh task budgets
MAX_FACTS = 160
_REF = re.compile(r"^[a-f0-9]{48}$")
_ID = re.compile(r"^[a-z][a-z0-9_]{0,23}$")
CRITERIA = ("observation_available", "input_delivered", "goal_verified")
KINDS = ("observation_available", "input_delivered", "information_answered", "scope_changed")
INPUT_TOOLS = {"computer_invoke_element", "computer_set_text", "computer_transfer_text", "computer_click",
    "computer_double_click", "computer_scroll", "computer_drag", "computer_type_text", "computer_hotkey"}
READ_TOOLS = {"computer_inspect_ui", "computer_screenshot", "computer_wait", "computer_wait_for", "computer_zoom"}
WEB_TOOLS = frozenset({"web_navigate", "web_observe", "web_follow", "web_ask_user", "web_read_public_content", "web_read_search_results", "web_observe_draft", "web_fill_draft", "web_fill_site", PREPARE['name']})
WEB_CRITERIA = ("observation_available", "document_loaded", "information_answered", "public_content_read", "search_results_read", "draft_fields_observed", "local_draft_filled", "site_field_filled", PREPARE['receiptKind'], "goal_verified")


def _text(value, limit):
    return (isinstance(value, str) and 1 <= len(value.strip()) <= limit
            and not any(ord(char) < 32 for char in value))


def plan_tool(allowed_tools, *, route="native-app"):
    if not isinstance(route, str) or route not in {"native-app", "browser-semantic"} or (route == "browser-semantic"
            and (not allowed_tools or not set(allowed_tools).issubset(WEB_TOOLS))):
        raise ValueError("计划路线或浏览器工具目录无效。")
    return {"type": "function", "function": {"name": PLAN_TOOL,
        "description": "记录简短公开计划，不发出输入也不授予权限。首次动作前必须记录；最多初版加两次修订。证据不足不能宣称成功。",
        "parameters": {"type": "object", "additionalProperties": False,
            "required": ["goal", "route", "subgoals", "missingInformation", "nextDecision", "planRevision"],
            "properties": {
                "goal": {"type": "string", "minLength": 1, "maxLength": 1000},
                "route": {"type": "string", "enum": [route]},
                "planRevision": {"type": "integer", "minimum": 1, "maximum": MAX_REVISIONS},
                "nextDecision": {"type": "string", "enum": ["observe", "act", "ask_user", "finish"]},
                "missingInformation": {"type": "array", "maxItems": 3,
                    "items": {"type": "string", "minLength": 1, "maxLength": 120}},
                "subgoals": {"type": "array", "minItems": 1, "maxItems": 6, "items": {
                    "type": "object", "additionalProperties": False,
                    "required": ["id", "title", "tool", "successCriteria"], "properties": {
                        "id": {"type": "string", "pattern": "^[a-z][a-z0-9_]{0,23}$"},
                        "title": {"type": "string", "minLength": 1, "maxLength": 120},
                        "tool": {"type": "string", "enum": sorted(allowed_tools)},
                        "successCriteria": {"type": "string", "enum": list(WEB_CRITERIA if route == "browser-semantic" else CRITERIA)},
                    }}}
            }}}}


class ComputerTaskState:
    def __init__(self, goal, tools, *, now_ms=None, route="native-app"):
        if not isinstance(route, str) or route not in {"native-app", "browser-semantic"} or (route == "browser-semantic"
                and (not tools or not set(tools).issubset(WEB_TOOLS))):
            raise ValueError("任务路线或浏览器工具目录无效。")
        self.route = route
        self.goal = goal.strip()
        self.tools = frozenset(tools)
        self.plan = None
        self.facts = []
        self._refs = set()
        self._statuses = {}
        self._now_ms = now_ms or (lambda: time.time() * 1000)
        self._last_observation = None
        self._stalled = 0

    def update(self, raw):
        fields = {"goal", "route", "subgoals", "missingInformation", "nextDecision", "planRevision"}
        revision = 1 if self.plan is None else self.plan["planRevision"] + 1
        if not isinstance(raw, dict) or set(raw) != fields:
            raise PlanValidationError('web_plan_shape_denied')
        if raw['goal'] != self.goal:
            raise PlanValidationError('web_plan_goal_mismatch')
        if raw['route'] != self.route:
            raise PlanValidationError('web_plan_route_mismatch')
        if type(raw['planRevision']) is not int or raw['planRevision'] != revision or revision > MAX_REVISIONS:
            raise PlanValidationError('web_plan_revision_denied')
        if not isinstance(raw['nextDecision'], str) or raw['nextDecision'] not in {'observe', 'act', 'ask_user', 'finish'}:
            raise PlanValidationError('web_plan_decision_denied')
        if (not isinstance(raw['missingInformation'], list) or len(raw['missingInformation']) > 3
                or any(not _text(value, 120) for value in raw['missingInformation'])):
            raise PlanValidationError('web_plan_information_denied')
        if not isinstance(raw['subgoals'], list) or not 1 <= len(raw['subgoals']) <= 6:
            raise PlanValidationError('web_plan_subgoals_denied')
        ids = set()
        for row in raw["subgoals"]:
            if not isinstance(row, dict) or set(row) != {'id', 'title', 'tool', 'successCriteria'}:
                raise PlanValidationError('web_plan_subgoal_shape_denied')
            if not isinstance(row['id'], str) or not _ID.fullmatch(row['id']) or row['id'] in ids:
                raise PlanValidationError('web_plan_subgoal_id_denied')
            if not _text(row['title'], 120):
                raise PlanValidationError('web_plan_subgoal_title_denied')
            if not isinstance(row['tool'], str) or row['tool'] not in self.tools:
                raise PlanValidationError('web_plan_tool_denied')
            if (not isinstance(row['successCriteria'], str)
                    or row['successCriteria'] not in (WEB_CRITERIA if self.route == 'browser-semantic' else CRITERIA)):
                raise PlanValidationError('web_plan_criterion_denied')
            ids.add(row["id"])
        if self.plan:
            previous = {row["id"]: row for row in self.plan["subgoals"]}
            current = {row["id"]: row for row in raw["subgoals"]}
            # Never erase unfinished goals or rewrite an action's criterion after delivery.
            if not set(previous).issubset(current) or any(current[key] != value for key, value in previous.items()):
                raise PlanValidationError('web_plan_rewrite_denied')
        self.plan = copy.deepcopy(raw)
        for row in raw["subgoals"]:
            self._statuses.setdefault(row["id"], {"status": "pending", "evidenceRefs": []})
        return {"ok": True, "planRevision": revision, "authority": "none", "goalVerified": False}

    def bind_plan_tools(self, tools):
        """Pin known task identity/counter in schema, not model-supplied authority."""
        result = copy.deepcopy(tools)
        for tool in result:
            if tool.get('function', {}).get('name') != PLAN_TOOL:
                continue
            properties = tool['function']['parameters']['properties']
            properties['goal']['enum'] = [self.goal]
            properties['route']['enum'] = [self.route]
            revision = 1 if self.plan is None else self.plan['planRevision'] + 1
            if revision <= MAX_REVISIONS:
                properties['planRevision']['enum'] = [revision]
        return result

    def summary(self):
        if not self.plan:
            return "计划尚未建立；没有执行动作。"
        return (f"计划：第{self.plan['planRevision']}版 · "
                + " → ".join(row["title"] for row in self.plan["subgoals"]))[:350]

    def record(self, tool, result, generation):
        if tool not in self.tools or self.plan is None:
            raise DesktopToolProtocolError("工具或证据不属于本任务计划，已停止。")
        receipt = result.get("hostReceipt")
        if receipt is None:
            raise DesktopToolProtocolError("主机证据回执缺失；不把一般 ok 当成成功，已停止。")
        fields = {"version", "source", "ref", "tool", "kind", "generation", "capturedAtMs", "expiresAtMs"}
        now = self._now_ms()
        expected_kind = ("input_delivered" if tool in INPUT_TOOLS else "observation_available" if tool in READ_TOOLS
                         else "information_answered" if tool == "computer_ask_user" else "scope_changed" if tool == "computer_switch_app" else None)
        if self.route == "browser-semantic":
            expected_kind = ("draft_fields_observed" if tool == "web_observe_draft"
                             else PREPARE['receiptKind'] if tool == PREPARE['name']
                             else "site_field_filled" if tool == "web_fill_site"
                             else "local_draft_filled" if tool == "web_fill_draft"
                             else "observation_available" if tool == "web_observe"
                             else "information_answered" if tool == "web_ask_user"
                             else "public_content_read" if tool == "web_read_public_content"
                             else "search_results_read" if tool == "web_read_search_results" else "document_loaded")
        if (not isinstance(receipt, dict) or set(receipt) != fields or type(receipt["version"]) is not int
                or receipt["version"] != 1 or receipt["source"] != "electron-main"
                or not isinstance(receipt["ref"], str) or not _REF.fullmatch(receipt["ref"])
                or receipt["ref"] in self._refs or receipt["tool"] != tool
                or not isinstance(receipt["kind"], str) or receipt["kind"] != expected_kind
                or type(receipt["generation"]) is not int or receipt["generation"] != generation
                or any(type(receipt[key]) not in (int, float) for key in ("capturedAtMs", "expiresAtMs"))
                or not receipt["capturedAtMs"] <= now < receipt["expiresAtMs"]
                or receipt["expiresAtMs"] - receipt["capturedAtMs"] > 60000 or len(self.facts) >= MAX_FACTS):
            raise DesktopToolProtocolError("主机证据回执过期、重放或不属于当前观察代次，已停止。")
        self._refs.add(receipt["ref"])
        self.facts.append(copy.deepcopy(receipt))
        for row in self.plan["subgoals"]:
            progress = self._statuses[row["id"]]
            if row["tool"] == tool and progress["status"] == "pending":
                progress["status"] = receipt["kind"]
                progress["evidenceRefs"] = [receipt["ref"]]
                break
        # Only identical repeated READS are bounded here. No input retry is introduced.
        if receipt["kind"] == "observation_available":
            visible = result.get("observation") or json.dumps(result.get("elements", []), ensure_ascii=False, sort_keys=True)
            key = (tool, generation, hashlib.sha256(visible.encode("utf-8")).hexdigest())
            self._stalled = self._stalled + 1 if key == self._last_observation else 1
            self._last_observation = key
        else:
            self._stalled = 0
            self._last_observation = None
        return self._stalled < 3

    def refused(self):
        """The host refunded this step before any input left the machine.

        Something did happen: the model acted and was told why the aim was wrong,
        so the identical-read streak must start over. Only those two fields are
        cleared, on purpose: nothing was delivered, so no receipt, ref, generation
        or subgoal progress may change here (real run 54843844ae8e: the refused
        computer_type_text plus the read wall killed a run that typed nothing).
        """
        self._stalled = 0
        self._last_observation = None

    def finish(self, model_summary, *, reason="model_stopped"):
        delivered = any(row["kind"] == "input_delivered" for row in self.facts)
        document = self.route == "browser-semantic" and any(row["kind"] == "document_loaded" for row in self.facts)
        return {"version": 1, "outcome": "partial" if delivered or document else "needs_user", "goalVerified": False,
            "reason": reason, "plan": copy.deepcopy(self.plan),
            "subgoals": [{"id": key, **copy.deepcopy(value)} for key, value in self._statuses.items()],
            "facts": copy.deepcopy(self.facts), "modelSummary": str(model_summary or "")[:500]}
