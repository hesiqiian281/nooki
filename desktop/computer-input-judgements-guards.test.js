'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createComputerInputJudgements } = require('./computer-input-judgements');

// desktop/computer-input-judgements.js 的 refAimedComputerTarget（:52-:84）里两处没有断言的判据：
//   :61-:62 跨窗口快照校验 —— `!element || snapshot.sourceId !== context.binding?.sourceId`，
//           去掉后半句只看 `!element` 时全量测试照样全绿，但上一轮快照里的 ref 可以被用到另一个窗口上，
//           于是按错的 clientRect / screenRect 算点，把输入打到不是当前绑定的那个窗口。
//   :57     ref 上界 250 —— 越界一律夹成 0（不是报一个新码），所以越界的唯一可观察证据是
//           返回里的 ref 变成 0、且 :59 的 peek 根本没发生。
// 两条都是「零输入拒绝」：没有任何真回环会因此变红，只能直接量判据本身。
// 本文件全部是同步用例：没有 await、没有计时器、没有真实文件与子进程，不存在挂住的可能。

// 元素形状照 desktop-tool-uia.js:114-:119 的快照元素：ref 是 Map 的键，enabled 是 :66 的判据，
// rect 只是被原样带进 metadata 的证据。
function element(ref, overrides = {}) {
  return { ref, enabled: true, rect: { x: 10, y: 20, width: 120, height: 30 },
    controlType: 'Edit', name: '搜索框', isPassword: false, ...overrides };
}

// ── deps 视图：refAimedComputerTarget 只读这三个名字（:59 :71 :72），一个不多一个不少 ─────────
// 三个都记账：几何两个桩的调用次数就是「这一支有没有走到 :71」的证据 —— 命中 :61 时它们必须是空的，
// 否则说明拒绝来自别处（更早的守卫，或者几何算不出点），那这条用例就证明不了自己钉的是哪一行。
function judgementHarness() {
  const ledger = { peek: [], pointFailure: [], normalizedPoint: [], snapshots: new Map() };
  const deps = {
    desktopToolSnapshots: {
      peek(token) { ledger.peek.push(token); return ledger.snapshots.get(token) || null; },
    },
    computerElementPointFailure(entry, clientRect, imageRect) {
      ledger.pointFailure.push({ entry, clientRect, imageRect });
      return null; // 几何永远算得出点：放行与否只可能由 ref / 快照那几行决定
    },
    computerElementNormalizedPoint(entry, clientRect, imageRect) {
      ledger.normalizedPoint.push({ entry, clientRect, imageRect });
      return { x: 0.5, y: 0.25 };
    },
  };
  return { judgements: createComputerInputJudgements(deps), ledger };
}

// 快照形状照 desktop-tool-uia.js:114-:119 的 issue 实参：sourceId 是窗口 id，elements 按 ref 索引。
function issueSnapshot(ledger, token, sourceId, elements) {
  ledger.snapshots.set(token, { sourceId, elements: new Map(elements.map(entry => [entry.ref, entry])) });
  return token;
}

// context 只写 refAimedComputerTarget 真正读的四个字段（:58 :61 :69 :70）。
const SCREEN_RECT = { x: 0, y: 0, width: 1600, height: 900 };
function aimContext(token, binding) {
  return { uiaSnapshotToken: token, binding, mapping: { screenRect: SCREEN_RECT } };
}

// 两个窗口：id 不同、clientRect 不同、同一个 ref 上的控件也不同名 —— 交错之后仍然分得清用的是哪一张快照。
const WINDOW_A = { sourceId: 'window:101:0', title: '记事本',
  clientRect: { x: 0, y: 0, width: 1600, height: 900 } };
const WINDOW_B = { sourceId: 'window:202:0', title: '浏览器',
  clientRect: { x: 40, y: 40, width: 1200, height: 800 } };

