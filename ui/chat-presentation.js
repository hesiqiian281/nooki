'use strict';
(function (root) {
  function memoryNotice(value) {
    return typeof value === 'string' && (value === 'legacy' || value === 'chat:failed'
      || /^(remember|correct|delete):(ok|replayed|failed)$/.test(value)) ? value : '';
  }
  function renderMemoryNotice(document, row, text, value, time) {
    const notice = memoryNotice(value);
    const [action, status] = notice.split(':');
    const confirmations = { remember: '好，这件事记住了。', correct: '好，这条记忆已更新。', delete: '好，这条记忆已忘记。' };
    row.className = 'message memory-notice';
    row.setAttribute('role', 'status');
    const body = document.createElement(status === 'ok' || status === 'replayed' ? 'div' : 'span');
    if (status === 'ok' || status === 'replayed') {
      body.className = 'bubble memory-confirmation';
      const confirmation = document.createElement('p');
      confirmation.className = 'bubble-text';
      confirmation.textContent = status === 'ok' ? confirmations[action] : '这次记忆操作此前已完成，请以记忆面板为准。';
      const detail = document.createElement('span');
      detail.className = 'memory-confirmation-detail';
      detail.textContent = status === 'ok' ? '主机确认 · 仅此会话' : '主机回执 · 未再次执行';
      body.append(confirmation, detail);
    } else body.textContent = String(text || '');
    const timestamp = document.createElement('time');
    timestamp.className = 'message-time';
    renderTime(timestamp, time);
    row.append(body, timestamp);
  }
  function renderTime(element, value) {
    element.textContent = typeof value === 'string' ? value : value.label;
    element.title = typeof value === 'string' ? value : value.full;
    element.dateTime = typeof value === 'string' ? '' : value.iso;
  }
  function replyParts(text, parts) {
    const original = String(text || '');
    if (!Array.isArray(parts) || parts.length < 2 || parts.length > 3
        || parts.some(part => typeof part !== 'string' || !part.trim())
        || (parts.join('\n\n') !== original.trim() && parts.join('') !== original.trim())) return [original];
    return parts.slice();
  }
  // Only standalone fences define code ranges. The bubble retains literal
  // original text for its context menu, including malformed inline fences.
  // Dedicated copy buttons belong to code blocks; never repair indentation.
  function copyButton(document, label, value, copy) {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
    button.addEventListener('click', async event => {
      event.stopPropagation();
      if (button.disabled) return;
      button.disabled = true;
      try { await copy(value); button.textContent = '已复制'; }
      catch { button.textContent = '复制失败，请重试'; }
      finally { button.disabled = false; }
    });
    return button;
  }
  function codeSections(text) {
    const sections = []; let plain = '', code = '', fence = '', language = '';
    for (const line of String(text || '').match(/[^\n]*\n|[^\n]+$/g) || []) {
      const value = line.replace(/\r?\n$/, '');
      if (fence) {
        const close = value.match(/^[ \t]*(`{3,}|~{3,})[ \t]*$/);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length) {
          sections.push({ code, language }); code = ''; fence = '';
        } else code += line;
      } else {
        const open = value.match(/^[ \t]*(`{3,}|~{3,})([^\r\n]*)$/);
        if (open && !(open[1][0] === '`' && open[2].includes('`'))) {
          if (plain) sections.push({ text: plain });
          plain = ''; fence = open[1];
          const name = open[2].trim().split(/\s/)[0];
          language = /^[a-zA-Z0-9_+#.-]{1,32}$/.test(name) ? name : '代码';
        } else plain += line;
      }
    }
    if (fence) sections.push({ code, language });
    if (plain) sections.push({ text: plain });
    return sections;
  }
  function userGroups(text, parts, attachments = []) {
    if (!Array.isArray(parts) || parts.length < 2 || parts.length > 8 || parts.some(p => !p || typeof p !== 'object' || Array.isArray(p))) return null;
    const seen = { images: [], files: [] };
    for (const part of parts) {
      if (Object.keys(part).length !== 3 || typeof part.text !== 'string' || part.text !== part.text.trim()) return null;
      for (const name of ['images', 'files']) {
        if (!Array.isArray(part[name]) || part[name].length > 8 || part[name].some(n => !Number.isSafeInteger(n) || n < 0 || n >= 8)) return null;
        seen[name].push(...part[name]);
      }
      if (!part.text && !part.images.length && !part.files.length) return null;
    }
    const images = attachments.filter(a => a.kind === 'image' || a.data_url || a.media_id);
    const files = attachments.filter(a => a.attachment_id);
    for (const [name, values] of [['images', images], ['files', files]]) {
      if (seen[name].length !== values.length || seen[name].slice().sort((a, b) => a - b).some((n, i) => n !== i)) return null;
    }
    const joined = parts.map(p => p.text).filter(Boolean).join('\n\n');
    const placeholder = !joined && (text === '（发来图片）' || /^（发送了 [1-8] 个附件）$/.test(text));
    if (joined !== String(text || '').trim() && !placeholder) return null;
    return parts.map(p => ({ text: p.text, attachments: [...p.images.map(i => images[i]), ...p.files.map(i => files[i])] }));
  }
  function renderText(document, firstBubble, text, parts, user = false,
    copy = value => root.navigator.clipboard.writeText(value), attachments = []) {
    const groups = user && userGroups(text, parts, attachments);
    const userParts = user && Array.isArray(parts) && parts.length >= 2 && parts.length <= 8
      && parts.every(p => typeof p === 'string' && p && p === p.trim()) && parts.join('\n\n') === String(text || '').trim();
    const hasCode = !user && codeSections(text).some(section => 'code' in section);
    return (hasCode ? [String(text || '')] : groups ? groups.map(p => p.text) : userParts ? parts : replyParts(text, parts)).map((part, index) => {
      const bubble = index === 0 ? firstBubble : document.createElement('div');
      if (index !== 0) bubble.className = 'bubble';
      const body = document.createElement('div');
      body.className = 'bubble-text';
      bubble.chatText = part;
      const plainMultiline = !user && !hasCode && /[\r\n]/.test(part);
      if (plainMultiline) {
        const original = document.createElement('pre'); original.className = 'chat-plain-original';
        original.textContent = part; body.append(original);
      } else if (!hasCode) body.textContent = part;
      else for (const section of codeSections(part)) {
        if ('text' in section) {
          const prose = document.createElement('span'); prose.textContent = section.text; body.append(prose);
          continue;
        }
        const block = document.createElement('div'); block.className = 'chat-code-block';
        const header = document.createElement('div'); header.className = 'chat-code-header';
        const label = document.createElement('span'); label.textContent = section.language;
        const button = copyButton(document, '复制代码', section.code, copy);
        const pre = document.createElement('pre'), code = document.createElement('code');
        code.textContent = section.code; pre.append(code); header.append(label, button); block.append(header, pre); body.append(block);
      }
      if (part) bubble.append(body);
      return bubble;
    });
  }
  function renderWebLookup(document, receipt) {
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)
        || typeof receipt.summary !== 'string' || receipt.summary.length < 1 || receipt.summary.length > 100
        || typeof receipt.detail !== 'string' || receipt.detail.length < 1 || receipt.detail.length > 6000) return null;
    const details = document.createElement('details');
    details.className = 'web-lookup-details';
    const summary = document.createElement('summary');
    summary.textContent = receipt.summary;
    const body = document.createElement('pre');
    body.textContent = receipt.detail;
    details.append(summary, body);
    return details;
  }
  const PROTOCOL_CODES = new Set(['ok','completion_missing','completion_invalid','completion_length','completion_filter',
    'completion_unknown','completion_empty','completion_whitespace','completion_type','raw_type','raw_limit','json_syntax','json_depth',
    'duplicate_field','json_number','envelope_shape','version','reply_invalid','memory_shape','mixed_operations','action_unavailable',
    'action_invalid','sticker_unavailable','sticker_invalid','legacy_controls','memory_validation']);
  function replyProtocol(value) {
    const required=['schema','protocol','phase','code','finish_reason','content_state','has_reasoning','content_chars'];
    const optional=['json_offset','json_line','json_column','field','kind'];
    if (!value || typeof value!=='object' || Array.isArray(value) || !required.every(k=>Object.hasOwn(value,k))
      || Object.keys(value).some(k=>!required.includes(k)&&!optional.includes(k)) || value.schema!==1 || value.protocol!==2
      || !['completion','decode','schema','memory','accepted'].includes(value.phase) || !PROTOCOL_CODES.has(value.code)
      || !['stop','length','filter','unknown','unobserved'].includes(value.finish_reason)
      || !['empty','whitespace','type','nonempty'].includes(value.content_state) || typeof value.has_reasoning!=='boolean'
      || !Number.isSafeInteger(value.content_chars) || value.content_chars<0 || value.content_chars>1000000)return null;
    for(const k of ['json_offset','json_line','json_column'])if(k in value && (!Number.isSafeInteger(value[k])||value[k]<0||value[k]>14001))return null;
    if('field' in value && !['unknown','raw','reply','memory.source_id','memory.quote','memory.text','memory.target_id','memory.question'].includes(value.field))return null;
    if('kind' in value && !['unknown','type','length','empty','control','syntax','duplicate','number'].includes(value.kind))return null;
    return Object.fromEntries([...required,...optional].filter(k=>Object.hasOwn(value,k)).map(k=>[k,value[k]]));
  }
  function renderReplyProtocol(document,value) {
    const receipt=replyProtocol(value);if(!receipt || receipt.code==='ok')return null;
    const details=document.createElement('details');details.className='chat-web-lookup reply-protocol-diagnostic';details.open=false;
    const summary=document.createElement('summary');summary.textContent='回复格式诊断';
    const note=document.createElement('p');note.textContent='仅含完成状态、格式分类和数值位置；不含回复正文、凭据或思考正文。';
    const pre=document.createElement('pre');pre.textContent=JSON.stringify(receipt,null,2);details.append(summary,note,pre);return details;
  }
  const api = Object.freeze({ replyParts, renderText, codeSections, userGroups, memoryNotice, renderMemoryNotice, renderTime, renderWebLookup, replyProtocol, renderReplyProtocol });
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.whaleChatPresentation = api;
})(typeof window !== 'undefined' ? window : globalThis);
