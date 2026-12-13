'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// No arbitrary channel, path, executable, approval boolean or Node object.
contextBridge.exposeInMainWorld('ownedProjectRead', Object.freeze({
  state: () => ipcRenderer.invoke('project-read-owned:state', {}),
  action: (documentRef, operation, args = {}) => ipcRenderer.invoke('project-read-owned:action', { documentRef, operation, arguments: args }),
}));
