'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto'),asar=require('@electron/asar');
const patch=require('./fixtures/r44-startup-log-patch.cjs');
const root=path.resolve(__dirname,'..'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services');
const baseline=process.argv.includes('--baseline'),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const raw=asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),'desktop/main.js');
const rawBuffer=asar.extractFile(path.join(c,'bundle/win-unpacked/resources/app.asar'),'desktop/log-buffer.js');
assert.equal(hash(raw),hash(fs.readFileSync(path.join(c,'stage/app/desktop/main.js'))));
assert.equal(hash(rawBuffer),hash(fs.readFileSync(path.join(c,'stage/app/desktop/log-buffer.js'))));
const {createBufferedLogSink}=require(path.join(c,'stage/app/desktop/log-buffer.js'));
const original=raw.toString('utf8'),changed=patch(original),selected=baseline?original:changed;
function scenario(){
 const calls=[],from=selected.indexOf('let appLog;'),to=selected.indexOf('let backendStartPromise;',from);assert(from>0&&to>from);
 const readyStart=selected.indexOf("    appLog = path.join(userDataRoot, 'desktop.log');"),readyEnd=selected.indexOf('    if (ISOLATED_TEST_PROFILE)',readyStart);assert(readyStart>0&&readyEnd>readyStart);
 const context={fs:{appendFileSync(target,line){calls.push({target,line});if(typeof target!=='string')throw Error('invalid target');if(line==='fail')throw Error('synthetic owned disk failure');}},path:path.win32,userDataRoot:'D:\\owned',createBufferedLogSink};
 vm.createContext(context);vm.runInContext(selected.slice(from,to),context);
 return {calls,write:line=>{context.syntheticLine=line;vm.runInContext('appLogSink.write(syntheticLine)',context);},
  ready:()=>vm.runInContext(selected.slice(readyStart,readyEnd),context),run:code=>vm.runInContext(code,context)};
}
test('same original bytes are present in frozen R44; change is one main file and original sink module retained',()=>{
 assert(original.includes('let appLog;'));assert(original.includes("fs.appendFileSync(appLog, line, 'utf8')"));assert(!original.includes('finishStartupLogs'));
 assert(changed.includes('const finishStartupLogs = appLogSink.begin();'));new vm.Script(changed);
 assert.equal(changed.split('finishStartupLogs();').length,2);
});
test('before path exists no invalid append is attempted',()=>{const s=scenario();s.write('early');assert.equal(s.calls.length,0);assert.equal(s.run('appLogSink.buffering'),true);});
test('ready target drains early logs in order before later logs',()=>{const s=scenario();s.write('early-one');s.write('early-two');s.ready();s.write('after');assert.deepEqual(s.calls.map(x=>x.line),['early-one','early-two','after']);assert(s.calls.every(x=>x.target==='D:\\owned\\desktop.log'));});
test('repeated ready/flush does not replay logs',()=>{const s=scenario();s.write('early');s.ready();s.ready();s.run('appLogSink.flush();appLogSink.flush()');assert.deepEqual(s.calls.map(x=>x.line),['early']);});
test('failure or quit before any target never issues an invalid append',()=>{const s=scenario();s.write('startup failure');assert.doesNotThrow(()=>s.run('appLogSink.flush();appLogSink.flush()'));assert.equal(s.calls.length,0);assert.equal(s.run('appLogSink.buffering'),false);});
test('owned disk error stays swallowed, later lines proceed and no retry occurs',()=>{const s=scenario();s.write('fail');s.write('next');assert.doesNotThrow(s.ready);s.run('appLogSink.flush()');assert.deepEqual(s.calls.map(x=>x.line),['fail','next']);});
test('startup retention remains bounded by original buffer and reports omission on flush',()=>{const s=scenario();for(let i=0;i<8194;i++)s.write('line-'+i+'\n');assert.equal(s.calls.length,0);s.ready();assert.equal(s.calls.length,8193);assert.match(s.calls[0].line,/log buffer truncated: 2 entries/);assert.equal(s.calls[1].line,'line-0\n');assert.equal(s.calls.at(-1).line,'line-8191\n');});
test('original migration and shutdown buffering still work after startup drains',()=>{const s=scenario();s.write('startup');s.ready();s.run('globalThis.finishMigration=appLogSink.begin()');s.write('during migration');assert.deepEqual(s.calls.map(x=>x.line),['startup']);s.run("appLog='D:\\\\owned\\\\new\\\\desktop.log';appLogSink.flush();finishMigration();finishMigration()");assert.deepEqual(s.calls.map(x=>x.line),['startup','during migration']);assert.equal(s.calls[1].target,'D:\\owned\\new\\desktop.log');});
