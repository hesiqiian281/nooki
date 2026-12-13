(function (root) {
  'use strict';
  // Move the original nodes, not clones: one owner/listener/IPC surface per UI.
  function mountComputerWorkspace(document) {
    const get = id => document.getElementById(id);
    const move = (id, destination) => get(destination).append(get(id));
    move('owned-draft-panel', 'computer-work-draft');
    move('chat-screen-panel', 'computer-work-tools');
    move('computer-assist-status', 'computer-work-status');
    move('computer-task-heading', 'computer-work-toolbar');
    move('background-task-card', 'computer-work-background-status');
    move('background-task-submit', 'computer-work-background-tools');
    move('background-task-hint', 'computer-work-background-tools');
    get('computer-work-mode').append(get('computer-input-mode').parentElement);
    move('computer-target-choice', 'computer-question-choice');
    get('computer-input-mode').querySelector('option[value="chat"]')?.remove();
    get('open-chat-screen').textContent = '▣ 看屏幕';
    // The chat form retains its own input, send button, attachments and quotes.
    return id => get(id === 'chat-input' ? 'computer-work-input' : id === 'send-button' ? 'computer-work-send' : id);
  }
  const phaseLabels = Object.freeze({ idle: '就绪', resolving: '识别目标', launching: '启动应用', activating: '切换目标',
    authorizing: '等待授权', running: '执行中', needs_answer: '等待你的回答', needs_review: '等待动作核对',
    needs_permission: '需要应用授权', needs_user: '需要你处理', scan_required: '请完成扫码',
    stopping: '正在停止', paused: '已暂停', pause_requested: '正在暂停', resume_pending: '等待恢复',
    completed: '任务已结束', business_verified: '本次提交已核验', search_results: '搜索摘要已返回', cancelled: '已取消，未提交', partial: '部分进展', failed: '未完成', blocked: '已拒绝', stopped: '已停止',
    expired: '已到期', uncertain: '结果不确定', open_requested: '打开请求已投递' });
  function renderWorkspaceStatus(document, status) {
    // Presentation only: no persisted page content, IPC, permissions or automatic retry.
    const label = document.getElementById('computer-work-phase');
    if (label) label.textContent = phaseLabels[status] || '检查任务状态';
    const empty = document.getElementById('computer-work-empty');
    if (empty) empty.hidden = status !== 'idle' || Boolean(document.getElementById('computer-work-messages')?.children.length);
  }
  function installConversation({ document, observe = root.MutationObserver, schedule = fn => root.queueMicrotask(fn),
    validateSearch = answer => root.whaleComputerPublicPlanUI?.normalizeAnswer(answer, Date.now()) }) {
    const get = id => document.getElementById(id), content = get('computer-work-content');
    const messages = get('computer-work-messages'), live = get('computer-work-live');
    const jump = document.createElement('button');
    jump.type = 'button'; jump.className = 'computer-latest text-button'; jump.textContent = '回到最新'; jump.hidden = true;
    content.after(jump);
    // Move, never copy: transient sources/screenshots retain their existing timers and owner.
    get('computer-work-status').after(get('computer-source-answer'), get('computer-form-draft'));
    let current = null, follow = true, pending = false, sourceVisible = false, questionKey = '', manualScroll = false;
    let currentResult = null, currentOutcome = null, searchKey = '', searchCleared = false;
    const resultClass = 'computer-retained-search';
    function refreshClearButton() {
      get('computer-clear-results').disabled = ![...messages.children].some(entry => [...entry.children].some(node => node.className === resultClass));
    }
    function clearResult(section, owner) {
      section.remove();
      for (const node of [...owner.children]) if (node.className === 'computer-task-receipt') node.textContent = '搜索结果已手动清除，任务状态不变。';
      if (owner === current) { currentResult = null; currentOutcome = null; searchCleared = true; }
      refreshClearButton(); queue();
    }
    function clearResults() {
      for (const entry of [...messages.children]) for (const node of [...entry.children]) {
        if (node.className === resultClass) clearResult(node, entry);
      }
    }
    function retainSearch(raw) {
      const answer = validateSearch(raw);
      if (answer?.kind !== 'bing-search-results' || answer.expired === true) return false;
      if (!current) assistant();
      const key = `${answer.source.capturedAtMs}:${answer.source.generation}`;
      // Clearing is final for this task; repeated host publication cannot bring it back.
      if (searchCleared || searchKey === key) return true;
      currentResult?.remove(); searchKey = key;
      const section = document.createElement('section'), header = document.createElement('div');
      const title = document.createElement('h3'), clear = document.createElement('button');
      section.className = resultClass; header.className = 'computer-result-heading'; title.textContent = '搜索结果';
      clear.type = 'button'; clear.className = 'text-button'; clear.textContent = '清除此结果';
      clear.addEventListener('click', clearResult.bind(null, section, current)); header.append(title, clear);
      const notice = document.createElement('p'), source = document.createElement('p'), rows = document.createElement('ol');
      notice.className = source.className = 'composer-hint';
      notice.textContent = '本次会话保留（最近12组）· 源站未打开 · 历史摘要仅供阅读，不是当前操作证据。';
      source.textContent = `${answer.query} · ${answer.source.url} · 采集于 ${new Date(answer.source.capturedAtMs).toLocaleTimeString()}`;
      for (const row of answer.results) { const item = document.createElement('li');
        item.textContent = `${row.title} — ${row.snippet} — 候选来源（未打开）：${row.url}`; rows.append(item); }
      const outcome = document.createElement('p'); outcome.className = 'computer-result-outcome'; outcome.hidden = true;
      section.append(header, notice, source, rows, outcome);
      current.append(section, live); currentResult = section; currentOutcome = outcome;
      sourceVisible = false; refreshClearButton(); queue(); return true;
    }
    function assistant() {
      const entry = document.createElement('article'), heading = document.createElement('h3');
      entry.className = 'computer-message computer-message-assistant'; heading.textContent = '助手';
      entry.append(heading, live); messages.append(entry); live.hidden = false; current = entry;
      return entry;
    }
    function scroll(action) {
      manualScroll = false; action();
    }
    function reveal(target) {
      scroll(() => {
        if (target?.getBoundingClientRect && content.getBoundingClientRect) {
          content.scrollTop += target.getBoundingClientRect().top - content.getBoundingClientRect().top;
        } else target?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
      });
    }
    function update() {
      if (!current && (!get('computer-assist-status').hidden || !get('computer-public-plan').hidden)) assistant();
      if (!current) return;
      get('computer-work-empty').hidden = true;
      if (currentOutcome && ['部分进展', '搜索摘要已返回', '任务已结束', '需要你处理'].includes(get('computer-work-phase').textContent)) {
        currentOutcome.textContent = String(get('computer-assist-status-text').textContent || '').slice(0, 500);
        // While current, the original live status already shows this text. Reveal the
        // reading copy only when the live nodes move on, avoiding duplicate final prose.
        currentOutcome.hidden = true;
      }
      const question = ['computer-action-review', 'computer-agent-question', 'computer-question'].map(get).find(node => !node.hidden);
      const key = question ? question.id + ':' + question.textContent : '';
      const freshQuestion = key && key !== questionKey; questionKey = key;
      const displaySource = currentResult || get('computer-source-answer');
      const hasSource = Boolean(currentResult) || !get('computer-source-answer').hidden && get('computer-source-answer-excerpts').children.length > 0;
      const freshSource = hasSource && !sourceVisible; sourceVisible = hasSource;
      if (freshQuestion) {
        const settings = get('computer-work-settings'); if (settings?.open) settings.close();
        reveal(question); follow = true; jump.hidden = true;
      }
      else if (follow) {
        if (freshSource) reveal(displaySource);
        else if (!hasSource) scroll(() => { content.scrollTop = content.scrollHeight; });
        jump.hidden = true;
      } else jump.hidden = false;
    }
    function queue() {
      if (pending) return; pending = true;
      schedule(() => { pending = false; update(); });
    }
    const observer = observe ? new observe(queue) : null;
    observer?.observe(live, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
    // Resize, reflow and browser scroll anchoring also emit scroll. Only an actual
    // reading gesture should turn off following; timers cannot distinguish these reliably.
    content.addEventListener('wheel', event => { manualScroll = true;
      if (event.deltaY < 0 || content.scrollHeight - content.clientHeight - content.scrollTop >= 64) { follow = false; jump.hidden = false; }
    }, { passive:true });
    content.addEventListener('pointerdown', () => { manualScroll = true; });
    content.addEventListener('touchstart', () => { manualScroll = true; }, { passive:true });
    content.addEventListener('keydown', event => { if (['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(event.key)) manualScroll = true; });
    content.addEventListener('scroll', () => {
      if (!manualScroll) return;
      follow = content.scrollHeight - content.clientHeight - content.scrollTop < 64;
      jump.hidden = follow;
      if (follow) manualScroll = false;
    });
    jump.addEventListener('click', () => { follow = true; scroll(() => { content.scrollTop = content.scrollHeight; }); jump.hidden = true; });
    function begin(task) {
      if (current) {
        if (currentOutcome) currentOutcome.hidden = !currentOutcome.textContent;
        // Keep explicitly retained ordinary search copies, never transient page/screen evidence.
        const receipt = document.createElement('p');
        receipt.className = 'computer-task-receipt';
        receipt.textContent = String(get('computer-work-phase').textContent || '任务记录').slice(0, 40)
          + (currentResult ? ' · 搜索结果已保留，仅供阅读' : searchCleared ? ' · 搜索结果已手动清除' : ' · 临时过程与来源不保留');
        live.remove(); current.append(receipt);
      }
      currentResult = null; currentOutcome = null; searchKey = ''; searchCleared = false;
      const user = document.createElement('article'), heading = document.createElement('h3'), body = document.createElement('p');
      user.className = 'computer-message computer-message-user'; heading.textContent = '你'; body.textContent = String(task).slice(0, 1000);
      user.append(heading, body); messages.append(user); assistant();
      while (messages.children.length > 24) messages.firstElementChild.remove();
      refreshClearButton();
      get('computer-work-empty').hidden = true; sourceVisible = false; questionKey = ''; follow = true;
      reveal(user); queue();
    }
    get('computer-work-settings-open').addEventListener('click', () => get('computer-work-settings').showModal());
    get('computer-work-settings-close').addEventListener('click', () => get('computer-work-settings').close());
    get('computer-clear-results').addEventListener('click', clearResults); refreshClearButton();
    return Object.freeze({ begin, update, retainSearch, clearResults, dispose: () => { observer?.disconnect(); clearResults(); } });
  }
  root.whaleComputerWorkspace = { mountComputerWorkspace, renderWorkspaceStatus, installConversation };
  if (typeof module === 'object') module.exports = { mountComputerWorkspace, renderWorkspaceStatus, installConversation };
})(typeof window === 'object' ? window : globalThis);
