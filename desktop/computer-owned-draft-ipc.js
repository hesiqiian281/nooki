'use strict';
function registerComputerOwnedDraftIpc(ipcMain, host) {
  for (const [channel, method] of Object.entries({ start: 'start', state: 'state', preview: 'preview', edit: 'edit', end: 'end',
    'select-save': 'selectSave', 'confirm-check': 'confirmCheck', 'discard-check': 'discardCheck',
    'select-write': 'selectWrite', 'save-file': 'saveFile',
    'start-model': 'startModel', generate: 'generate', 'stop-generation': 'stopGeneration' })) {
    ipcMain.handle(`computer:owned-draft-${channel}`, (event, raw) => host[method](event, raw));
  }
}
module.exports = { registerComputerOwnedDraftIpc };
