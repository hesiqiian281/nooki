'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('n1Trial', Object.freeze({
  state: () => ipcRenderer.invoke('n1:state'),
  credential: key => ipcRenderer.invoke('n1:credential', key),
  send: text => ipcRenderer.invoke('n1:send', text),
  copy: text => ipcRenderer.invoke('n1:copy', text),
  chatContextMenu: value => ipcRenderer.invoke('chat:context-menu', value),
  ready: revision => ipcRenderer.send('n1:render-ready', revision),
  quit: () => ipcRenderer.send('n1:quit'),
}));
