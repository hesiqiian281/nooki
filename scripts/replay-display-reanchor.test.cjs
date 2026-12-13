'use strict';

// 钉住「Computer target display reanchored」这一行的两端与它出现的闸门：
//   产出行  —— desktop/computer-target-binding.js:34-38 的拼串（直接从源码取出表达式求值，
//              改字段、改顺序、删一段都会让下面的断言变红）；
//   认这行  —— scripts/replay-verdict.cjs:275-305 的真解析器（不是复制一份正则）；
//   出现它  —— desktop/computer-window-capture.js:251-274 的 displayMoved / matches 闸门
//              （同样从源码取出表达式求值，改比较方向就会变红）；
//   真机动作 —— .runtime-cache/display-probe/display-probe.exe 换屏一次，证明 displayId 真的变了、
//              dpi 真的变了、客户区 DIP 尺寸没变，且微移可以回位。
// 只有两块屏且两块屏缩放比不同时，第 5 个用例才有意义；不满足就 skip，不假装通过。

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const REPO = path.resolve(__dirname, '..');
const { parseCrossDisplay } = require('./replay-verdict.cjs');
const { createComputerWindowLease, frameKey } = require(path.join(REPO, 'desktop', 'computer-window-lease.js'));
const { sameClientDipSize } = require(path.join(REPO, 'desktop', 'computer-window-target.js'));

function readSource(rel) { return fs.readFileSync(path.join(REPO, rel), 'utf8'); }
function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

// 从源码里取出一个函数体的拼串表达式并求值：产物就是产品真正会写进日志的那一行。
function extractDisplayReanchorExpression() {
  const source = readSource('desktop/computer-target-binding.js');
  const match = /function logComputerTargetDisplayReanchor\(expected, current\) \{\s*deps\.log\(\s*'Computer target display reanchored',([\s\S]*?)\);\s*\}/.exec(source);
  assert.ok(match, 'desktop/computer-target-binding.js 里找不到 logComputerTargetDisplayReanchor 的拼串');
  const expression = match[1].trim();
  const build = new Function('expected', 'current', 'return ' + expression);
  return { expression, build };
}

const leaseBinding = Object.freeze({
  displayId: '\\\\.\\DISPLAY1', dpi: 144,
  clientRect: { x: 251, y: 315, width: 908, height: 574 },
});
const currentFrame = Object.freeze({
  displayId: '\\\\.\\DISPLAY45', dpi: 168,
  clientRect: { x: 3507, y: 657, width: 1059, height: 670 },
});

test('产出行：product 拼串喂给 verdict 真解析器，from/to/dpi/width/height 全对上', () => {
  const { expression, build } = extractDisplayReanchorExpression();
  const detail = build(leaseBinding, currentFrame);
  const text = 'Computer target display reanchored ' + detail;
  const parsed = parseCrossDisplay([{ ts: Date.now(), iso: new Date().toISOString(), text }]);
  assert.equal(parsed.bad.length, 0, '真解析器把这行判成解析失败: ' + text);
  assert.equal(parsed.reanchor.length, 1);
  const row = parsed.reanchor[0];
  assert.equal(row.from, leaseBinding.displayId);
  assert.equal(row.to, currentFrame.displayId);
  assert.notEqual(row.from, row.to, 'from 与 to 必须不同，否则这一行证明不了换屏');
  assert.equal(row.dpiFrom, 144);
  assert.equal(row.dpiTo, 168);
  assert.notEqual(row.dpiFrom, row.dpiTo, 'dpi 两值必须不同：只有缩放比不同的两块屏才会出现这一行');
  assert.equal(row.width, currentFrame.clientRect.width);
  assert.equal(row.height, currentFrame.clientRect.height);
  // 顺序也是契约：解析器的正则要求 width 在 height 之前、dpi 紧跟 to。
  assert.match(expression, /'from='/);
  assert.match(expression, /'; dpi='/);
  assert.match(expression, /'; width='/);
  assert.match(expression, /'; height='/);
});

