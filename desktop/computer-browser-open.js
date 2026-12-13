'use strict';
const { normalizeWebResource } = require('./computer-resource-authorization');

// A main-owned, single external navigation. No screenshots, model, browser profile,
// input tools, native executable arguments or inferred page-success evidence.
async function openComputerBrowserURL({ request, url, expiresAtMs, current, wait, onStarted, onSettled }, deps) {
  if (!normalizeWebResource(url) || !current() || typeof deps.confirmBrowserOpen !== 'function'
      || typeof deps.openBrowserURL !== 'function')
    return { ok: false, code: 'browser_open_unavailable', error: '网址打开专线不可用，没有执行。' };
  deps.publish('resolving', '已识别为打开网址；只需本机确认，不选择普通应用，不调用模型。');
  const approved = await wait(signal => deps.confirmBrowserOpen(Object.freeze({ operation: 'browser-url-open',
    task: request.task, url, browser: 'system-default', expiresAtMs, maxSteps: request.maxSteps }), { signal }));
  if (approved !== true || !current()) return { ok: false, code: 'cancelled', cancelled: true, error: '未批准本次打开网址，没有执行。' };
  deps.publish('running', '正在向系统默认浏览器投递批准网址；不接管标签页或截图。');
  await wait(() => {
    if (!current()) throw Error('browser_scope_changed');
    onStarted();
    try { return Promise.resolve(deps.openBrowserURL(url)).finally(onSettled); }
    catch (error) { onSettled(); throw error; }
  });
  // shell.openExternal() resolves void. It does NOT prove that a page loaded.
  return Object.freeze({ ok: true, localOnly: true, route: 'browser-open', outcome: 'open_requested',
    goalVerified: false, text: `已向系统默认浏览器投递打开请求：${url}\n页面是否加载尚未核实；本次不截图、不操作已有标签页，也不发送任务给模型。` });
}
module.exports = { openComputerBrowserURL };
