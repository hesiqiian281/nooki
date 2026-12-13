'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { createBufferedLogSink } = require('./log-buffer');

test('migration log writes are deferred until the data snapshot is complete', () => {
  const output = [];
  let target = 'source';
  const sink = createBufferedLogSink((line) => output.push(`${target}:${line}`));
  sink.write('before');
  const flush = sink.begin();
  sink.write('during-1');
  sink.write('during-2');
  assert.deepEqual(output, ['source:before']);

  target = 'destination';
  flush();
  flush();
  sink.write('after');
  assert.deepEqual(output, [
    'source:before', 'destination:during-1', 'destination:during-2', 'destination:after',
  ]);
  assert.equal(sink.buffering, false);
});

test('a failed migration can flush buffered logs back to the original directory', () => {
  const output = [];
  const sink = createBufferedLogSink((line) => output.push(line));
  const flush = sink.begin();
  sink.write('failure detail');
  flush();
  assert.deepEqual(output, ['failure detail']);
});

test('buffer memory is bounded and truncation is recorded on flush', () => {
  const output = [];
  const sink = createBufferedLogSink((line) => output.push(line), { maxLines: 2, maxBytes: 100 });
  sink.begin();
  sink.write('one\n');
  sink.write('two\n');
  sink.write('three\n');
  sink.flush();
  assert.deepEqual(output, [
    '[log buffer truncated: 1 entries / 6 bytes omitted]\n', 'one\n', 'two\n',
  ]);
  assert.equal(sink.buffering, false);
});

test('flush can be used during orderly application shutdown', () => {
  const output = [];
  const sink = createBufferedLogSink((line) => output.push(line));
  const finishMigration = sink.begin();
  sink.write('last buffered log\n');
  sink.flush();
  finishMigration();
  assert.deepEqual(output, ['last buffered log\n']);
});
