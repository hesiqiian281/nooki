"""Independent B chat and host-bounded DSH model broker. No old profile/key reads."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import time
import uuid
from decimal import Decimal

import httpx

from . import prompt
from .n1_trial_session import TrialSession, TrialError, ENDPOINT, MODEL, MAX_WIRE_BYTES

REVISION = 'ph1-r22-b-dsh-controlled'
STYLE_SHA256 = 'c82d15cf18f01734d2e82a7f9b6eb5873590dc9feed0e11159359ec7e08bb7b3'
TOOL = 'request_readonly_work'
READ_TOOL = 'whale_read_resource'
RESOURCES = {'requirements': '样例需求文档', 'checklist': '样例发布清单'}
MAX_WORK_OUTPUT = 8192
MAX_WORK_BYTES = 24000
INPUT_TOKEN_BOUND = 1048576  # Full published/frozen model context, including server tool wrapping.
RESERVE = Decimal('2.162688')  # 1048576*2/1M + 8192*8/1M; conditional on provider limits/rates.
CAP = Decimal('4.33')
ROUTING = ('【主机提供的只读工作入口】本窗口仅能提请主机核对样例需求文档(requirements)或样例发布清单(checklist)的待明确/待验证字面条目。'
           '用户明确提出对其中一份的实际核对时可调用request_readonly_work；这只是提案，须主人另行批准。'
           '普通聊天、认真知识求助直接回答；提到DSH、引用、否定、假设不是执行请求。目标不清先短问，不猜选文件。'
           '不支持任意路径、修改、命令、联网查资料、电脑操作或QQ发送；不要声称已经读过或已经完成。')


def routing_tool():
    return {'type': 'function', 'function': {'name': TOOL,
        'description': 'Propose one explicit read-only sample check to the host; never authorization.',
        'parameters': {'type': 'object', 'properties': {
            'resourceId': {'type': 'string', 'enum': list(RESOURCES)},
            'operation': {'type': 'string', 'enum': ['list_pending_markers']}},
            'required': ['resourceId', 'operation'], 'additionalProperties': False}}}


class BWorkSession(TrialSession):
    def __init__(self, directory, persona_file, style_file, **kwargs):
        super().__init__(directory, persona_file, **kwargs)
        style = Path(style_file).read_bytes()
        if hashlib.sha256(style).hexdigest() != STYLE_SHA256:
            raise ValueError('b_style_changed')
        self.style = style.decode('utf-8')
        self.addition = '\n\n【本次短消息风格规则】\n' + self.style + '\n'
        self.proposal = None
        self.grants = {}  # In-memory capabilities; never reload old approval.
        self.work_busy = False
        self.ledger = self.directory / 'work-ledger.json'
        self.ledger_rows = json.loads(self.ledger.read_text(encoding='utf-8')) if self.ledger.exists() else []

    def state(self):
        result = super().state()
        result.update(revision=REVISION, title='NL-PH1-R22 B短回复与DSH只读工作',
            styleSHA256=STYLE_SHA256, style=self.style, workProtocol='host_broker_off_8192',
            workModelCallsPerTask=2, workCeilingCNY=str(CAP), workRealValidation=False)
        return result

    def request(self, text, **kwargs):
        request = super().request(text, **kwargs)
        from dataclasses import replace
        system = request.system
        if not system.endswith(prompt._STYLE_GATE):
            raise TrialError('style_position', 'B规则位置校验失败，未发送。')
        system = system[:-len(prompt._STYLE_GATE)] + self.addition + prompt._STYLE_GATE
        old = '本窗口只有文字聊天；没有QQ发送、搜索、文件、电脑控制、提醒、图片或长期记忆工具。'
        if system.count(old) != 1:
            raise TrialError('capability_position', '场合能力校验失败，未发送。')
        system = system.replace(old, '本窗口可提请主机对两份合成样例做只读核对；没有QQ发送、搜索、任意文件、电脑控制、提醒、图片或长期记忆工具。', 1)
        request = replace(request, system=system + '\n\n' + ROUTING)
        if len(json.dumps(self.envelope(request.history, request.text, system=request.system), ensure_ascii=False).encode('utf-8')) > MAX_WIRE_BYTES:
            raise TrialError('context_limit', '最终上下文超出试用上限，未发送。')
        return request

    @staticmethod
    def envelope(history, text, *, system):
        return {**TrialSession.envelope(history, text, system=system), 'tools': [routing_tool()], 'tool_choice': 'auto', 'parallel_tool_calls': False}

    def validate_response(self, raw):
        try:
            choice = raw['choices'][0]
            if choice['finish_reason'] != 'tool_calls':
                return super().validate_response(raw)
            clean = dict(raw, choices=[dict(choice, finish_reason='stop', message={'content': '结构校验'})])
            super().validate_response(clean)  # Same model/usage/completion contract.
            message = choice['message']; calls = message['tool_calls']
            if len(calls) != 1 or calls[0]['type'] != 'function' or calls[0]['function']['name'] != TOOL:
                raise ValueError()
            args = json.loads(calls[0]['function']['arguments'])
            if (set(args) != {'resourceId', 'operation'} or args['resourceId'] not in RESOURCES
                    or args['operation'] != 'list_pending_markers'):
                raise ValueError()
            # Never echo or persist upstream reasoning/tool text. Main validates current intent again.
            self.proposal = dict(args)
            return ''
        except (KeyError, IndexError, TypeError, ValueError):
            raise TrialError('route_contract', '工作提案不符合范围；未执行、未重试。') from None

    async def send(self, text):
        if self.work_busy or self.grants:
            raise TrialError('work_busy', '只读任务仍在结算，请先完成或停止。')
        self.proposal = None
        state = await super().send(text)
        if self.proposal:
            # No invented assistant reply. Keep the routed user source out of companion history.
            if self.rows[-1]['role'] == 'assistant' and self.rows[-1]['content'] == '':
                self.rows.pop()
                self.rows[-1].update(excluded=True, kind='work_route')
                self._save()
            return dict(self.state(), workProposal=self.proposal)
        return state

    def set_key(self, value):
        if self.work_busy or self.grants:
            raise TrialError('work_busy', '工作任务尚未结算，暂不能更换凭据。')
        return super().set_key(value)

    def grant_work(self, task_id, deadline):
        if (not self._key or self.busy or self.work_busy or self.grants or self.faulted
                or type(task_id) is not str or len(task_id) != 32
                or any(c not in '0123456789abcdef' for c in task_id)
                or type(deadline) not in (int, float) or not time.time() < deadline <= time.time() + 900):
            raise TrialError('work_grant', '工作许可或凭据状态无效，未调用。')
        token = uuid.uuid4().hex + uuid.uuid4().hex
        self.grants[token] = dict(taskId=task_id, deadline=deadline, calls=0, exposure=Decimal(0), stopped=False)
        return token

    def revoke_work(self, token):
        grant = self.grants.pop(token, None)
        if grant: grant['stopped'] = True

    def _ledger_save(self):
        temporary = self.directory / ('work-ledger-' + uuid.uuid4().hex + '.tmp')
        try:
            with temporary.open('x', encoding='utf-8') as output:
                json.dump(self.ledger_rows, output, ensure_ascii=False); output.flush(); os.fsync(output.fileno())
            os.replace(temporary, self.ledger)
        except Exception:
            self.faulted = True
            raise TrialError('work_persistence', '工作账本无法保存，已停发。') from None

    async def _post_work(self, payload):
        self.outbound = True
        try:
            if self._transport:
                return await self._transport(payload, self._key)
            async with httpx.AsyncClient(trust_env=False, follow_redirects=False, timeout=httpx.Timeout(120, connect=30),
                    transport=httpx.AsyncHTTPTransport(retries=0)) as client:
                async with client.stream('POST', ENDPOINT, json=payload, headers={'Authorization': 'Bearer ' + self._key}) as response:
                    if response.status_code != 200: raise ValueError('upstream')
                    body = bytearray()
                    async for chunk in response.aiter_bytes():
                        body.extend(chunk)
                        if len(body) > 1000000: raise ValueError('size')
                    return json.loads(body)
        finally:
            self.outbound = False

    async def work_call(self, token, messages, tools):
        grant = self.grants.get(token)
        if (not grant or grant['stopped'] or self.work_busy or self.busy or self.faulted
                or time.time() >= grant['deadline'] or grant['calls'] >= 2 or grant['exposure'] + RESERVE > CAP):
            raise TrialError('work_permit', '工作次数、期限或费用守卫拒绝；未发送。')
        payload = dict(model=MODEL, messages=messages, tools=tools, stream=False,
            max_tokens=MAX_WORK_OUTPUT, thinking={'type': 'disabled'}, parallel_tool_calls=False)
        try:
            if (type(messages) is not list or not 1 <= len(messages) <= 8 or type(tools) is not list or len(tools) != 1
                    or tools[0]['function']['name'] != READ_TOOL
                    or any(m.get('role') not in ('system', 'user', 'assistant', 'tool') for m in messages)
                    or len(json.dumps(payload, ensure_ascii=False).encode('utf-8')) > MAX_WORK_BYTES):
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise TrialError('work_payload', '隔离任务请求超出合同；未发送。') from None
        self.work_busy = True
        grant['calls'] += 1; grant['exposure'] += RESERVE
        row = dict(taskId=grant['taskId'], attempt=grant['calls'], status='reserved', riskCNY=str(RESERVE), at=time.time())
        self.ledger_rows.append(row)
        try:
            self._ledger_save()  # Reserve before the only POST. Unknown risk never released.
            raw = await asyncio.wait_for(self._post_work(payload), min(120, max(.001, grant['deadline'] - time.time())))
            choice, usage = raw['choices'][0], raw['usage']
            counts = [usage[k] for k in ('prompt_tokens', 'completion_tokens', 'total_tokens')]
            if (raw['model'] != MODEL or len(raw['choices']) != 1 or choice['finish_reason'] not in ('stop', 'tool_calls')
                    or not all(type(n) is int and n > 0 for n in counts) or sum(counts[:2]) != counts[2]
                    or counts[0] > INPUT_TOKEN_BOUND or counts[1] > MAX_WORK_OUTPUT
                    or usage.get('completion_tokens_details', {}).get('reasoning_tokens', 0) != 0):
                raise ValueError('usage')
            message = choice['message']
            clean = {'role': 'assistant', 'content': message.get('content') or ''}
            if choice['finish_reason'] == 'tool_calls':
                calls = message['tool_calls']
                if len(calls) != 1 or calls[0]['function']['name'] != READ_TOOL: raise ValueError('tool')
                clean['tool_calls'] = calls
            elif not clean['content'].strip() or message.get('tool_calls'):
                raise ValueError('content')
            if self._key in json.dumps(clean, ensure_ascii=False): raise ValueError('credential_echo')
            actual = Decimal(counts[0]) * Decimal('0.000002') + Decimal(counts[1]) * Decimal('0.000008')
            grant['exposure'] += actual - RESERVE
            row.update(status='settled', riskCNY=str(actual), usage=dict(zip(('prompt_tokens','completion_tokens','total_tokens'),counts)))
            self._ledger_save()
            return dict(message=clean, finish=choice['finish_reason'], usage={k: usage[k] for k in ('prompt_tokens', 'completion_tokens', 'total_tokens')})
        except BaseException as error:
            grant['stopped'] = True; row.update(status='unknown')
            self._ledger_save()
            if not isinstance(error, Exception): raise
            raise TrialError('work_failed', '工作模型响应或计量失败，未知预留保留；已停批，零重试。') from None
        finally:
            self.work_busy = False
