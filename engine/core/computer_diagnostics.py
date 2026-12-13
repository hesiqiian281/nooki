"""Local structural computer-task diagnostics, never model or user content."""
import hashlib
import json
import re
import sys
from datetime import datetime, timezone

EVENTS = frozenset(('run_start', 'run_end', 'model_start', 'model_result', 'tool_start', 'tool_result', 'protocol_error', 'workflow_check',
                      # 启动请求没有原授权截止时间：agent 只给短时限，另记一行可检索的拒绝理由。
                      'grant_notice'))
WORKFLOW_REASONS = frozenset(('not_submit', 'inactive', 'no_plan', 'no_verified_write', 'information_pending',
                             'prepared_finished', 'prepared_plan_pending', 'verified_input_prepare', 'verified_input_observe'))
OUTCOMES = frozenset(('running', 'completed', 'partial', 'needs_user', 'cancelled', 'failed', 'uncertain',
                      'budget_stop', 'protocol_stop', 'model_failed', 'time_limit', 'invalid', 'step_limit', 'model_pending'))
STATUSES = frozenset(('ok', 'failed', 'rejected', 'denied', 'blocked', 'cancelled', 'uncertain', 'timeout', 'paused',
                      'input_sent', 'zoomed', 'answered', 'busy', 'completed', 'partial', 'needs_user',
                      'stale_observation', 'drag_target_unsafe', 'element_ref_conflict', 'element_ref_stale',
                      # 主机按控件身份在目标窗口里重新量不到这个 ref 指的控件：零输入，步数退回。
                      'ref_target_missing', 'fresh_inspection_required',
                      'invalid_request', 'named_target_ambiguous', 'named_target_invalid', 'named_target_missing', 'named_target_unreadable',
                      'point_obscured', 'point_outside_client', 'retry_after_rollback', 'target_role_invalid',
                      'target_role_mismatch',
                      # Helper and observation failures the host can return as a status. An
                      # unregistered code is logged as 'unknown', which hides the real cause.
                      'helper_failed', 'helper_unavailable', 'capture_failed', 'invalid_result',
                      'zoom_failed', 'zoom_unavailable', 'zoom_geometry_mismatch',
                      # A plain ENTER inside a verified search box: refused before any input,
                      # so the step is refunded and the name must survive the log intact.
                      'search_enter_refused',
                      # The third scroll in a row: also refused with zero input, so it is logged
                      # as itself instead of 'unknown'.
                      'scroll_budget_exhausted',
                      # Clipboard hotkey refused with zero input: a refundable refusal, not a stop.
                      'clipboard_scope_required',
                      # 原授权截止时间缺失：不许静默按满额墙钟跑。
                      'grant_expiry_missing'))
from .desktop_tool_model import WEB_PROTOCOL_CODES
PHASES = WEB_PROTOCOL_CODES | frozenset(('initialization', 'image_prepare', 'model_wait', 'tool_wait', 'assistant_parse',
                                        'tool_arguments', 'tool_receipt', 'observation_receipt', 'configuration_check', 'tool_not_allowed',
                                        'text_after_pause',
                                        # 连续滚动被主机拦下（零输入）：新增 phase 必须登记，否则日志写 unknown。
                                        'scroll_without_progress',
                                        # 原授权截止时间的检查点。
                                        'grant_expiry'))


def format_diagnostic(session_id, event, **fields):
    if event not in EVENTS:
        return ''
    run = (hashlib.sha256(session_id.encode('ascii')).hexdigest()[:12]
           if isinstance(session_id, str) and re.fullmatch(r'[a-f0-9]{48}', session_id) else 'none')
    row = {'v': 1, 'run': run, 'event': event}
    if event == 'workflow_check':
        row['workflow_revision'] = fields.get('workflow_revision') if fields.get('workflow_revision') in ('site-completion-v2', 'site-completion-v3') else 'unknown'
        if fields.get('checkpoint') in ('dispatch', 'text_end', 'plan_finish'):
            row['checkpoint'] = fields['checkpoint']
        elif 'checkpoint' in fields:
            row['checkpoint'] = 'unknown'
        reason = fields.get('reason')
        row['reason'] = reason if isinstance(reason, str) and reason in WORKFLOW_REASONS else 'unknown'
        for key, limit in [('writes', 40), ('missing_count', 3), ('plan_revision', 3), ('plan_remaining', 3)]:
            value = fields.get(key)
            if type(value) is int and 0 <= value <= limit: row[key] = value
        for key in ('reminded', 'continuation', 'prepared'):
            if type(fields.get(key)) is bool: row[key] = fields[key]
    # The catalogue is controlled by our code, not by a model-provided function name.
    from .desktop_tool_broker import _TOOL_ARGUMENTS
    from .computer_task_state import WEB_TOOLS
    tools = frozenset(_TOOL_ARGUMENTS) | WEB_TOOLS | frozenset(('web_read', 'computer_update_plan'))
    row['tool'] = fields.get('tool') if isinstance(fields.get('tool'), str) and fields['tool'] in tools else 'none'
    for key, allowed in [('outcome', OUTCOMES), ('status', STATUSES), ('phase', PHASES)]:
        if key in fields:
            value = fields[key]
            if key == 'outcome' and type(value) is int:
                # Stable codes from computer_run_budget; no exception text.
                names = ('running', 'completed', 'cancelled', 'budget_stop', 'protocol_stop', 'model_failed',
                         'uncertain', 'failed', 'time_limit', 'step_limit', 'invalid', 'model_pending', 'partial', 'needs_user')
                value = names[value] if 0 <= value < len(names) else 'unknown'
            row[key] = value if isinstance(value, str) and value in allowed else 'unknown'
    for key in ('generation', 'step', 'request', 'duration_ms'):
        value = fields.get(key)
        if type(value) in (int, float) and 0 <= value <= 1_000_000_000:
            row[key] = round(value)
    for key in ('ok', 'uncertain', 'has_observation'):
        if type(fields.get(key)) is bool:
            row[key] = fields[key]
    return json.dumps(row, separators=(',', ':'))


def emit(session_id, event, **fields):
    try:
        line = format_diagnostic(session_id, event, **fields)
        if line:
            sys.stderr.write(datetime.now(timezone.utc).isoformat(timespec='milliseconds') + ' [computer-diagnostic] ' + line + '\n')
            sys.stderr.flush()
    except Exception:
        # A broken diagnostic sink must not change task authority or cleanup.
        pass
