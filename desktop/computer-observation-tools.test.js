'use strict';
// 这个文件补的是「观察族成功路径」的覆盖洞：2026-10-23 实测发现，把
// desktop/computer-observation-tools.js 里回执的 zoomed 改成 zoom_done，全量 3186 条零红 ——
// 也就是 computer_zoom 成功回执从来没被断言过（失败分支反倒都有覆盖）。
const test = require('node:test');
const assert = require('node:assert');
const { handleComputerConditionWait, handleComputerReadOnlyObservation } = require('./computer-observation-tools');

function zoomFrame(overrides = {}) {
  const calls = [];
  const captured = { ok: true, binding: { sourceId: 'w1' },
    mapping: { screenRect: { x: 0, y: 0, width: 1000, height: 1000 } },
    observation: { dataUrl: 'data:image/png;base64,FROMCAPTURE' } };
  const context = { mapping: { screenRect: { x: 0, y: 0, width: 1000, height: 1000 } },
    binding: { sourceId: 'w1', title: 't', displayId: '', clientRect: { x: 0, y: 0, width: 1000, height: 1000 } } };
  const frame = {
    args: { x: 100, y: 100, w: 400, h: 400 },
    request: { toolName: 'computer_zoom' },
    context,
    stillCurrent: () => true,
    wait: operation => operation(),
    deps: {
      captureComputerWindowObservation: async (sourceId, options) => { calls.push(['capture', sourceId, options]); return captured; },
      encodeComputerZoom: input => {
        calls.push(['encode', input.region, input.currentMapping.screenRect, input.sourceMapping]);
        return { observation: { dataUrl: 'data:image/png;base64,ZOOMED' }, mapping: { screenRect: { x: 100, y: 100, width: 400, height: 400 } } };
      },
      nativeImage: { createFromDataURL: url => { calls.push(['native', url]); return { kind: 'image' }; } },
      encodeComputerObservation: () => { calls.push(['reencode']); return { dataUrl: 'data:x' }; },
      rotateComputerObservation: (ctx, observation) => { calls.push(['rotate', observation.observation.dataUrl]); return true; },
      publishComputerAssistStatus: (state, text) => calls.push(['publish', state, text]),
      stopComputerSessionForSafety: (ctx, status) => { calls.push(['stop', status]); throw new Error('不该停会话'); },
      ...overrides,
    },
  };
  return { frame, calls, captured };
}

test('computer_zoom 成功回执是 zoomed，且回传放大后的画面', async () => {
  const { frame, calls, captured } = zoomFrame();
  const result = await handleComputerReadOnlyObservation(frame);
  assert.deepStrictEqual(result, { ok: true, status: 'zoomed', observation: 'data:image/png;base64,ZOOMED' });
  // 放大必须基于「重拍出来的整窗图」，而不是模型手里的旧图。
  assert.deepStrictEqual(calls[0], ['capture', 'w1', { expectedBinding: frame.context.binding, leaseBinding: frame.context.binding }]);
  // 原始未裁剪图不保留：finally 里必须清掉 dataUrl。
  assert.equal(captured.observation.dataUrl, '');
  // 成功路径只发布状态，绝不调用「安全停机」。
  assert.equal(calls.some(([kind]) => kind === 'stop'), false);
});

test('computer_zoom 成功前必须重转一次画面：旋转失败要当作取消而不是成功', async () => {
  const { frame } = zoomFrame({ rotateComputerObservation: () => null });
  const result = await handleComputerReadOnlyObservation(frame);
  assert.deepStrictEqual(result, { ok: false, status: 'cancelled', stepConsumed: false, error: '电脑协助已停止；没有放大。' });
});

test('没有可用观察帧时 zoom 直接拒绝，不去重拍也不发输入', async () => {
  const { frame, calls } = zoomFrame();
  frame.context.mapping = null;
  const result = await handleComputerReadOnlyObservation(frame);
  assert.equal(result.status, 'zoom_unavailable');
  assert.equal(calls.length, 0);
});

test('computer_wait_for 参数越界时不进入轮询（避免把无效等待当成正常等待）', async () => {
  const polls = [];
  const result = await handleComputerConditionWait({
    args: { condition: 'target_ready', timeout_seconds: 0 },
    request: { toolName: 'computer_wait_for' },
    context: { session: { get: () => ({ expiresAtMs: Date.now() + 60000 }) } },
    stillCurrent: () => true,
    wait: operation => operation(),
    deps: { inspectComputerTargetBinding: async () => { polls.push(1); return { ok: true }; } },
  });
  assert.equal(result.status, 'invalid_request');
  assert.equal(polls.length, 0);
});
