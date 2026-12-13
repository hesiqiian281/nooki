'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  sendBoundedScreenAnalysisPayload,
  serializeScreenAnalysisPayload,
} = require('./screen-payload');

test('measures the exact UTF-8 JSON envelope, including Chinese text and tool scope', () => {
  const result = serializeScreenAnalysisPayload({
    screenshot: 'data:image/jpeg;base64,AAAA',
    question: '看看这个窗口',
    allowDesktopTools: true,
    displayId: 'display-2',
  }, { max_body_bytes: 4096, max_question_chars: 1000 });

  assert.equal(result.bodyBytes, Buffer.byteLength(result.body, 'utf8'));
  assert.equal(result.withinLimit, true);
  assert.deepEqual(JSON.parse(result.body), {
    screenshot: 'data:image/jpeg;base64,AAAA',
    question: '看看这个窗口',
    allow_desktop_tools: true,
    display_id: 'display-2',
  });
});

test('a four MiB screenshot fits the six MiB backend body budget with a bounded question', () => {
  const screenshot = `data:image/jpeg;base64,${Buffer.alloc(4 * 1024 * 1024).toString('base64')}`;
  const result = serializeScreenAnalysisPayload({
    screenshot,
    question: '界'.repeat(1000),
  }, { max_body_bytes: 6 * 1024 * 1024, max_question_chars: 1000 });

  assert.equal(result.withinLimit, true);
  assert.ok(result.bodyBytes < 6 * 1024 * 1024);
});

test('reports an oversized serialized envelope without discarding its measured size', () => {
  const result = serializeScreenAnalysisPayload({
    screenshot: 'data:image/jpeg;base64,AAAA',
    question: '查看界面',
  }, { max_body_bytes: 16, max_question_chars: 1000 });

  assert.equal(result.withinLimit, false);
  assert.ok(result.bodyBytes > result.maxBodyBytes);
});

test('rejects a missing or invalid server limit instead of guessing', () => {
  assert.throws(() => serializeScreenAnalysisPayload({}, null), /有效的请求体上限/);
  assert.throws(() => serializeScreenAnalysisPayload({}, {
    max_body_bytes: 0,
    max_question_chars: 1000,
  }), /有效的请求体上限/);
  assert.throws(() => serializeScreenAnalysisPayload({ question: '太长' }, {
    max_body_bytes: 4096,
    max_question_chars: 1,
  }), /超过服务端字符数上限/);
});

test('does not send when the service limit cannot be retrieved', async () => {
  let postCount = 0;
  const result = await sendBoundedScreenAnalysisPayload({ screenshot: 'private-image' }, {
    getLimits: async () => ({ ok: false, error: 'local service unavailable' }),
    post: async () => { postCount += 1; return { ok: true }; },
  });

  assert.equal(result.ok, false);
  assert.match(result.error, /没有发送截图/);
  assert.equal(postCount, 0);
});

test('does not post an oversized body and reports only numeric size metadata', async () => {
  let postCount = 0;
  const measurements = [];
  const result = await sendBoundedScreenAnalysisPayload({
    screenshot: 'private-image-data',
    question: 'private question',
  }, {
    getLimits: async () => ({ ok: true, max_body_bytes: 8, max_question_chars: 1000 }),
    post: async () => { postCount += 1; return { ok: true }; },
    onMeasured: (details) => measurements.push(details),
  });

  assert.equal(result.ok, false);
  assert.equal(postCount, 0);
  assert.equal(measurements.length, 1);
  assert.equal(measurements[0].limit, 8);
  assert.ok(measurements[0].bytes > 8);
  assert.equal(JSON.stringify(measurements).includes('private-image-data'), false);
  assert.equal(JSON.stringify(measurements).includes('private question'), false);
});

test('posts the exact measured JSON once when it fits the backend contract', async () => {
  const posted = [];
  const measurements = [];
  const payload = {
    screenshot: 'synthetic-image',
    question: '看看',
    allowDesktopTools: false,
  };
  const result = await sendBoundedScreenAnalysisPayload(payload, {
    getLimits: async () => ({ ok: true, max_body_bytes: 4096, max_question_chars: 1000 }),
    post: async (body) => { posted.push(body); return { ok: true }; },
    onMeasured: (details) => measurements.push(details),
  });

  assert.deepEqual(result, { ok: true });
  assert.equal(posted.length, 1);
  assert.equal(measurements[0].bytes, Buffer.byteLength(posted[0], 'utf8'));
  assert.equal(measurements[0].limit, 4096);
});
