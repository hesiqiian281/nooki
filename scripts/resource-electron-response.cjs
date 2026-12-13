'use strict';
// Immutable synthetic template: the real transport owns and zeroes each yielded chunk.
const HTML = '<!doctype html><title>Owned resource fixture</title><main><h1>Offline owned fixture</h1><p>No input, model, or user content.</p></main>';
function ownedElectronResponse() {
  return { statusCode: 200,
    responseHeaders: { 'content-type': ['text/html; charset=utf-8'], 'content-length': [String(Buffer.byteLength(HTML))] },
    body: (async function* () { yield Buffer.from(HTML); })(), complete: () => true, close() {} };
}
module.exports = { ownedElectronResponse };
