'use strict';
const http = require('node:http');

// Identity check for "is the listener on our port the engine we just spawned?".
// The app token is minted per launch and only handed to our own child, so a 200 on
// the authenticated status route proves who is answering; a foreign listener cannot.
function probeBackendStatus({ host = '127.0.0.1', port, token, timeoutMs = 1200, httpGet = http.get } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    let req;
    try {
      req = httpGet({
        hostname: host,
        port,
        path: '/app/api/status',
        timeout: timeoutMs,
        headers: token ? { authorization: 'Bearer ' + token } : {},
      }, (res) => {
        res.resume?.();
        done(res.statusCode === 200);
      });
    } catch {
      done(false);
      return;
    }
    if (!req || typeof req.on !== 'function') { done(false); return; }
    req.on('timeout', () => { try { req.destroy(); } catch { /* already gone */ } done(false); });
    req.on('error', () => done(false));
  });
}

module.exports = { probeBackendStatus };
