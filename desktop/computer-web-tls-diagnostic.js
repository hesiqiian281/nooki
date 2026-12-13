'use strict';
// Private, finite diagnostic metadata. No certificate, native error message,
// hostname, proxy, stack or model-supplied label is published by this module.
const FAILURES = new WeakMap();
const REASONS = new Set(['untrusted_certificate', 'expired_certificate', 'not_yet_valid_certificate',
  'hostname_mismatch', 'connection_reset', 'timeout', 'protocol_error', 'peer_mismatch',
  'identity_unverified', 'unknown']);
const CODES = new Map([
  ...['DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT',
    'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'CERT_UNTRUSTED',
    'CERT_REVOKED', 'INVALID_CA'].map(code => [code, 'untrusted_certificate']),
  ['CERT_HAS_EXPIRED', 'expired_certificate'], ['CERT_NOT_YET_VALID', 'not_yet_valid_certificate'],
  ['ERR_TLS_CERT_ALTNAME_INVALID', 'hostname_mismatch'], ['ECONNRESET', 'connection_reset'],
  ['ETIMEDOUT', 'timeout'], ['ERR_TLS_HANDSHAKE_TIMEOUT', 'timeout'],
  ['EPROTO', 'protocol_error'], ['ERR_SSL_WRONG_VERSION_NUMBER', 'protocol_error']
]);
function nativeTlsReason(error) {
  try {
    // Do not invoke an error.code getter or inspect free-form error text.
    const code = Object.getOwnPropertyDescriptor(error, 'code')?.value;
    return typeof code === 'string' ? CODES.get(code) || 'unknown' : 'unknown';
  } catch { return 'unknown'; }
}
function tlsFailure(code, reason) {
  const error = new Error(code === 'tls_identity' ? 'tls_identity' : 'tls_error');
  FAILURES.set(error, REASONS.has(reason) ? reason : 'unknown');
  return error;
}
function readTlsFailure(error) { return FAILURES.get(error) || null; }
// Only copies metadata already branded inside this process. An IPC copy or a
// plain object with tlsReason/code fields cannot introduce a diagnostic.
function carryTlsFailure(target, source) {
  const reason = readTlsFailure(source);
  if (target && typeof target === 'object' && reason) FAILURES.set(target, reason);
  return target;
}
const TEXT = Object.freeze({ untrusted_certificate: '证书信任链未通过校验', expired_certificate: '证书已过期',
  not_yet_valid_certificate: '证书尚未生效', hostname_mismatch: '证书域名不匹配', connection_reset: '连接被重置',
  timeout: 'TLS握手超时', protocol_error: 'TLS协议连接失败', peer_mismatch: '实际连接地址或端口不匹配',
  identity_unverified: 'TLS身份未核实', unknown: 'TLS原因尚不明确' });
function tlsFailureText(value) { const reason = readTlsFailure(value); return reason ? TEXT[reason] : null; }
module.exports = { nativeTlsReason, tlsFailure, readTlsFailure, carryTlsFailure, tlsFailureText };
