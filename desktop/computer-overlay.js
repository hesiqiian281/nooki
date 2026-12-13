'use strict';
const path = require('node:path');
const { validRect } = require('./computer-geometry');
const PHASE_LABELS = Object.freeze({ observing: '正在观察', prepared: '准备动作 · 尚未发出',
  issued: '输入已发出 · 等待核验', verified: '画面已核验', paused: '已暂停', confirming: '等待本机确认' });
const ACTION_LABELS = Object.freeze({ computer_transfer_text: '确认文字传输', computer_click: '单击', computer_double_click: '双击', computer_scroll: '滚动',
  computer_drag: '拖动', computer_set_text: '控件写入', computer_invoke_element: '控件触发', computer_type_text: '文本输入', computer_hotkey: '快捷键' });
function sameRect(a, b) { return validRect(a) && validRect(b) && ['x','y','width','height'].every(key => a[key] === b[key]); }
function describeRect(rect) { return validRect(rect) ? rect.x + ',' + rect.y + ' ' + rect.width + 'x' + rect.height : 'invalid'; }
function layoutDecision(physicalRect, { toDipRect, toPhysicalRect, workArea }) {
  if (!validRect(physicalRect)) return { layout: null, failure: 'physical_rect_invalid' };
  let target, roundTrip;
  try { target = toDipRect(physicalRect); roundTrip = toPhysicalRect(target); } catch { return { layout: null, failure: 'conversion_failed' }; }
  if (!validRect(target) || !validRect(roundTrip)) return { layout: null, failure: 'dip_rect_invalid' };
  if (!validRect(workArea)) return { layout: null, failure: 'work_area_invalid' };
  // 175% 缩放下 DIP↔物理的往返误差能到 4px（两块屏缩放不同时 screenToDipRect 还按主屏比例算），
  // 固定 3px 容差会把正常窗口判成布局无效：真机 run 84a47a1049b2 每次点「继续」都起不来高亮框。
  const scale = target.width > 0 ? physicalRect.width / target.width : 1;
  const tolerance = Number.isFinite(scale) && scale > 0 ? Math.max(3, Math.ceil(scale * 2)) : 3;
  const drift = ['x', 'y', 'width', 'height'].map(key => Math.abs(roundTrip[key] - physicalRect[key]));
  if (Math.max(...drift) > tolerance) return { layout: null, failure: 'round_trip_drift=' + Math.max(...drift) + '>tolerance=' + tolerance + ' physical=' + describeRect(physicalRect) + ' dip=' + describeRect(target) + ' round_trip=' + describeRect(roundTrip) + ' work_area=' + describeRect(workArea) };
  // Never put the label over an application's editing area. Hide it if no outside space exists.
  const roomTop = target.y - workArea.y >= 28;
  const roomBottom = workArea.y + workArea.height - target.y - target.height >= 28;
  const x = Math.max(workArea.x, target.x - 4), y = Math.max(workArea.y, target.y - (roomTop ? 28 : 4));
  const right = Math.min(workArea.x + workArea.width, target.x + target.width + 4);
  const bottom = Math.min(workArea.y + workArea.height, target.y + target.height + (roomBottom && !roomTop ? 28 : 4));
  const bounds = { x, y, width: right - x, height: bottom - y };
  if (!validRect(bounds)) return { layout: null, failure: 'bounds_invalid physical=' + describeRect(physicalRect) + ' dip=' + describeRect(target) + ' work_area=' + describeRect(workArea) };
  return { layout: { bounds, frame: { x: target.x - x, y: target.y - y, width: target.width, height: target.height },
    labelTop: roomTop ? target.y - y - 25 : roomBottom ? target.y + target.height - y + 3 : null }, failure: '' };
}
function overlayLayout(physicalRect, deps) { return layoutDecision(physicalRect, deps).layout; }
// 起不来时要说得清是哪一条判据拦下来的：真机只留一句 overlay_layout_invalid 时排查全靠猜。
function overlayLayoutFailure(physicalRect, deps) { return layoutDecision(physicalRect, deps).failure; }
function markerPoints(mapped, layout, toDipRect) {
  const points = mapped?.start && mapped?.end ? [mapped.start, mapped.end] : mapped?.point ? [mapped.point] : [];
  return points.map(point => {
    if (!Number.isInteger(point.screenX) || !Number.isInteger(point.screenY)) return null;
    try {
      const dip = toDipRect({ x: point.screenX, y: point.screenY, width: 1, height: 1 });
      const x = dip.x - layout.bounds.x, y = dip.y - layout.bounds.y;
      return x >= 0 && y >= 0 && x < layout.bounds.width && y < layout.bounds.height ? { x, y } : null;
    } catch { return null; }
  }).filter(Boolean);
}
function createComputerOverlay(deps) {
  const now = deps.now || Date.now;
  const setTimer = deps.setTimer || setTimeout, clearTimer = deps.clearTimer || clearTimeout;
  let current = null, serial = 0, suspended = 0;
  let publishedFrames = 0, skippedFrames = 0;
// Why start() returned false: the caller logs it instead of guessing from a bare boolean.
let lastFailure = '';
  function windows() { return current?.window && !current.window.isDestroyed() ? [current.window] : []; }
  function dispose() {
    const old = current; current = null; serial++;
    if (!old) return;
    old.resolveStopped?.(false);
    try { old.watch?.stop(); } catch { /* Still release our window and timers if the watcher fails to stop. */ }
    clearTimer(old.markerTimer); clearTimer(old.loadTimer);
    old.marker = null; old.native = null; old.binding = null;
    if (!old.window.isDestroyed()) old.window.destroy();
  }
  // 五个触发点以前在 desktop.log 里长得一模一样：现场只剩一句 decoration_unavailable，
  // 分不清是渲染抛错、渲染进程崩溃、窗口被关、抢焦点还是监视器失败。照旁边那条
  // 「Computer overlay layout rejected」的形状，先写下来源再 dispose + onUnavailable；顺序不动。
  function reportUnavailable(reason) {
    const row = current;
    const field = value => String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').slice(0, 64);
    deps.log && deps.log('Computer decoration unavailable reason=' + field(reason)
      + '; phase=' + field(row?.phase ?? 'unknown')
      + '; dpi=' + field(row?.binding?.dpi ?? 'unknown') + '->' + field(row?.native?.dpi ?? 'unknown')
      + '; alive=' + field(row?.native ? (row.native.alive ? '1' : '0') : 'unknown'));
    dispose();
    deps.onUnavailable?.();
  }
  function render() {
    const row = current;
    if (!row || row.window.isDestroyed()) return;
    try {
    if (suspended || !row.ready || !row.native?.alive || row.native.locked || !row.native.visible || !row.native.foreground
        || now() >= row.expiresAtMs) { row.window.hide(); return; }
    const workArea = deps.workArea(row.native.windowRect);
    const layout = overlayLayout(row.native.windowRect, { ...deps, workArea });
    if (!layout) { row.window.hide(); return; }
    const boundsKey = JSON.stringify(layout.bounds);
    if (row.boundsKey !== boundsKey) { row.window.setBounds(layout.bounds, false); row.boundsKey = boundsKey; }
    const points = row.marker && now() < row.marker.expires ? markerPoints(row.marker.mapped, layout, deps.toDipRect) : [];
    const payload = { phase: row.phase,
      label: [ACTION_LABELS[row.marker?.action], PHASE_LABELS[row.phase]].filter(Boolean).join(' · '), frame: layout.frame, labelTop: layout.labelTop,
      points, action: row.marker?.action || '' };
    const frameKey = JSON.stringify(payload);
    if (row.frameKey !== frameKey) {
      row.window.webContents.send('computer:overlay-decoration', { seq: ++serial, ...payload });
      row.frameKey = frameKey; publishedFrames = Math.min(Number.MAX_SAFE_INTEGER, publishedFrames + 1);
    } else skippedFrames = Math.min(Number.MAX_SAFE_INTEGER, skippedFrames + 1);
    if (!row.window.isVisible()) row.window.showInactive();
    } catch { if (current === row) reportUnavailable('render_failed'); }
  }
  async function start(binding, expiresAtMs) {
    dispose();
    lastFailure = '';
    let window;
    try { window = deps.createWindow({ show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      focusable: false, skipTaskbar: true, alwaysOnTop: true, resizable: false, movable: false,
      hasShadow: false, fullscreenable: false, minimizable: false, maximizable: false,
      title: 'Whale computer task decoration',
      webPreferences: { preload: path.join(__dirname, 'computer-overlay-preload.js'), sandbox: true,
        contextIsolation: true, nodeIntegration: false, devTools: false, backgroundThrottling: true } }); }
    catch { lastFailure = 'window_create_failed'; return false; }
    const row = { window, binding, expiresAtMs, phase: 'observing', ready: false, native: null, marker: null };
    const stopped = new Promise(resolve => { row.resolveStopped = resolve; });
    current = row;
    try {
      window.setIgnoreMouseEvents(true); window.setFocusable(false); window.setContentProtection(true);
      window.setMenu(null);
      window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      window.webContents.on('will-navigate', event => event.preventDefault());
      window.webContents.on('render-process-gone', () => { if (current === row) reportUnavailable('render_process_gone'); });
      window.on('closed', () => { if (current === row) reportUnavailable('window_closed'); });
      window.on('focus', () => { if (current === row) reportUnavailable('overlay_focused'); });
      const load = window.loadFile(path.join(__dirname, '..', 'ui', 'computer-overlay.html'));
      const loaded = await Promise.race([stopped, load.then(() => true), new Promise(resolve => { row.loadTimer = setTimer(() => resolve(false), 5000); })]);
      clearTimer(row.loadTimer); row.loadTimer = null;
      if (current !== row || !loaded) { lastFailure = current !== row ? 'overlay_superseded' : 'overlay_load_failed'; if (current === row) dispose(); return false; }
      row.watch = deps.watchTarget(binding, expiresAtMs, {
        onState: state => {
          if (current !== row) return;
          row.native = state;
          const changed = !state.alive || !state.visible || !state.foreground || state.locked
            || !sameRect(state.windowRect, binding.windowRect)
            || !sameRect(state.clientRect, binding.clientRect) || state.dpi !== binding.dpi;
          const changeKey = changed ? JSON.stringify(state) : '';
          if (changed && row.changeKey !== changeKey) { row.marker = null; deps.onTargetChanged?.(state); }
          row.changeKey = changeKey;
          render();
        },
        onFailure: () => { if (current === row) reportUnavailable('watch_failed'); },
      });
      if (current !== row) { lastFailure = 'overlay_superseded'; row.watch.stop(); return false; }
      const observed = await Promise.race([stopped, row.watch.ready]);
      if (current !== row || !observed || !row.native?.alive || !row.native.visible || !row.native.foreground || row.native.locked) {
        lastFailure = current !== row ? 'overlay_superseded' : 'target_unavailable';
        if (current === row) dispose(); return false;
      }
      const layoutDeps = { ...deps, workArea: deps.workArea(row.native.windowRect) };
      const layoutFailure = overlayLayoutFailure(row.native.windowRect, layoutDeps);
      if (layoutFailure) { lastFailure = 'overlay_layout_invalid'; deps.log && deps.log('Computer overlay layout rejected', layoutFailure); dispose(); return false; }
      row.ready = true; render(); return current === row && !window.isDestroyed();
    } catch { lastFailure = 'overlay_init_failed'; if (current === row) dispose(); return false; }
  }
  function phase(value) { if (current && Object.hasOwn(PHASE_LABELS, value)) { current.phase = value;
    current.marker = null; clearTimer(current.markerTimer); current.markerTimer = null; render(); } }
  function action(action, mapped, value) {
    if (!current || !['prepared', 'issued'].includes(value) || typeof action !== 'string') return;
    current.phase = value;
    current.marker = { action: action.slice(0, 40), mapped, expires: now() + (value === 'prepared' ? 1800 : 900) };
    clearTimer(current.markerTimer);
    const row = current;
    const marker = row.marker;
    current.markerTimer = setTimer(() => { if (current === row && row.marker === marker) {
      row.marker = null; row.markerTimer = null; render(); } }, value === 'prepared' ? 1800 : 900);
    current.markerTimer.unref?.(); render();
  }
  // Hide and settle before capture/hit tests/native injection. Nested leases and
  // cancellation use the current row, never a captured old window to resurrect.
  async function withoutDecoration(callback, settleMs = 100) {
    suspended++;
    try {
      for (const window of windows()) window.hide();
      if (windows().length && settleMs) await (deps.wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(settleMs);
      if (windows().some(window => window.isVisible())) throw new Error('Decoration still visible');
      return await callback();
    } finally { suspended--; render(); }
  }
  async function prepare(kind, mapped) { const row = current; action(kind, mapped, 'prepared');
    if (row) await (deps.wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(120);
    return current === row; }
  async function issued(kind, mapped) { const row = current; action(kind, mapped, 'issued');
    // Give the receive-only renderer one visible paint interval before capture hides it.
    if (row) await (deps.wait || (ms => new Promise(resolve => setTimeout(resolve, ms))))(120);
    return current === row; }
  function diagnostics() { return Object.freeze({ windows: windows().length, watchers: current?.watch ? 1 : 0,
    timers: Number(Boolean(current?.loadTimer)) + Number(Boolean(current?.markerTimer)), suspended,
    publishedFrames, skippedFrames }); }
  return Object.freeze({ start, dispose, windows, phase, action, prepare, issued, withoutDecoration, diagnostics, failureReason: () => lastFailure });
}
module.exports = { createComputerOverlay, overlayLayout, overlayLayoutFailure, markerPoints, PHASE_LABELS };
