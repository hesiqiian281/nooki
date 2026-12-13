'use strict';
// Main-process-only, finite metadata. Never retain headers, cookies, URLs,
// response bodies or native error text. IPC/JSON copies cannot mint this brand.
const FAILURES = new WeakMap();
const { validRedirectHostDiagnostic } = require('./computer-web-redirect-policy');
const TEXT = Object.freeze({
  invalid_headers: '响应头结构无效', header_count: '响应头数量超限',
  duplicate_header: '不允许的重复响应头', header_value: '响应头值格式无效或过长',
  header_budget: '响应头累计大小超限', http_redirect: 'HTTP重定向响应',
  http_client_error: 'HTTP客户端错误响应', http_server_error: 'HTTP服务端错误响应',
  http_status: 'HTTP状态不是200', redirect_header: '响应含跳转或刷新指令',
  download_header: '响应含下载指令', encoding_gzip: '响应使用gzip压缩',
  encoding_br: '响应使用Brotli压缩', encoding_deflate: '响应使用deflate压缩',
  encoding_identity: '响应显式携带identity编码头（当前合同也拒绝）',
  encoding_other: '响应携带其他或组合内容编码', content_type: '内容类型不是受限UTF-8 HTML',
  content_length: '声明的正文长度无效或超限', response_interface: '响应读取接口不完整',
  redirect_cross_origin: '跳转超出已批准的精确站点', redirect_target_denied: '跳转目标不属于已批准的公开搜索页面',
  redirect_query_changed: '跳转改变或缺少原搜索词', redirect_limit: '跳转次数或原请求额度已到上限',
  redirect_loop: '跳转形成循环', redirect_headers: '跳转响应头不满足受限合同',
});
function tagResponseFailure(target, reason, statusCode, redirectHost) {
  if (target && typeof target === 'object' && Object.hasOwn(TEXT, reason))
    FAILURES.set(target, Object.freeze({ responseReason: reason,
      ...(Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? { httpStatus: statusCode } : {}),
      ...(reason.startsWith('redirect_') && validRedirectHostDiagnostic(redirectHost) ? { redirectHost } : {}) }));
  return target;
}
function readResponseFailure(value) { return FAILURES.get(value) || null; }
function carryResponseFailure(target, source) {
  const diagnostic = readResponseFailure(source);
  if (target && typeof target === 'object' && diagnostic) FAILURES.set(target, diagnostic);
  return target;
}
function responseFailureText(value) {
  const diagnostic = readResponseFailure(value);
  return diagnostic ? TEXT[diagnostic.responseReason]
    + (diagnostic.httpStatus ? `；HTTP ${diagnostic.httpStatus}` : '')
    + (diagnostic.redirectHost ? '；目标域名：' + (diagnostic.redirectHost === 'other'
      ? '其他域名（为避免泄露标识，未展示）' : diagnostic.redirectHost) + '（未批准访问）' : '') : null;
}
module.exports = { tagResponseFailure, readResponseFailure, carryResponseFailure, responseFailureText };
