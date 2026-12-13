(function (root) {
  'use strict';
  const COMMIT_LABELS = Object.freeze({ save: '保存', send: '发送', submit: '提交' });
  const GRADE_LABELS = Object.freeze({ unreadable: '本机未读回', truncated: '本机只读回一部分（已截断）', contradiction: '本机两次读回不一致' });
  function installComputerActionReviewUI({ api, element, toast }) {
    let review = null, evidence = null, generation = 0;
    const get = suffix => element('computer-action-review' + suffix);
    // Host-known receipt, not a grant: every line below is a literal string, and a
    // class the host could not read is always spelled out as unread rather than
    // described as if it had been verified.
    function describeRecipient(entry) {
      if (!entry) return '不适用：这一步没有单独的接收方。';
      if (entry.password) return '目标控件是密码字段：本机既不读取也不显示它的标签，请自行确认接收方。';
      const app = entry.app ? `${entry.app} · ` : '';
      if (entry.grade !== 'verified') return `${GRADE_LABELS[entry.grade] || '本机未读回'}：本机没有该应用可用的只读适配器，无法核实谁是接收方。请到原窗口自行核对。`;
      return `${app}${entry.window}\n控件「${entry.control}」\n标签来自本机快照，不是模型转写；仅能证明该控件存在，不等于它就是你要提交的对象。`;
    }
    function describeBody(entry) {
      if (!entry) return '不适用：这一步不提交正文。';
      if (entry.grade !== 'verified') return `${GRADE_LABELS[entry.grade] || '本机未读回'}：本机没有读回目标输入框里现有的完整正文，因此无法证明它没有变化。请到原窗口逐字核对全文。`;
      return `两次读回一致：摘要 ${entry.digest}… · ${entry.bytes} 字节 / ${entry.units} 字符\n${entry.modified ? '该文档有未保存修改' : '该文档没有未保存修改'}\n这是哈希与长度，不是正文本身；正文仍须你在原窗口逐字核对。`;
    }
    function describeDestination(entry) {
      if (!entry) return '不适用：这一步不写出文件。';
      if (entry.grade !== 'verified') return `${GRADE_LABELS[entry.grade] || '本机未读回'}：本机没有读回保存目的地，无法证明它会写到哪里。请自行确认位置与是否覆盖。`;
      return `新文件位置：${entry.path}\n写入前该路径不存在（parentIdentity ${entry.digest}…），不覆盖已有文件。`;
    }
    function paint() {
      const value = review;
      get('').hidden = !value;
      get('-action').textContent = value?.action || ''; get('-window').textContent = value?.windowTitle || '';
      get('-control').textContent = value?.controlLabel || ''; get('-source').textContent = value?.sourceLabel || '';
      get('-text').value = value?.proposedText || ''; get('-text').hidden = value?.proposedText === null || !value;
      const row = value ? evidence : null;
      get('-evidence').hidden = !row;
      get('-evidence-commit').textContent = row ? COMMIT_LABELS[row.commit] || '' : '';
      get('-evidence-recipient').textContent = row ? describeRecipient(row.evidence?.recipient) : '';
      get('-evidence-body').textContent = row ? describeBody(row.evidence?.body) : '';
      get('-evidence-destination').textContent = row ? describeDestination(row.evidence?.destination) : '';
      get('-evidence-notice').textContent = !row ? '' : '以上均为主机读回结果；「本机未读回」表示本机无法核实。只在本机弹窗确认一次；此区不授权输入。';
      const expiry = value ? `${new Date(value.expiresAtMs).toLocaleTimeString()} 前有效；只在本机弹窗确认一次。` : '';
      get('-notice').textContent = !value ? '' : row
        ? `仅展示本机捕获的目标标签与拟执行动作，以及本机的读回结果。正文若来自模型转写，须逐字核对。${expiry}`
        : `仅展示本机捕获的目标标签与拟执行动作；未核实收件人、已有输入框全文或保存路径。${expiry}正文若来自模型转写，须逐字核对。`;
    }
    function render(value) {
      generation++; review = value; evidence = null;
      paint();
    }
    // One abort signal covers the DOM listeners too, so dispose() really detaches
    // everything it installed rather than leaving handlers on live nodes.
    const dom = new AbortController();
    const listen = (node, type, handler) => node.addEventListener(type, handler, { signal: dom.signal });
    listen(get('-cancel'), 'click', async () => {
      if (!review) return;
      render(null); try { await api.stopComputerAssist('review_cancel'); } catch { toast('停止尚未确认，请使用托盘停止。'); }
    });
    const off = api.onComputerActionReview(render);
    // Evidence is published right after the card, so it can only refine a card that
    // is already on screen; a late or orphaned value never revives a cleared card.
    const offEvidence = typeof api.onComputerActionReviewEvidence === 'function'
      ? api.onComputerActionReviewEvidence(value => { if (!review) return; evidence = value; paint(); }) : null;
    const initial = generation;
    // One host snapshot binds evidence to the exact restored card. Two independent
    // state calls can return different steps, or lose evidence when render advances
    // generation. Live events/clear/dispose supersede this snapshot in all cases.
    void api.computerActionReviewState().then(value => {
      if (generation !== initial) return;
      render(value?.review || null);
      if (review) { evidence = value?.evidence || null; paint(); }
    }).catch(() => {});
    return Object.freeze({ clear: () => render(null),
      dispose: () => { render(null); dom.abort(); off?.(); offEvidence?.(); } });
  }
  root.whaleComputerActionReviewUI = { installComputerActionReviewUI };
  if (typeof module === 'object') module.exports = { installComputerActionReviewUI };
})(typeof window === 'object' ? window : globalThis);
