'use strict';
const net = require('node:net');

// Conservative public-unicast policy, not a general IP allocation classifier.
// Reserved globally-reachable exceptions are deliberately not opened.
const V4_DENY = [[0,8],[0x0a000000,8],[0x64400000,10],[0x7f000000,8],[0xa9fe0000,16],
  [0xac100000,12],[0xc0000000,24],[0xc0000200,24],[0xc01fc400,24],[0xc034c100,24],
  [0xc0586300,24],[0xc0a80000,16],[0xc0af3000,24],[0xc6120000,15],
  [0xc6336400,24],[0xcb007100,24],[0xe0000000,3]];
function ipv6Number(address) {
  if (net.isIP(address) !== 6 || address.includes('%') || address.includes('.')) return null;
  const halves = address.split('::');
  const left = halves[0] ? halves[0].split(':') : [], right = halves[1] ? halves[1].split(':') : [];
  const parts = halves.length === 1 ? left : [...left, ...Array(8-left.length-right.length).fill('0'), ...right];
  return parts.reduce((n, part) => (n << 16n) | BigInt('0x' + part), 0n);
}
const prefix6 = (address, bits) => [ipv6Number(address), BigInt(128-bits)];
const V6_DENY = [prefix6('2001::',23),prefix6('2001:db8::',32),prefix6('2002::',16),
  prefix6('2620:4f:8000::',48),prefix6('3fff::',20)];
function publicAddress(address) {
  if (typeof address !== 'string' || address.length > 45 || address.includes('%')) return null;
  const family = net.isIP(address);
  if (family === 4) {
    const n = address.split('.').reduce((n, part) => n*256 + Number(part), 0);
    if (V4_DENY.some(([base,bits]) => Math.floor(n/2**(32-bits)) === Math.floor(base/2**(32-bits)))) return null;
    return Object.freeze({ address, family });
  }
  const n = ipv6Number(address);
  if (n === null || n >> 125n !== 1n || V6_DENY.some(([base,shift]) => n >> shift === base >> shift)) return null;
  // Canonicalization permits equality checks against compressed/mapped socket forms.
  return Object.freeze({ address: new URL('http://[' + address + ']/').hostname.slice(1,-1), family: 6 });
}
function publicAnswers(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 16) return null;
  const unique = new Map();
  for (const row of rows) {
    const pin = publicAddress(row?.address);
    if (!pin || row.family !== pin.family) return null; // mixed public/private answers stop, do not cherry-pick.
    unique.set(`${pin.family}:${pin.address}`, pin);
  }
  return Object.freeze([...unique.values()].sort((a,b) => a.family-b.family || a.address.localeCompare(b.address)));
}
function proxyRoute(value) {
  if (value === 'DIRECT') return Object.freeze({ kind: 'direct' });
  if (typeof value !== 'string') return null;
  const match = /^PROXY (127\.0\.0\.1|\[::1\]):([1-9]\d{0,4})$/.exec(value);
  if (!match || Number(match[2]) > 65535) return null;
  return Object.freeze({ kind: 'http-connect', host: match[1] === '[::1]' ? '::1' : match[1], port: Number(match[2]) });
}
function peerMatches(actual, expected) {
  if (typeof actual !== 'string') return false;
  if (expected === '127.0.0.1') return actual === expected || actual === '::ffff:127.0.0.1';
  if (expected === '::1') return actual === '::1';
  if (actual.startsWith('::ffff:') && net.isIP(actual.slice(7)) === 4) actual = actual.slice(7);
  return publicAddress(actual)?.address === publicAddress(expected)?.address && !!publicAddress(expected);
}
function proxyEnvironmentMatches(route, environment) {
  if (!environment || typeof environment !== 'object') return false;
  for (const key of ['HTTP_PROXY','http_proxy','HTTPS_PROXY','https_proxy','ALL_PROXY','all_proxy']) {
    const raw = environment[key];
    if (raw === undefined || raw === '') continue;
    try {
      const url = new URL(raw);
      if (route?.kind !== 'http-connect' || url.protocol !== 'http:' || url.username || url.password
          || url.search || url.hash || url.pathname !== '/' || url.hostname.replace(/^\[|\]$/g,'') !== route.host
          || Number(url.port || 80) !== route.port) return false;
    } catch { return false; }
  }
  return true;
}
module.exports = { publicAddress, publicAnswers, proxyRoute, peerMatches, proxyEnvironmentMatches };
