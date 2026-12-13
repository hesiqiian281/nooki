(function (root) {
  'use strict';
  function installComputerClarificationUI({ api, element, toast, reveal = () => {}, requiresForeground = () => true }) {
    let question = null, generation = 0;
    const panel = element('computer-agent-question'), choices = element('computer-agent-question-choices'), answer = element('computer-agent-question-answer');
    function render(value) {
      generation++; question = value; panel.hidden = !value; choices.replaceChildren(); answer.disabled = true;
      element('computer-agent-question-text').textContent = value?.question || '';
      element('computer-agent-question-expiry').textContent = '';
      answer.textContent = value?.answerUse === 'local-stop' ? '提交本机选择（不继续访问）' : '提交选择';
      if (!value) return;
      element('computer-agent-question-expiry').textContent = value.answerUse === 'local-stop'
        ? `仅本机处理，不交给模型；两个选项都会结束原任务，不授权新站点。${new Date(value.expiresAtMs).toLocaleTimeString()} 前有效，等待不延长任务。`
        : `答复会交给本次模型，仅用于原任务；不是发送或保存许可。${new Date(value.expiresAtMs).toLocaleTimeString()} 前有效。密码、验证码请在原应用手动处理，不能回传。${requiresForeground() ? '提交后工作台会自动切回已批准目标并重拍核验；Windows拒绝时才提示手动切回，等待不延长任务。' : '网页只读任务无需切回浏览器；等待计入原任务时限。'}`;
      choices.add(new Option('请选择；未选择不继续', ''));
      value.choices.forEach(row => choices.add(new Option(row.label, row.ref)));
      try { reveal(); panel.scrollIntoView?.({ block: 'nearest' }); choices.focus?.({ preventScroll: true }); } catch { /* visibility is not authority */ }
      // No HTML, automatic selection, text input, or local grant checkbox.
    }
    choices.addEventListener('change', () => { answer.disabled = !question?.choices.some(row => row.ref === choices.value); });
    answer.addEventListener('click', async () => {
      const asked = question, version = generation;
      if (!asked || answer.disabled || !asked.choices.some(row => row.ref === choices.value)) return;
      answer.disabled = true;
      try {
        const result = await api.answerComputerQuestion({ sessionId: asked.sessionId, questionRef: asked.ref, choiceRef: choices.value });
        if (version !== generation) return;
        render(null); if (!result?.ok) toast(requiresForeground()
          ? '答复已失效，任务不会自动重试；请核对任务期限和目标窗口。'
          : '答复已失效，任务不会自动重试；请核对任务是否取消或到期，无需切回浏览器。');
      } catch { if (version === generation) { render(null); await api.stopComputerAssist('answer_failure').catch(() => {}); toast('答复连接中断，已请求停止；请核对状态。'); } }
    });
    element('computer-agent-question-cancel').addEventListener('click', async () => {
      if (!question) return;
      render(null); try { await api.stopComputerAssist('question_cancel'); } catch { toast('停止未确认，请使用托盘停止。'); }
    });
    const off = api.onComputerQuestion(render);
    const initial = generation;
    void api.computerQuestionState().then(value => { if (generation === initial) render(value?.question || null); }).catch(() => {});
    return Object.freeze({ clear: () => render(null), dispose: () => { render(null); off?.(); } });
  }
  root.whaleComputerClarificationUI = { installComputerClarificationUI };
  if (typeof module === 'object') module.exports = { installComputerClarificationUI };
})(typeof window === 'object' ? window : globalThis);
