'use strict';

const TOOL_STATUSES = new Set(['pending', 'in_progress', 'completed', 'failed']);
const TOOL_START_STATUSES = new Set(['pending', 'in_progress']);
const TOOL_CATEGORIES = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
const FIXTURE_TOOL = 'whale_fixture_probe';
const FIXTURE_RESULT = 'fixture-ok';
const PUBLIC_TOOL_ID = /^tool-[1-9][0-9]{0,2}$/;
const LIFECYCLE = Object.freeze({
  initialize: Object.freeze({ status: 'connected', label: 'ACP 已连接' }),
  'session/new': Object.freeze({ status: 'opened', label: 'DSH 会话已创建' }),
  'session/resume': Object.freeze({ status: 'resumed', label: 'DSH 会话已恢复' }),
  'session/close': Object.freeze({ status: 'closed', label: 'DSH 会话已关闭' }),
});

function record(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactFields(value, keys) {
  return record(value) && Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

function boundedText(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, 2400)
    .replace(/\r\n?/g, '\n')
    .replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, character =>
      character === '\n' || character === '\t' ? character : '')
    .replace(/[\uD800-\uDBFF]$/u, '');
}

function projectToolCategory(category) {
  return TOOL_CATEGORIES.has(category) ? category : undefined;
}

// The host must establish scope and call provenance before consulting this schema.
function projectSafeToolResult(toolName, content) {
  if (toolName !== FIXTURE_TOOL || !Array.isArray(content) || content.length !== 1) return undefined;
  const block = content[0];
  if (!hasExactFields(block, ['type', 'content']) || block.type !== 'content' ||
      !hasExactFields(block.content, ['type', 'text']) || block.content.type !== 'text' ||
      block.content.text !== FIXTURE_RESULT) return undefined;
  return FIXTURE_RESULT;
}

function projectTool(toolCallId, status, title, category, resultText) {
  if (typeof toolCallId !== 'string' || !PUBLIC_TOOL_ID.test(toolCallId) || !TOOL_STATUSES.has(status)) return null;
  const tool = title === FIXTURE_TOOL ? FIXTURE_TOOL : undefined;
  const publicCategory = projectToolCategory(category);
  const showResult = tool && status === 'completed' && resultText === FIXTURE_RESULT;
  return Object.freeze({ kind: 'tool', label: 'DSH 工具调用', toolCallId, status,
    ...(tool ? { tool } : {}), ...(publicCategory ? { category: publicCategory } : {}),
    ...(showResult ? { resultText: FIXTURE_RESULT } : {}) });
}

// Accept only notifications on the owned session; a permission request is never display authority.
function projectAcpUpdate(frame, sessionId, tool, allowFixtureResult = false) {
  if (typeof sessionId !== 'string' || sessionId.length < 1 || sessionId.length > 128 ||
      !hasExactFields(frame, ['jsonrpc', 'method', 'params']) || frame.jsonrpc !== '2.0' ||
      frame.method !== 'session/update' || !hasExactFields(frame.params, ['sessionId', 'update']) ||
      frame.params.sessionId !== sessionId || !record(frame.params.update)) return null;

  const update = frame.params.update;
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = update.content?.type === 'text' ? boundedText(update.content.text) : '';
      return text ? Object.freeze({ kind: 'output', label: 'DSH 输出', text }) : null;
    }
    case 'agent_thought_chunk':
      // rc.2 maps this directly from a reasoning block (including raw provider
      // thinking_delta). No separately supported public reasoning summary is
      // available here; do not access or project its payload.
      return null;
    case 'tool_call':
      if (!TOOL_START_STATUSES.has(update.status)) return null;
      return tool ? projectTool(tool.ordinal, update.status, tool.title, tool.category) : null;
    case 'tool_call_update': {
      if (!tool) return null;
      const resultText = allowFixtureResult && update.status === 'completed' &&
        hasExactFields(update, ['sessionUpdate', 'toolCallId', 'status', 'content'])
        ? projectSafeToolResult(tool.title, update.content) : undefined;
      return projectTool(tool.ordinal, update.status, tool.title, tool.category, resultText);
    }
    case 'usage_update': {
      const { used, size } = update;
      if (!Number.isSafeInteger(used) || used < 0 || !Number.isSafeInteger(size) || size <= 0) return null;
      return Object.freeze({ kind: 'usage', label: 'DSH 上下文用量', used, size });
    }
    case 'config_option_update':
      return Array.isArray(update.configOptions) && update.configOptions.length <= 32
        ? Object.freeze({ kind: 'configuration', label: 'DSH 模型选项已更新' }) : null;
    default:
      return null;
  }
}

// Invoke only for a successfully matched host receipt, never from a notification or renderer input.
function projectLifecycleReceipt(method) {
  if (typeof method !== 'string' || !Object.hasOwn(LIFECYCLE, method)) return null;
  return Object.freeze({ kind: 'lifecycle', ...LIFECYCLE[method] });
}

module.exports = { projectAcpUpdate, projectLifecycleReceipt, projectSafeToolResult, projectTool, projectToolCategory };
