'use strict';
const { normalizeWebResource } = require('./computer-resource-authorization');
const { bingSearchIntent } = require('./computer-web-bing-search');

// Host-maintained aliases only. Neither model output nor renderer URLs extend this table.
// Official origin reviewed 2026-10-07; its remote page/load/redirect is NOT verified here.
const SITES = Object.freeze([{ names: Object.freeze(['b站', '哔哩哔哩', 'bilibili']), url: 'https://www.bilibili.com/' }]);
function resolveComputerIntent(task) {
  // A proven unsupported input adapter must not spend model rounds searching for
  // a way around it. Only explicit QQ application input/send intents are matched;
  // read-only tasks and text mentioning QQ in another editor are left alone.
  const qqTask = task.trim().replace(/^(?:(?:麻烦)?(?:请)?帮我|请|麻烦|我想|我要)\s*/i, '');
  if (/^(?:用|使用|在|通过|打开)?\s*(?:腾讯\s*)?(?:QQNT|QQ)(?![a-z])/i.test(qqTask)
      && /发送|发(?:消息|信息|给|一条|一个|个)|给.{1,80}发|私信|回复|输入|打字|写入/.test(qqTask)) {
    return Object.freeze({ kind: 'needs-information', code: 'qq_input_unsupported',
      error: '当前 QQNT 输入框无法可靠识别，暂不支持用电脑协助输入或发送 QQ 消息。本次未调用模型、截图或操作窗口；请手动完成，或使用已配置的 QQ 机器人通道。' });
  }
  const search = bingSearchIntent(task); if (search) return search;
  const original = task.trim();
  const text = original.replace(/^(?:麻烦帮我|请帮我|帮我|麻烦|请)\s*/i, '')
    .replace(/^(?:用|使用|在)\s*(?:系统默认|默认|系统)?浏览器\s*/i, '')
    .replace(/[。！]$/, '').trim();
  // G2-H1-2（2026-10-16）：明确的"提交"意图必须从**用户原文**派生，且只有主进程能产生
  // siteSubmit —— renderer 附加的 siteSubmit:true 不得获权（主机不读 renderer 旗标）。
  // 无明确提交措辞时保持原类别（填写/观察/加载零行为升级）。首个提交目标仅限自有合成业务，
  // 具体目的地/方法/字段/回执由 desktop/computer-web-site-contract.js 与 host 共同校验。
  const siteSubmit = /^(?:在|用|使用)独立受控浏览器(?:填写并)?提交动态页面\s+(https:\/\/\S+)\s+(.+)$/is.exec(text);
  if (siteSubmit) {
    const url = normalizeWebResource(siteSubmit[1]);
    return url ? Object.freeze({ kind: 'browser-semantic', url, siteRender: true, siteObserve: true, siteInput: true, siteSubmit: true })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied',
        error: '提交需要精确公开HTTPS地址和要填写的普通内容；首个目标仅支持自有合成业务，未批准前不发送任何请求。' });
  }
  if (/^(?:在|用|使用)独立受控浏览器(?:填写并)?提交动态页面/i.test(text))
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required',
      error: '请写明精确HTTPS地址、要填写的普通内容与提交目的；未取得批准前不会发送任何请求。' });
  // Explicit independent-browser intent only. Never silently replace the
  // system-browser open route or forward a browser task to ordinary exe control.
  const siteInput = /^(?:在|用|使用)独立受控浏览器填写动态页面\s+(https:\/\/\S+)\s+(.+)$/is.exec(text);
  if (siteInput) {
    const url = normalizeWebResource(siteInput[1]);
    return url ? Object.freeze({ kind: 'browser-semantic', url, siteRender: true, siteObserve: true, siteInput: true })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied', error: '动态字段输入需要精确公开HTTPS地址和普通填写任务；不登录、不发送或提交。' });
  }
  if (/^(?:在|用|使用)独立受控浏览器填写动态页面/i.test(text))
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required', error: '请写明精确公开HTTPS地址和普通字段内容；本入口只在网络冻结后填写，不保存或提交。' });
  const siteObserve = /^(?:在|用|使用)独立受控浏览器观察动态页面\s+(https:\/\/\S+)$/i.exec(text);
  if (siteObserve) {
    const url = normalizeWebResource(siteObserve[1]);
    return url ? Object.freeze({ kind: 'browser-semantic', url, siteRender: true, siteObserve: true })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied', error: '动态观察需要精确公开HTTPS地址；不接受查询参数、登录页面或附加操作。' });
  }
  if (/^(?:在|用|使用)独立受控浏览器观察动态页面/i.test(text))
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required', error: '请写“在独立受控浏览器观察动态页面 https://公开地址/”；仅观察普通链接，不填写或提交。' });
  const siteRender = /^(?:在|用|使用)独立受控浏览器加载动态页面\s+(https:\/\/\S+)$/i.exec(text);
  if (siteRender) {
    const url = normalizeWebResource(siteRender[1]);
    return url ? Object.freeze({ kind: 'browser-semantic', url, siteRender: true })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied', error: '动态加载需要一个精确公开HTTPS网址，不接受查询参数、登录页面或附加操作。' });
  }
  if (/^(?:在|用|使用)独立受控浏览器加载动态页面/i.test(text))
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required', error: '请只写“在独立受控浏览器加载动态页面 https://公开地址/”；本入口不填写、不提交、不回传模型。' });
  const draft = /^(?:在|用|使用)独立受控浏览器(?:制作|填写)本地表单草稿\s+(https:\/\/\S+)\s+(.+)$/is.exec(text);
  if (draft) {
    const url = normalizeWebResource(draft[1]);
    return url ? Object.freeze({ kind: 'browser-semantic', url, formDraft: true })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied', error: '本地草稿需要精确公开HTTPS地址；未打开或改用应用控制。' });
  }
  if (/^(?:在|用|使用)独立受控浏览器(?:制作|填写)本地表单草稿/i.test(text))
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required', error: '请写明精确HTTPS地址和要填写的普通内容；仅制作临时本地草稿，不同步网站、不提交。' });
  const semantic = /^(?:在|用|使用)独立受控浏览器(?:查看|浏览)\s*(.*)$/i.exec(text);
  if (semantic) {
    const url = normalizeWebResource(semantic[1].trim());
    return url ? Object.freeze({ kind: 'browser-semantic', url }) : Object.freeze({ kind: 'needs-information',
      code: 'browser_url_denied', error: '独立受控浏览器仅接受一个精确公开 HTTPS 网址；本次没有打开或改用其他应用。' });
  }
  if (/^(?:在|用|使用)(?:独立|受控)?浏览器(?:搜索|点击|填写|登录|操作)/i
    .test(original.replace(/^(?:麻烦帮我|请帮我|帮我|麻烦|请)\s*/i, '')))
    return Object.freeze({ kind: 'needs-information', code: 'browser_task_unsupported',
      error: '连续网页协调、站点搜索和填写尚未开放；不需要选择普通应用，原任务未执行。' });
  const match = /^(?:打开(?:\s*(?:系统默认|默认|系统)?浏览器\s*(?:访问|打开|进入))?|访问|进入|浏览)\s*(.*)$/i.exec(text)
    || /^open\s+(.*?)\s*(?:in (?:the )?(?:default )?browser)?$/i.exec(text);
  if (!match) return Object.freeze({ kind: 'native-app' });
  let target = match[1].trim();
  if (target === '浏览器' || target === '默认浏览器' || !target)
    return Object.freeze({ kind: 'needs-information', code: 'browser_url_required',
      error: '请补充要打开的 HTTPS 网址，或写“打开 B 站”。本次尚未打开应用。' });
  target = target.replace(/^网站\s*/, '').replace(/\s*(?:的网站|主页|首页)$/, '').trim();
  if (!target || target === '网页') return Object.freeze({ kind: 'needs-information', code: 'browser_url_required',
    error: '请补充要打开的 HTTPS 网址，或写“打开 B 站”。本次尚未打开应用。' });
  const site = SITES.find(row => row.names.includes(target.toLowerCase().replace(/\s/g, '')));
  if (site) return Object.freeze({ kind: 'browser-open', url: site.url });
  if (/^https?:\/\//i.test(target)) {
    const url = normalizeWebResource(target);
    return url ? Object.freeze({ kind: 'browser-open', url })
      : Object.freeze({ kind: 'needs-information', code: 'browser_url_denied',
        error: '本批仅支持精确 HTTPS 网址；不接受账号、查询参数、内网地址、敏感路径或多个操作。尚未打开。' });
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return Object.freeze({ kind: 'needs-information', code: 'browser_url_denied',
    error: '网址打开专线只接受 HTTPS，不打开文件、命令或自定义协议。请补充公开 HTTPS 网址；原任务未执行。' });
  // Do not partially execute compound browser tasks and pretend they are completed.
  if (/浏览器|网站|网页|https?:|b站|哔哩哔哩|bilibili/i.test(target))
    return Object.freeze({ kind: 'needs-information', code: 'browser_task_unsupported',
      error: '本批只支持打开网址，不支持随后搜索、登录、填写或提交。请只写要打开的网址；原任务未执行。' });
  return Object.freeze({ kind: 'native-app' });
}
module.exports = { resolveComputerIntent };
