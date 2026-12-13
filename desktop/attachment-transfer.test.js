const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const { createProgressBody, safeDownloadName } = require('./attachment-transfer');

test('download names cannot escape the save dialog path or use reserved Windows names', () => {
  assert.equal(safeDownloadName('C:\\Users\\me\\report.txt'), 'report.txt');
  assert.equal(safeDownloadName('../folder/notes?.txt'), 'notes_.txt');
  assert.equal(safeDownloadName('CON'), '_CON');
  assert.equal(safeDownloadName('...'), 'attachment');
});

test('upload stream preserves bytes and reports monotonic progress in bounded chunks', async () => {
  const source = Buffer.from('abcdefghijkl');
  const progress = [];
  const stream = createProgressBody(source, (loaded, total) => progress.push({ loaded, total }), 5);
  const reader = stream.getReader();
  const chunks = [];
  while (true) {
    const result = await reader.read();
    if (result.done) break;
    chunks.push(Buffer.from(result.value));
  }
  assert.deepEqual(Buffer.concat(chunks), source);
  assert.deepEqual(progress, [
    { loaded: 5, total: 12 },
    { loaded: 10, total: 12 },
    { loaded: 12, total: 12 },
  ]);
});

test('chunked upload body works with Node fetch and an explicit content length', async (context) => {
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({
      size: Buffer.concat(chunks).length,
      declaredSize: Number(request.headers['content-length']),
    }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const bytes = Buffer.alloc(1024 * 1024, 42);
  const response = await fetch(`http://127.0.0.1:${server.address().port}/upload`, {
    method: 'POST',
    body: createProgressBody(bytes, () => {}, 64 * 1024),
    duplex: 'half',
    headers: { 'content-length': String(bytes.length) },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { size: bytes.length, declaredSize: bytes.length });
});
