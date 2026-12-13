'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { createBackendLogSink } = require('./backend-log');

function tempFile(t, name = 'out.log') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-log-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, name);
}

test('backend logs rotate while running, retain one bounded previous file and split oversized chunks', async t => {
  const file = tempFile(t), sink = createBackendLogSink(file, { maxBytes: 8 });
  assert.equal(sink.write('12345678abcdefghijklmnop'), true);
  await sink.flush();
  assert.equal(fs.statSync(file).size, 8);
  assert.equal(fs.statSync(file + '.old').size, 8);
  assert.equal(sink.write('next'), true);
  await sink.flush();
  assert.equal(fs.statSync(file).size, 4);
  assert.equal(fs.statSync(file + '.old').size, 8);
});

test('write never waits for the disk and flush is what makes the bytes land', async t => {
  const file = tempFile(t), sink = createBackendLogSink(file);
  for (let i = 0; i < 200; i++) assert.equal(sink.write('line ' + i + '\n'), true);
  assert.equal(sink.stats().drained, false);
  await sink.flush();
  assert.equal(sink.stats().drained, true);
  const text = fs.readFileSync(file, 'utf8');
  assert.equal(text.split('\n').length, 201);
  assert.match(text, /^line 0\n/);
  assert.match(text, /line 199\n$/);
});

test('no file descriptor survives a flush, so a live run can rotate or move the log', async t => {
  const file = tempFile(t), sink = createBackendLogSink(file);
  sink.write('engine said something');
  await sink.flush();
  fs.renameSync(file, file + '.moved');
  sink.write('after the move');
  await sink.flush();
  assert.equal(fs.readFileSync(file, 'utf8'), 'after the move');
  assert.equal(fs.readFileSync(file + '.moved', 'utf8'), 'engine said something');
});

test('log failures are reported once per failing streak and cleared by a successful write', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-log-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let errors = 0;
  const sink = createBackendLogSink(path.join(dir, 'missing', 'log'), { maxBytes: 8, onError: () => errors++ });
  assert.equal(sink.write('one'), true);
  await sink.flush();
  assert.equal(errors, 1);
  assert.equal(sink.write('two'), true);
  await sink.flush();
  assert.equal(errors, 1);
  fs.mkdirSync(path.join(dir, 'missing'));
  assert.equal(sink.write('three'), true);
  await sink.flush();
  assert.equal(errors, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'missing', 'log'), 'utf8'), 'three');
});

test('the queue is bounded: overflow drops the oldest bytes, keeps the newest and reports once', async t => {
  const file = tempFile(t);
  const seen = [];
  const sink = createBackendLogSink(file, { maxQueueBytes: 64, onError: error => seen.push(error.message) });
  let refused = 0;
  for (let i = 0; i < 40; i++) if (sink.write('chunk-' + i + '-')) refused++;
  assert.deepEqual(seen, ['backend_log_overflow']);
  const stats = sink.stats();
  assert.ok(stats.queued <= 64, 'queue stays within its byte budget');
  assert.ok(stats.dropped > 0, 'something was dropped rather than buffered without limit');
  assert.equal(refused, 40, 'a normal chunk is accepted, dropping is the queue policy');
  const oversized = createBackendLogSink(file, { maxQueueBytes: 8 });
  assert.equal(oversized.write('x'.repeat(9)), false);
  await sink.flush();
  assert.ok(fs.statSync(file).size > 0);
});