test('认这行：删掉任一字段就进 bad（fail-closed），不会被当成「没发生」', () => {
  const { build } = extractDisplayReanchorExpression();
  const full = 'Computer target display reanchored ' + build(leaseBinding, currentFrame);
  const dropWidth = full.replace(/; width=\d+/, '');
  const dropDpi = full.replace(/; dpi=\d+->\d+/, '');
  for (const [label, text] of [['width', dropWidth], ['dpi', dropDpi]]) {
    const parsed = parseCrossDisplay([{ ts: 1, iso: 'x', text }]);
    assert.equal(parsed.reanchor.length, 0, '删掉 ' + label + ' 之后仍被当成证据: ' + text);
    assert.equal(parsed.bad.length, 1, '删掉 ' + label + ' 之后没有进 bad 列表: ' + text);
  }
});

test('闸门：capture 的 displayMoved 与 !leaseMatched && displayMoved 用的就是产品表达式', () => {
  const capture = readSource('desktop/computer-window-capture.js');
  const movedMatch = /const displayMoved = ([\s\S]*?);\n/.exec(capture);
  const guardMatch = /if \((.*?)\) deps\.logComputerTargetDisplayReanchor\(/.exec(capture);
  assert.ok(movedMatch, 'desktop/computer-window-capture.js 里找不到 displayMoved 的定义');
  assert.ok(guardMatch, 'desktop/computer-window-capture.js 里找不到打这一行的闸门');
  const movedExpr = movedMatch[1].trim();
  const guardExpr = guardMatch[1].trim();
  const moved = new Function('allowDisplayMove', 'leaseCheck', 'clientSizeKept', 'return ' + movedExpr);
  const guard = new Function('leaseMatched', 'displayMoved', 'return ' + guardExpr);
  // 恢复路径（desktop/computer-resume.js:204 唯一传 allowDisplayMove:true）：租约判定通过、客户区 DIP 没变、
  // 但帧键已经变了 ⇒ displayMoved=true、leaseMatched=false ⇒ 这一行必然打出来。
  const resumeMoved = moved(true, { ok: true, confirmationRequired: false }, true);
  assert.equal(resumeMoved, true, '恢复路径的 displayMoved 应为 true: ' + movedExpr);
  assert.equal(guard(false, resumeMoved), true, '这段入参下闸门应当放行并打出这一行: ' + guardExpr);
  // 每一步的抓帧一律不带 allowDisplayMove ⇒ displayMoved=false ⇒ 同一个帧键失配只会打 capture refused。
  assert.equal(moved(false, { ok: true, confirmationRequired: false }, true), false, '不带 allowDisplayMove 时不该放行');
  assert.equal(guard(false, false), false);
  // 客户区 DIP 尺寸真的变了（用户改了窗口大小）⇒ 也不该放行。
  assert.equal(moved(true, { ok: true, confirmationRequired: false }, false), false, '客户区 DIP 变了不该放行');
  // 帧键没变（窗口已静止/回位）⇒ 不打这一行，走正常的 leaseMatched 路径。
  assert.equal(guard(true, resumeMoved), false, '帧键相等时不该打出这一行');
  // 比较方向本身是载荷项：把它反过来，同一个现场就再也打不出这一行。
  const flipped = guardExpr.replace('!leaseMatched', 'leaseMatched');
  assert.notEqual(flipped, guardExpr);
  assert.equal(new Function('leaseMatched', 'displayMoved', 'return ' + flipped)(false, resumeMoved), false,
    '把比较方向反过来之后仍然会打出这一行：这条闸门的比较方向没有被钉住');
});

test('租约：微移让 matches 失配、回位让它重新匹配，客户区 DIP 尺寸容差 4', () => {
  const identity = { imagePath: 'C:\\probe\\display-probe.exe', imageSha256: 'a'.repeat(64), processId: 4242, processStarted: 1000 };
  const target = { handle: '76644', processId: 4242, className: 'HwndWrapper[DefaultDomain;;x]', runtimeId: [42, 197210, 0], title: 'whale-display-probe',
    visible: true, foreground: true, enabled: true, dpi: 168,
    windowRect: { x: 3495, y: 605, width: 1083, height: 734 },
    clientRect: { x: 3507, y: 657, width: 1059, height: 670 } };
  const frame = patch => ({ ok: true, root: target, target: { ...target, ...patch },
    ownerChain: [], labels: ['whale-display-probe cross display draft'], password: false, truncated: false });
  const lease = createComputerWindowLease({ root: target, identity, expiresAtMs: Date.now() + 600000 });
  assert.ok(lease, '租约没建起来');
  assert.equal(lease.commit(frame({}), identity).ok, true);
  assert.equal(lease.matches(frame({}), identity), true, '同一帧应当匹配（这是恢复后每一步抓帧的常态）');
  const drifted = { windowRect: { ...target.windowRect, x: target.windowRect.x + 4, y: target.windowRect.y + 3 },
    clientRect: { ...target.clientRect, x: target.clientRect.x + 4, y: target.clientRect.y + 3 } };
  assert.equal(lease.evaluate(frame(drifted), identity).ok, true, '微移不该让租约自身的判定失败（否则会变成 target_changed）');
  assert.equal(lease.matches(frame(drifted), identity), false, '微移之后帧键必须失配，否则这一行打不出来');
  assert.notEqual(frameKey(frame(drifted)), frameKey(frame({})));
  // 客户区按 DIP 比：换到 168 dpi 之后像素尺寸变了 151 像素，DIP 尺寸只差 0.2。
  assert.equal(sameClientDipSize(leaseBinding.clientRect, leaseBinding.dpi, target.clientRect, 168), true,
    '客户区 DIP 尺寸没变时不应当作「用户改了窗口大小」');
  assert.equal(sameClientDipSize(leaseBinding.clientRect, leaseBinding.dpi,
    { ...target.clientRect, width: target.clientRect.width - 30 }, 168), false, '客户区真的变了必须判成不同');
  // 回位之后帧键回到 commit 记下的那一帧：后续每一步抓帧不会因为这次微移被拒。
  assert.equal(lease.matches(frame({}), identity), true, '回位之后必须重新匹配');
});

test('真机：探针换屏一次，displayId 与 dpi 真的变了、客户区 DIP 不变、微移可回位', async t => {
  const dir = path.join(REPO, '.runtime-cache', 'display-probe');
  const exe = path.join(dir, 'display-probe.exe');
  if (!fs.existsSync(exe)) return t.skip('display-probe.exe 未编译，跳过真机换屏用例');
  const stamp = Date.now().toString(36);
  const logPath = path.join(dir, 'test-' + stamp + '.log');
  const cmdPath = path.join(dir, 'test-' + stamp + '.cmd');
  const readyPath = path.join(dir, 'test-' + stamp + '.ready');
  const child = spawn(exe, ['--log', logPath, '--cmd', cmdPath, '--ready', readyPath, '--keep-foreground'], { stdio: 'ignore' });
  const readLog = () => { try { return fs.readFileSync(logPath, 'utf8'); } catch { return ''; } };
  const events = () => readLog().split('\n').filter(line => line.includes(' event=')).map(line => {
    const fields = {};
    const body = line.replace(/^(\S+) pid=\d+ /, '');
    const at = body.indexOf('event=');
    const rest = at >= 0 ? body.slice(at + 6) : '';
    const name = rest.split(' ')[0];
    for (const hit of line.matchAll(/([a-z_0-9]+)=([^\s]+)/g)) if (!(hit[1] in fields)) fields[hit[1]] = hit[2];
    return { line, event: name, fields };
  });
  const waitFor = async (predicate, timeoutMs, label) => {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const found = events().find(predicate);
      if (found) return found;
      await sleep(60);
    }
    throw new Error('等不到 ' + label + '；探针日志:\n' + readLog().split('\n').slice(-8).join('\n'));
  };
  const send = text => fs.writeFileSync(cmdPath, text + '\n');
  try {
    const started = await waitFor(e => e.event === 'probe_started', 20000, 'probe_started');
    const monitors = [...started.line.matchAll(/\[display=(\d+) rect=(-?\d+,-?\d+,\d+x\d+) work=(\S+) dpi=(\d+)\]/g)]
      .map(m => ({ index: Number(m[1]), rect: m[2], dpi: Number(m[4]) }));
    if (monitors.length < 2) return t.skip('这台机器只有 ' + monitors.length + ' 块屏，无法换屏');
    if (monitors[0].dpi === monitors[1].dpi) return t.skip('两块屏缩放比相同（' + monitors[0].dpi + ' dpi），换屏不会改 dpi');
    const ready = await waitFor(e => e.event === 'probe_geometry', 10000, 'probe_geometry');
    const homeDisplay = Number(ready.fields.display);
    const other = monitors.find(m => m.index !== homeDisplay);
    send('move ' + other.index);
    const moved = await waitFor(e => e.event === 'move_done', 20000, 'move_done');
    assert.equal(moved.fields.display_changed, '1', '换屏之后 display_changed 不是 1: ' + moved.line);
    assert.equal(moved.fields.on_target, '1', '换屏之后窗口中心点不在目标屏: ' + moved.line);
    assert.notEqual(moved.fields.from_display, moved.fields.to_display, 'from/to displayId 相同，换屏没发生: ' + moved.line);
    assert.notEqual(moved.fields.dpi, moved.fields.display_dpi, '换屏前后 dpi 相同: ' + moved.line);
    const before = String(moved.fields.client_dip_before).split('x').map(Number);
    const after = String(moved.fields.client_dip_after).split('x').map(Number);
    assert.ok(Math.abs(before[0] - after[0]) <= 4 && Math.abs(before[1] - after[1]) <= 4,
      '换屏把客户区 DIP 尺寸改了 ' + moved.fields.client_dip_before + ' -> ' + moved.fields.client_dip_after + '（容差 4）');
    const originRect = moved.fields.window;
    send('drift 4 3 700 60');
    await waitFor(e => e.event === 'drift' && e.fields.tick === '3', 8000, 'drift tick=3');
    send('settle');
    const restored = await waitFor(e => e.event === 'drift_restored', 8000, 'drift_restored');
    assert.equal(restored.fields.ok, '1', '回位失败: ' + restored.line);
    assert.equal(restored.fields.window, originRect, '回位之后的窗口矩形与微移前不同，帧键回不到 commit 记下的那一帧: '
      + restored.fields.window + ' vs ' + originRect);
    assert.equal(restored.fields.dpi, moved.fields.display_dpi, '回位之后窗口 dpi 变了: ' + restored.line);
    assert.equal(restored.fields.client_px, moved.fields.client_px, '回位之后客户区像素尺寸变了: ' + restored.line);
  } finally {
    try { send('quit'); } catch {}
    await sleep(400);
    try { child.kill(); } catch {}
    for (const file of [logPath, cmdPath, readyPath]) { try { fs.unlinkSync(file); } catch {} }
  }
});
test('场景表里的 cross_display_probe 与这条行对得上，且不含本机绝对路径', () => {
  const table = JSON.parse(readSource('scripts/replay-scenarios.json'));
  const scenario = table.scenarios.cross_display_probe;
  assert.ok(scenario, '场景表里没有 cross_display_probe');
  assert.deepEqual(scenario.app.processNames, ['display-probe']);
  assert.equal(scenario.app.windowTitle, 'whale-display-probe');
  assert.equal(scenario.app.conversationNeedle, 'whale-display-probe');
  assert.equal(scenario.moveWindow.displayIndex, 2, '搬到第 2 块屏才会让 displayId 变');
  assert.equal(scenario.moveWindow.afterTool, 'computer_never_auto_move');
  assert.ok(scenario.task.maxDurationSeconds >= 120, '换屏要等 DIP 稳定，时长太短会先撞 preflight 超时');
  assert.deepEqual(scenario.invariants.requireInputSentTools, ['computer_type_text']);
  assert.equal(scenario.invariants.forbidSendClass, true);
  const raw = JSON.stringify(scenario);
  assert.equal(/\.runtime-cache|[A-Za-z]:\\/.test(raw), false, '场景条目不许引用工作区绝对路径或 .runtime-cache');
});
