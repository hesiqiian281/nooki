'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),path=require('node:path'),fs=require('node:fs'),crypto=require('node:crypto');
const {create}=require('./fixtures/r44-joint-io-diagnostic.cjs'),patch=require('./fixtures/r44-joint-diagnostic-patch.cjs');
const p=path.win32,owned='D:\\owned',derived='D:\\derived',moduleRoot=p.join(derived,'resources/app.asar'),secret='SYNTHETIC_PRIVATE_PERSON_DO_NOT_LOG',argument='SYNTHETIC_KEY_OR_CONTENT_DO_NOT_LOG';
const frame=(file,line)=>({getFileName:()=>file,getLineNumber:()=>line});
function logger(frames=[]){const values=[];return {values,log:create({owned,derived,systemRoot:'C:\\Windows',moduleRoot,moduleFiles:['desktop/main.js','desktop/backend-lifecycle.js','desktop/isolated-joint.cjs'],captureFrames:()=>frames,sink:value=>values.push(value),pathApi:p})};}
const base=fs.readFileSync(path.join(__dirname,'fixtures/r44-joint-desktop.cjs'),'utf8');
const baseline=JSON.parse(fs.readFileSync(path.join(__dirname,'../.runtime-cache/r44-joint-start-audit-20261114/preflight.json'),'utf8'));
assert.equal(crypto.createHash('sha256').update(base).digest('hex'),baseline.appProof['desktop/isolated-joint.cjs']);
const changed=patch(base);new vm.Script(changed);
test('one allowed module and line projected, no arguments, paths, stack or username',()=>{
 const {log,values}=logger([frame(p.join(moduleRoot,'desktop/main.js'),123),frame('C:\\Users\\'+secret+'\\'+argument+'.js',4)]);
 log.denied('readFileSync','C:\\Users\\'+secret+'\\'+argument,false);const body=JSON.stringify(values);
 assert(!body.includes(secret)&&!body.includes(argument)&&!body.includes('C:')&&!body.includes('D:'));
 assert.deepEqual(values[0].events[0].callers,[{module:'desktop/main.js',line:123}]);assert.equal(values[0].events[0].targetCategory,'outside');
});
test('unapproved source and function shaped strings cannot become module IDs',()=>{
 const {log,values}=logger([frame('C:\\Users\\'+secret+'\\main.js',1),frame('node:internal/'+argument,2)]);log.denied(argument,'C:\\Users\\'+secret,true);
 assert.equal(values[0].events[0].operation,'other');assert.deepEqual(values[0].events[0].callers,[{module:'node-runtime',line:null}]);assert(!JSON.stringify(values).includes(secret));assert(!JSON.stringify(values).includes(argument));
});
test('path categories never reveal basename or normalized raw path',()=>{
 const {log,values}=logger();for(const target of [p.join(owned,secret),p.join(derived,secret),'C:\\Windows\\System32\\'+secret,'\\\\?\\D:\\owned\\'+secret,{},12])log.denied('statSync',target,false);
 assert.deepEqual(values.at(-1).events.map(e=>e.targetCategory),['owned','derived','system_resource','extended_namespace','invalid','descriptor']);assert(!JSON.stringify(values).includes(secret));
});
test('diagnostic retention is bounded and phases are explicit',()=>{
 const {log,values}=logger();log.setPhase('runtime');for(let i=0;i<20;i++)log.denied('existsSync','C:\\'+secret,false);
 assert.equal(values.at(-1).events.length,16);assert.equal(values.at(-1).count,20);assert.equal(values.at(-1).dropped,4);assert.equal(values.at(-1).events[0].phase,'runtime');assert.throws(()=>log.setPhase(secret),/phase_invalid/);
});
function actualReadGuard(sink){
 const originalCalls=[],observed={privateIoDenied:0},fake={constants:fs.constants,readFileSync:(...args)=>{originalCalls.push(args);return 'owned-fixture';}};
 const readAt=changed.indexOf(" const readRoots=[owned,path.join(root,'derived-copy')];"),end=changed.indexOf(" for(const name of ['writeFileSync'",readAt);assert(readAt>0&&end>readAt);
 const code=changed.slice(readAt,end),context={fs:fake,path:p,root:'D:\\',owned,observed,privateDiagnostic:sink,URL,Buffer,require:name=>{assert.equal(name,'node:url');return require(name);},inside:(a,b)=>{const rel=p.relative(a,p.resolve(b));return rel===''||rel!=='..'&&!rel.startsWith('..'+p.sep)&&!p.isAbsolute(rel);},Error};
 vm.runInNewContext(code,context);return {fake,originalCalls,observed};
}
test('actual injected read wrapper rejects before original I/O and keeps strict counter',()=>{
 const {log,values}=logger([frame(p.join(moduleRoot,'desktop/backend-lifecycle.js'),75)]);const guard=actualReadGuard(log);
 assert.throws(()=>guard.fake.readFileSync('C:\\Users\\'+secret+'\\'+argument),/joint_private_io_denied/);
 assert.equal(guard.originalCalls.length,0);assert.equal(guard.observed.privateIoDenied,1);assert.equal(values.length,1);
 assert.equal(guard.fake.readFileSync(p.join(owned,'fixture.txt')),'owned-fixture');assert.equal(guard.originalCalls.length,1);
 assert(changed.includes('assert.equal(observed.privateIoDenied,1)'));assert(changed.includes('assert.equal(observed.nodeNetworkDenied,1)'));assert(changed.includes('assert.equal(observed.unexpectedChildrenDenied,1)'));
});
test('diagnostic sink failure still rejects target before I/O without exposing error',()=>{
 const guard=actualReadGuard({denied(){throw Error(secret+argument);}});
 let result;try{guard.fake.readFileSync('C:\\'+secret);}catch(error){result=error.message;}
 assert.equal(result,'joint_private_io_denied');assert.equal(guard.originalCalls.length,0);assert.equal(guard.observed.privateIoDenied,1);assert(!result.includes(secret));
});
test('Buffer and file URL paths cannot enter serialized records',()=>{
 const {log,values}=logger();const guard=actualReadGuard(log);
 for(const target of [Buffer.from('C:\\Users\\'+secret),new URL('file:///C:/Users/'+secret+'/'+argument)])assert.throws(()=>guard.fake.readFileSync(target),/joint_private_io_denied/);
 assert.equal(guard.originalCalls.length,0);assert(!JSON.stringify(values).includes(secret));assert(!JSON.stringify(values).includes(argument));
});
test('exact main log sink reproduces invalid early append before appLog assignment',()=>{
 const app=path.join(__dirname,'../.runtime-cache/companion-ph1/candidate-ph1-r44-shared-services/stage/app');
 const proof=JSON.parse(fs.readFileSync(path.join(app,'../../asar-stage-proof.json'),'utf8'));
 for(const name of ['desktop/main.js','desktop/log-buffer.js'])assert.equal(crypto.createHash('sha256').update(fs.readFileSync(path.join(app,name))).digest('hex'),proof[name]);
 const main=fs.readFileSync(path.join(app,'desktop/main.js'),'utf8'),from=main.indexOf('let appLog;'),to=main.indexOf('let backendStartPromise;',from);assert(from>0&&to>from);
 const {createBufferedLogSink}=require(path.join(app,'desktop/log-buffer.js'));
 const {log,values}=logger([frame(p.join(moduleRoot,'desktop/main.js'),320),frame(p.join(moduleRoot,'desktop/log-buffer.js'),35)]);
 const calls=[],observed={privateIoDenied:0},fake={constants:fs.constants,appendFileSync:(...args)=>calls.push(args)};
 const readAt=changed.indexOf(" const readRoots=[owned,path.join(root,'derived-copy')];"),end=changed.indexOf(" for(const name of ['renameSync'",readAt);
 const context={fs:fake,path:p,root:'D:\\',owned,observed,privateDiagnostic:log,URL,Buffer,createBufferedLogSink,Error,
  require:name=>{assert.equal(name,'node:url');return require(name);},inside:(a,b)=>{const rel=p.relative(a,p.resolve(b));return rel===''||rel!=='..'&&!rel.startsWith('..'+p.sep)&&!p.isAbsolute(rel);}};
 vm.createContext(context);vm.runInContext(changed.slice(readAt,end)+'\n'+main.slice(from,to),context);
 vm.runInContext("appLogSink.write('synthetic early log')",context);
 assert.equal(calls.length,0);assert.equal(observed.privateIoDenied,1);assert.equal(values[0].events[0].operation,'appendFileSync');assert.equal(values[0].events[0].targetCategory,'invalid');
 vm.runInContext("appLog='D:\\\\owned\\\\desktop.log';appLogSink.write('synthetic ready log')",context);
 assert.equal(calls.length,1);assert.equal(observed.privateIoDenied,1);assert.equal(calls[0][0],p.join(owned,'desktop.log'));
});
