'use strict';
// Models propose; this conservative host gate and native approval are authority.
const resources = Object.freeze({ requirements: '样例需求文档', checklist: '样例发布清单' });
function route(text, proposal) {
  if (!proposal) return { kind: 'chat' };
  if (typeof text !== 'string' || text.length > 8000) throw Error('source_invalid');
  if (/[“”"'「」『』`\n]/.test(text) || /(?:如果|假如|假设|他说|她说|例如|举例|(?:不要|不用|别|不想)(?:再|去|实际)?(?:检查|读取|核对|查看|执行)|不执行|只是问|提到DSH)/i.test(text))
    return { kind: 'clarify', message: '这句含引用、假设或不执行的表达，我没有启动任务。' };
  if (Object.keys(proposal).sort().join(',') !== 'operation,resourceId'
      || proposal.operation !== 'list_pending_markers' || !Object.hasOwn(resources, proposal.resourceId))
    return { kind: 'clarify', message: '这个工作超出当前只读范围，没有执行。' };
  const targets = Object.entries(resources).filter(([, name]) => text.includes(name));
  if (targets.length !== 1 || targets[0][0] !== proposal.resourceId)
    return { kind: 'clarify', message: '要核对样例需求文档，还是样例发布清单？请在本条明确指定一份。' };
  if (!/(?:检查|核对|查看|读取|看看|看一下|列出|找出|整理|梳理)/.test(text))
    return { kind: 'clarify', message: '这是要实际核对这份样例吗？尚未创建执行任务。' };
  return { kind: 'work', ...proposal };
}
module.exports = { resources, route };
