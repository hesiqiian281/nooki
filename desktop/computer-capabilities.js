'use strict';
const { normalizeComputerTaskRequest } = require('./computer-task-protocol');
const COMPUTER_INTENT_PROTOCOL_VERSION = 3;

// V3 is an explicit task-routing opt-in, not a new input/resource grant.
// V2 resource/choice requests must continue through their original entry.
function normalizeComputerIntentRequest(raw) {
  if (!raw || raw.protocolVersion !== COMPUTER_INTENT_PROTOCOL_VERSION
      || Object.hasOwn(raw, 'resource') || Object.hasOwn(raw, 'url') || Object.hasOwn(raw, 'choiceRef'))
    return { ok: false, code: 'invalid_request', error: '任务分流请求格式无效。' };
  return normalizeComputerTaskRequest({ ...raw, protocolVersion: 2 });
}
function computerTaskCapabilities(routingEnabled, semanticReadiness = null) {
  return Object.freeze({ protocolVersion: COMPUTER_INTENT_PROTOCOL_VERSION,
    routingEnabled: routingEnabled === true,
    routes: Object.freeze([
      Object.freeze({ id: 'browser-open', status: routingEnabled === true ? 'requires_permission' : 'disabled',
        action: '仅在逐任务本机确认后，用系统默认浏览器打开精确 HTTPS 网址；不截图或操作页面' }),
      Object.freeze({ id: 'native-app', status: 'requires_permission', action: '沿用已批准应用的受限控制' }),
      Object.freeze({ id: 'web-page-observe', status: 'requires_permission', action: '另选网页观察模式，仅分析单帧静态网页' }),
      Object.freeze({ id: 'browser-semantic', status: routingEnabled !== true ? 'disabled'
        : semanticReadiness?.available === true ? 'requires_permission' : 'temporarily_unavailable',
        reason: semanticReadiness?.reason || 'coordinator_unavailable',
        action: '限定文档读取、本地表单草稿及明确的动态页面加载检查；动态加载自动接纳受限同源资源，不回传模型、不填写或提交；运行时或许可不齐备不启动' }),
      Object.freeze({ id: 'qq-input', status: 'unsupported', action: 'QQNT 不透明输入框未通过识别验证，电脑协助不输入或发送 QQ 消息' }),
      Object.freeze({ id: 'browser-control', status: 'unsupported', action: '真实站点连续导航、同步填写与提交尚未接入；本地草稿不等于网站操作' }),
    ]) });
}
module.exports = { COMPUTER_INTENT_PROTOCOL_VERSION, normalizeComputerIntentRequest, computerTaskCapabilities };
