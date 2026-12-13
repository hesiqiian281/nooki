'use strict';

// Two-tier target policy.
//
// The original single regex bundled two very different populations together, and
// because the patterns were bare substrings ("account", "security", "账户", "安全")
// an innocuous chat title, contact nickname or settings tab was enough to classify a
// perfectly legitimate click as a hard stop. Nothing could rescue the task: the stop
// was unconditional, no dialog was shown, and the model was never allowed to try
// another coordinate.
//
// The tiers are now separated by what the user can actually judge:
//
//   IRREVERSIBLE  - committing money, credentials, privilege or system state. There is
//                   no "safe" way for a model to press these, so they stay hard stops
//                   with no override. A password field is in this tier by definition.
//   SENSITIVE     - sensitive-looking but user-judgable. Account/security/privacy pages,
//                   settings tabs and similar. These become confirmation targets: the
//                   workbench asks the user and the user decides.
const IRREVERSIBLE_TARGET_LABELS = Object.freeze([
  // Payment / money movement.
  /\b(payment|pay|purchase|buy|checkout|transfer|remit|billing|invoice|refund)\b|支付|付款|购买|转账|汇款|账单|发票|退款|结账|下单/i,
  // Credentials.
  /\b(password|passcode|passphrase|credential|token|secret|api[ _-]?key|pin)\b|密码|口令|凭据|令牌|密钥|验证码|短信码/i,
  // Privilege / system state.
  /\b(shutdown|reboot|restart|power[ _-]?off|elevat\w*|administrator|run[ _-]?as[ _-]?admin)\b|关机|重启|注销|提权|管理员|以管理员身份/i,
  // Destructive install/removal.
  /\b(uninstall|install)\b|安装|卸载/i,
  // Command shells: a model must never get to a terminal.
  /\b(command[ _-]?prompt|powershell|pwsh|cmd\.exe|terminal|shell|console)\b|命令提示符|终端|命令行/i,
]);

// Sensitive-looking but judgeable by the user. Downgraded from a hard stop to a
// confirmation so the task is not thrown away over a substring match.
const SENSITIVE_TARGET_LABELS = Object.freeze([
  /\b(account|security|privacy|private|permission|authoriz\w*|authenticat\w*)\b|账户|账号|帐号|安全|隐私|私密|权限|授权|登录|登陆|登入/i,
]);

const CONFIRM_TARGET_LABELS = Object.freeze([
  /\b(save|submit|delete|remove|send|publish|post|confirm|enter)\b|保存|提交|删除|移除|发送|发布|确认|回车/i,
]);

// Window-management buttons can end or hide the application mid-task. Do not
// treat them as ordinary navigation, including when invoked via UIA.
const WINDOW_CONTROL_LABELS = Object.freeze([
  /\b(close|exit|quit|minimi[sz]e|maximi[sz]e)\b|关闭|退出|最小化|最大化/i,
]);

// Kept as a compatibility export for the text-filtering consumers (clarification
// questions, source-receipt checks). Those are content filters, not action gates: they
// want the original broad substring semantics, because missing a sensitive phrase is
// worse than over-filtering one, and they must stay byte-for-byte compatible with the
// pre-split behaviour. It is NOT used to decide whether an action may run - that now
// goes through classifyComputerTarget and its two tiers above.
const BLOCKED_TARGET_LABELS = Object.freeze([
  /payment|pay|purchase|buy|transfer|billing|account|security|password|passcode|credential|token|secret|private|privacy|install|uninstall|shutdown|restart|elevat|administrator|command|terminal|powershell|cmd\.exe|支付|付款|购买|转账|账单|账户|账号|安全|密码|口令|凭据|令牌|密钥|秘密|私密|隐私|安装|卸载|关机|重启|提权|管理员|命令|终端/i,
]);

const EXTRA_CONFIRM_HOTKEYS = new Set(['ENTER', 'CTRL+ENTER', 'CTRL+S', 'DELETE']);
const ALLOWED_HOTKEYS = Object.freeze([
  'TAB', 'SHIFT+TAB', 'UP', 'DOWN', 'LEFT', 'RIGHT', 'HOME', 'END', 'PAGEUP', 'PAGEDOWN', 'ESC',
  'CTRL+A', 'CTRL+Z', 'CTRL+Y', 'CTRL+F', 'CTRL+C', 'CTRL+V', 'ALT+LEFT', 'ALT+RIGHT',
  'ENTER', 'CTRL+ENTER', 'CTRL+S', 'DELETE',
]);

// Selecting a row is navigation: the click opens or highlights it, and the destructive
// button lives on the next screen. A chat row whose *preview text* mentions 转账 cannot
// commit money, yet matching the payment words there hard-stopped a whole task with no
// dialog (2026-10-18 run 2a634cbf439f: controlType=ListItem, labelLen=17, tier=irreversible).
// Rows therefore fall to the confirmation tier; a password field and action controls
// (buttons, menu items, links) keep the hard stop.
const NAVIGATION_ROW_CONTROLS = new Set(['ControlType.ListItem', 'ControlType.TreeItem', 'ControlType.DataItem']);

function matchesAny(patterns, forms) {
  return forms.some((term) => patterns.some((pattern) => pattern.test(term)));
}

