(function(root, factory) {
  const value = factory();
  if (typeof module === 'object' && module.exports) module.exports = value;
  else root.whaleMemoryPanel = value.create(root.document, root.whaleApp);
})(globalThis, function() {
  'use strict';
  function create(document, api) {
    const $ = id => document.getElementById(id);
    let hooks, current, editing = '', loading = false, pending = null, quickFilter = 'all';
    const QUICK_FILTER_IDS = [
      ['memory-qf-all', 'all'],
      ['memory-qf-recent7', 'recent_7d'],
      ['memory-qf-l2', 'l2_arc'],
      ['memory-qf-l1', 'l1_core'],
      ['memory-qf-l3', 'l3_milestone'],
    ];
    function syncQuickFilterButtons() {
      for (const [id, key] of QUICK_FILTER_IDS) {
        const el = $(id);
        if (!el) continue;
        const active = quickFilter === key;
        el.classList?.toggle?.('is-active', active);
        el.setAttribute?.('aria-pressed', active ? 'true' : 'false');
      }
    }
    function rowTier(row) {
      if (row?.tier === 'L1_core' || row?.tier === 'L2_arc' || row?.tier === 'L3_milestone') return row.tier;
      if (row?.kind === 'diary' || row?.memory_type === 'diary' || row?.status === 'resolved') return 'L3_milestone';
      if (row?.arc_key || row?.memory_type === 'task' || row?.memory_type === 'event') return 'L2_arc';
      return 'L1_core';
    }
    function status(text) { $('memory-status').textContent = text; }
    function lock(value) {
      loading = value; hooks?.busy(value);
      $('page-memory').querySelectorAll('button, input, select, textarea').forEach(control => {
        if (control.id !== 'memory-back') control.disabled = value;
      });
    }
    function reset(role) {
      current = null; editing = ''; pending = null; quickFilter = 'all';
      syncQuickFilterButtons();
      $('memory-title').textContent = `${role || '当前角色'}的长期记忆`;
      $('memory-text').value = ''; $('memory-save').textContent = '保存为新记忆'; $('memory-edit-cancel').hidden = true;
      if ($('memory-qq-user')) { $('memory-qq-user').value = ''; $('memory-qq-confirm').checked = false; $('memory-qq-status').textContent = ''; }
      for (const id of ['memory-confirmed', 'memory-shared', 'memory-sensitive', 'memory-enabled', 'memory-auto']) $(id).checked = false;
      for (const id of ['memory-facts', 'memory-candidates', 'memory-jobs', 'memory-recall']) $(id).replaceChildren();
      $('memory-recall-status').textContent = '';
    }
    function button(li, text, action) {
      const btn = document.createElement('button'); btn.type = 'button'; btn.className = 'text-button'; btn.textContent = text;
      btn.addEventListener('click', action); li.append(btn);
    }
    function deleteControl(li, row) {
      const owner = hooks.context().personaId, revision = current.revision, factsRevision = current.facts_revision;
      let preview, note, armed = false;
      const valid = () => li.isConnected !== false && owner === hooks.context().personaId
        && current?.revision === revision && current?.facts_revision === factsRevision;
      button(li, '删除', () => {
        if (loading || !valid()) return;
        armed = true;
        if (preview) { preview.hidden = false; note.textContent = ''; return; }
        preview = document.createElement('div'); preview.className = 'memory-delete-confirm';
        const description = document.createElement('p');
        description.textContent = `确认删除这条长期记忆？${row.text}（删除后不再用于召回，失效记录仍可查看。）`;
        preview.append(description);
        button(preview, '确认删除这条', async () => {
          if (!armed || loading) return;
          if (!valid()) { armed = false; note.textContent = '角色或记忆已变化，请刷新后重新核对。'; return; }
          armed = false; note.textContent = '正在删除…';
          const result = await submit({ action: 'delete', id: row.id, confirmed: true });
          if (result?.ok === false && valid()) note.textContent = result.error;
        });
        button(preview, '取消删除', () => { armed = false; preview.hidden = true; });
        note = document.createElement('p'); note.setAttribute?.('role', 'status');
        preview.append(note); li.append(preview);
      });
    }
    function recordedTime(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '未知';
      const date = new Date(value * 1000);
      if (!Number.isFinite(date.getTime()) || date.getFullYear() < 1 || date.getFullYear() > 9999) return '未知';
      const pad = part => String(part).padStart(2, '0');
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
    }
    function item(text, provenance, row = null) {
      const li = document.createElement('li'); const p = document.createElement('p'); p.textContent = text; li.append(p);
      if (provenance) {
        const small = document.createElement('small');
        small.textContent = `来源：${provenance.origin || '旧记录'} · ${provenance.message_id || '用户明确编辑'}\n${provenance.quote || ''}`;
        li.append(small);
      }
      if (row) {
        const dates = document.createElement('small');
        dates.className = 'memory-dates';
        dates.textContent = '记录：' + recordedTime(row.created) + ' · 更新：' + recordedTime(row.updated)
          + ' · 原话来源：' + recordedTime(row.desktop_time?.source_at)
          + (provenance ? ' · 保存/审核：' + recordedTime(provenance.at) : '');
        const note = row.desktop_time_notice || (/今天|明天|后天|昨天|前天/.test(row.text || '')
          ? '相对日期未确认，不可当成今天安排；可修正原话日期。' : '');
        if (note) dates.textContent += '\n' + note;
        li.append(dates);
      }
      return li;
    }
    function render(value) {
      current = value;
        if ($('memory-context-status')) {
          const context = value.cross_channel;
          const reasons = { select_role: '请先选择独立角色。', history_disabled: '聊天记录开关已关闭，无法接续最近对话。',
            not_linked: '尚未绑定本人 QQ，两端最近对话未互通。', upgrade_required: '旧绑定只读；请勾选确认并保存，启用最近对话互通。',
            binding_invalid: '绑定已失效，请重新核对。', route_mismatch: 'QQ 当前默认角色与此角色不同；请在角色与模型中把该私聊绑定到同一个角色。',
            ready: '同角色最近对话已接通，不必先保存为长期记忆。' };
          let note = reasons[context?.reason] || '当前后端尚未提供跨端诊断，请核对测试版与服务版本。';
          if (context?.qq && context?.desktop) {
            note += ` QQ → 桌面可用 ${context.qq.selected} 条，桌面 → QQ 可用 ${context.desktop.selected} 条（最近24小时，最多24条/3000字；更早阶段摘录自新压缩建立，不是完整历史同步）。`;
            if (context.qq.untagged) note += ` ${context.qq.untagged} 条旧QQ记录缺角色标签，未猜测归属。`;
            if (context.qq.other_role) note += ` ${context.qq.other_role} 条QQ记录属于其他角色，未串入。`;
            if (context.qq.excluded) note += ` ${context.qq.excluded} 条因期限、清空屏障或内容边界未纳入。`;
          }
          $('memory-context-status').textContent = note;
        }
      if ($('memory-qq-user')) {
        $('memory-qq-user').value = value.qq_link?.qq_user || '';
        $('memory-qq-confirm').checked = false;
        $('memory-qq-status').textContent = value.qq_link ? '已绑定 QQ ' + value.qq_link.qq_user + (value.qq_link.pool_mode === 'unified-v1' ? '；两端共用当前角色记忆与最近对话。' : '；旧版只读绑定，请勾选确认并保存以启用统一记忆。') : '请绑定本人 QQ，让当前角色在两端共用记忆。';
      }
      $('memory-enabled').checked = Boolean(value.settings?.enabled); $('memory-auto').checked = Boolean(value.settings?.auto_preferences);
      const category = $('memory-category').value, scope = $('memory-scope').value, deleted = $('memory-show-deleted').checked;
      const sourceFilter = String($('memory-source-filter')?.value || 'all');
      const searchQ = String($('memory-fact-search')?.value || '').trim().toLowerCase();
      const nowSec = Date.now() / 1000;
      const matchesQuickFilter = (row) => {
        if (quickFilter === 'all') return true;
        if (row.active === false) return false;
        if (quickFilter === 'recent_7d') {
          return typeof row.created === 'number' && Number.isFinite(row.created) && (nowSec - row.created) <= 7 * 86400;
        }
        const t = rowTier(row);
        if (quickFilter === 'l2_arc') return t === 'L2_arc' && row.status !== 'resolved';
        if (quickFilter === 'l1_core') return t === 'L1_core';
        if (quickFilter === 'l3_milestone') return t === 'L3_milestone';
        return true;
      };
      const filteredFacts = (value.facts || []).filter(row => (deleted || row.active !== false)
        && matchesQuickFilter(row)
        && (category === 'all' || row.memory_type === category)
        && (scope === 'all' || (scope === 'shared' ? !row.persona : row.scope !== 'global' && Boolean(row.persona)))
        && (sourceFilter === 'all'
          || (sourceFilter === 'qq' && row.linked_channel === 'qq')
          || (sourceFilter === 'shared' && !row.persona)
          || (sourceFilter === 'desktop' && row.linked_channel !== 'qq' && Boolean(row.persona)))
        && (!searchQ || String(row.text || '').toLowerCase().includes(searchQ) || String(row.memory_type || '').toLowerCase().includes(searchQ) || String(row.arc_key || '').toLowerCase().includes(searchQ)));
      const isRowPinned = (row) => row.desktop_pinned === true || (row.desktop_pinned === undefined && row.important === true && ['manual', 'confirmed'].includes(row.source));
      filteredFacts.sort((a, b) => Number(isRowPinned(b)) - Number(isRowPinned(a)));
      syncQuickFilterButtons();
      $('memory-facts').replaceChildren(...filteredFacts.map(row => {
        const pinned = isRowPinned(row);
        const tierPrefix = row.tier === 'L2_arc'
          ? (row.status === 'paused' ? '暂歇 L2 · ' : '活跃事项 L2 · ')
          : (row.tier === 'L3_milestone' ? '里程碑 L3 · ' : '');
        const li = item(`${row.linked_channel === 'qq' ? 'QQ 互通 · ' : ''}${row.active === false ? '已失效 · ' : ''}${pinned ? '置顶背景 · ' : ''}${tierPrefix}${row.text} (${row.memory_type || 'fact'} · ${row.persona ? '角色私有' : '共享'})`, row.desktop_provenance, row);
        if (pinned && row.active !== false) li.className = 'is-pinned';
        if (row.editable && row.active !== false) {
          button(li, '修正', () => { editing = row.id; $('memory-text').value = row.text; $('memory-confirmed').checked = false;
            $('memory-save').textContent = '保存修正'; $('memory-edit-cancel').hidden = false; $('memory-text').scrollIntoView({ block: 'center' }); });
          button(li, '归档', () => submit({ action: 'archive', id: row.id, confirmed: true }));
          deleteControl(li, row);
          button(li, pinned ? '取消置顶' : '置顶背景', () => submit({ action: pinned ? 'unpin' : 'pin', id: row.id, confirmed: true }));
          button(li, row.persona ? '明确共享' : '撤销共享', () => submit({ action: row.persona ? 'share' : 'unshare', id: row.id,
            confirmed: $('memory-confirmed').checked, share_confirmed: $('memory-shared').checked }));
        } else if (row.active !== false) { const small = document.createElement('small'); small.textContent = row.linked_channel === 'qq' ? '只读：来自已绑定 QQ 私聊，请在原 QQ 记忆管理入口修改。' : '只读：旧全局记录或其他角色的共享条目'; li.append(small); }
        return li;
      }));
      $('memory-candidates').replaceChildren(...(value.candidates || []).filter(row => row.status === 'pending').map(row => {
        const li = item(`${row.text} · ${row.category} · 模型置信度 ${row.confidence}（非事实证明）`, row.provenance, row);
        button(li, '审核保存', () => submit({ action: 'approve', id: row.id, confirmed: $('memory-confirmed').checked }));
        button(li, '拒绝', () => submit({ action: 'dismiss', id: row.id, confirmed: $('memory-confirmed').checked })); return li;
      }));
      $('memory-jobs').replaceChildren(...(value.jobs || []).map(row => {
        const li = item(`${row.status} · 尝试 ${row.attempts}/2 · ${row.error || ''}`);
        if (['queued', 'running'].includes(row.status)) button(li, '取消生成', () => submit({ action: 'cancel', id: row.id }));
        if (row.status === 'failed' && row.attempts < 2) button(li, '明确重试', () => submit({ action: 'retry', id: row.id })); return li;
      }));
      const recall = value.recall;
      const labels = { identity: '身份', clock: '时间', summary: '摘要', pinned: '置顶背景', related: '相关记忆', behavior: '行为', relation: '关系', stage: '阶段卡', examples: '口吻样例' };
      const statuses = { injected: '已注入', budget: '预算不足，未注入', item_limit: '条数上限，未注入', duplicate: '同文去重，未注入' };
      $('memory-recall-status').textContent = recall ? `系统提示词 ${recall.system_chars || 0}/${recall.system_limit || 20000} 字；实际注入 ${recall.injected_ids?.length || 0} 条，已确认统计 ${recall.used_ids?.length || 0} 条；${recall.usage_status === 'recorded' ? '统计已保存' : '统计未确认或已停用'}。无关排除 ${recall.counts?.irrelevant || 0} 条，排序限额排除 ${recall.counts?.rank_limit || 0} 条。` : '此角色暂无已完成的普通聊天召回记录。';
      $('memory-recall').replaceChildren(...(recall ? [
        ...Object.entries(recall.blocks || {}).map(([key, block]) => item(`${labels[key] || key}：${block.chars}/${block.limit} 字${block.trimmed ? ' · 已裁剪' : ''}`)),
        ...(recall.candidates || []).map(row => item(`${row.id} · ${row.reason === 'explicit_pin' ? '用户明确置顶' : `词项匹配 ${row.matched_count}，覆盖率 ${row.overlap}`} · ${statuses[row.status] || row.status} · ${row.usage === 'changed_or_disabled' ? '生成后内容变化／停用，未强化' : row.usage === 'recorded' ? '已计使用' : '未计使用'} · 来源 ${row.source || '旧记录'} ${row.source_message_id || ''}`)),
      ] : []));
    }
    function renderWorldBrain(wb) {
      const toggle = $('memory-world-brain-toggle');
      const slice = $('memory-world-brain-slice');
      if (!toggle || !slice) return;
      const enabled = wb?.enabled !== false;
      toggle.checked = enabled;
      slice.textContent = wb?.summary_line
        ? `当前切片：${wb.summary_line}`
        : (enabled ? '已开启 · 发送对话时自动带入当前小镇天气与场景' : '已暂停自动同步小镇实况');
    }
    async function refreshWorldBrain(personaId) {
      if (!$('memory-world-brain-toggle') || typeof api?.lifeWorldState !== 'function') return;
      try {
        const res = await api.lifeWorldState(personaId);
        if (res?.ok && res.state?.world_brain) renderWorldBrain(res.state.world_brain);
      } catch { /* ignore */ }
    }
    async function load() {
      if (!hooks || loading || hooks.context().busy) return;
      const context = { ...hooks.context() }; reset(context.name); status('正在读取…'); lock(true);
      try {
        const result = await api.memoryView(context.personaId);
        if (!result?.ok) throw new Error(result?.error || '记忆读取失败');
        if (context.personaId !== hooks.context().personaId) return;
        render(result); status('候选未批准不进入召回；保存需勾选确认，删除在条目旁单独确认。');
        void refreshWorldBrain(context.personaId);
      } catch (error) { status(error.message); }
      finally { lock(false); }
    }
    async function submit(draft) {
      if (!hooks || loading || hooks.context().busy || !current) return;
      const context = { ...hooks.context() };
      // Preserve the exact request after uncertain failure; editing makes a new one.
      const key = JSON.stringify([context.personaId, current.revision, current.facts_revision, draft]);
      if (!pending || pending.key !== key) pending = { key, body: { ...draft, personaId: context.personaId, revision: current.revision, factsRevision: current.facts_revision, requestId: crypto.randomUUID().replaceAll('-', '') } };
      lock(true);
      try {
        const result = await api.memoryMutate(pending.body);
        if (!result?.ok) throw new Error(result?.error || '尚未确认保存，请刷新核对，未自动重试。');
        if (context.personaId !== hooks.context().personaId) return;
        pending = null; editing = ''; $('memory-text').value = ''; $('memory-save').textContent = '保存为新记忆'; $('memory-edit-cancel').hidden = true;
        $('memory-confirmed').checked = false; $('memory-shared').checked = false; $('memory-sensitive').checked = false;
        render(result.view); status(result.note || '操作已保存');
        return result;
      } catch (error) { status(error.message); return { ok: false, error: error.message }; }
      finally { lock(false); }
    }
    $('memory-refresh').addEventListener('click', () => { void load(); });
    $('memory-qq-save')?.addEventListener('click', () => { void submit({ action: 'qq_link', qq_user: $('memory-qq-user').value.trim(), unified: true, confirmed: $('memory-qq-confirm').checked }); });
    $('memory-qq-unlink')?.addEventListener('click', () => { void submit({ action: 'qq_link', qq_user: '', confirmed: $('memory-qq-confirm').checked }); });
    $('memory-settings-save').addEventListener('click', () => { void submit({ action: 'settings', enabled: $('memory-enabled').checked, auto_preferences: $('memory-auto').checked }); });
    $('memory-save').addEventListener('click', () => { void submit({ action: editing ? 'correct' : 'remember', ...(editing ? { id: editing } : {}),
      text: $('memory-text').value, confirmed: $('memory-confirmed').checked, sensitive_confirmed: $('memory-sensitive').checked,
      ...(!editing ? { shared: $('memory-shared').checked, share_confirmed: $('memory-shared').checked } : {}) }); });
    $('memory-edit-cancel').addEventListener('click', () => { editing = ''; $('memory-text').value = ''; $('memory-save').textContent = '保存为新记忆'; $('memory-edit-cancel').hidden = true; });
    for (const id of ['memory-category', 'memory-scope', 'memory-show-deleted']) $(id).addEventListener('change', () => { if (current) render(current); });
    $('memory-source-filter')?.addEventListener('change', () => { if (current) render(current); });
    $('memory-fact-search')?.addEventListener('input', () => { if (current) render(current); });
    for (const [id, key] of QUICK_FILTER_IDS) {
      $(id)?.addEventListener('click', () => {
        quickFilter = key;
        syncQuickFilterButtons();
        if (current) render(current);
      });
    }
    $('memory-world-brain-toggle')?.addEventListener('change', async () => {
      if (!hooks || typeof api?.lifeWorldWorldBrainToggle !== 'function') return;
      const toggle = $('memory-world-brain-toggle');
      const slice = $('memory-world-brain-slice');
      const enabled = Boolean(toggle.checked);
      toggle.disabled = true;
      if (slice) slice.textContent = '正在保存设置…';
      try {
        const res = await api.lifeWorldWorldBrainToggle({ enabled, personaId: hooks.context().personaId });
        if (res?.ok && res.world_brain) {
          renderWorldBrain(res.world_brain);
        } else {
          toggle.checked = !enabled;
          if (slice) slice.textContent = res?.error || '保存失败，请稍后重试。';
        }
      } catch {
        toggle.checked = !enabled;
        if (slice) slice.textContent = '保存失败，请检查本机服务是否在线。';
      } finally {
        toggle.disabled = false;
      }
    });
    return {
      bind(value) { hooks = value; },
      load,
      render,
      reset,
      setQuickFilter(next) {
        quickFilter = QUICK_FILTER_IDS.some(([, k]) => k === next) ? next : 'all';
        syncQuickFilterButtons();
        if (current) render(current);
      },
      getQuickFilter: () => quickFilter,
    };
  }
  return { create };
});
