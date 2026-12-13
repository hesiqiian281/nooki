'use strict';
// Diagnostic copy only. No files, paths, configuration, messages or error text.
const allowed=new Set(['entry','release_prepared','singleton_locked','singleton_denied','main_loaded','native_ready','profile_path_selected','window_created','window_loaded','window_hide','window_close','window_closed','renderer_gone','before_quit','will_quit','backend_requested','backend_launched','uncaught_exception','js_exit']);
let count=0,installed=false;
function mark(stage){if(!allowed.has(stage)||count>=24)return;count++;try{process.stderr.write('[whale-boot] '+stage+'\n');}catch{}}
mark.install=function({app}){if(installed)return;installed=true;
 app.on('browser-window-created',(_event,w)=>{mark('window_created');w.webContents.once('did-finish-load',()=>mark('window_loaded'));w.webContents.once('render-process-gone',()=>mark('renderer_gone'));w.on('hide',()=>mark('window_hide'));w.on('close',()=>mark('window_close'));w.once('closed',()=>mark('window_closed'));});
 app.on('before-quit',()=>mark('before_quit'));app.on('will-quit',()=>mark('will_quit'));
 app.whenReady().then(()=>mark('native_ready'));
 process.on('uncaughtExceptionMonitor',()=>mark('uncaught_exception'));
 process.on('exit',()=>mark('js_exit'));
};
module.exports=mark;
