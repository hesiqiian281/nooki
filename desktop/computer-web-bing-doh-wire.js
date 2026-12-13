'use strict';
const { isBingHost } = require('./computer-web-redirect-policy');
const { parseBingDnsAnswer, MAX_DNS_BYTES } = require('./computer-web-bing-answer-policy');
// One fixed public query with empty EDNS(0). No ECS, DNSSEC request, credentials, search term, configurable
// hostname or alternate resolver. This codec alone grants no network authority.
const QUERY_HEX = '000001000001000000000001037777770462696e6703636f6d00000100010000291000000000000000';
const ALIDNS_URL = 'https://dns.alidns.com/dns-query?dns=' + Buffer.from(QUERY_HEX, 'hex').toString('base64url');
const ALIDNS_PIN = Object.freeze({ address: '223.5.5.5', family: 4 });
function bingDnsQuery() { return Buffer.from(QUERY_HEX, 'hex'); }
function inspectBingDohWire(bytes) {
  let reason = 'header_contract', minimumTtl = null;
  const denied = () => Object.freeze({ answer: null, reason, minimumTtl });
  try {
    if (!Buffer.isBuffer(bytes) || bytes.length < 12 || bytes.length > MAX_DNS_BYTES) return denied();
    const flags = bytes.readUInt16BE(2), count = bytes.readUInt16BE(6);
    // QR/RD/RA, NOERROR, no truncation/CD/reserved bits/opcode. AD is optional.
    if (bytes.readUInt16BE(0) !== 0 || (flags & ~0x0020) !== 0x8180
        || bytes.readUInt16BE(4) !== 1 || count < 1 || count > 24
        || bytes.readUInt16BE(8) !== 0 || bytes.readUInt16BE(10) > 1) return denied();
    const boundaries = new Set();
    function readName(start, end = bytes.length) {
      let cursor = start, consumed = null, length = 0;
      const labels = [], visited = new Set();
      for (let hops = 0; hops < 128; hops++) {
        const limit = consumed === null ? end : bytes.length;
        if (cursor < 12 || cursor >= limit || visited.has(cursor)) throw Error('dns_wire_denied');
        visited.add(cursor);
        const size = bytes[cursor];
        if ((size & 0xc0) === 0xc0) {
          if (cursor + 2 > limit) throw Error('dns_wire_denied');
          const target = ((size & 0x3f) << 8) | bytes[cursor + 1];
          // Only backward pointers to previously decoded label boundaries.
          // A payload byte/header, forward pointer or cyclic graph is not a name.
          if (target >= cursor || !boundaries.has(target)) throw Error('dns_wire_denied');
          boundaries.add(cursor); consumed ??= cursor + 2; cursor = target; continue;
        }
        if (size & 0xc0 || size > 63 || cursor + 1 + size > limit) throw Error('dns_wire_denied');
        boundaries.add(cursor);
        if (!size) return { name: labels.join('.'), next: consumed ?? cursor + 1 };
        const raw = bytes.subarray(cursor + 1, cursor + 1 + size);
        if (raw.some(byte => byte > 127)) throw Error('dns_wire_denied');
        const label = raw.toString('ascii');
        if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) throw Error('dns_wire_denied');
        length += size + (labels.length ? 1 : 0);
        if (length > 253) throw Error('dns_wire_denied');
        labels.push(label.toLowerCase()); cursor += 1 + size;
      }
      throw Error('dns_wire_denied');
    }
    reason = 'question_contract';
    const question = readName(12); let offset = question.next;
    if (!isBingHost(question.name) || offset + 4 > bytes.length
        || bytes.readUInt16BE(offset) !== 1 || bytes.readUInt16BE(offset + 2) !== 1) return denied();
    offset += 4; const answers = [];
    for (let i = 0; i < count; i++) {
      reason = 'record_name';
      const owner = readName(offset); offset = owner.next;
      reason = 'record_contract';
      if (offset + 10 > bytes.length) return denied();
      const type = bytes.readUInt16BE(offset), klass = bytes.readUInt16BE(offset + 2);
      const TTL = bytes.readUInt32BE(offset + 4), size = bytes.readUInt16BE(offset + 8);
      minimumTtl = minimumTtl === null ? TTL : Math.min(minimumTtl, TTL);
      offset += 10; const end = offset + size;
      if (klass !== 1 || end > bytes.length || (type !== 1 && type !== 5)) return denied();
      let data;
      if (type === 1) {
        if (size !== 4) return denied();
        data = Array.from(bytes.subarray(offset, end)).join('.');
      } else {
        reason = 'cname_contract';
        const target = readName(offset, end);
        if (!target.name || target.next !== end) return denied();
        data = target.name;
      }
      answers.push({ name: owner.name, type, TTL, data }); offset = end;
    }
    if (bytes.readUInt16BE(10) === 1) {
      reason = 'opt_contract';
      // Only negotiated, empty OPT metadata, never additional addresses or
      // options (including ECS). Its pseudo-TTL is flags, not cache lifetime.
      if (offset + 11 > bytes.length || bytes[offset] !== 0 || bytes.readUInt16BE(offset + 1) !== 41
          || bytes.readUInt16BE(offset + 3) < 512 || bytes.readUInt16BE(offset + 3) > 4096
          || bytes.readUInt32BE(offset + 5) !== 0 || bytes.readUInt16BE(offset + 9) !== 0) return denied();
      offset += 11;
    }
    reason = 'trailing_bytes';
    if (offset !== bytes.length) return denied();
    // Reuse the established connected-CNAME/public-A/TTL policy. Binary parsing
    // does not loosen the existing JSON provider's answer validation.
    const normalized = Buffer.from(JSON.stringify({ Status: 0, TC: false, CD: false, RD: true, RA: true,
      Question: [{ name: question.name, type: 1 }], Answer: answers }));
    reason = 'answer_policy';
    try {
      const answer = parseBingDnsAnswer(normalized);
      return answer ? Object.freeze({ answer, reason: null, minimumTtl }) : denied();
    } finally { normalized.fill(0); }
  } catch { return denied(); }
}
function parseBingDohWire(bytes) { return inspectBingDohWire(bytes).answer; }
function dohWireHeaders(response) {
  const headers = response?.responseHeaders;
  if (response?.statusCode !== 200 || !headers || typeof headers !== 'object' || Array.isArray(headers)
      || Object.keys(headers).length > 80) return null;
  const mapped = Object.create(null);
  for (const [key, values] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    if (!/^[a-z0-9-]+$/i.test(key) || mapped[lower] || !Array.isArray(values) || !values.length || values.length > 4
        || values.some(value => typeof value !== 'string' || value.length > 1024 || /[\r\n\0]/.test(value))) return null;
    mapped[lower] = values;
  }
  if (['location', 'refresh', 'content-encoding', 'content-disposition'].some(key => mapped[key])) return null;
  if (mapped['content-type']?.length !== 1 || mapped['content-type'][0].toLowerCase() !== 'application/dns-message') return null;
  const lengths = mapped['content-length'], ages = mapped.age;
  if (lengths && (lengths.length !== 1 || !/^[1-9]\d{0,4}$/.test(lengths[0]) || Number(lengths[0]) > MAX_DNS_BYTES)
      || ages && (ages.length !== 1 || !/^(?:0|[1-9]\d{0,9})$/.test(ages[0]) || Number(ages[0]) > 2147483647)) return null;
  return Object.freeze({ declared: lengths ? Number(lengths[0]) : null, ageSeconds: ages ? Number(ages[0]) : 0 });
}
module.exports = { ALIDNS_URL, ALIDNS_PIN, bingDnsQuery, parseBingDohWire, inspectBingDohWire, dohWireHeaders };
