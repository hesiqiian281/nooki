'use strict';

// Native editing roles operate on the clicked frame, never read the clipboard.
function installEditingMenu(window, Menu) {
  window.webContents.on('context-menu', (_event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    const flags = params.editFlags || {};
    const template = params.isEditable ? [
      { role: 'undo', label: '撤销', enabled: Boolean(flags.canUndo) },
      { role: 'redo', label: '重做', enabled: Boolean(flags.canRedo) },
      { type: 'separator' },
      { role: 'cut', label: '剪切', enabled: Boolean(flags.canCut) },
      { role: 'copy', label: '复制', enabled: Boolean(flags.canCopy) },
      { role: 'paste', label: '粘贴', enabled: Boolean(flags.canPaste) },
      { type: 'separator' }, { role: 'selectAll', label: '全选' },
    ] : [{ role: 'copy', label: '复制' }, { role: 'selectAll', label: '全选' }];
    Menu.buildFromTemplate(template).popup({ window, frame: params.frame });
  });
}

function registerChatMenu(ipcMain, { isTrustedMainFrame, Menu, clipboard, window }) {
  ipcMain.handle('chat:context-menu', async (event, value) => {
    if (!isTrustedMainFrame(event) || !value || typeof value.text !== 'string' || value.text.length > 16000) return '';
    const parent = window();
    if (!parent || parent.isDestroyed() || parent.isVisible?.() === false) return '';
    return new Promise(resolve => {
      let settled = false;
      const finish = action => { if (!settled) { settled = true; resolve(action); } };
      const items = [{ label: '复制消息', click: () => { clipboard.writeText(value.text); finish('copy'); } }];
      if (value.quote === true) items.push({ label: '引用消息', click: () => finish('quote') });
      if(value.reminder===true)items.push({type:'separator'},
        {label:'修改提醒',click:()=>finish('reminder-edit')},
        {label:'取消提醒',click:()=>finish('reminder-cancel')},
        {label:'提醒详情',click:()=>finish('reminder-details')});
      if (value.recall === true) items.push({ type: 'separator' }, {
        label: value.batch === true ? '撤回这批消息' : '撤回', click: () => finish('recall'),
      });
      Menu.buildFromTemplate(items).popup({ window: parent, callback: () => finish('') });
    });
  });
}
module.exports = { installEditingMenu, registerChatMenu };
