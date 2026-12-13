"""Allowlisted lookup diagnostics. Never expose queries, headers or error bodies."""
from dataclasses import dataclass
import socket
import ssl

import httpx


class WebLookupError(RuntimeError):
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


class WebReadRejected(ValueError):
    """Typed original reader rejection, without addresses or exception-body leaks."""
    def __init__(self, code, message):
        self.code = code
        super().__init__(message)


@dataclass(frozen=True, slots=True)
class LookupFailure:
    stage: str
    provider: str
    code: str
    http_status: int | None = None


LABELS = {
    'official_index_changed': '官方发布目录与详情无法对应，未发布部分结果',
    'document_address_rejected': '官方页面解析到非公开地址，已按原安全规则拒绝',
    'document_scope_rejected': '网页跳转超出本次允许的官方来源',
    'document_too_large': '官方页面响应超过本次大小上限',
    'paid_search_disabled': '尚未明确开启DeepSeek收费搜索',
    'provider_unavailable': '查证提供方配置无效',
    'provider_config_mismatch': '当前模型配置不是受支持的DeepSeek官方地址',
    'search_settings_changed': '搜索设置或凭据已变化，本次不发送',
    'search_permit_spent': '本次搜索发送许可已使用',
    'challenge': '搜索站点要求人机验证或拦截请求',
    'timeout': '阶段超时（搜索阶段包含等待搜索锁）',
    'dns': '域名解析失败',
    'tls': 'TLS连接校验失败',
    'connect': '网络连接失败',
    'network': '网络传输失败',
    'auth': '搜索凭据缺失或无效',
    'balance': '搜索账户余额不足',
    'rate_limit': '搜索服务限流',
    'denied': '服务拒绝请求',
    'server': '搜索服务内部或上游错误',
    'http': '服务返回非成功HTTP状态',
    'response_too_large': '响应超过大小上限',
    'unsafe_redirect': '跳转超出允许范围',
    'invalid_response': '响应格式不符合约定',
    'document_rejected': '页面读取被安全或内容检查拒绝',
    'empty_document': '未取得足够的页面正文',
    'unknown': '未分类的查询错误',
}


def classify(error, *, stage, provider):
    code, status = 'unknown', None
    if isinstance(error, (WebLookupError, WebReadRejected)):
        code = error.code if error.code in LABELS else 'unknown'
    elif isinstance(error, (TimeoutError, httpx.TimeoutException)):
        code = 'timeout'
    elif isinstance(error, httpx.HTTPStatusError):
        status = error.response.status_code
        code = {401: 'auth', 402: 'balance', 403: 'denied', 429: 'rate_limit'}.get(
            status, 'server' if status >= 500 else 'http')
    else:
        # Inspect types only, never serialize exception messages or arbitrary attributes.
        chain, item = [], error
        for _ in range(8):
            if item is None or any(item is prior for prior in chain):
                break
            chain.append(item)
            item = item.__cause__ or item.__context__
        if any(isinstance(e, socket.gaierror) for e in chain):
            code = 'dns'
        elif any(isinstance(e, ssl.SSLError) for e in chain):
            code = 'tls'
        elif isinstance(error, httpx.ConnectError):
            code = 'connect'
        elif isinstance(error, (OSError, httpx.HTTPError)):
            code = 'network'
        elif isinstance(error, ValueError):
            code = 'document_rejected' if stage == 'document' else 'invalid_response'
    return LookupFailure(stage, provider, code, status)
