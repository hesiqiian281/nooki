(function (root) {
  'use strict';
  const STORAGE_KEY = 'whale.computerBudget';
  const DEFAULTS = Object.freeze({ steps: 10, seconds: 120 });
  const valid = value => value && Number.isInteger(value.steps) && value.steps >= 1 && value.steps <= 40
    && Number.isInteger(value.seconds) && value.seconds >= 1 && value.seconds <= 600;
  function read(storage) {
    try { const value = JSON.parse(storage.getItem(STORAGE_KEY)); return valid(value) ? { steps: value.steps, seconds: value.seconds } : { ...DEFAULTS }; }
    catch { return { ...DEFAULTS }; }
  }
  function save(storage, value) {
    if (!valid(value)) return { ok: false, error: '请输入 1–40 的整数步数和 1–600 的整数秒数。' };
    try { storage.setItem(STORAGE_KEY, JSON.stringify({ steps: value.steps, seconds: value.seconds })); return { ok: true }; }
    catch { return { ok: false, error: '本机设置暂时无法保存；本次输入仍可使用，重启后可能恢复默认值。' }; }
  }
  root.whaleComputerBudget = { read, save, valid, DEFAULTS, STORAGE_KEY };
  if (typeof module === 'object') module.exports = root.whaleComputerBudget;
})(typeof window === 'object' ? window : globalThis);
