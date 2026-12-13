(function (root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.whaleStageEditor = value.createEditor(root.document, root.whaleApp);
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';
  const clone = value => JSON.parse(JSON.stringify(value));
  const keys = ['low', 'medium', 'high'];
  const situations = ['daily', 'help', 'low_mood', 'disagreement'];
  const fields = ['tone', 'closeness', 'initiative', 'address', 'emotion'];
  function createModel(api, confirm = () => true) {
    const state = { roleId: '', name: '', revision: '', draft: null, saved: null, dirty: false,
      busy: false, tab: 'low', warnings: [], unsupported: false, preview: null };
    function accept(value) {
      state.roleId = value.persona_id;
      state.name = value.persona_name;
      state.revision = value.revision;
      state.draft = clone(value.profile);
      state.saved = clone(value.profile);
      state.warnings = value.warnings || [];
      state.unsupported = value.unsupported === true;
      state.dirty = false;
      state.preview = null;
    }
    async function run(fn) {
      if (state.busy) return false;
      state.busy = true;
      try { return await fn(); } finally { state.busy = false; }
    }
    function requireOk(value) {
      if (!value?.ok) throw new Error(value?.error || '操作未完成，请检查连接后重试。');
      return value;
    }
    return { state,
      async load(roleId, force = false) {
        if (state.busy || (state.dirty && !confirm('切换或重新加载会放弃未保存的阶段草稿，继续吗？'))) return false;
        if (state.roleId === roleId && !force) return true;
        return run(async () => { accept(requireOk(await api.stageProfile(roleId))); return true; });
      },
      edit(profile) {
        if (state.busy || !state.draft) return false;
        state.draft = clone(profile);
        state.dirty = JSON.stringify(state.draft) !== JSON.stringify(state.saved);
        state.preview = null;
        return true;
      },
      async save() {
        if (!state.draft) return false;
        if (state.unsupported && !confirm('已有配置格式不受支持。请先导出备份；确认保存草稿替换它吗？未来版本仍会被服务端拒绝覆盖。')) return false;
        return run(async () => {
          accept(requireOk(await api.saveStageProfile({ personaId: state.roleId,
            profile: clone(state.draft), revision: state.revision })));
          return true;
        });
      },
      async preview(mode) {
        if (!state.draft) return false;
        return run(async () => {
          state.preview = requireOk(await api.previewStageProfile({ personaId: state.roleId,
            profile: clone(state.draft), stage: state.tab, mode }));
          return true;
        });
      },
      async fill(kind) {
        if (!state.draft || (state.dirty && !confirm('这会替换当前未保存的草稿，继续吗？'))) return false;
        return run(async () => {
          const result = kind === 'import' ? await api.importStageProfile() : await api.stageExample();
          if (result?.canceled) return false;
          state.draft = clone(requireOk(result).profile);
          state.dirty = true;
          state.preview = null;
          return true;
        });
      },
      async export() {
        if (!state.roleId || (state.dirty && !confirm('导出的是已保存配置，不包含当前草稿。继续吗？'))) return false;
        return run(async () => {
          const value = await api.exportStageProfile(state.roleId);
          if (value?.canceled) return false;
          requireOk(value);
          return true;
        });
      },
    };
  }

  function createEditor(document, api) {
    const $ = id => document.getElementById(id);
    const model = createModel(api, message => globalThis.confirm(message));
    let roles = [];
    let rolesBusy = false;
    const controls = () => $('stage-profile-editor').querySelectorAll('input, textarea, select, button');
    function status(message, error = false) {
      $('stage-editor-status').textContent = message;
      $('stage-editor-status').classList.toggle('error', error);
    }
    function updateMeta() {
      const state = model.state;
      globalThis.parent?.postMessage({ type: 'whale-management-dirty', dirty: state.dirty }, '*');
      controls().forEach(control => { control.disabled = state.busy || rolesBusy || (!state.draft && control.id !== 'stage-role'); });
      $('stage-save').disabled = state.busy || rolesBusy || !state.draft || !state.dirty;
      $('stage-import').disabled = state.busy || rolesBusy || !state.draft;
      $('stage-editor-dirty').textContent = state.dirty ? '草稿未保存' : state.draft ? '已加载保存版本' : '请选择角色';
      $('stage-editor-warnings').textContent = state.warnings.join('\n');
      $('stage-editor-warnings').hidden = !state.warnings.length;
      $('stage-preview-output').hidden = !state.preview;
      if (state.preview) {
        $('stage-preview-note').textContent = state.preview.note;
        $('stage-preview-text').textContent = state.preview.combined;
      }
    }
    function paint() {
      const state = model.state;
      $('stage-role').value = state.roleId;
      if (state.draft) {
        $('stage-enabled').checked = state.draft.enabled;
        $('stage-style').value = state.draft.style_id;
        $('stage-kind').value = state.draft.relationship_kind;
        $('stage-active').value = state.draft.active_stage;
        $('stage-selection').value = state.draft.selection || 'manual';
        const defaults = { medium_enter: 10, medium_exit: 0, high_enter: 65, high_exit: 55, trust_enter: 35, trust_exit: 25, turns: 3 };
        for (const key of Object.keys(defaults)) $(`stage-rule-${key}`).value = (state.draft.growth_rules || defaults)[key];
        const card = state.draft.stages[state.tab];
        for (const field of fields) $(`stage-${field}`).value = card[field] || '';
        $('stage-boundaries').value = (card.boundaries || []).join('\n');
        for (const situation of situations) {
          const example = card.examples.find(row => row.situation === situation);
          $(`stage-example-${situation}-user`).value = example?.user || '';
          $(`stage-example-${situation}-her`).value = example?.her || '';
        }
      }
      $('stage-editor-fields').querySelectorAll('[data-stage-tab]').forEach(button => {
        button.setAttribute('aria-selected', String(button.dataset.stageTab === state.tab));
        button.tabIndex = button.dataset.stageTab === state.tab ? 0 : -1;
        button.classList.toggle('active', button.dataset.stageTab === state.tab);
      });
      $('stage-card-heading').textContent = ({ low: '低阶段', medium: '中阶段', high: '高阶段' })[state.tab];
      updateMeta();
    }
    function collect() {
      if (!model.state.draft || model.state.busy) return;
      const profile = clone(model.state.draft);
      profile.enabled = $('stage-enabled').checked;
      profile.style_id = $('stage-style').value;
      profile.relationship_kind = $('stage-kind').value;
      profile.active_stage = $('stage-active').value;
      profile.selection = $('stage-selection').value;
      profile.growth_rules = Object.fromEntries(['medium_enter', 'medium_exit', 'high_enter', 'high_exit', 'trust_enter', 'trust_exit', 'turns'].map(key => [key, Number($(`stage-rule-${key}`).value)]));
      const card = profile.stages[model.state.tab];
      for (const field of fields) card[field] = $(`stage-${field}`).value;
      card.boundaries = $('stage-boundaries').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
      card.examples = situations.map(situation => ({ situation,
        user: $(`stage-example-${situation}-user`).value,
        her: $(`stage-example-${situation}-her`).value,
      })).filter(row => row.user || row.her);
      model.edit(profile);
      updateMeta();
      status('草稿不会改变聊天。保存并启用后，后续桌面回复才使用指定的自动／固定规则。');
    }
    async function action(fn, message) {
      if (model.state.busy || rolesBusy) return;
      const pending = fn();
      updateMeta();
      try { if (await pending) status(message); }
      catch (error) { status(error.message, true); }
      finally { paint(); }
    }
    $('stage-role').addEventListener('change', () => { void action(() => model.load($('stage-role').value), '角色配置已加载。'); });
    $('stage-editor-fields').addEventListener('input', collect);
    $('stage-editor-fields').addEventListener('change', collect);
    $('stage-editor-fields').querySelectorAll('[data-stage-tab]').forEach(button => {
      button.addEventListener('keydown', event => {
        const tabs = Array.from($('stage-editor-fields').querySelectorAll('[data-stage-tab]'));
        let index = tabs.indexOf(button);
        if (event.key === 'ArrowRight') index = (index + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') index = (index + tabs.length - 1) % tabs.length;
        else if (event.key === 'Home') index = 0;
        else if (event.key === 'End') index = tabs.length - 1;
        else return;
        if (model.state.busy || !model.state.draft) return;
        event.preventDefault(); tabs[index].click(); tabs[index].focus();
      });
      button.addEventListener('click', () => {
        if (model.state.busy || !model.state.draft) return;
        model.state.tab = button.dataset.stageTab;
        model.state.preview = null;
        paint();
      });
    });
    $('stage-save').addEventListener('click', () => { void action(async () => {
      const saved = await model.save();
      if (saved) globalThis.dispatchEvent(new CustomEvent('whale-stage-saved', { detail: { personaId: model.state.roleId } }));
      return saved;
    }, '已保存。基础人设、聊天历史和关系数值没有改写。'); });
    $('stage-cancel').addEventListener('click', () => { void action(() => model.load(model.state.roleId, true), '已重载保存版本。'); });
    $('stage-preview').addEventListener('click', () => { void action(() => model.preview($('stage-preview-mode').value), '本地规则预览完成，未调用模型。'); });
    $('stage-example').addEventListener('click', () => { void action(() => model.fill('example'), '示例已填入草稿，仍为关闭状态；请按原角色修改后再保存。'); });
    $('stage-import').addEventListener('click', () => { void action(() => model.fill('import'), '已导入草稿；尚未保存或影响聊天。'); });
    $('stage-export').addEventListener('click', () => { void action(() => model.export(), '已导出保存版本。'); });
    paint();
    let explicitUnload = false;
    globalThis.addEventListener?.('beforeunload', event => {
      // Embedded navigation is confirmed by the parent or the back-link handler.
      // A second browser prompt can silently block Electron iframe navigation.
      if (model.state.dirty && !explicitUnload && globalThis.parent === globalThis) {
        event.preventDefault(); event.returnValue = '';
      }
    });
    return {
      hasUnsaved() { return model.state.dirty; },
      allowUnloadOnce() { explicitUnload = true; },
      async show(preferredId) {
        if (rolesBusy || model.state.busy) return;
        rolesBusy = true;
        updateMeta();
        try {
          const value = await api.personas();
          if (!value?.ok) throw new Error(value?.error || '角色列表暂时无法读取。');
          roles = (value.personas || []).filter(role => /^p_[a-f0-9]{8}$/.test(role.id));
          const choices = [ { id: '', name: '请选择角色' }, ...roles ];
          $('stage-role').replaceChildren(...choices.map(role => {
            const option = document.createElement('option');
            option.value = role.id;
            option.textContent = role.name;
            return option;
          }));
          if (model.state.draft) { paint(); return; } // Preserve a draft when navigating away/back.
          const id = roles.some(role => role.id === preferredId) ? preferredId : roles[0]?.id;
          if (id) {
            rolesBusy = false;
            await action(() => model.load(id), '角色阶段配置已加载；编辑与聊天选角互不影响。');
          } else status('还没有独立角色，请先在控制台创建人设。');
        } catch (error) { status(error.message, true); }
        finally { rolesBusy = false; updateMeta(); }
      },
    };
  }
  return { createModel, createEditor };
});
