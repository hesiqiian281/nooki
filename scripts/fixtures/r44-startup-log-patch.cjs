'use strict';
// Narrow candidate-source patch; caller decides where to stage it.
const assert=require('node:assert/strict');
module.exports=function patch(source){
 const nl=source.includes('\r\n')?'\r\n':'\n';
 const sink=["const appLogSink = createBufferedLogSink((line) => {","  try { fs.appendFileSync(appLog, line, 'utf8'); } catch { /* app should still open without logs */ }","});"].join(nl);
 assert.equal(source.split(sink).length,2,'original log sink anchor');
 const replacement=["const appLogSink = createBufferedLogSink((line) => {","  if (typeof appLog !== 'string' || !appLog) return;","  try { fs.appendFileSync(appLog, line, 'utf8'); } catch { /* app should still open without logs */ }","});","const finishStartupLogs = appLogSink.begin();"].join(nl);
 const ready="    appLog = path.join(userDataRoot, 'desktop.log');";assert.equal(source.split(ready).length,2,'first safe log target');
 return source.replace(sink,replacement).replace(ready,ready+nl+'    finishStartupLogs();');
};
