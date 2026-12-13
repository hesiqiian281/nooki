'use strict';
// Public work progress is an allowlist, not model reasoning or arbitrary logs.
const LABELS = Object.freeze({ proposed: '待确认', approved: '已批准', running: '正在检查', read_completed: '读取完成', completed: '完成', cancelled: '已取消', failed: '未完成' });
function progress(events) {
  const selected = Array.isArray(events) ? events.filter(e => typeof e === 'string' && Object.hasOwn(LABELS, e)).slice(-12) : [];
  return { collapsed: true, items: selected.map(phase => ({ phase, label: LABELS[phase] })) };
}
function facts(operation, value) {
  if (operation === 'qq_process' && value && typeof value.running === 'boolean') return Object.freeze({ running: value.running });
  if (operation === 'directory_count' && value && Number.isSafeInteger(value.count) && value.count >= 0 && value.count <= 10000) return Object.freeze({ count: value.count });
  if(operation==='directory_list')return require('./dsh-directory-facts').safeFacts(value);
  return null;
}
function receipt(result) {
  const raw = result?.work_receipt, safe = facts(raw?.operation, raw?.facts);
  if (result?.ok !== true || raw?.executor !== 'DSH ACP + 主机只读工具' || !safe
      || !Array.isArray(raw.events) || !['approved', 'read_completed', 'completed'].every(e => raw.events.includes(e))
      || raw.events.some(e => e === 'cancelled' || e === 'failed')) return null;
  const statement = raw.operation === 'qq_process'
    ? (safe.running ? 'QQ.exe 进程存在。不能据此推断已登录、在线或消息可发。' : '未找到 QQ.exe 进程。其他 QQ 版本未检查。')
    : raw.operation==='directory_list'?`所选目录当前层共 ${safe.total} 项，其中 ${safe.count} 个普通文件；本机显示 ${safe.entries.length} 个名称${safe.truncated?'（节选）':''}。名称详见本次检查进度；未读取内容、未递归或跟随链接。`:`原生选择目录当前层共有 ${safe.count} 个普通文件。未检查子目录，不包含文件名或内容。`;
  return Object.freeze({ operation: raw.operation, facts: safe, progress: progress(raw.events),
    narrative: statement, summaryContext: '【主机核验的本次DSH结果，只可转述下列事实，不补出执行细节或后续动作】' + statement,
    chatHistory: 'final_facts_only', persistReasoning: false });
}
module.exports = { progress, facts, receipt };
