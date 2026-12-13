'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createScreenAssistStatus } = require('./screen-assist-status');

test('maps supported screen-assist states to minimal UI-safe status payloads', () => {
  assert.deepEqual(createScreenAssistStatus('WAIT_SCREEN_CONSENT'), {
    status: 'WAIT_SCREEN_CONSENT',
    label: '等待本机确认；取消即可不发送。',
    phase: 'waiting',
  });
  assert.deepEqual(createScreenAssistStatus('IDLE'), { status: 'IDLE', label: '', phase: 'idle' });
  assert.equal(createScreenAssistStatus('unexpected'), null);
  assert.deepEqual(createScreenAssistStatus('VERIFY_PREVIEW'), {
    status: 'VERIFY_PREVIEW',
    label: '操作已尝试；新截图仅在本机预览，结果尚未验证。',
    phase: 'local',
  });
  assert.deepEqual(createScreenAssistStatus('VERIFY_PREVIEW_UNCERTAIN'), {
    status: 'VERIFY_PREVIEW_UNCERTAIN',
    label: '动作结果不确定；请先检查新截图，切勿直接重试。',
    phase: 'error',
  });
  assert.equal(createScreenAssistStatus({ status: 'DONE' }), null);
});
