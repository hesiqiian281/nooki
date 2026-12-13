'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('n1Trial', Object.freeze({
  state: () => ipcRenderer.invoke('n1:state'),
  credential: key => ipcRenderer.invoke('n1:credential', key),
  send: async text => {
    const sourceId = await ipcRenderer.invoke('work:prepare-source', text);
    return ipcRenderer.invoke('n1:send', { sourceId, text });
  },
  copy: text => ipcRenderer.invoke('n1:copy', text),
  chatContextMenu: value => ipcRenderer.invoke('chat:context-menu', value),
  ready: revision => ipcRenderer.send('n1:render-ready', revision),
  quit: () => ipcRenderer.send('n1:quit'),
}));
contextBridge.exposeInMainWorld('readonlyWork', Object.freeze({
  state: () => ipcRenderer.invoke('work:state'),
  approve: id => ipcRenderer.invoke('work:approve', id),
  cancel: id => ipcRenderer.invoke('work:cancel', id),
  onChanged: callback => ipcRenderer.on('work:changed', (_event, state) => callback(state)),
}));
