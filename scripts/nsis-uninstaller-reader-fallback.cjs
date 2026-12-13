'use strict';

// Preloaded for electron-builder on Windows when executing the temporary NSIS
// BUILD_UNINSTALLER stub fails in restricted/headless process trees (0xC0000142),
// falling back to app-builder-lib's built-in static UninstallerReader extractor.
if (process.platform === 'win32') {
  const path = require('node:path');
  const root = path.resolve(__dirname, '..');
  const { WineVmManager } = require(path.join(root, 'node_modules/app-builder-lib/out/vm/WineVm.js'));
  const { UninstallerReader } = require(path.join(root, 'node_modules/app-builder-lib/out/targets/nsis/nsisUtil.js'));
  const origExec = WineVmManager.prototype.exec;

  WineVmManager.prototype.exec = async function wrappedExec(file, args, options, isLogOutIfDebug = true) {
    try {
      return await origExec.call(this, file, args, options, isLogOutIfDebug);
    } catch (error) {
      const canFallback = typeof file === 'string'
        && file.endsWith('.exe')
        && options
        && options.env
        && options.env.__COMPAT_LAYER === 'RunAsInvoker';
      if (!canFallback) throw error;
      const uninstallerPath = path.join(path.dirname(file), path.basename(file, 'exe') + '__uninstaller.exe');
      await UninstallerReader.exec(file, uninstallerPath);
      return '';
    }
  };
}
