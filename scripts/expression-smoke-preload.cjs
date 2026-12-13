const { contextBridge, ipcRenderer } = require('electron');
const activityListeners = [];
const dragListeners = [];
contextBridge.exposeInMainWorld('whaleApp', {
  onPetActivityState: callback => { activityListeners.push(callback); },
  onPetDragged: callback => { dragListeners.push(callback); },
  onComputerAssistStatus: () => {},
  onPetClickThroughState: () => {},
  onPetMouthLevel: () => {},
  openChat: async () => true,
  openComputerAssistPanel: async () => true,
  setPetClickThrough: async () => true,
  setPetMenuOpen: open => ipcRenderer.invoke('probe:menu', open),
  beginPetDrag: () => {}, movePetDrag: () => {}, endPetDrag: () => {},
});
contextBridge.exposeInMainWorld('expressionProbe', {
  emit: state => { activityListeners.forEach(callback => callback(state)); },
  drag: () => { dragListeners.forEach(callback => callback()); },
});
