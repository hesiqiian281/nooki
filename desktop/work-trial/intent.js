'use strict';
// Conservative, advertised prototype grammar; no model classification call.
const resources = Object.freeze({ requirements: '样例需求文档', checklist: '样例发布清单' });
function route(text) {
  if (typeof text !== 'string' || text.length > 1000) return { kind: 'chat' };
  const value = text.trim();
  if (!/^(?:请|麻烦|帮我|请帮我)/.test(value)) return { kind: 'chat' };
  if (/[“”"'「」『』`\n]/.test(value) || /(?:如果|假如|假设|他说|她说|别人说|例如|举例|能否|能不能|是不是|(?:不要|不用|别)(?:检查|读取|核对|查看)|不执行)/.test(value)) return { kind: 'chat' };
  if (!/(?:检查|核对|查看|读取)/.test(value)) return { kind: 'chat' };
  if (!/(?:只读|实际)/.test(value)) return { kind: 'clarify', message: '这一步原型只做样例材料的只读核对。你要检查“样例需求文档”还是“样例发布清单”？' };
  const found = Object.entries(resources).filter(([, name]) => value.includes(name));
  if (found.length !== 1) return { kind: 'clarify', message: '请指定一份允许的样例：“样例需求文档”或“样例发布清单”。本原型不读取你的项目或聊天资料。' };
  // Unsupported compound commands never become executor instructions.
  const allowed = /^(?:请(?:帮我)?|麻烦(?:帮我)?|帮我)(?:实际)?(?:只读)?(?:检查|核对|查看|读取)(?:一下)?(?:样例需求文档|样例发布清单)(?:[，,：:]?(?:列出|找出|告诉我)?(?:其中|里面)?(?:标为)?(?:待明确|待验证)(?:的)?(?:项|条目|事项))?[。.!！]?$/;
  if (!allowed.test(value)) return { kind: 'clarify', message: '本原型仅核对样例中“待明确/待验证”的字面标注，不修改、执行或访问外部资料。可以发：“请只读检查样例需求文档，列出待明确的项”。' };
  return { kind: 'work', resourceId: found[0][0], operation: 'list_pending_markers' };
}
module.exports = { route, resources };
