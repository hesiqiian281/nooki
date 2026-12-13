(function () {
  'use strict';
  const $ = id => document.getElementById(id), api = window.whaleApp;
  const state = { personaId: '', mode: 'hybrid', relationship: null, sources: [], busy: false };
  const requestedTheme = new URLSearchParams(location.search).get('theme');
  const theme = requestedTheme === 'light' || requestedTheme === 'pearl' ? 'light' : 'deepsea';
  document.documentElement.dataset.theme = theme;
  $('management-back').href = '/console?theme=' + theme + '#tab-f_relation';
  $('management-back').addEventListener('click', event => {
    if (window.whaleStageEditor.hasUnsaved() && !confirm('阶段草稿尚未保存，确认返回并放弃草稿吗？')) {
      event.preventDefault(); return;
    }
    window.whaleStageEditor.allowUnloadOnce();
  });
  function announceChange() {
    // Parent verifies origin and source; this never carries or modifies score values.
    window.parent.postMessage({ type: 'whale-management-changed' }, '*');
  }
  function lock(value) {
    state.busy = value;
    for (const id of ['relationship-role', 'relationship-mode', 'relationship-enabled', 'relationship-refresh']) $(id).disabled = value;
  }
  function render(value) {
    state.relationship = value;
    const bond = value?.bond_profile && typeof value.bond_profile === 'object' ? value.bond_profile : null;
    const bondEl = $('relationship-bond'), msEl = $('relationship-milestones');
    if (bondEl) {
      if (bond) {
        const chips = [
          `羁绊：${bond.bond_tier || '初识'}`,
          `熟络 ${bond.familiarity ?? 0}`,
          `默契 ${bond.rapport ?? 0}`,
          `共同经历 ${bond.shared_weight ?? 0}`,
        ];
        if ((bond.repaired_count || 0) > 0) chips.push(`和好修复 ${bond.repaired_count} 次`);
        const nodes = chips.map(txt => { const s = document.createElement('span'); s.className = 'bond-pill'; s.textContent = txt; return s; });
        if ((bond.friction || 0) >= 10) {
          const fw = document.createElement('span'); fw.className = 'bond-pill is-friction';
          fw.textContent = `情绪余波 ${bond.friction}/100` + (bond.friction_note ? `（${bond.friction_note}）` : '');
          const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'bond-mini-btn'; clr.textContent = '化解余波';
          clr.addEventListener('click', async () => {
            if (state.busy) return;
            lock(true);
            try { const r = await api.clearFriction(state.personaId, state.mode); if (r?.relationship) { render(r.relationship); announceChange(); } }
            catch (err) { $('management-status').textContent = err.message; }
            finally { lock(false); }
          });
          fw.append(' ', clr);
          nodes.push(fw);
        }
        bondEl.replaceChildren(...nodes);
      } else bondEl.replaceChildren();
    }
    if (msEl) {
      const ms = Array.isArray(bond?.milestones) ? bond.milestones : [];
      const unlocks = Array.isArray(bond?.unlocked_details) ? bond.unlocked_details : [];
      const nodes = ms.map(m => {
        const chip = document.createElement('span'); chip.className = 'bond-pill is-milestone'; chip.title = m.summary || m.label || '';
        chip.textContent = `${m.label ? m.label + ' · ' : ''}${m.title || ''}`;
        if (m.id) {
          const del = document.createElement('button'); del.type = 'button'; del.className = 'bond-mini-btn'; del.textContent = '×';
          del.title = '移除误记的里程碑';
          del.addEventListener('click', async () => {
            if (state.busy) return;
            lock(true);
            try { const r = await api.deleteMilestone(state.personaId, m.id, state.mode); if (r?.relationship) { render(r.relationship); announceChange(); } }
            catch (err) { $('management-status').textContent = err.message; }
            finally { lock(false); }
          });
          chip.append(' ', del);
        }
        return chip;
      });
      for (const u of unlocks.slice(-4)) {
        const s = document.createElement('span'); s.className = 'bond-pill'; s.textContent = `默契：${u}`; nodes.push(s);
      }
      msEl.replaceChildren(...nodes);
    }
    $('relationship-values').textContent = value
      ? `底层参考：好感 ${value.affection} · 信任 ${value.trust} · 心情 ${value.mood} · 激动 ${value.arousal} · 通用档位：${value.level || '初始关系'}`
      : '暂无关系数据';
    $('relationship-note').textContent = value
      ? [value.stage_profile_enabled ? `阶段：${value.stage_label}（${value.stage_selection === 'auto' ? '自动成长' : '手动固定'}）` : '阶段卡未启用',
        value.stage_reason || '', value.mode === 'work' ? '工作模式不注入或更新关系。' : '',
        !value.enabled ? '养成当前未生效：请检查总开关、角色模式与会话开关。' : '',
        ['ambiguous', 'conflict'].includes(value.migration) ? '旧记录归属冲突，未自动合并。' : ''].filter(Boolean).join(' ')
      : '';
    $('relationship-enabled').checked = value?.tracking_enabled === true;
    window.whaleRelationEvents.render(value);
  }
  async function load() {
    if (state.busy) return;
    lock(true);
    const id = state.personaId, mode = state.mode;
    try {
      const value = await api.history(id, mode);
      state.sources = (value.messages || []).filter(row => row.role === 'user'
        && /^[a-f0-9]{32}$/.test(row.message_id || '') && !row.attachments?.length && !row.quote).slice(-200);
      render(value.relationship); $('management-status').textContent = '已读取当前应用的数据；没有复制或合并 QQ 分数。';
    } catch (error) {
      state.sources = []; render(null); $('management-status').textContent = error.message;
    } finally { lock(false); window.whaleRelationEvents.render(state.relationship); }
  }
  window.whaleRelationEvents.bind({ context: () => state, busy: lock, accept(value) { render(value); announceChange(); } });
  $('relationship-role').addEventListener('change', () => { state.personaId = $('relationship-role').value; void load(); });
  $('relationship-mode').addEventListener('change', () => { state.mode = $('relationship-mode').value; void load(); });
  $('relationship-refresh').addEventListener('click', () => { void load(); });
  $('relationship-enabled').addEventListener('change', async () => {
    if (state.busy) return;
    const enabled = $('relationship-enabled').checked; lock(true);
    try { const value = await api.setRelationTracking(state.personaId, enabled, state.mode); render(value.relationship); announceChange(); }
    catch (error) { render(state.relationship); $('management-status').textContent = error.message; }
    finally { lock(false); window.whaleRelationEvents.render(state.relationship); }
  });
  window.addEventListener('whale-stage-saved', () => { announceChange(); void load(); });
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'whale-theme'
        || !['deepsea', 'light', 'pearl'].includes(event.data.theme)) return;
    // In the app the parent is a file document; never accept remote parents.
    if (!['null', location.origin].includes(event.origin)) return;
    const nextTheme = event.data.theme === 'pearl' ? 'light' : event.data.theme;
    document.documentElement.dataset.theme = nextTheme;
    $('management-back').href = '/console?theme=' + nextTheme + '#tab-f_relation';
  });
  (async () => {
    try {
      const value = await api.personas();
      for (const role of value.personas || []) {
        const option = document.createElement('option'); option.value = role.id; option.textContent = role.name;
        $('relationship-role').append(option);
      }
      const id = new URLSearchParams(location.search).get('persona_id') || '';
      state.personaId = (value.personas || []).some(role => role.id === id) ? id : '';
      $('relationship-role').value = state.personaId;
      await load();
      await window.whaleStageEditor.show(state.personaId);
    } catch (error) { $('management-status').textContent = error.message; }
  })();
})();
