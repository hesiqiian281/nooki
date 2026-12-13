'use strict';

const LEGACY_TOOL_MAX_WAIT_MS = 30_000;
const COMPUTER_TOOL_MAX_WAIT_MS = 180_000;
const COMPUTER_QUESTION_MAX_WAIT_MS = 120_000;
const LEGACY_TOOL_FALLBACK_WAIT_MS = 20_000;

function resolveDesktopToolDeadline(toolName, serverExpiresAtMs, nowMs = Date.now()) {
  if (typeof toolName !== 'string' || !Number.isFinite(nowMs)) return null;
  const isComputerTool = toolName.startsWith('computer_');
  const maxWaitMs = toolName === 'computer_ask_user' ? COMPUTER_QUESTION_MAX_WAIT_MS
    : isComputerTool ? COMPUTER_TOOL_MAX_WAIT_MS : LEGACY_TOOL_MAX_WAIT_MS;
  const fallbackWaitMs = isComputerTool ? maxWaitMs : LEGACY_TOOL_FALLBACK_WAIT_MS;
  if (!Number.isFinite(serverExpiresAtMs)) return nowMs + fallbackWaitMs;
  return Math.min(nowMs + maxWaitMs, serverExpiresAtMs);
}

module.exports = {
  COMPUTER_TOOL_MAX_WAIT_MS,
  COMPUTER_QUESTION_MAX_WAIT_MS,
  LEGACY_TOOL_MAX_WAIT_MS,
  resolveDesktopToolDeadline,
};
