'use strict';
const { contextBridge, ipcRenderer } = require('electron');
// Receive-only decoration bridge: no invoke/send and no application's preload.
contextBridge.exposeInMainWorld('whaleDecoration', { onUpdate(callback) {
  if (typeof callback !== 'function') return () => {};
  const listener = (_event, value) => callback(value);
  ipcRenderer.on('computer:overlay-decoration', listener);
  return () => ipcRenderer.removeListener('computer:overlay-decoration', listener);
} });
