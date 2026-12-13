(function (root) {
  'use strict';
  function installOwnedDraftUI({ api, element, busy = () => false, now = Date.now,
    setTimer = setTimeout, clearTimer = clearTimeout, requestId = () => {
      const bytes = new Uint8Array(24); root.crypto.getRandomValues(bytes);
      return Array.from(bytes, n => n.toString(16).padStart(2, '0')).join('');
    } }) {
    const panel = element('owned-draft-panel'), input = element('owned-draft-text');
    const message = element('owned-draft-message'), summary = element('owned-draft-summary');
    const start = element('owned-draft-start'), apply = element('owned-draft-apply');
    const startModel = element('owned-draft-start-model'), stopModel = element('owned-draft-stop-model'), taskInput = element('owned-draft-task');
    let modelMode = false, modelRunning = false, modelSettling = false, inputRevision = 0, manualInput = false;
    const end = element('owned-draft-end'), reload = element('owned-draft-reload');
    const selectSave = element('owned-draft-select-save'), check = element('owned-draft-check');
    const selectWrite = element('owned-draft-save-file');
    const checkText = element('owned-draft-check-text'), checkMeta = element('owned-draft-check-meta');
    const ack = element('owned-draft-check-ack'), confirmCheck = element('owned-draft-confirm-check'), discardCheck = element('owned-draft-discard-check');
    let draft = null, expiresAtMs = 0, baseline = '', pending = false, creating = false, generation = 0, timer = null, disposed = false;
    let candidate = null, savePending = false, saveGeneration = 0, saveAvailable = true, saveUncertain = false;
    let writeAvailable = true, writeInFlight = false, fileStatus = '';
    const uncertainText = '保存结果不确定；任务已停止，不会自动重试。请核对所选目录：可能已有完整文件或至多 64 KiB 的 .whale-owned-*.tmp 明文临时稿。结束不会删除文件。';
    function clearCheck(notifyHost = false) {
      const needed = Boolean(candidate || savePending), ownRef = draft?.draftRef;
      saveGeneration++; candidate = null; savePending = false; check.hidden = true; checkText.value = ''; checkMeta.textContent = ''; ack.checked = false;
      if (notifyHost && needed && ownRef && api.discardOwnedDraftCheck) {
        void api.discardOwnedDraftCheck({ draftRef: ownRef }).catch(() => {
          if (!disposed && draft?.draftRef === ownRef) { saveUncertain = true; controls(); message.textContent = '检查撤销结果不确定；请结束草稿后再操作，不会自动重试。'; }
        });
      }
      controls();
    }
    function controls() {
      start.disabled = pending || creating || Boolean(draft);
      startModel.disabled = start.disabled || !api.startOwnedModelDraft || !api.generateOwnedDraft;
      taskInput.disabled = creating || Boolean(draft);
      stopModel.disabled = !draft || !modelRunning || !api.stopOwnedDraftGeneration;
      end.disabled = !draft && !creating;
      apply.disabled = pending || modelRunning || modelSettling || !draft || fileStatus === 'uncertain' || input.value === baseline;
      reload.disabled = pending || modelRunning || modelSettling || !draft || fileStatus === 'uncertain';
      input.disabled = !draft || fileStatus === 'uncertain';
      selectSave.disabled = pending || modelRunning || modelSettling || !draft || !saveAvailable || saveUncertain || input.value !== baseline || !api.selectOwnedDraftSave;
      selectWrite.disabled = pending || modelRunning || modelSettling || !draft || !writeAvailable || saveUncertain || input.value !== baseline || !api.selectOwnedDraftWrite || !api.saveOwnedDraftFile;
      confirmCheck.disabled = pending || !candidate || saveUncertain || !ack.checked || input.value !== baseline || now() >= candidate.expiresAtMs;
      discardCheck.disabled = !candidate && !savePending;
      element('owned-draft-max-steps').disabled = creating || Boolean(draft);
      element('owned-draft-max-seconds').disabled = creating || Boolean(draft);
    }
    function clear(text = '临时草稿已结束并清空；没有保存文件。') {
      if (writeInFlight) fileStatus = 'uncertain';
      if (fileStatus === 'uncertain') text = uncertainText;
      else if (fileStatus === 'saved') text = '内存草稿已清空；此前已保存的新文本文件仍保留，结束不会删除文件。';
      writeInFlight = false;
      clearCheck(); savePending = false; saveAvailable = true; saveUncertain = false;
      generation++; clearTimer(timer); timer = null;
      modelMode = false; modelRunning = false; modelSettling = false; manualInput = false; inputRevision++;
      draft = null; baseline = ''; input.value = ''; expiresAtMs = 0; pending = false; creating = false;
      summary.textContent = '本地临时草稿'; message.textContent = text; controls();
    }
    function countdown() {
      if (!draft) return;
      const seconds = Math.max(0, Math.ceil((expiresAtMs - now()) / 1000));
      if (!seconds) { clear('临时草稿已到期清空；没有保存文件。'); return; }
      summary.textContent = `${modelMode ? 'AI 文稿任务' : '本地临时草稿'} · 剩余 ${seconds} 秒 · ${fileStatus === 'saved' ? '曾保存（修改不自动保存）' : fileStatus === 'uncertain' ? '保存结果不确定' : '未保存'}`;
      if (candidate) {
        if (now() >= candidate.expiresAtMs) {
          if (writeInFlight) { fileStatus = 'uncertain'; saveUncertain = true; }
          clearCheck(true); message.textContent = fileStatus === 'uncertain' ? uncertainText : '本次检查候选已到期；没有启动新的文件写入，请重新选位置。';
        }
        else checkMeta.textContent = `位置：${candidate.path}\n版本 ${candidate.version} · ${candidate.utf8Bytes} 字节 · 核对剩余 ${Math.ceil((candidate.expiresAtMs - now()) / 1000)} 秒\n摘要：${candidate.hash}\n${candidate.mode === 'write' ? '将保存新文本，不覆盖；需要本机再次确认，保存计一步。可能残留明文临时稿，不确定时停止并自行核对。' : '仅检查，不保存或覆盖文件。'}`;
      }
    }
    function accept(result) {
      const row = result?.draft;
      if (!result?.ok || !row || row.kind !== 'app-owned-text' || !/^[a-f0-9]{48}$/.test(row.draftRef)
          || !Number.isSafeInteger(row.version) || row.version < 0 || typeof row.text !== 'string' || row.text.length > 65536
          || !Number.isSafeInteger(result.expiresAtMs) || result.expiresAtMs <= now() || result.expiresAtMs > now() + 600000) return false;
      draft = { draftRef: row.draftRef, version: row.version }; baseline = row.text; input.value = row.text;
      if (typeof result.saveAvailable === 'boolean') saveAvailable = result.saveAvailable;
      if (typeof result.writeAvailable === 'boolean') writeAvailable = result.writeAvailable;
      expiresAtMs = result.expiresAtMs; countdown(); return true;
    }
    function watch() {
      clearTimer(timer); if (!draft || disposed) return;
      const seq = generation;
      timer = setTimer(async () => {
        if (seq !== generation || disposed) return;
        countdown(); if (!draft) return;
        try {
          const state = await api.ownedDraftState();
          if (seq !== generation || disposed) return;
          if (!state?.ok || state.active !== true) { if (['saved', 'uncertain'].includes(state?.saveStatus)) fileStatus = state.saveStatus; clear(); return; }
          if (typeof state.saveAvailable === 'boolean') saveAvailable = state.saveAvailable;
          if (typeof state.writeAvailable === 'boolean') writeAvailable = state.writeAvailable;
          modelSettling = state.modelSettling === true;
          if (candidate && !savePending && typeof state.saveState === 'string' && state.saveState !== 'review') {
            clearCheck(); message.textContent = '检查候选已作废；没有保存文件。';
          }
          controls();
          if (modelMode && !pending && !manualInput && input.value === baseline) await syncModelPreview(seq);
        } catch { if (seq === generation) clear('草稿状态连接中断，已清空本地显示；请先核对状态，不会自动重试。'); return; }
        watch();
      }, Math.min(1000, Math.max(1, expiresAtMs - now()))); timer?.unref?.();
    }
    async function syncModelPreview(seq = generation) {
      if (!draft || manualInput || input.value !== baseline) return;
      const revision = inputRevision, ownRef = draft.draftRef;
      try {
        const result = await api.previewOwnedDraft({ draftRef: ownRef });
        if (seq !== generation || revision !== inputRevision || disposed || !draft || manualInput || input.value !== baseline
            || result?.draft?.draftRef !== ownRef || !Number.isSafeInteger(result.draft.version) || result.draft.version < draft.version) return;
        accept(result); modelSettling = result.modelSettling === true; controls();
      } catch { if (seq === generation) message.textContent = '无法同步生成草稿；保留当前输入，请先停止并核对。'; }
    }
    async function stopGenerating() {
      if (!draft || !modelRunning || !api.stopOwnedDraftGeneration) return;
      const seq = generation, ownRef = draft.draftRef;
      clearCheck(true);
      try {
        const result = await api.stopOwnedDraftGeneration({ draftRef: ownRef });
        if (seq !== generation || disposed) return;
        modelSettling = result?.settling === true;
        message.textContent = result?.ok ? '已请求停止生成，保留草稿及你的输入；已发送给服务商的内容无法撤回，结算完成前不能保存。' : '停止结果未确认；请结束任务并核对，不会自动重试。';
      } catch { if (seq === generation) { modelSettling = true; message.textContent = '停止连接中断，结果不确定；请结束任务并核对。'; } }
      controls();
    }
    stopModel.addEventListener('click', stopGenerating);
    async function begin(model = false) {
      if (disposed || pending || draft || creating || busy()) return;
      if (model && (!api.startOwnedModelDraft || !api.generateOwnedDraft || !taskInput.value.trim() || taskInput.value.length > 1000)) {
        message.textContent = '请填写 1–1000 字符的 AI 文稿任务。'; return;
      }
      const maxSteps = Number(element('owned-draft-max-steps').value), maxDurationSeconds = Number(element('owned-draft-max-seconds').value);
      if (!Number.isSafeInteger(maxSteps) || maxSteps < 1 || maxSteps > 40 || !Number.isSafeInteger(maxDurationSeconds)
          || maxDurationSeconds < 1 || maxDurationSeconds > 600) { message.textContent = '请填写 1–40 步和 1–600 秒的上限。'; return; }
      creating = true; pending = true; const seq = ++generation; controls();
      modelMode = model;
      message.textContent = model ? '请核对独立 AI 文稿任务及模型回传确认；不自动保存。' : '请核对本机确认；只创建空白草稿，不调用模型。';
      try {
        const result = await (model ? api.startOwnedModelDraft({ maxSteps, maxDurationSeconds, task: taskInput.value }) : api.startOwnedDraft({ maxSteps, maxDurationSeconds }));
        if (seq !== generation || disposed) return;
        if (!result?.ok || !accept(result)) { clear(result?.status === 'task_limit' ? '本次应用已达 128 次临时任务上限；请先保留需要的内容，再重启应用。'
          : result?.status === 'busy' ? '已有电脑任务或草稿，请先结束。' : '没有创建草稿；确认取消、过期或权限变化。'); return; }
        fileStatus = ''; writeAvailable = result.writeAvailable !== false;
        message.textContent = '正文在任务内存中。“应用修改”不是保存文件；另存新文本需要独立核对与确认，结束不删除已保存文件。';
        panel.open = true; watch();
        if (model) {
          pending = false; creating = false; modelRunning = true; controls();
          const completed = await api.generateOwnedDraft({ draftRef: draft.draftRef });
          if (seq !== generation || disposed || !draft) return;
          modelRunning = false; modelSettling = completed?.settling === true;
          await syncModelPreview(seq);
          if (seq !== generation || disposed) return;
          message.textContent = manualInput || input.value !== baseline ? '生成已停止；保留未应用输入，请等结算后应用修改。'
            : completed?.status === 'completed' ? 'AI 生成完成。请核对全文；另存新文本需要独立选址和写入确认。'
            : '生成已停止或达到期限/预算，保留现有草稿；不自动续写、重试或保存。';
        }
      } catch { if (seq === generation) {
        if (model && draft) { modelRunning = false; modelSettling = true; message.textContent = '生成连接中断，结果不确定；保留输入，请结束任务后核对，不会自动重试。'; }
        else clear('草稿创建连接中断；没有自动重试。');
      } }
      finally { if (seq === generation) { pending = false; creating = false; controls(); } }
    }
    start.addEventListener('click', () => begin(false));
    startModel.addEventListener('click', () => begin(true));
    input.addEventListener('input', () => {
      inputRevision++;
      if (modelMode) manualInput = true;
      if (modelRunning) void stopGenerating();
      if (writeInFlight) { fileStatus = 'uncertain'; saveUncertain = true; }
      clearCheck(true); controls(); message.textContent = fileStatus === 'uncertain' ? uncertainText : '有尚未应用的修改；请在到期前应用。不会自动保存。';
    });
    apply.addEventListener('click', async () => {
      if (!draft || pending || modelRunning || modelSettling || disposed || fileStatus === 'uncertain' || now() >= expiresAtMs) return;
      const submitted = input.value, seq = generation, target = { ...draft };
      pending = true; controls(); message.textContent = '正在校验草稿版本…';
      try {
        const result = await api.editOwnedDraft({ requestId: requestId(), draftRef: target.draftRef,
          expectedVersion: target.version, text: submitted });
        if (seq !== generation || disposed || !draft) return;
        if (result?.ok && result.draft?.draftRef === target.draftRef && Number.isSafeInteger(result.draft.version)
            && result.draft.version >= target.version) {
          draft.version = result.draft.version; baseline = submitted;
          if (input.value === submitted) manualInput = false;
          message.textContent = input.value === submitted ? (fileStatus === 'saved' ? '修改已应用到内存草稿；本次修改未另存，此前已保存文件仍保留。' : '修改已应用到内存草稿；尚未保存文件。') : '先前修改已应用；你继续输入的内容仍未应用。';
        } else message.textContent = result?.status === 'conflict'
          ? '草稿版本发生变化；保留了你的输入，不会覆盖或自动重试。自行复制后可点“重新读取”。'
          : '修改未应用：可能超过 64 KiB、含不支持字符或达到本任务 127 次提交上限。保留输入，请自行复制；不会自动重试。';
      } catch { if (seq === generation) message.textContent = '连接中断，结果不确定；保留输入，请先核对，不要直接重复提交。'; }
      finally { if (seq === generation) { pending = false; controls(); } }
    });
    reload.addEventListener('click', async () => {
      if (!draft || pending || modelRunning || modelSettling || disposed || fileStatus === 'uncertain') return;
      clearCheck(true);
      pending = true; controls(); const seq = generation, ownRef = draft.draftRef, localText = input.value;
      try {
        const result = await api.previewOwnedDraft({ draftRef: ownRef });
        if (seq !== generation || disposed) return;
        if (input.value !== localText) { message.textContent = '重新读取期间你又输入了内容；保留本地输入，没有替换。请自行复制后再重新读取。'; return; }
        if (result?.draft?.draftRef !== ownRef || !accept(result)) { clear(); return; }
        manualInput = false;
        message.textContent = '已重新读取主进程草稿；未应用的本地输入已替换。';
      } catch { if (seq === generation) message.textContent = '无法重新读取；保留输入，请先核对。'; }
      finally { if (seq === generation) { pending = false; controls(); } }
    });
    async function choose(writeMode = false) {
      const chooser = writeMode ? api.selectOwnedDraftWrite : api.selectOwnedDraftSave;
      if (!draft || pending || modelRunning || modelSettling || disposed || !(writeMode ? writeAvailable : saveAvailable) || saveUncertain || input.value !== baseline || !chooser) return;
      clearCheck(); pending = true; savePending = true; controls();
      const seq = generation, saveSeq = saveGeneration, target = { ...draft };
      message.textContent = writeMode ? '请选择新 .txt 文件位置；核对完整正文后还需本机确认写入。' : '请选择新的本地 .txt 位置；只检查，不保存。';
      try {
        const result = await chooser({ draftRef: target.draftRef, expectedVersion: target.version });
        if (seq !== generation || saveSeq !== saveGeneration || disposed || !draft) return;
        const row = result?.draft;
        if (!result?.ok || result.saved !== false || (writeMode && result.mode !== 'write') || (!writeMode && result.mode === 'write') || !row || row.kind !== 'app-owned-text' || row.draftRef !== target.draftRef
            || row.version !== target.version || row.text !== baseline || typeof row.text !== 'string' || row.text.length > 65536
            || !/^[a-f0-9]{64}$/.test(row.textSha256) || !Number.isSafeInteger(row.utf8Bytes) || row.utf8Bytes < 0 || row.utf8Bytes > 65536
            || typeof result.path !== 'string' || result.path.length > 2048 || !/^[a-f0-9]{48}$/.test(result.saveRef)
            || !Number.isSafeInteger(result.expiresAtMs) || result.expiresAtMs <= now()
            || result.expiresAtMs > expiresAtMs || result.expiresAtMs > now() + 60000) {
          message.textContent = '没有建立检查候选：取消、位置不支持、版本变化或检查不可用。没有保存文件。'; return;
        }
        candidate = { saveRef: result.saveRef, path: result.path, version: row.version, expiresAtMs: result.expiresAtMs,
          hash: row.textSha256, utf8Bytes: row.utf8Bytes, mode: writeMode ? 'write' : 'check' };
        confirmCheck.textContent = writeMode ? '确认另存新文本' : '确认检查（不保存）';
        element('owned-draft-ack-text').textContent = writeMode ? '我已核对完整正文与新文件位置；知道接下来会请求真实写盘确认，不覆盖旧文件，异常可能留下临时稿。' : '我已核对完整正文与位置；知道本次不会保存文件';
        checkText.value = row.text; ack.checked = false; check.hidden = false; countdown();
        message.textContent = writeMode ? '请核对完整正文与位置，勾选后确认另存；本机提示默认取消。' : '请滚动核对下方完整正文及位置，勾选后再确认；本次不会保存文件。';
      } catch { if (seq === generation && saveSeq === saveGeneration) { saveUncertain = true; message.textContent = '位置检查连接中断；不要直接重试，请结束草稿后核对。没有保存文件。'; } }
      finally { if (seq === generation) { savePending = false; pending = false; controls(); } }
    }
    selectSave.addEventListener('click', () => choose(false));
    selectWrite.addEventListener('click', () => choose(true));
    ack.addEventListener('change', controls);
    discardCheck.addEventListener('click', () => { if (writeInFlight) { fileStatus = 'uncertain'; saveUncertain = true; } clearCheck(true); message.textContent = fileStatus === 'uncertain' ? uncertainText : '已撤销本次核对；没有启动新的文件写入。'; });
    confirmCheck.addEventListener('click', async () => {
      if (!draft || pending || disposed || !candidate || saveUncertain || !ack.checked || input.value !== baseline || now() >= candidate.expiresAtMs) return;
      const seq = generation, saveSeq = saveGeneration, target = candidate;
      const writeMode = target.mode === 'write';
      if (writeMode && !api.saveOwnedDraftFile) return;
      pending = true; savePending = true; writeInFlight = writeMode; controls();
      message.textContent = writeMode ? '请核对本机写入确认（默认取消）。保存计一步，结果不确定时会停止。' : '请核对本机确认；默认取消，本次不会保存文件。';
      try {
        const method = writeMode ? api.saveOwnedDraftFile : api.confirmOwnedDraftCheck;
        const result = await method({ draftRef: draft.draftRef, saveRef: target.saveRef, expectedVersion: target.version });
        if (seq !== generation || saveSeq !== saveGeneration || disposed) return;
        writeInFlight = false;
        clearCheck();
        if (writeMode) {
          writeAvailable = false;
          if (result?.ok && result.status === 'saved' && result.saved === true && result.textSha256 === target.hash && result.utf8Bytes === target.utf8Bytes) {
            fileStatus = 'saved'; message.textContent = `新文本已保存并回读校验：${target.path}。后续修改不自动保存；结束不会删除文件。`; countdown();
          } else if (result?.status === 'rejected' && result.saved === false) message.textContent = '写入前取消、预算不足或核验失败；没有启动写入。本任务不重试保存，请核对后结束草稿。';
          else { fileStatus = 'uncertain'; saveUncertain = true; message.textContent = uncertainText; }
        } else if (result?.ok && result.status === 'checked' && result.saved === false) {
          saveAvailable = false;
          message.textContent = '检查通过，但没有保存任何文件；本次检查授权已消费，不会留作以后写入。另存需要重新选址并独立确认。';
        } else message.textContent = '确认取消或检查作废；没有保存文件，旧确认不能重试。';
      } catch { if (seq === generation) { clearCheck(); saveUncertain = true; if (writeMode) { fileStatus = 'uncertain'; message.textContent = uncertainText; } else message.textContent = '检查结果不确定；不会自动重试。请结束草稿后再操作，本次检查不写盘。'; } }
      finally { if (seq === generation) { writeInFlight = false; savePending = false; pending = false; countdown(); controls(); } }
    });
    end.addEventListener('click', async () => {
      if (disposed || (!draft && !creating)) return;
      const ownRef = draft?.draftRef || ''; clear('正在结束并清空草稿…'); const seq = generation;
      try { const result = await api.endOwnedDraft({ draftRef: ownRef });
        if (seq === generation) message.textContent = fileStatus === 'uncertain' ? uncertainText : fileStatus === 'saved' ? '内存草稿已清空；已保存文件仍保留。' : result?.ok ? '临时草稿已结束并清空；没有保存文件。' : '未确认结束；本地显示已清空，请核对状态。';
      } catch { if (seq === generation) message.textContent = fileStatus === 'uncertain' ? uncertainText : fileStatus === 'saved' ? '结束请求连接中断；本地显示已清空，已保存文件仍保留，请核对任务状态。' : '结束请求连接中断；本地显示已清空，请核对状态。'; }
    });
    const unsubscribe = api.onOwnedDraftState?.(state => { if (!disposed && state?.active !== true && (draft || creating)) {
      if (['saved', 'uncertain'].includes(state?.saveStatus)) fileStatus = state.saveStatus; clear();
    } });
    controls();
    return Object.freeze({ get active() { return Boolean(draft || creating); },
      dispose() { disposed = true; unsubscribe?.(); clear(''); } });
  }
  root.whaleOwnedDraftUI = { installOwnedDraftUI };
  if (typeof module === 'object') module.exports = { installOwnedDraftUI };
})(typeof window === 'object' ? window : globalThis);
