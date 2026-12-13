"""Isolated N1 desktop trial. Never loads a role library, memory or old key."""
import asyncio
import hashlib
import json
import os
from pathlib import Path
import time
import uuid

import httpx

from . import chatlog, config, memes, prompt
from .chat_service import ChatRequest, ChatService

REVISION = 'ph1-r20-n1-max-isolated'
TITLE = 'NL-PH1-R20 N1/MAX 隔离试用'
PERSONA_SHA256 = '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2'
MODEL = 'deepseek-flash'
ENDPOINT = 'https://api.deepseek.com/chat/completions'
MAX_OUTPUT = 100000
MAX_WIRE_BYTES = 96000


class TrialError(Exception):
    def __init__(self, code, message):
        self.code, self.public_message = code, message
        super().__init__(code)


class TrialSession:
    def __init__(self, directory, persona_file, *, transport=None, clock=time.time):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path = self.directory / 'history.json'
        if self.path.is_symlink() or self.directory.is_symlink():
            raise ValueError('trial_symlink_denied')
        body = Path(persona_file).read_bytes()
        if hashlib.sha256(body).hexdigest() != PERSONA_SHA256:
            raise ValueError('trial_persona_changed')
        self.persona = body.decode('utf-8')
        if len(self.persona) != 1463:
            raise ValueError('trial_persona_length')
        # This separate process has no picture/DSH gallery. Don't scan user home.
        memes._index, memes._loaded = {}, True
        # Trial-only global introduction. Keep shared A/style/safety constants;
        # do not carry the synthetic "合成总纲" or claim this desktop is QQ.
        config.SYSTEM_PROMPT = '【当前场合】这是独立的桌面文字聊天窗口。'
        self._clock, self._transport = clock, transport
        self._key, self.busy, self.faulted, self.outbound = '', False, False, False
        self.last_error = ''
        self.rows, self.session_id = [], uuid.uuid4().hex
        if self.path.exists():
            if self.path.stat().st_size > 16_000_000:
                raise ValueError('trial_history_oversize')
            stored = json.loads(self.path.read_text(encoding='utf-8'))
            if (stored.get('schema') != 1 or stored.get('personaSHA256') != PERSONA_SHA256
                    or not isinstance(stored.get('rows'), list)):
                raise ValueError('trial_history_invalid')
            self.rows, self.session_id = stored['rows'], stored['sessionId']
            for row in self.rows:
                if (row.get('role') not in ('user', 'assistant') or type(row.get('content')) is not str
                        or type(row.get('ts')) not in (float, int)):
                    raise ValueError('trial_history_row_invalid')
        self.service = ChatService(model_call=self._model_call)

    def state(self):
        return dict(revision=REVISION, title=TITLE, personaSHA256=PERSONA_SHA256,
                    persona=self.persona, model=MODEL, endpoint=ENDPOINT,
                    thinking={'type': 'enabled'}, reasoning_effort='max',
                    max_tokens=MAX_OUTPUT, retries=0, mode='hybrid', protocol='plain_text',
                    keyReady=bool(self._key), busy=self.busy, faulted=self.faulted,
                    lastError=self.last_error, rows=self.rows,
                    externalCapabilities=False, naturalMemory=False)

    def set_key(self, value):
        if self.busy:
            raise TrialError('busy', '正在回复，请完成后再更换凭据。')
        if (type(value) is not str or len(value) > 512
                or any(ord(c) < 33 or ord(c) > 126 for c in value)):
            raise TrialError('key_format', '请输入单行官方 DeepSeek key；不要填写完整配置。')
        self._key = value
        return self.state()

    def _save(self):
        temporary = self.directory / ('history-' + uuid.uuid4().hex + '.tmp')
        try:
            with temporary.open('x', encoding='utf-8', newline='') as output:
                json.dump(dict(schema=1, personaSHA256=PERSONA_SHA256,
                               sessionId=self.session_id, rows=self.rows), output,
                          ensure_ascii=False, allow_nan=False)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.path)
        except Exception:
            self.faulted = True
            raise TrialError('persistence', '试用历史保存失败。已停止发送，请退出并保留资料。') from None

    def request(self, text, *, now=None):
        if type(text) is not str or not text.strip() or len(text) > 8000:
            raise TrialError('input', '请输入1–8000字的消息。')
        now = self._clock() if now is None else now
        # Same N1 body once per request; no card, card examples or old anchors.
        context = ('【本窗口可信状态】这是独立的桌面N1试用，当前操作者是本窗口确认的主人；'
                   '没有绑定或推定任何QQ账号。当前本地时间：'
                   + time.strftime('%Y-%m-%d %H:%M:%S %z', time.localtime(now))
                   + '。本窗口只有文字聊天；没有QQ发送、搜索、文件、电脑控制、提醒、'
                   '图片或长期记忆工具。历史只来自本窗口，不代表另一端或外部资料。')
        current = dict(id='n1-isolated', name='鲸鱼娘 N1', text=self.persona)
        system = prompt.system_prompt(context=context, scope='desktop:n1-isolated',
                                      trigger_text=text, mode='hybrid', desktop=True,
                                      persona_snapshot=current, persona_text=self.persona)
        previous = [row for row in self.rows if not row.get('excluded')][-24:]
        system = prompt.with_turn_context(system, chatlog.history_time_context(previous, channel='桌面'))
        history = [chatlog.model_history_message(row, self_name='鲸鱼娘',
                                                user_name='主人', now=now) for row in previous]
        if system.count(self.persona) != 1:
            raise TrialError('persona', '人设装配校验失败，未发送。')
        request = ChatRequest(channel='desktop', conversation_id=self.session_id,
                              actor_id='local-user', text=text, history=history,
                              system=system, mode='hybrid')
        payload = self.envelope(history, text, system=system)
        if len(json.dumps(payload, ensure_ascii=False).encode('utf-8')) > MAX_WIRE_BYTES:
            raise TrialError('context_limit', '本轮上下文过长，未发送。请保留记录，另开试用话题后再测。')
        return request

    @staticmethod
    def envelope(history, text, *, system):
        return dict(model=MODEL, messages=[dict(role='system', content=system),
                    *history, dict(role='user', content=text)], stream=False,
                    max_tokens=MAX_OUTPUT, thinking={'type': 'enabled'}, reasoning_effort='max')

    async def _model_call(self, history, text, images=None, *, system):
        if images:
            raise TrialError('images', '此试用窗口只支持文字。')
        payload = self.envelope(history, text, system=system)
        self.outbound = True
        try:
            if self._transport is not None:
                raw = await self._transport(payload, self._key)
            else:
                # Official route only, no proxy inheritance, redirects or retry/fallback.
                async with httpx.AsyncClient(trust_env=False, follow_redirects=False,
                        timeout=httpx.Timeout(600, connect=30),
                        transport=httpx.AsyncHTTPTransport(retries=0)) as client:
                    async with client.stream('POST', ENDPOINT, json=payload,
                            headers={'Authorization': 'Bearer ' + self._key}) as response:
                        if response.status_code != 200:
                            raise TrialError('http_' + str(response.status_code),
                                             '官方接口返回HTTP ' + str(response.status_code) + '；未重试。')
                        body = bytearray()
                        async for chunk in response.aiter_bytes():
                            body.extend(chunk)
                            if len(body) > 2_000_000:
                                raise TrialError('response_size', '回复超出接收上限，未重试。')
                        raw = json.loads(body)
            return self.validate_response(raw)
        except TrialError:
            raise
        except Exception:
            # Never log or expose upstream bodies, headers, credentials or reasoning.
            raise TrialError('transport', '模型连接或响应格式异常；未重试，结果/费用可能未知。') from None
        finally:
            self.outbound = False

    def validate_response(self, raw):
        try:
            choice = raw['choices'][0]
            message, usage = choice['message'], raw['usage']
            content = message['content']
            counts = [usage[name] for name in ('prompt_tokens', 'completion_tokens', 'total_tokens')]
            reasoning = usage['completion_tokens_details']['reasoning_tokens']
            valid = (raw['model'] == MODEL and len(raw['choices']) == 1
                     and choice['finish_reason'] == 'stop' and type(content) is str and bool(content.strip())
                     and len(content.encode('utf-8')) <= 128000
                     and not message.get('tool_calls') and not message.get('function_call')
                     and all(type(v) is int and v >= 0 for v in counts)
                     and counts[0] + counts[1] == counts[2] and counts[1] <= MAX_OUTPUT
                     and type(reasoning) is int and 0 <= reasoning <= counts[1]
                     and (not self._key or self._key not in content))
        except (KeyError, IndexError, TypeError, ValueError, UnicodeError):
            valid = False
        if not valid:
            raise TrialError('response_contract', '型号、完整性或计量校验未通过；未重试，未将回复写入对话。')
        return content

    async def send(self, text):
        if self.busy:
            raise TrialError('busy', '上一条仍在回复，没有再次发送。')
        if self.faulted:
            raise TrialError('faulted', '历史保存异常，已停止发送，请退出并保留资料。')
        if not self._key:
            raise TrialError('key_missing', '先手动填写本次会话的官方 DeepSeek key；启动不会自动读旧key。')
        request = self.request(text)
        self.busy, self.last_error = True, ''
        row = dict(role='user', content=text, ts=self._clock(), kind='chat',
                   meta={'desktop_input_pending': True}, id=uuid.uuid4().hex)
        self.rows.append(row)
        try:
            self._save()  # Persist user intent before the single admitted call.
            reply = await asyncio.wait_for(self.service.generate(request), 900)
            row['meta']['desktop_input_pending'] = False
            self.rows.append(dict(role='assistant', content=reply.content, ts=self._clock(),
                                  kind='chat', id=uuid.uuid4().hex))
            self._save()
        except BaseException as error:
            self.last_error = error.public_message if isinstance(error, TrialError) else '请求未完成；未重试，费用可能未知。'
            if not self.faulted:
                self._save()
            if not isinstance(error, Exception):
                raise
        finally:
            self.busy = False
        # Reload own persisted original, proving subsequent turns use disk state.
        if not self.faulted:
            self.rows = json.loads(self.path.read_text(encoding='utf-8'))['rows']
        return self.state()
