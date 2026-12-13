'use strict';
const { app, net } = require('electron');
require('./full-workbench-trial-profile').prepare(app);
function allowed(url) {
 try { const u=new URL(url); return ['file:','data:','blob:','whalepet:'].includes(u.protocol)
  || (u.protocol==='http:' && u.hostname==='127.0.0.1' && u.port==='18293'); } catch { return false; }
}
// No model/cloud access in this offline candidate. Applies to renderer sessions.
app.on('session-created', s => s.webRequest.onBeforeRequest((details, done)=>done({cancel:!allowed(details.url)})));
const nativeFetch=globalThis.fetch;
globalThis.fetch=(input,options)=>{if(!allowed(typeof input==='string'?input:input.url||String(input)))return Promise.reject(Error('trial_network_disabled'));return nativeFetch(input,options);};
const originalRequest=net.request.bind(net);
net.request=options=>{const url=typeof options==='string'?options:options.url;if(!allowed(url))throw Error('trial_network_disabled');return originalRequest(options);};
// Host IPC guard must be installed before full main registers its handlers.
require('./trial-ipc-policy').install(require('electron').ipcMain);
app.setAppPath(require('node:path').resolve(__dirname,'..'));
require('./main');