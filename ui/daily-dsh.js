'use strict';

(() => {
  const ROLE = new Set(['user', 'assistant']);
  const TOOL = Object.freeze({ pending: '待处理', in_progress: '运行中', completed: '已完成', failed: '失败' });
  const TOOL_CATEGORY = Object.freeze({
    read: '读取', edit: '编辑', delete: '删除', move: '移动', search: '搜索', execute: '执行',
    think: '思考类工具', fetch: '获取', switch_mode: '切换模式', other: '其他',
  });
  const TOOL_ORDINAL = /^tool-([1-9][0-9]{0,2})$/;
  const TURN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const FIXTURE_TOOL = 'whale_fixture_probe';
  const FIXTURE_RESULT = 'fixture-ok';
  const TURN = Object.freeze({ running: '进行中', completed: '已完成', cancelled: '已取消', failed: '未确认完成' });
  const PHASE = Object.freeze({
    idle: '就绪', starting: '正在确认或启动 DSH…', active: 'DSH 已连接',
    busy: '等待 DSH 回复…', closing: '正在关闭并保存会话…', failed: '会话未确认结束，请保留记录并退出。',
  });
  const PLUGIN_PHASE = Object.freeze({
    pending: '等待加载', loading: '加载中', active: '已加载', failed: '加载失败', unloading: '卸载中',
  });
  const PLUGIN_MODULE = /^@deepseek-ai\/[a-z0-9]+(?:-[a-z0-9]+)*$/;

  // Narrow reply format: code spans, standalone code fences and inline strong.
  // Everything else, including links, images and raw HTML, stays inert text.
  function appendInline(target, line, literalTag) {
    const tokens = /\\[!-/:-@\x5b-\x60{-~]|\x60+|\*+|_+|<[^<>\r\n]*>|!?\[[^\[\]\r\n]*\]\([^()\r\n]*(?:\([^()\r\n]*\)[^()\r\n]*)*\)/g;
    const tickEnds = new Map(), lastTick = new Map();
    for (const tick of Array.from(line.matchAll(/\x60+/g)).reverse()) {
      const size = tick[0].length;
      if (lastTick.has(size)) tickEnds.set(tick.index, lastTick.get(size));
      lastTick.set(size, tick.index);
    }
    let cursor = 0, strong = null;
    const append = value => { if (value) (strong?.node ?? target).append(value); };
    function appendLiteralBody(tag) {
      const endTag = new RegExp('</' + tag + '\\s*>', 'gi');
      endTag.lastIndex = cursor;
      const closed = endTag.test(line);
      const end = closed ? endTag.lastIndex : line.length;
      append(line.slice(cursor, end));
      cursor = tokens.lastIndex = end;
      return closed ? '' : tag;
    }
    if (literalTag) literalTag = appendLiteralBody(literalTag);
    for (let next; (next = tokens.exec(line)) !== null;) {
      const marker = next[0], offset = next.index;
      append(line.slice(cursor, offset));
      cursor = tokens.lastIndex;
      if (marker[0] === '\\') {
        append(marker.slice(1));
      } else if (marker[0] === '\x60' && tickEnds.has(offset)) {
        const end = tickEnds.get(offset);
        const code = document.createElement('code');
        code.textContent = line.slice(cursor, end);
        (strong?.node ?? target).append(code);
        cursor = tokens.lastIndex = end + marker.length;
      } else if (marker[0] === '<') {
        append(marker);
        const raw = /^<(script|style|pre|code|textarea)(?:\s|>)/i.exec(marker);
        if (raw) literalTag = appendLiteralBody(raw[1].toLowerCase());
      } else if (marker === '**' || marker === '__') {
        const left = line[offset - 1], right = line[cursor];
        const opens = right && !/\s/.test(right) && (marker === '**' || !/[\p{L}\p{N}]/u.test(left ?? ''));
        const closes = left && !/\s/.test(left) && (marker === '**' || !/[\p{L}\p{N}]/u.test(right ?? ''));
        if (strong?.marker === marker && closes) {
          target.append(strong.node);
          strong = null;
        } else if (!strong && opens) {
          strong = { marker, node: document.createElement('strong') };
        } else append(marker);
      } else append(marker);
    }
    append(line.slice(cursor));
    if (strong) target.append(strong.marker, ...strong.node.childNodes);
    return literalTag;
  }

  function renderMessage(message, value) {
    if (message.raw === value) return;
    message.raw = value;
    const { bubble, role } = message;
    const sections = window.whaleChatPresentation?.codeSections;
    if (role !== 'assistant' || typeof sections !== 'function') {
      bubble.textContent = value;
      return;
    }
    const body = document.createDocumentFragment();
    let literalTag = '';
    for (const section of sections(value)) {
      if ('code' in section) {
        const pre = document.createElement('pre'), code = document.createElement('code');
        pre.className = 'daily-dsh-code-block';
        code.textContent = section.code;
        pre.append(code);
        body.append(pre);
      } else {
        for (const line of section.text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
          if (!literalTag && /^(?: {4}| *\t)/.test(line)) body.append(line);
          else literalTag = appendInline(body, line, literalTag);
        }
      }
    }
    bubble.replaceChildren(body);
  }

  function mount(api) {
    const byId = id => document.getElementById(id);
    const history = byId('daily-dsh-history'), historyEmpty = byId('daily-dsh-history-empty');
    const fresh = byId('daily-dsh-new'), quit = byId('daily-dsh-quit'), cancel = byId('daily-dsh-cancel');
    const model = byId('daily-dsh-model'), saveModel = byId('daily-dsh-save-model'), profile = byId('daily-dsh-profile');
    const chooseOfficial = byId('daily-dsh-choose-official'), useLocal = byId('daily-dsh-use-local');
    const profilePath = byId('daily-dsh-profile-path');
    const status = byId('daily-dsh-status'), sessionCaption = byId('daily-dsh-model-caption');
    const settings = byId('daily-dsh-settings'), settingsDialog = byId('daily-dsh-settings-dialog');
    const settingsClose = byId('daily-dsh-settings-close'), settingsStatus = byId('daily-dsh-settings-status');
    const hostPluginNote = byId('daily-dsh-host-plugin-note'), hostPluginList = byId('daily-dsh-host-plugin-list');
    const sessionControls = new Map([
      ['model', [byId('daily-dsh-session-model-label'), byId('daily-dsh-session-model')]],
      ['reasoning_effort', [byId('daily-dsh-session-effort-label'), byId('daily-dsh-session-effort')]],
    ]);
    const form = byId('chat-form'), input = byId('chat-input'), send = byId('send-button');
    const transcript = byId('message-list'), welcome = byId('welcome');
    let snapshot, revision = 0, pending = '', notice = '', slot = null, turn = null, latestStatus = '';
    let historyKey, modelKey, modelDirty = false, cancelRequested = false, quitting = false;
    let hostPluginKey;

    function hasSession() { return Boolean(snapshot?.session?.slot); }
    function busy() { return ['starting', 'busy', 'closing'].includes(snapshot?.phase); }
    function maySend() { return Boolean(snapshot?.selection && !pending && !quitting && !busy() && snapshot.phase !== 'failed'); }

    function historyList() {
      const rows = Array.isArray(snapshot?.history) ? snapshot.history.slice(0, 25) : [];
      const key = JSON.stringify(rows);
      if (key !== historyKey) {
        historyKey = key;
        const nodes = document.createDocumentFragment();
        for (const row of rows) {
          if (typeof row?.slot !== 'string' || !/^[0-9a-f-]{36}$/.test(row.slot)) continue;
          const entry = document.createElement('li'), button = document.createElement('button');
          button.type = 'button';
          button.className = 'window-button';
          button.dataset.slot = row.slot;
          const active = row.status === 'active';
          button.dataset.status = active ? 'active' : 'closed';
          const closedAt = new Date(row.closedAt);
          const date = !active && Number.isFinite(closedAt.getTime()) ? closedAt.toLocaleString() + ' · ' : '';
          button.textContent = (active ? '当前会话' : '已保存') + ' · ' + date + row.slot.slice(0, 8);
          entry.append(button);
          nodes.append(entry);
        }
        history.replaceChildren(nodes);
      }
      historyEmpty.hidden = history.childElementCount !== 0 && !hasSession() && snapshot?.phase !== 'failed';
      historyEmpty.textContent = !snapshot ? '正在读取本地记录…' : snapshot.phase === 'failed' ?
        '会话未确认保存。' : snapshot.phase === 'closing' ? '正在关闭并核实会话保存…' :
          !snapshot.selection ? '请选择 DSH profile 查看本地历史。' : snapshot.phase === 'starting' ?
            '尚未确认当前会话。' : hasSession() ? '当前会话正常关闭后可从此恢复。' :
              '当前 profile 没有可浏览的已保存会话。';
      for (const button of history.querySelectorAll('button')) {
        button.disabled = button.dataset.status === 'active' || !snapshot || !!pending || quitting || busy() ||
          hasSession() || snapshot.phase === 'failed';
        if (button.dataset.slot === (snapshot?.session?.slot ?? slot)) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      }
    }

    function modelList() {
      const choices = Array.isArray(snapshot?.modelChoices) ? snapshot.modelChoices.slice(0, 12) : [];
      const key = JSON.stringify(choices);
      if (key !== modelKey) {
        modelKey = key;
        modelDirty = false;
        model.replaceChildren(...choices.map(row => new Option(row.label, row.id)));
      }
      if (!modelDirty && snapshot?.selection?.model) model.value = snapshot.selection.model;
      const locked = !snapshot || !!pending || quitting || busy() || hasSession() || snapshot.phase === 'failed';
      model.disabled = locked || !model.options.length;
      saveModel.disabled = model.disabled || !model.value || (!!snapshot?.selection && !modelDirty);
      const selected = snapshot?.selection;
      const official = selected?.mode === 'official';
      chooseOfficial.disabled = locked;
      useLocal.hidden = !official;
      useLocal.disabled = locked || !official;
      const defaultModel = choices.find(choice => choice.id === selected?.model)?.label;
      const modelSummary = [defaultModel ? '新会话默认：' + defaultModel : ''];
      profile.textContent = official ? [
        'DeepSeek 官方', ...modelSummary,
        snapshot.authorized ? '已记录用途许可，发送时核验范围' : '已保存路径；发送时另行确认用途和范围',
        '发送会使用获准凭据，把这条消息和当前会话上下文发给官方服务，可能计费',
      ].filter(Boolean).join(' · ') : selected ? [
        '本地模拟', ...modelSummary, snapshot.authorized ? '已确认本地聊天范围' : '首次发送前另行确认用途和范围',
      ].filter(Boolean).join(' · ') : '可保存一个本地模拟模型，也可选择已有的 DeepSeek 官方 profile；保存选择不会授权。';
      profilePath.hidden = !official || typeof selected.profilePath !== 'string';
      profilePath.textContent = profilePath.hidden ? '' : '已记住的 profile：' + selected.profilePath;
      sessionCaption.textContent = !hasSession() && defaultModel ? '新会话默认：' + defaultModel :
        hasSession() && !snapshot.session.options?.some(row => row.id === 'model') ?
          'DSH 未提供当前模型选项。' : '';
    }

    function renderSessionOptions() {
      const options = snapshot?.session?.options;
      const locked = !!pending || quitting || snapshot?.phase !== 'active';
      for (const [id, [label, select]] of sessionControls) {
        const option = Array.isArray(options) && options.find(row => row?.id === id &&
          Array.isArray(row.options) && row.options.length > 0 && row.options.length <= 128);
        label.hidden = !option;
        if (!option) { select.disabled = true; select.dataset.optionsKey = ''; select.replaceChildren(); continue; }
        const key = JSON.stringify([option.options, option.currentValue]);
        if (key !== select.dataset.optionsKey || select.value !== option.currentValue) {
          select.dataset.optionsKey = key;
          const groups = new Map(), nodes = document.createDocumentFragment();
          for (const row of option.options) {
            if (typeof row?.value !== 'string' || typeof row.name !== 'string') continue;
            let parent = nodes;
            if (typeof row.group === 'string' && row.group) {
              if (!groups.has(row.group)) {
                const group = document.createElement('optgroup');
                group.label = row.group;
                groups.set(row.group, group);
                nodes.append(group);
              }
              parent = groups.get(row.group);
            }
            parent.append(new Option(row.name, row.value));
          }
          select.replaceChildren(nodes);
          select.value = option.currentValue;
        }
        select.disabled = locked || select.options.length < 2 || select.selectedIndex < 0;
      }
    }

    function renderHostPluginStatus() {
      const offered = snapshot?.hostPluginStatus;
      const rows = snapshot?.selection && Array.isArray(offered) && offered.length <= 32 ? offered.filter(row =>
        typeof row?.moduleName === 'string' && row.moduleName.length <= 96 && PLUGIN_MODULE.test(row.moduleName) &&
        typeof row.enabled === 'boolean' && (row.fiberPhase === null || Object.hasOwn(PLUGIN_PHASE, row.fiberPhase)))
        .map(({ moduleName, enabled, fiberPhase }) => ({ moduleName, enabled, fiberPhase })) : null;
      const key = JSON.stringify(rows);
      if (key === hostPluginKey) return;
      hostPluginKey = key;
      hostPluginList.replaceChildren(...(rows ?? []).map(row => {
        const item = document.createElement('li');
        const name = document.createElement('code');
        const enabled = document.createElement('span');
        const phase = document.createElement('span');
        name.textContent = row.moduleName;
        enabled.textContent = row.enabled ? '启用' : '停用';
        phase.textContent = row.fiberPhase === null ? '无运行实例' : PLUGIN_PHASE[row.fiberPhase];
        item.dataset.enabled = String(row.enabled);
        item.dataset.phase = row.fiberPhase ?? 'absent';
        item.append(name, enabled, phase);
        return item;
      }));
      hostPluginList.hidden = !rows?.length;
      hostPluginNote.hidden = !hostPluginList.hidden;
      hostPluginNote.textContent = rows ? '当前快照无宿主插件条目。' : '当前没有宿主插件启动快照。';
    }

    function draw() {
      historyList();
      modelList();
      renderSessionOptions();
      renderHostPluginStatus();
      input.disabled = !maySend();
      send.disabled = input.disabled || !input.value.trim();
      cancel.disabled = quitting || cancelRequested || !(['starting', 'busy'].includes(snapshot?.phase) || pending === 'send');
      fresh.disabled = !snapshot || !!pending || quitting || busy() || snapshot.phase === 'failed';
      quit.disabled = !snapshot || quitting;
      settings.disabled = !snapshot || quitting;
      status.textContent = notice || (!snapshot ? '正在读取 DSH 设置…' : !snapshot.selection ?
        '请在 DSH 设置选择默认模型或 DeepSeek 官方 profile。' :
          slot && !hasSession() ? '正在浏览本地历史。发送新消息才会恢复到 DSH。' :
            ((snapshot.phase === 'active' && latestStatus) || PHASE[snapshot.phase] || '未能确认 DSH 状态。'));
      settingsStatus.textContent = settingsDialog.open ? notice : '';
    }

    function applyState(value) {
      if (!value || !Object.hasOwn(PHASE, value.phase)) return;
      snapshot = value;
      revision++;
      if (value.session?.slot && pending === 'send') slot = value.session.slot;
      draw();
    }
    async function refresh() {
      const version = revision;
      const value = await api.state();
      if (version === revision) applyState(value);
    }

    function showMessage(role, text = '') {
      const row = document.createElement('article'), bubble = document.createElement('div');
      row.className = 'message ' + role;
      row.dataset.role = role;
      bubble.className = 'bubble';
      const message = { row, bubble, role, raw: null };
      renderMessage(message, text);
      row.append(bubble);
      if (welcome.parentElement) welcome.hidden = true;
      transcript.append(row);
      while (transcript.querySelectorAll('.message').length > 80) removeMessage(transcript.querySelector('.message'));
      transcript.scrollTop = transcript.scrollHeight;
      return message;
    }

    function clearMessages() {
      transcript.replaceChildren(welcome);
      welcome.hidden = false;
      latestStatus = '';
    }

    function removeMessage(row) {
      const accessory = row.nextElementSibling;
      if (accessory?.matches('.daily-dsh-turn-process, .daily-dsh-turn-status')) accessory.remove();
      row.remove();
    }

    function showTerminalStatus(anchor, phase) {
      if (!anchor.isConnected || (phase !== 'cancelled' && phase !== 'failed')) return;
      const status = document.createElement('span');
      status.className = 'daily-dsh-turn-status';
      status.dataset.status = phase;
      status.textContent = '本轮' + TURN[phase];
      anchor.after(status);
    }

    function setProcessState(process, phase) {
      process.details.dataset.status = phase;
      process.summary.textContent = '回合过程 · ' + TURN[phase] + ' · ' + process.tools.size + ' 项';
      if (phase === 'running') return;
      process.details.open = false;
      for (const tool of process.tools.values()) drawToolRow(tool, phase);
    }

    function makeProcess(anchor, phase, turnId) {
      const details = document.createElement('details'), summary = document.createElement('summary');
      const list = document.createElement('ol');
      details.className = 'daily-dsh-turn-process';
      if (turnId) details.dataset.turnId = turnId;
      list.className = 'daily-dsh-process-list';
      list.setAttribute('aria-label', '本回合的 DSH 工具记录');
      details.open = phase === 'running';
      details.append(summary, list);
      anchor.after(details);
      const process = { details, summary, list, tools: new Map() };
      setProcessState(process, phase);
      return process;
    }

    function isToolUpdate(event) {
      return event?.kind === 'tool' && typeof event.toolCallId === 'string' &&
        TOOL_ORDINAL.test(event.toolCallId) && typeof event.status === 'string' && Object.hasOwn(TOOL, event.status);
    }

    function drawToolRow(tool, phase) {
      const pending = tool.status === 'pending' || tool.status === 'in_progress';
      const status = pending && phase !== 'running' ? '未收到结束状态' : TOOL[tool.status];
      tool.row.textContent = ['DSH 工具调用 ' + tool.number, tool.category && TOOL_CATEGORY[tool.category], tool.name, status]
        .filter(Boolean).join(' · ');
      if (tool.resultText) {
        const result = document.createElement('span');
        result.className = 'daily-dsh-tool-result';
        result.textContent = tool.resultText;
        if (tool.liveOrdinal) result.dataset.toolCallId = tool.liveOrdinal;
        tool.row.append(result);
      }
    }

    function renderToolRow(process, event) {
      let tool = process.tools.get(event.toolCallId);
      if (!tool) {
        if (process.tools.size >= 32) return;
        const row = document.createElement('li');
        row.dataset.kind = 'tool';
        process.list.append(row);
        tool = { row, number: TOOL_ORDINAL.exec(event.toolCallId)[1],
          liveOrdinal: process.details.dataset.turnId ? event.toolCallId : null };
        process.tools.set(event.toolCallId, tool);
      }
      // Mirror the host allowlist for the public category, fixture name and result.
      if (typeof event.category === 'string' && Object.hasOwn(TOOL_CATEGORY, event.category)) {
        tool.category = event.category;
        tool.row.dataset.category = event.category;
      }
      if (event.tool === FIXTURE_TOOL) tool.name = FIXTURE_TOOL;
      tool.status = event.status;
      tool.resultText = event.status === 'completed' && event.tool === FIXTURE_TOOL && event.resultText === FIXTURE_RESULT
        ? FIXTURE_RESULT
        : null;
      tool.row.dataset.status = event.status;
      drawToolRow(tool, process.details.dataset.status);
    }

    function restoreProcess(anchor, processData) {
      if (!processData || !Object.hasOwn(TURN, processData.status) || processData.status === 'running' ||
          !Array.isArray(processData.events) || processData.events.length > 64) return;
      const events = processData.events.filter(isToolUpdate);
      if (!events.length) { showTerminalStatus(anchor, processData.status); return; }
      const process = makeProcess(anchor, processData.status);
      for (const event of events) renderToolRow(process, event);
      setProcessState(process, processData.status);
    }

    function onActivity(event) {
      if (!event || typeof event.kind !== 'string') return;
      if (event.kind === 'lifecycle' || event.kind === 'status') {
        if (typeof event.label === 'string' && event.label) { latestStatus = event.label.slice(0, 160); draw(); }
        return;
      }
      if (event.kind === 'tool-result-revoked') {
        if (typeof event.turnId !== 'string' || !TURN_ID.test(event.turnId) ||
            typeof event.toolCallId !== 'string' || !TOOL_ORDINAL.test(event.toolCallId)) return;
        const tool = turn?.id === event.turnId ? turn.process?.tools.get(event.toolCallId) : null;
        if (tool) tool.resultText = null;
        const fold = '.daily-dsh-turn-process[data-turn-id="' + event.turnId + '"]';
        const result = '.daily-dsh-tool-result[data-tool-call-id="' + event.toolCallId + '"]';
        transcript.querySelector(fold + ' ' + result)?.remove();
        return;
      }
      if (!turn || event.turnId !== turn.id) return;
      if (event.kind === 'output') {
        if (typeof event.text !== 'string' || !event.text) return;
        if (!turn.reply) turn.reply = showMessage('assistant');
        // Keep the original delimiters available when a later delta closes them.
        renderMessage(turn.reply, (turn.reply.raw + event.text).slice(0, 9600));
        transcript.scrollTop = transcript.scrollHeight;
        return;
      }
      if (!isToolUpdate(event)) return;
      if (!turn.process) turn.process = makeProcess(turn.user.row, 'running', turn.id);
      renderToolRow(turn.process, event);
      setProcessState(turn.process, 'running');
    }

    function trimFailure(value) {
      switch (value?.code) {
        case 'dsh_profile_start_declined':
        case 'dsh_consent_declined':
        case 'dsh_scope_declined': return '本次未授权，消息没有发送。';
        case 'dsh_scope_changed':
        case 'dsh_official_scope_changed': return '配置范围已改变，消息没有发送。重新发送时会核验并要求确认。';
        case 'dsh_profile_not_selected': return '还没有可用的 profile。请先选择配置；消息没有发送。';
        case 'dsh_profile_incompatible':
        case 'dsh_official_profile_path':
        case 'dsh_official_profile_manifest':
        case 'dsh_official_profile_patch':
        case 'dsh_official_model_unavailable': return 'DeepSeek 官方 profile 未通过核验。消息没有发送，草稿已保留。';
        case 'dsh_history_unavailable': return '这条本地会话未通过核验。原记录保留，未发送消息。';
        default: return '本轮未确认完成。草稿已保留，没有自动重试。';
      }
    }

    async function perform(kind, action, failureNote) {
      if (pending) return;
      notice = '';
      pending = kind;
      draw();
      try { await action(); }
      catch { notice = failureNote; }
      finally {
        try { await refresh(); } catch { notice ||= '未能读取 DSH 状态。'; }
        pending = '';
        draw();
      }
    }

    settings.addEventListener('click', () => {
      if (settings.disabled || settingsDialog.open) return;
      notice = '';
      settingsDialog.showModal();
      draw();
    });
    settingsClose.addEventListener('click', () => settingsDialog.close());
    settingsDialog.addEventListener('close', () => {
      modelDirty = false;
      notice = '';
      draw();
    });
    for (const [id, [, select]] of sessionControls) {
      select.addEventListener('change', () => {
        if (select.disabled || select.selectedIndex < 0) return;
        const value = select.value;
        void perform('session-option', async () => {
          const changed = await api.setOption(id, value);
          if (changed?.ok !== true) {
            notice = 'DSH 未确认切换；显示最近确认的选项。';
            return;
          }
          notice = (id === 'model' ? '当前会话模型' : '当前会话推理档位') + '已由 DSH 确认切换。';
        }, '未能确认会话选项切换。');
      });
    }
    model.addEventListener('change', () => {
      modelDirty = model.value !== snapshot?.selection?.model;
      notice = '';
      draw();
    });
    saveModel.addEventListener('click', () => {
      if (saveModel.disabled) return;
      const chosen = model.value;
      void perform('save', async () => {
        const value = await api.selectModel(chosen);
        if (value?.ok !== true) throw Error('selection_failed');
        modelDirty = false;
        notice = '已记住 profile 和默认模型。授权范围另行保存。';
      }, '未能保存模型选择。');
    });

    function switchProfile(kind, action) {
      void perform('profile', async () => {
        const value = await action();
        if (value?.ok !== true) {
          switch (value?.code) {
            case 'dsh_profile_choice_cancelled':
            case 'dsh_profile_selection_cancelled':
            case 'dsh_scope_declined':
              notice = '未更改 profile。';
              break;
            case 'dsh_official_model_unavailable':
              notice = '此 profile 没有所支持的 DeepSeek 官方模型。原选择已保留。';
              break;
            case 'dsh_official_profile_path':
            case 'dsh_official_profile_manifest':
            case 'dsh_official_profile_patch':
            case 'dsh_profile_incompatible':
              notice = '此文件夹不是受支持的 DeepSeek 官方 DSH profile。请选择 profile 文件夹，不要选择凭据文件。原选择已保留。';
              break;
            default:
              notice = '未能切换 profile。原选择已保留。';
          }
          return;
        }
        modelDirty = false;
        slot = null;
        clearMessages();
        notice = kind === 'official' ? '已记住 DeepSeek 官方 profile。凭据只在明确发送并通过授权后使用。' :
          '已切回本地模拟。历史仍保存在本机。';
      }, '未能切换 profile。原选择已保留。');
    }
    chooseOfficial.addEventListener('click', () => {
      if (!chooseOfficial.disabled) switchProfile('official', () => api.chooseOfficial());
    });
    useLocal.addEventListener('click', () => {
      if (!useLocal.disabled) switchProfile('local', () => api.useLocal());
    });

    history.addEventListener('click', event => {
      const button = event.target.closest('button[data-slot]');
      if (!button || !history.contains(button) || button.disabled || hasSession()) return;
      const chosen = button.dataset.slot;
      void perform('browse', async () => {
        const value = await api.open(chosen);
        if (value?.ok !== true || !Array.isArray(value.messages)) throw Error('local_history_rejected');
        slot = chosen;
        clearMessages();
        for (const row of value.messages) {
          if (!ROLE.has(row?.role) || typeof row.text !== 'string') continue;
          const message = showMessage(row.role, row.text);
          if (row.role === 'user') restoreProcess(message.row, row.process);
        }
        notice = value.limited ? '已打开本地记录（仅显示最近的部分文本）；未启动 DSH。' :
          '已打开本地记录；未启动 DSH。发送新消息才会恢复会话。';
      }, '不能打开所选本地记录，原记录保留。');
    });

    fresh.addEventListener('click', () => {
      if (fresh.disabled) return;
      void perform('new', async () => {
        const value = await api.newSession();
        if (value?.ok !== true) throw Error('previous_session_close_unconfirmed');
        slot = null;
        clearMessages();
        notice = '新会话已就绪，发送后才启动 DSH。';
      }, '未确认原会话正常关闭。未开始新会话。');
    });

    form.addEventListener('submit', event => {
      event.preventDefault();
      if (!maySend() || !input.value.trim()) return;
      const text = input.value;
      const selected = slot;
      void perform('send', async () => {
        turn = null;
        const sent = { id: crypto.randomUUID(), user: showMessage('user', text), reply: null, process: null };
        let finalState = 'failed';
        turn = sent;
        try {
          const value = await api.send(text, selected, sent.id);
          if (value?.ok !== true) {
            if (['dsh_profile_start_declined', 'dsh_consent_declined', 'dsh_scope_declined', 'dsh_history_unavailable',
              'dsh_scope_changed', 'dsh_official_scope_changed', 'dsh_profile_not_selected', 'dsh_profile_incompatible', 'dsh_official_profile_path',
              'dsh_official_profile_manifest', 'dsh_official_profile_patch', 'dsh_official_model_unavailable'].includes(value?.code)) {
              removeMessage(sent.user.row);
              if (!transcript.querySelector('.message')) welcome.hidden = false;
            } else sent.user.row.dataset.unconfirmed = 'true';
            notice = trimFailure(value);
            return;
          }
          if (input.value === text) input.value = '';
          finalState = value.stopReason === 'cancelled' ? 'cancelled' : 'completed';
          notice = value.stopReason === 'cancelled' ? '本轮已取消。' :
            value.stopReason === 'max_tokens' ? '本轮达到输出上限。' : '';
        } catch {
          sent.user.row.dataset.unconfirmed = 'true';
          throw Error('send_unconfirmed');
        } finally {
          if (sent.process?.details.isConnected) setProcessState(sent.process, finalState);
          else showTerminalStatus(sent.user.row, finalState);
          turn = null;
          cancelRequested = false;
        }
      }, '未确认消息结果。草稿已保留，没有自动重试。');
    });

    input.addEventListener('input', draw);
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !event.isComposing) {
        event.preventDefault();
        if (!send.disabled) form.requestSubmit(send);
      }
    });
    for (const type of ['dragover', 'drop']) document.addEventListener(type, event => event.preventDefault());

    cancel.addEventListener('click', async () => {
      if (cancel.disabled) return;
      const current = turn;
      notice = '正在请求取消…';
      cancelRequested = true;
      draw();
      try {
        const value = await api.cancel();
        if (current === turn) notice = value?.ok ? '已请求取消，正在等 DSH 回执。' : '尚未确认取消请求。';
      } catch {
        if (current === turn) notice = '尚未确认取消请求。';
      } finally { draw(); }
    });
    quit.addEventListener('click', async () => {
      if (quit.disabled) return;
      quitting = true;
      notice = '正在等待应用退出…';
      draw();
      try {
        const value = await api.quit();
        if (value?.ok === false) { quitting = false; notice = '退出未确认，请保留运行记录。'; }
      } catch { quitting = false; notice = '退出未确认，请保留运行记录。'; }
      finally { draw(); }
    });

    byId('chat-subtitle').textContent = 'DSH 日常聊天 · 独立资料';
    const offState = api.onState(applyState);
    const offActivity = api.onActivity(onActivity);
    window.addEventListener('beforeunload', () => { offState(); offActivity(); }, { once: true });
    void refresh().catch(() => { notice = 'DSH 安全入口未就绪，聊天未启动。'; draw(); });
  }

  window.whaleDailyDshUi = Object.freeze({ mount });
})();
