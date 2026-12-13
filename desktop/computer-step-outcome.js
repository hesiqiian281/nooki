'use strict';
// 一步到底发生了什么，只留三种说法：done（发出并核验过）、not_started（什么都没发）、
// uncertain（发出去了或不确定有没有发出去）。收尾文案与重试建议都只看它。
const COMPUTER_STEP_OUTCOMES = Object.freeze(['done', 'not_started', 'uncertain']);
const UNCERTAIN_STATUSES = new Set([
  'uncertain', 'input_uncertain', 'input_sent', 'cancelled_after_input', 'post_action_observation_failed',
]);

function computerStepOutcome(result) {
  if (!result || typeof result !== 'object') return 'uncertain';
  if (result.uncertain === true) return 'uncertain';
  if (result.ok === true) return 'done';
  const status = typeof result.status === 'string' ? result.status : '';
  if (UNCERTAIN_STATUSES.has(status)) return 'uncertain';
  return 'not_started';
}

module.exports = { computerStepOutcome, COMPUTER_STEP_OUTCOMES, UNCERTAIN_STATUSES };
