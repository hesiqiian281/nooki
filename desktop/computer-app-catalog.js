'use strict';
const path = require('node:path');
const { appRecord } = require('./computer-authorization-policy');
// Executable launch is a distinct native approval, never implied by a B1 window grant.
const DENIED_LAUNCH = /^(?:msiexec|setup|install|installer|uninstall|uninstaller|reg|schtasks|shutdown|bcdedit|diskpart|net|netsh|sc|wmic|wsl|bash|python(?:w|[0-9.]+)?|node|javaw?|conhost|mspaint-command-host)\.exe$/i;
function launchDescriptor(identity) {
  const record = appRecord(identity);
  if (!record || DENIED_LAUNCH.test(path.win32.basename(record.imagePath))) return null;
  return Object.freeze({ kind: 'win32-exe', imagePath: record.imagePath, imageSha256: record.imageSha256 });
}
function normalizeLaunch(raw, record) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || Object.keys(raw).some(key => !['kind', 'imagePath', 'imageSha256'].includes(key))
      || raw.kind !== 'win32-exe' || raw.imagePath !== record.imagePath || raw.imageSha256 !== record.imageSha256) return null;
  return launchDescriptor(record);
}
module.exports = { launchDescriptor, normalizeLaunch };
