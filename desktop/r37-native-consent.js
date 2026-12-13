'use strict';
const view = require('./r28-host-view');
const secret = require('./r24-host-secret');
async function configure(deps, event, value, purpose = 'proactive') {
  const denied = () => ({ ok: false, error: '本次许可未确认；没有新增模型调用' });
  // Reminders are ordinary model presentation under existing global settings.
  // This retired entry must not mint an extra spending permit or show a dialog.
  if(purpose==='receipt')return {ok:false,error:'提醒表达按现有模型设置自动运行，此独立许可入口已停用'};
  const keys=value && Object.keys(value).sort().join(',');
  if (!value || !(keys==='enabled,personaId' || purpose==='proactive' && keys==='enabled,personaId,policy' || purpose==='receipt' && keys==='enabled,limits,personaId')
      || !/^p_[a-f0-9]{8}$/.test(value.personaId || '') || typeof value.enabled !== 'boolean'
      || !['proactive', 'receipt'].includes(purpose)) return denied();
  const policy=value.policy;
  if(policy && (Object.keys(policy).sort().join(',')!=='cooldown,idle,max_per_day,quiet_end,quiet_start'
    ||!Object.values(policy).every(Number.isSafeInteger)||policy.cooldown<10800||policy.cooldown>604800
    ||policy.idle<1800||policy.idle>604800||policy.max_per_day<1||policy.max_per_day>24
    ||policy.quiet_start<0||policy.quiet_start>23||policy.quiet_end<0||policy.quiet_end>23||policy.quiet_start===policy.quiet_end))return denied();
  if(Object.hasOwn(value,'policy') && !policy)return denied();
  const limits=purpose==='receipt' ? (value.limits || {maxCalls:1,budgetMicros:2106752,hours:1}) : null;
  if(limits && (Object.keys(limits).sort().join(',')!=='budgetMicros,hours,maxCalls'
      || !Object.values(limits).every(Number.isSafeInteger) || limits.maxCalls<1 || limits.maxCalls>2
      || limits.budgetMicros<2106752 || limits.budgetMicros>4220000 || limits.hours<1 || limits.hours>24))return denied();
  const pid = value.personaId, win = deps.mainWindow, before = view.current();
  const active = () => deps.isTrustedMainFrame(event) === true && win && deps.mainWindow === win
    && !win.isDestroyed() && win.isVisible() === true && win.isMinimized?.() !== true
    && view.current().personaId === pid && view.current().epoch === before.epoch && !view.current().busy;
  if (!active()) return denied();
  const post = (route, body) => deps.requestApi('/app/api/r28/' + route, {
    method: 'POST', timeoutMs: 10000, headers: { 'x-dsh-host-token': secret.token }, body: JSON.stringify(body) });
  try {
    const state=await deps.requestApi('/app/api/r27/proactive/state?persona_id='+encodeURIComponent(pid),{timeoutMs:10000});
    if(!active() || state?.ok!==true || state.personaId!==pid)return denied();
    const shared=state.policy?.sharedOwner===true;
    if(policy && !shared)return denied();
    if (value.enabled && !shared) {
      const answer = await deps.dialog.showMessageBox(win, { type: 'question', title: '本次角色模型许可',
        message: purpose === 'receipt' ? '允许为可信业务回执额外生成一次角色说法？' : '允许当前角色在前台或托盘后台生成主动消息？',
        detail: purpose==='receipt' ? '角色：'+pid+'\n当前角色提醒创建实际结果的额外表达；成功时一并准备到点说法，到点不新增调用。'
          +'\n仅官方 DeepSeek deepseek-flash；本次 '+limits.hours+' 小时、最多 '+limits.maxCalls+' 次、每次整体输出1200 token、额外表达思考关闭、客户端零重试，普通聊天参数不改。'
          +'\n与主动内容共用原滚动24小时账本（总上限2次）；本次客户端风险上限¥'+(limits.budgetMicros/1e6).toFixed(6)+'，每次保守预留¥2.106752，未知失败不退。重新授权不会清账；非供应商硬扣费限额。'
          +'\n默认关闭；重启、切角色、解绑或模型变化即失效。结果表达最多等2秒，超时回原事实，不再创建。到点发送前重核原事项和角色；无有效预备说法也按原提醒准时送达。'
          +'\n只发送当前角色卡及本次提醒的时间、事项、目标、结果和限制，不附加聊天历史或长期记忆。'
          +'\n仅桌面及当前已绑定本人同角色QQ私聊；不借用群聊权限，不改普通聊天，不扩DSH。旧实验授权和预算不适用。'
          : '角色：' + pid + '\n仅当前配置符合官方 DeepSeek deepseek-flash 时可用；本次进程内最长24小时，重启、切角色或解绑后重新确认。'
          + '\n主动内容使用原账本：每角色滚动24小时合计最多2次，每次整体输出1200 token，客户端零重试。'
          + '\n每次预留约¥2.11，合计约¥4.22风险预算，未知失败不退预留；不是供应商硬扣费上限。'
          + (purpose === 'receipt' ? '\n仅可信登记/限制回执；成功登记可一并生成到点说法。没有许可或超过3秒回退原回执，不重复执行。仅桌面及当前已绑定本人同角色QQ私聊；群聊不借用许可。' : '\n保留空闲30分钟、冷却2小时、22–08静默和活动/休息限制；后台不扩大QQ外发。')
          + '\n这是新的付费会话许可，旧实验授权不适用。', buttons: ['取消', '授权本次范围'], defaultId: 0, cancelId: 0 });
      if (answer.response !== 1 || !active()) return { ok: false, cancelled: true };
    }
    if (!active()) return denied();
    const updated = await post('view', { personaId: pid, viewEpoch: before.epoch, visible: true, chatting: false,
      focused:win.isFocused?.()===true && win.isMinimized?.()!==true && deps.systemScreenLocked===false });
    if (updated?.ok !== true || !active()) return denied();
    return await post(purpose === 'receipt' ? 'receipt/config' : 'proactive/config', {
      personaId: pid, enabled: value.enabled, ...(policy?{policy:{...policy}}:{}), ...(limits?{limits:{...limits}}:{}) });
  } catch { return denied(); }
}
module.exports = { configure };
