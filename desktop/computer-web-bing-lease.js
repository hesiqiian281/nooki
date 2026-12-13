'use strict';
const { isBingHost } = require('./computer-web-redirect-policy');
const { performance } = require('node:perf_hooks');
const { readWebRequestTicket } = require('./computer-web-request-scope');
const { publicAnswers } = require('./computer-browser-network');
const LEASES = new WeakMap();
// Host-only authority. JSON/IPC copies do not authorize a connection. DNS owns
// issuance; the pinned HTTP factory owns its one HTTP use. Never a model tool.
function issueBingLease({ scope, ticket, rows, ttl, ageSeconds, startedMonoMs,
  deadlineMs, signal, now = Date.now, monotonicNow = () => performance.now() } = {}) {
  const grant = readWebRequestTicket(ticket), answers = publicAnswers(rows);
  if (!grant || grant.scope !== scope || !isBingHost(new URL(grant.url).hostname) || !answers
      || !Number.isInteger(ttl) || ttl < 1 || ttl > 604800 || !Number.isInteger(ageSeconds) || ageSeconds < 0
      || typeof now !== 'function' || typeof monotonicNow !== 'function' || !signal || signal.aborted
      || !Number.isFinite(startedMonoMs) || !Number.isFinite(deadlineMs)) return null;
  const mono = monotonicNow(), wall = now();
  // Approve A (2026-10-09): the window is deliberately NOT bound by the upstream DNS TTL.
  // DNS resolution checks TTL minus response Age and lookup elapsed time before issuance;
  // making a fresh DoH request does not prove the upstream response was uncached.
  // This separate transaction window is bounded by 15s, the original task deadline and
  // cancellation. Public DNS answers, socket/TLS identity (PINNED_RESPONSES + verifiedSocket)
  // and a single-use complete-response proof remain required. TTL/Age are retained as
  // audit evidence, not as claims of risk-free DNS or as this transaction's deadline.
  const end = Math.min(startedMonoMs + 15000,
    mono + Math.min(deadlineMs - wall, scope.remainingMs()));
  if (!Number.isFinite(mono) || mono < startedMonoMs || !Number.isFinite(end) || end <= mono || deadlineMs <= wall) return null;
  const lease = Object.freeze({});
  LEASES.set(lease, { scope, ticket, url: grant.url, signal, answers, pin: answers[0],
    deadlineMs, now, monotonicNow, startedMonoMs, end, lastMono: mono, httpUsed: false,
    dnsTtlSeconds: ttl, dnsAgeSeconds: ageSeconds });
  return lease;
}
function readBingLease(lease, { ticket, url, pin, signal } = {}) {
  const data = LEASES.get(lease);
  if (!data) return null;
  const mono = data.monotonicNow();
  if (!Number.isFinite(mono) || mono < data.lastMono || mono >= data.end || data.now() >= data.deadlineMs
      || data.signal.aborted || readWebRequestTicket(data.ticket)?.scope !== data.scope) {
    LEASES.delete(lease); return null;
  }
  data.lastMono = mono;
  if (ticket !== data.ticket || url !== data.url || signal !== data.signal
      || pin?.address !== data.pin.address || pin.family !== data.pin.family) return null;
  return Object.freeze({ scope: data.scope, rows: data.answers, pin: data.pin,
    remainingMs: data.end - mono, elapsedMs: mono - data.startedMonoMs,
    dnsTtlSeconds: data.dnsTtlSeconds, dnsAgeSeconds: data.dnsAgeSeconds });
}
function takeBingLeaseHttp(lease, context) {
  if (!readBingLease(lease, context) || LEASES.get(lease).httpUsed) return false;
  LEASES.get(lease).httpUsed = true; return true;
}
function revokeBingLease(lease) { LEASES.delete(lease); }
module.exports = { issueBingLease, readBingLease, takeBingLeaseHttp, revokeBingLease };