// Every match runs over the *whole* label, in two forms: whitespace collapsed to a single
// space, and the collapsed spaces removed. Collapsing stops padding from being free, and
// the stripped form still finds a word the padding split apart ('Pa' + 200 spaces +
// 'yment'). The stripped form can only add matches, never remove one, so it stays
// fail-closed; truncating for the match is what let a risk word past the 180th character
// fall through to 'allow'. Truncation belongs to the diagnostic field, not the gate.
function targetLabelForms(label) {
  if (typeof label !== 'string') return [];
  const collapsed = label.replace(/\s+/g, ' ').trim();
  if (!collapsed) return [];
  const stripped = collapsed.replace(/ /g, '');
  return stripped === collapsed ? [collapsed] : [collapsed, stripped];
}

// Callers hand these functions whatever a native snapshot, a decoded reference or a caller
// bug produced, so the shape is checked instead of destructured: a default parameter only
// covers `undefined`, and `null` threw a TypeError straight out of an action gate.
function targetFields(target) {
  return target !== null && typeof target === 'object' && !Array.isArray(target) ? target : null;
}

// Returns the matching tier name for diagnostics ('irreversible' | 'sensitive' |
// 'commit' | 'window_control' | ''), never the label itself - the label may contain private text.
// An uninspectable target answers '' because no tier was proven; classifyComputerTarget
// turns that into a confirmation instead of an allow.
function computerTargetRiskReason(target) {
  const fields = targetFields(target);
  if (!fields) return '';
  const forms = targetLabelForms(fields.label);
  if (fields.isPassword) return 'irreversible';
  if (matchesAny(IRREVERSIBLE_TARGET_LABELS, forms)) {
    return NAVIGATION_ROW_CONTROLS.has(fields.controlType) ? 'sensitive' : 'irreversible';
  }
  if (matchesAny(SENSITIVE_TARGET_LABELS, forms)) return 'sensitive';
  if (matchesAny(CONFIRM_TARGET_LABELS, forms)) return 'commit';
  if (matchesAny(WINDOW_CONTROL_LABELS, forms)) return 'window_control';
  // An unlabelled edit field may be where a secret would be typed, but it is just as
  // often an ordinary empty text box: search fields and chat inputs commonly expose an
  // empty UIA Name until text is entered, and hard-stopping every one of them made
  // ordinary tasks impossible (2026-10-12 real run: clicking an empty edit stopped the
  // whole task with no dialog). Demote it to a confirmation. Real password fields keep
  // the hard stop via isPassword above, and a labelled edit hits the word lists first,
  // so what remains here is genuinely user-judgable.
  if (fields.controlType === 'ControlType.Edit' && !forms.length) return 'sensitive';
  return '';
}

// True when a sensitive verdict came from the unlabelled-edit fallback rather than a
// sensitive word in the label. The confirmation dialog uses a more accurate phrase for
// this case ("cannot confirm what this field is for") instead of the account/security
// wording, so the user can actually judge the step.
function isUnlabelledEditTarget(target) {
  const fields = targetFields(target);
  if (!fields || fields.isPassword === true) return false;
  return fields.controlType === 'ControlType.Edit' && !targetLabelForms(fields.label).length;
}

function classifyComputerTarget(target) {
  // A caller that produced no target object at all (null, a bare string, a number) cannot
  // be judged: nothing says whether the click lands on a password box or a payment button.
  // It takes the same "the user decides" path as an unlabelled edit instead of being
  // allowed. It is deliberately not 'blocked': no tier was proven, and a blocked verdict
  // has no override, so a caller bug would throw the task away. This is fail-closed
  // because a confirmation cannot run without the user, and it never throws.
  if (!targetFields(target)) return 'confirm';
  const reason = computerTargetRiskReason(target);
  if (reason === 'irreversible') return 'blocked';
  if (reason === 'sensitive' || reason === 'commit' || reason === 'window_control') return 'confirm';
  return 'allow';
}

// True when a target is sensitive enough that an *unapproved* surface (a popup that
// appeared after input, or a window title being bound for the first time) must not be
// granted a lease at all. Unlike the action gate there is no "ask the user" fallback
// here, so both tiers count as sensitive - and so does an uninspectable target, which
// this predicate must refuse rather than pass.
function isSensitiveComputerTarget(target) {
  if (!targetFields(target)) return true;
  const reason = computerTargetRiskReason(target);
  return reason === 'irreversible' || reason === 'sensitive';
}

function requiresComputerActionConfirmation(actionType, target) {
  const combo = targetFields(target)?.combo;
  if (actionType === 'hotkey' && typeof combo === 'string' && EXTRA_CONFIRM_HOTKEYS.has(combo.toUpperCase())) return true;
  // An uninspectable target reaches this line as a confirmation, so a hotkey whose target
  // could not be read still asks the user instead of being sent.
  return classifyComputerTarget(target) === 'confirm';
}

module.exports = {
  ALLOWED_HOTKEYS,
  // Exported for the drift test that pins this table to the dispatcher's allowlist.
  EXTRA_CONFIRM_HOTKEYS,
  BLOCKED_TARGET_LABELS,
  CONFIRM_TARGET_LABELS,
  IRREVERSIBLE_TARGET_LABELS,
  SENSITIVE_TARGET_LABELS,
  classifyComputerTarget,
  computerTargetRiskReason,
  isSensitiveComputerTarget,
  isUnlabelledEditTarget,
  requiresComputerActionConfirmation,
};
