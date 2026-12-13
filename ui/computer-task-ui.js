(function (root) {
  'use strict';
  // Labels only. Never turn a partial search/HTTP response into verified completion.
  function resultStatus(result) {
    if (result?.uncertain || ['site_transaction_uncertain', 'site_input_uncertain', 'browser_cleanup_uncertain'].includes(result?.code)) return 'uncertain';
    if (!result?.ok && result?.code === 'site_transaction_cancelled') return 'cancelled';
    if (result?.cancelled) return 'stopped';
    if (!result?.ok && result?.code === 'site_transaction_not_sent') return 'stopped';
    if (result?.ok && result.code === 'site_transaction_business_verified') return 'business_verified';
    if (result?.ok && result.code === 'web_search_results_read' && result.outcome === 'partial' && result.goalVerified === false) return 'search_results';
    return ['open_requested', 'partial', 'needs_user'].includes(result?.outcome) ? result.outcome
      : result?.ok ? 'completed' : result?.cancelled ? 'stopped' : 'failed';
  }
  function installComputerTaskUI({ api, element, busy, hasContext, status, modeChanged, toast, submitted = () => {}, clearOnSubmit = false, limits: readLimits = () => null, initialMode = 'chat', currentStatus = () => '' }) {
    let mode = ['operate', 'open-text', 'observe-text', 'observe-web'].includes(initialMode) ? initialMode : 'chat', active = false, choiceTask = '', settings = null;
    const modeSelect = element('computer-input-mode');
    modeSelect.value = mode;
    const send = element('send-button');
    const hint = element('computer-policy-summary');
    const choices = element('computer-target-choice');
    let questionGeneration = 0, grantQuestion = null, preparedQuestion = null, preparedRequestId = '', sentTask = null;
    // A cleared composer is not a changed task. Bind continuation to the same generation;
    // actual user edits still invalidate it, and never become an answer to the old request.
    const guardedInput = () => element('chat-input').value.trim()
      || (sentTask?.generation === questionGeneration ? sentTask.task : '');
    function restoreEditableTask(task) {
      if (sentTask && !element('chat-input').value.trim()) element('chat-input').value = task;
      sentTask = null;
    }
    function revealSettings() {
      if (element('computer-work-setup')) element('computer-work-setup').open = true;
      const dialog = element('computer-work-settings');
      if (dialog && !dialog.open) dialog.showModal?.();
    }
    function invalidateQuestions() {
      const oldRequest = preparedRequestId; preparedRequestId = ''; preparedQuestion = null;
      if (oldRequest && api.cancelComputerPreparation) void api.cancelComputerPreparation(oldRequest).catch(() => toast('任务取消未确认，请使用立即停止或托盘停止。'));
      questionGeneration++; sentTask = null; grantQuestion = null; choiceTask = ''; choices.hidden = true;
      if (element('computer-question')) element('computer-question').hidden = true;
      if (element('computer-question-grant')) element('computer-question-grant').hidden = true;
      if (element('computer-question-continue')) element('computer-question-continue').hidden = false;
    }
    function showPreparedQuestion(result, task, generation, requestId) {
      const question = result?.question;
      if (result?.code !== 'preparation_question' || !question || question.requestId !== requestId
          || !/^[a-f0-9]{48}$/.test(question.ref) || !Array.isArray(question.choices) || question.choices.length > 300) return false;
      preparedQuestion = { task, generation, requestId, ref: question.ref,
        options: new Map(question.choices.map(row => [row.ref, row])) };
      grantQuestion = null; choiceTask = task;
      choices.replaceChildren(new Option('请选择这次任务的实际应用', ''));
      question.choices.forEach(row => choices.add(new Option(`${row.name} · ${row.windowTitle}`, row.ref)));
      choices.hidden = false; element('computer-question').hidden = false;
      element('computer-question-text').textContent = `${question.message} 本次提问在 ${new Date(question.expiresAtMs).toLocaleTimeString()} 前有效，等待不延长任务。`;
      element('computer-question-grant').hidden = false; element('computer-question-launch').checked = false;
      element('computer-question-launch').disabled = false;
      element('computer-question-authorize').textContent = '按选择核对并继续';
      element('computer-question-continue').hidden = true;
      status('needs_permission', '请回答目标提问；原任务和剩余时限由主进程保存。'); return true;
    }
    function showTaskChoices(result, task) {
      if (!['ambiguous_target', 'ambiguous_app'].includes(result?.code) || !Array.isArray(result.choices)) return false;
      restoreEditableTask(task);
      choices.replaceChildren(new Option('请选择这次任务的窗口', ''));
      result.choices.forEach(row => choices.add(new Option(`${row.name} · ${row.windowTitle}`, row.ref)));
      choices.hidden = false; choiceTask = task; preparedQuestion = null; grantQuestion = null;
      element('computer-question-grant').hidden = true; element('computer-question-continue').hidden = false;
      element('computer-question').hidden = false;
      element('computer-question-text').textContent = '找到多个可能的窗口。选择后任务全额计时开始；未确定前不会执行输入。';
      status('failed', result.error); return true;
    }
    function reportPreparedResult(result, task, generation, requestId) {
      if (generation !== questionGeneration) return;
      if (showPreparedQuestion(result, task, generation, requestId) || showTaskChoices(result, task)) return;
      preparedRequestId = ''; preparedQuestion = null; choiceTask = ''; choices.hidden = true;
      element('computer-question-grant').hidden = true;
      element('computer-question-continue').hidden = true;
      if (result?.needsInformation === true) {
        restoreEditableTask(task);
        element('computer-question').hidden = false;
        element('computer-question-text').textContent = `${result.error || '请补充任务信息。'} 请在下方修改后重新发送；原任务未启动。`;
        status('failed', result.error || '请补充任务信息。'); return;
      }
      element('computer-question').hidden = true;
      if (result?.code === 'browser_cleanup_pending') {
        // A native settlement event can arrive before this older IPC response.
        // Never paint a stale failure/stopping over a known terminal status.
        const nativeStatus = currentStatus();
        status(['stopped', 'uncertain'].includes(nativeStatus) ? nativeStatus : 'stopping',
          ['stopped', 'uncertain'].includes(nativeStatus) ? '浏览器退出状态已更新；本次没有恢复动作或结果预览。'
            : result.error || '正在等待本次浏览器退出；不会开始新任务或自动重试。'); return;
      }
      status(resultStatus(result), result?.text || result?.error || '任务已结束，请核对实际结果。');
      if (result?.ok && !['partial', 'needs_user'].includes(result.outcome) && element('chat-input').value.trim() === task) element('chat-input').value = '';
      sentTask = null;
    }
    async function answerPrepared() {
      const question = preparedQuestion, option = question?.options.get(choices.value);
      if (active || busy() || !question || !option || question.generation !== questionGeneration
          || guardedInput() !== question.task) { toast('请选择当前任务的目标，旧问题不可复用。'); return; }
      const allowLaunch = option.requiresAuthorization && element('computer-question-launch').checked === true;
      if (option.kind === 'installed' && option.requiresAuthorization && !allowLaunch) { toast('若同意未运行时启动，请明确勾选后核对 exe。'); return; }
      active = true; send.disabled = true; modeSelect.disabled = true;
      if (sentTask) element('chat-input').readOnly = true;
      preparedQuestion = null; element('computer-question').hidden = true; choices.hidden = true;
      status(option.requiresAuthorization ? 'authorizing' : 'resolving', '正在核对原任务范围；取消或过期不会重发。');
      try {
        const result = await api.answerComputerPreparation({ requestId: question.requestId, questionRef: question.ref,
          candidateRef: option.ref, task: question.task, allowLaunch: Boolean(allowLaunch) });
        reportPreparedResult(result, question.task, question.generation, question.requestId);
        if (question.generation === questionGeneration) await refresh();
      } catch { if (question.generation === questionGeneration) { invalidateQuestions(); status('uncertain', '任务续接连接中断，请核对实际结果，不要直接重试。'); } }
      finally { active = false; send.disabled = false; modeSelect.disabled = false; element('chat-input').readOnly = false; render(); }
    }
    choices.addEventListener('change', () => {
      if (!preparedQuestion) return;
      const row = preparedQuestion.options.get(choices.value), input = element('computer-question-launch');
      input.disabled = row?.requiresAuthorization === false; if (input.disabled) input.checked = false;
    });
    async function askAuthorization(task, generation) {
      if (mode !== 'operate' || !settings?.recipient || !settings?.model) return false;
      status('resolving', '正在本机查找应用；不会启动、截图或调用模型…');
      const result = await api.computerV2Discover();
      if (generation !== questionGeneration || element('chat-input').value.trim() !== task) return true;
      if (!result?.ok) { status('failed', result?.error || '本机应用查找未完成，请稍后重试。'); return true; }
      const rows = Array.isArray(result.candidates) ? result.candidates : [];
      if (!rows.length) {
        revealSettings();
        status('failed', '没有可靠应用路径；请在高级设置中手动登记 GUI exe。不会猜测路径或用命令启动。'); return true;
      }
      choices.replaceChildren(new Option('请选择要批准的应用', ''));
      rows.forEach(row => choices.add(new Option(`${row.name} · ${row.windowTitle}`, row.ref)));
      grantQuestion = { task, generation, refs: new Map(rows.map(row => [row.ref, row.kind])) };
      choices.hidden = false; choiceTask = task;
      element('computer-question').hidden = false;
      element('computer-question-text').textContent = '这次任务缺少应用授权。请选择实际应用，核对 exe 与截图接收方后批准。候选与确认共用读取起 45 秒期限，过期需重新发送。首次授权不会执行原任务；权限保存后再点“发送并执行”。' + (result.installedUnavailable ? ' 已安装目录未完整读取，不能据此认定应用不存在或目标唯一。' : '');
      element('computer-question-grant').hidden = false;
      element('computer-question-launch').checked = false;
      element('computer-question-continue').hidden = true;
      status('needs_permission', '请选择并核对应用授权。原任务未开始，没有读取画面或输入。');
      return true;
    }
    element('computer-question-authorize')?.addEventListener('click', async () => {
      if (preparedQuestion) return answerPrepared();
      const question = grantQuestion, ref = choices.value;
      if (active || busy() || !question || question.generation !== questionGeneration
          || element('chat-input').value.trim() !== question.task || !question.refs.has(ref)) {
        toast('请先选择当前任务的实际应用；旧提问不能复用。'); return;
      }
      if (question.refs.get(ref) === 'installed' && element('computer-question-launch').checked !== true) {
        toast('该候选没有已核验运行窗口；若允许启动，请明确勾选后核对实际 exe。'); return;
      }
      active = true; send.disabled = true; modeSelect.disabled = true;
      try {
        const result = await api.computerV2Configure(ref, element('computer-question-launch').checked === true, '');
        if (question.generation !== questionGeneration) return;
        invalidateQuestions();
        if (!result?.ok) { status('failed', result?.error || '授权没有保存，请重新发送任务读取候选。'); return; }
        await refresh();
        status('completed', '应用权限已保存，原任务尚未执行。核对输入后点“发送并执行”。');
      } catch { invalidateQuestions(); status('failed', '授权连接中断，原任务没有自动执行，请重新核验。'); }
      finally { active = false; send.disabled = false; modeSelect.disabled = false; render(); }
    });
    function render() {
      send.querySelector('span').textContent = mode === 'observe-web' ? '查看网页' : mode === 'observe-text' ? '选择并查看' : mode === 'open-text' ? '选择文本' : '发送';
      element('chat-input').maxLength = mode !== 'chat' ? 1000 : 8000;
      element('chat-input').placeholder = mode === 'observe-web'
        ? '写想了解什么；另填网址，确认后只看网页当前可见的一张画面'
        : mode === 'observe-text'
        ? '先写想了解什么；选定文本并单独确认后，模型仅看当前可见截图，不输入或保存'
        : mode === 'open-text'
        ? '可填本地打开备注；点“选择文本”后由系统选择并确认，不上传截图或调用模型'
        : mode === 'operate'
        ? '描述你想完成的任务…'
        : '发消息给鲸鱼娘…（Enter 发送，Shift + Enter 换行）';
      element('computer-quick-panel').hidden = mode === 'chat';
      element('computer-web-url-row').hidden = mode !== 'observe-web';
      element('computer-task-instructions').textContent = mode === 'observe-web'
        ? '填写网址与问题后点“查看网页”。先确认仅本机加载，再独立确认当前截图接收方。使用上方步数/时长设置，本批只做单帧回答，不滚动、点击、输入或持续截图。'
        : mode === 'observe-text'
        ? '写清问题后点“选择并查看”。先批准本地打开，再单独批准截图接收方；使用上方步数/时长设置且不重置，打开与两次激活共占 3 步。只看当前可见区域，不滚动、输入、保存或写入聊天/记忆。'
        : mode === 'open-text'
        ? '点下方“选择文本”，再核对系统确认。使用上方步数/时长设置，选择和确认也计时，打开与激活各占一步。新窗口交给你；不截图、不调用模型、不写入聊天或记忆。'
        : '日常任务直接发送；步数与时间在“任务设置”中保存，启动与激活也占预算。仅已批准的应用可启动，保存、发送等仍需本机核对。过程截图不存入聊天或长期记忆。';
      hint.textContent = mode === 'observe-web'
        ? settings?.webReadiness?.available === false ? settings.webReadiness.message
        : '仅精确 HTTPS 静态网页；不使用浏览器登录状态。查询参数、跨域资源、压缩或动态网页可能被拒绝。仍需先启用电脑协助；网页确认不批准其他应用操作。'
        : mode === 'observe-text'
        ? '仅普通 UTF-8 .txt（最多 1 MiB）与唯一已批准的 Notepad++。实际文档/只读状态核验失败就停止；窗口必须保持前台且几何不变。当前可见区域不等于全文；停止不关闭新窗口。'
        : mode === 'open-text'
        ? '仅本地打开 UTF-8 .txt（最多 1 MiB），需唯一已批准的 Notepad++；新窗口交给你，不发送截图、不调用模型。路径保护或完整路径标题核验失败就停止，停止不会关闭已打开窗口。'
        : settings?.taskRouting?.routingEnabled === true
        ? '简单打开网址：本机确认后交给系统默认浏览器，不需要视觉模型。其他应用任务沿用授权与截图接收方设置。'
          + (settings?.semanticBrowserReadiness?.message ? ' ' + settings.semanticBrowserReadiness.message : ' 完整网页控制尚未接入。')
        : settings?.ready
        ? `允许：${settings.apps.map(row => row.name + (row.canLaunch ? '（可启动）' : '（仅运行窗口）')).join('、')} · 截图接收方：${settings.recipient} · ${settings.model}（视觉工具组合未实测）${settings.apps.length >= 2 ? ' · 两应用任务请写明双方名称，先保持各一个窗口打开；开始时另行确认范围。' : ''}`
        : '写任务后在工作区选择并首次批准应用；只有截图接收方仍需先配置。发现应用不代表已授权。';
    }
    async function refresh() {
      if (!api?.computerV2Settings) { modeSelect.disabled = true; return; }
      try { settings = await api.computerV2Settings(); } catch { settings = null; }
      render();
    }
    modeSelect.addEventListener('change', () => {
      if (active) { modeSelect.value = mode; return; }
      invalidateQuestions();
      mode = ['operate', 'open-text', 'observe-text', 'observe-web'].includes(modeSelect.value) ? modeSelect.value : 'chat'; choices.hidden = true;
      if (element('computer-question')) element('computer-question').hidden = true;
      element('computer-web-answer').hidden = true; element('computer-web-answer-text').textContent = '';
      if (mode === 'observe-web') element('computer-observation-details').open = true;
      choiceTask = ''; render(); modeChanged(mode);
    });
    element('configure-computer-app').addEventListener('click', async () => {
      if (active || busy()) return;
      const button = element('configure-computer-app'); button.disabled = true;
      hint.textContent = '正在本机核验运行应用，不读取或上传截图…';
      try {
        const result = await api.computerV2Discover();
        if (!result?.ok) { toast(result?.error || '无法核验运行应用。'); return; }
        const select = element('computer-authorization-app'); select.replaceChildren();
        for (const row of result.candidates || []) select.add(new Option(`${row.name} · ${row.windowTitle}`, row.ref));
        element('computer-authorization-options').hidden = !select.options.length;
        if (!select.options.length) toast('未找到可核验的普通应用；未运行软件可点“登记应用文件”。浏览器、终端和商店启动适配尚不开放。');
        hint.textContent = result.message || '';
      } catch { toast('读取授权候选失败。'); } finally { button.disabled = false; }
    });
    element('approve-computer-app').addEventListener('click', async () => {
      const ref = element('computer-authorization-app').value; if (!ref || active || busy()) return;
      const button = element('approve-computer-app'); button.disabled = true;
      try { const result = await api.computerV2Configure(ref, element('computer-allow-launch').checked === true, element('computer-app-alias').value);
        if (!result?.ok) toast(result?.error || '权限没有保存。');
        else { element('computer-authorization-options').hidden = true; await refresh(); }
      } catch { toast('应用授权失败，未启用自动操作。'); } finally { button.disabled = false; }
    });
    element('register-computer-file').addEventListener('click', async () => {
      if (active || busy()) return;
      const button = element('register-computer-file'); button.disabled = true;
      try {
        const result = await api.computerV2RegisterFile(element('computer-app-alias').value);
        if (!result?.ok) toast(result?.error || '未登记应用。');
        await refresh();
      } catch { toast('应用文件登记失败，没有新增权限。'); }
      finally { button.disabled = false; }
    });
    element('revoke-computer-apps').addEventListener('click', async () => {
      invalidateQuestions();
      element('computer-web-answer').hidden = true; element('computer-web-answer-text').textContent = '';
      try { const result = await api.computerV2Revoke(); if (!result?.ok) toast(result?.error || '撤销失败。');
        choices.hidden = true; choiceTask = ''; await refresh();
      } catch { toast('撤销请求失败，请使用立即停止或托盘停止。'); }
    });
    element('chat-input').addEventListener('input', () => { if (element('chat-input').value.trim() !== choiceTask) {
      invalidateQuestions();
    } });
    async function submit() {
      if (mode === 'chat' || active) return;
      if (busy()) {
        // 幽灵"运行中"状态会让提交静默失败（用户报告的"任务起不来"）：先与主进程对账一次；
        // 主进程说没有活动任务就清掉本地残留状态，然后继续；否则明确告知而不是无声无息。
        try {
          const snapshot = await api.computerAssistStatus?.();
          if (snapshot?.ok && snapshot.status === 'idle' && typeof status === 'function') status('idle', '');
        } catch { /* 对账失败就保持原状，下面仍会给出提示 */ }
        if (busy()) { toast('已有电脑任务在运行或准备；请先点“立即停止”或等它结束，再发送。'); return; }
      }
      if (hasContext()) { toast('电脑任务暂不使用聊天附件或引用，请先移除。'); return; }
      const task = element('chat-input').value.trim() || (mode === 'observe-web' ? '请描述网页当前可见的内容，不要推测全文' : mode === 'observe-text' ? '请描述文本窗口当前可见的内容，不要推测全文' : mode === 'open-text' ? '本地打开选定文本' : ''); if (!task) return;
      if (grantQuestion && grantQuestion.task === task) { toast('请先在提问卡核对应用授权；这一步不会执行任务。'); return; }
      if (preparedQuestion) { toast('请先在工作区回答目标提问；不会创建第二份任务。'); return; }
      const limits = readLimits();
      if (limits !== null && (!Number.isInteger(limits?.maxSteps) || limits.maxSteps < 1 || limits.maxSteps > 40
          || !Number.isInteger(limits?.maxDurationSeconds) || limits.maxDurationSeconds < 1 || limits.maxDurationSeconds > 600)) {
        toast('请填写有效任务上限：1–40 步、1–600 秒；任务未启动。'); return;
      }
      const generation = questionGeneration, inputSnapshot = element('chat-input').value.trim();
      active = true; modeSelect.disabled = true; send.disabled = true;
      try {
        // Immediate local echo, before IPC/model work. It is not an execution or success receipt.
        if (mode === 'operate' || ['open-text', 'observe-text'].includes(mode)
            || /^https:\/\//.test(element('computer-web-url').value.trim()) && element('computer-web-url').value.trim().length <= 2048) submitted(task);
        if (mode === 'operate' && api.prepareComputerTask && !(!choices.hidden && choiceTask === task && choices.value)) {
          if (clearOnSubmit) { sentTask = { task, generation }; element('chat-input').value = ''; element('chat-input').readOnly = true; }
          const bytes = new Uint8Array(24); root.crypto.getRandomValues(bytes);
          preparedRequestId = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
          const requestId = preparedRequestId;
          status('resolving', '正在按任务核对本机目标；尚未启动、截图或输入…');
          const result = await api.prepareComputerTask({ requestId, request: {
            protocolVersion: settings?.taskRouting?.routingEnabled === false ? 2 : 3, mode: 'operate', task, ...limits } });
          reportPreparedResult(result, task, generation, requestId); return;
        }
        const ready = () => mode === 'observe-web' ? settings?.webReady : settings?.ready;
        if (!ready()) { await refresh(); if (!ready()) {
          if (await askAuthorization(task, generation)) return;
          revealSettings();
          toast(mode === 'observe-web' && settings?.webReadiness?.available === false
            ? settings.webReadiness.message : '请先启用电脑协助并配置截图接收方。'); return;
        } }
        if (generation !== questionGeneration || element('chat-input').value.trim() !== inputSnapshot) return;
        if (['open-text', 'observe-text'].includes(mode) && settings.apps.filter(row => row.canOpenText === true).length !== 1) { toast('请先登记并批准唯一的 Notepad++ 应用；文本模式不改用其他编辑器。'); return; }
        const payload = { protocolVersion: 2, mode: 'operate', task, ...limits };
        if (mode === 'observe-web') {
          const url = element('computer-web-url').value.trim();
          if (!/^https:\/\//.test(url) || url.length > 2048) { toast('请填写精确 HTTPS 网页网址。'); return; }
          payload.resource = 'web-page-observe'; payload.url = url;
          element('computer-web-answer').hidden = true; element('computer-web-answer-text').textContent = '';
        }
        else if (mode === 'observe-text') payload.resource = 'text-file-observe';
        else if (mode === 'open-text') payload.resource = 'text-file';
        else if (!choices.hidden && choiceTask === task && choices.value) payload.choiceRef = choices.value;
        status('resolving', '正在本机准备电脑任务…');
        const result = await api.startComputerTask(payload);
        if (generation !== questionGeneration) return;
        if (mode === 'operate' && !preparedRequestId && !result?.uncertain && !result?.cancelled
            && ['target_not_allowed', 'scope_changed', 'not_ready', 'launch_not_allowed'].includes(result?.code)) {
          await refresh(); if (await askAuthorization(task, generation)) return;
        }
        if (mode === 'observe-web' && result?.ok && typeof result.text === 'string') {
          element('computer-web-answer-text').textContent = result.text.slice(0, 12000);
          element('computer-web-answer').hidden = false;
        }
        if (['ambiguous_target', 'ambiguous_app'].includes(result?.code) && Array.isArray(result.choices)) {
          choices.replaceChildren(new Option('请选择这次任务的窗口', ''));
          result.choices.forEach(row => choices.add(new Option(`${row.name} · ${row.windowTitle}`, row.ref)));
          choices.hidden = false; choiceTask = task;
          if (element('computer-question')) {
            grantQuestion = null; element('computer-question-grant').hidden = true;
            element('computer-question-continue').hidden = false;
            element('computer-question').hidden = false;
            element('computer-question-text').textContent = '找到多个可能的目标。你希望操作哪一个？选择后再继续；未确定前不会执行输入。';
          }
          status('failed', result.error); return;
        }
        preparedRequestId = ''; choices.hidden = true; choiceTask = '';
        if (element('computer-question')) element('computer-question').hidden = true;
        status(resultStatus(result), result?.text || result?.error || '任务已结束，请核对目标窗口。');
        if (result?.ok && !['partial', 'needs_user'].includes(result.outcome)
            && element('chat-input').value.trim() === task) element('chat-input').value = '';
      } catch { if (generation === questionGeneration) {
        invalidateQuestions(); status('uncertain', '任务连接中断，结果未核实；请先核对，不要直接重试。');
      } }
      finally { active = false; modeSelect.disabled = false; send.disabled = false; element('chat-input').readOnly = false; render(); }
    }
    render();
    return Object.freeze({ refresh, submit, invalidateQuestions, get mode() { return mode; }, get active() { return active; } });
  }
  root.whaleComputerTaskUI = { installComputerTaskUI };
  if (typeof module === 'object') module.exports = { installComputerTaskUI };
})(typeof window === 'object' ? window : globalThis);