// ── :61-:62 快照属于窗口 A、绑定已经切到窗口 B → element_ref_missing（ref 原样带出）─────────────
test('refAimedComputerTarget refuses a ref from another window snapshot as element_ref_missing', () => {
  const h = judgementHarness();
  // 交错取快照：A 先拍（ref 7 = 搜索框），B 后拍（ref 7 = 地址栏）。两张同时在手，
  // 这正是「上一轮的 token 还在 context 上、绑定已经换了一个窗口」的那一刻。
  issueSnapshot(h.ledger, 'snap-window-a', WINDOW_A.sourceId, [element(7, { name: '搜索框' })]);
  issueSnapshot(h.ledger, 'snap-window-b', WINDOW_B.sourceId, [element(7, { name: '地址栏' })]);

  const refused = h.judgements.refAimedComputerTarget(aimContext('snap-window-a', WINDOW_B), { ref: 7 });

  assert.deepEqual(refused, { code: 'element_ref_missing', ref: 7 },
    ':61 快照 sourceId 与绑定 sourceId 不同时必须按「找不到」拒绝，并把原样的 ref 带回去');
  // 机理证明①：token 真被拿去过快照（不是 :59 空 token 早退）。
  assert.deepEqual(h.ledger.peek, ['snap-window-a'], ':59 必须先真的用 token 查过快照');
  // 机理证明②：ref 7 在 A 的快照里是存在的，所以 `!element` 为假 —— 拒绝只可能来自 sourceId 那一句。
  assert.equal(h.ledger.snapshots.get('snap-window-a').elements.has(7), true,
    '前提：这个 ref 在快照里找得到（否则拒的是 !element，不是跨窗口）');
  assert.equal(h.ledger.snapshots.get('snap-window-a').elements.get(7).enabled, true,
    '前提：控件是启用的（否则拒在 :66 element_ref_disabled）');
  // 机理证明③：命中在算几何之前返回，两个几何桩一次都没被调用。
  assert.deepEqual(h.ledger.pointFailure, [], ':61 命中必须早于 :71，几何一次都不许算');
  assert.deepEqual(h.ledger.normalizedPoint, [], '同上：normalizedPoint 一次都不许算');

  // 对照组一：同一个 token、同一个 ref，绑定还在 A → 正常解析。说明上面那条不是「什么都拒绝」。
  const resolved = h.judgements.refAimedComputerTarget(aimContext('snap-window-a', WINDOW_A), { ref: 7 });
  assert.deepEqual(resolved, { ref: 7, point: { x: 0.5, y: 0.25 },
    metadata: { controlType: 'Edit', label: '搜索框', isPassword: false, runtimeId: null, processId: null } },
    ':77-:83 同窗口时放行，交出 ref / point / metadata（对照组：证明这条管线本身是通的）');
  assert.equal(h.ledger.pointFailure.length, 1, ':71 放行这一支才会调用几何');
  assert.equal(h.ledger.pointFailure[0].clientRect, WINDOW_A.clientRect, ':69 clientRect 取自绑定');
  assert.deepEqual(h.ledger.pointFailure[0].imageRect, SCREEN_RECT, ':70 imageRect 取自 context.mapping.screenRect');

  // 对照组二：绑定 B + B 自己的快照 → 也正常解析。于是唯一变量就是 sourceId：
  // 上面那条拒绝既不是「窗口 B 不可用」，也不是「ref 7 不存在」。
  const ownSnapshot = h.judgements.refAimedComputerTarget(aimContext('snap-window-b', WINDOW_B), { ref: 7 });
  assert.equal(ownSnapshot.code, undefined, '绑定与快照同窗口时必须放行');
  assert.equal(ownSnapshot.metadata.label, '地址栏', ':78 label 来自这张快照自己的元素');
  assert.equal(h.ledger.pointFailure[1].clientRect, WINDOW_B.clientRect, '第二次放行用的是窗口 B 的 clientRect');
});

// ── :57 上界：ref 越界一律夹成 0，于是连快照都不查，直接按 element_ref_missing 拒绝 ───────────
test('refAimedComputerTarget clamps a ref outside 1..250 to 0 and never touches the snapshot', () => {
  const h = judgementHarness();
  // 快照里故意把 250 和 251 都放进去：上界被去掉时 251 会真的被找到、算出点、返回 point —— 这条才会红。
  issueSnapshot(h.ledger, 'snap-bounds', WINDOW_A.sourceId, [element(250), element(251)]);

  for (const ref of [251, 999, 0, -3, 2.5]) {
    const refused = h.judgements.refAimedComputerTarget(aimContext('snap-bounds', WINDOW_A), { ref });
    assert.deepEqual(refused, { code: 'element_ref_missing', ref: 0 },
      'ref=' + ref + '：:57 越界夹成 0，返回里的 ref 必须是 0（251 若被放行会解析出 point）');
  }
  assert.deepEqual(h.ledger.peek, [], ':59 elementRef 为 0 时连 peek 都不该发生');
  assert.deepEqual(h.ledger.pointFailure, [], '越界的 ref 一次都不许走到几何');
  assert.deepEqual(h.ledger.normalizedPoint, []);
});

// ── :57 上界是闭区间：250 本身必须放行（写成 <250 就红在这里）────────────────────────────────
test('refAimedComputerTarget still accepts the boundary ref 250 itself', () => {
  const h = judgementHarness();
  issueSnapshot(h.ledger, 'snap-bound-250', WINDOW_A.sourceId, [element(250, { name: '备注' })]);

  const resolved = h.judgements.refAimedComputerTarget(aimContext('snap-bound-250', WINDOW_A), { ref: 250 });

  assert.equal(resolved.ref, 250, ':57 上界是 <= 250，250 本身不许被夹成 0');
  assert.deepEqual(resolved.point, { x: 0.5, y: 0.25 }, ':77 边界 ref 正常解析');
  assert.equal(resolved.metadata.label, '备注', '解析到的就是 ref 250 那个元素');
  assert.deepEqual(h.ledger.peek, ['snap-bound-250'], ':59 边界 ref 真的去查了快照');
});
