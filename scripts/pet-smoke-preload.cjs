const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('whaleApp', {
  onPetClickThroughState: () => {},
  onPetActivityState: () => {},
  onPetMouthLevel: () => {},
  onPetDragged: () => {},
  openChat: async () => true,
  setPetClickThrough: async () => true,
});
