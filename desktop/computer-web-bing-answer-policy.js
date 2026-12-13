'use strict';
const { isBingHost } = require('./computer-web-redirect-policy');
const { TextDecoder } = require('node:util');
const { publicAnswers } = require('./computer-browser-network');
const MAX_DNS_BYTES = 16384;
const name = value => typeof value === 'string' && value.length <= 254
  && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.?$/i.test(value)
  ? value.toLowerCase().replace(/\.$/, '') : null;
// CNAMEs are response data only, never new DNS or website requests. Every A
// record must belong to the one connected chain; mixed/private answers reject.
function parseBingDnsAnswer(bytes) {
  try {
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > MAX_DNS_BYTES) return null;
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (data.Status !== 0 || data.TC !== false || data.CD !== false || data.RD !== true || data.RA !== true
        || !Array.isArray(data.Question) || data.Question.length !== 1
        || !isBingHost(name(data.Question[0]?.name)) || data.Question[0].type !== 1
        || !Array.isArray(data.Answer) || !data.Answer.length || data.Answer.length > 24) return null;
    const aliases = new Map(), addresses = new Map(); let ttl = Infinity;
    for (const row of data.Answer) {
      const owner = name(row?.name);
      if (!owner || !Number.isInteger(row.TTL) || row.TTL < 1 || row.TTL > 604800) return null;
      ttl = Math.min(ttl, row.TTL);
      if (row.type === 5) {
        const target = name(row.data);
        if (!target || aliases.has(owner)) return null;
        aliases.set(owner, target);
      } else if (row.type === 1 && typeof row.data === 'string') {
        const rows = addresses.get(owner) || []; rows.push({ address: row.data, family: 4 }); addresses.set(owner, rows);
      } else return null;
    }
    // The chain starts at the queried name (www.bing.com or the approved regional host),
    // never a hardcoded host, so a cn.bing.com lookup resolves its own alias chain.
    const seen = new Set(); let current = name(data.Question[0].name);
    while (aliases.has(current)) {
      if (seen.has(current) || seen.size >= 8 || addresses.has(current)) return null;
      seen.add(current); current = aliases.get(current);
    }
    if (seen.has(current) || aliases.size !== seen.size || addresses.size !== 1 || !addresses.has(current)) return null;
    const rows = publicAnswers(addresses.get(current));
    return rows ? Object.freeze({ rows, ttl }) : null;
  } catch { return null; }
}
module.exports = { parseBingDnsAnswer, MAX_DNS_BYTES };
