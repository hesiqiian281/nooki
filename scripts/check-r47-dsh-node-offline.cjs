'use strict';
// Existing R26/R46 tests against sealed R47 modules. No DSH process or service.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict'),crypto=require('node:crypto'),net=require('node:net'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r47-dsh-natural-proposal-20261115'),c=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol'),app=path.join(c,'stage/app');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex'),proof=JSON.parse(fs.readFileSync(path.join(c,'asar-stage-proof.json'),'utf8'));
const own=fs.mkdtempSync(path.join(e,'node-owned-'));process.env.HOME=own;process.env.USERPROFILE=own;process.env.APPDATA=own;process.env.LOCALAPPDATA=own;
for(const k of Object.keys(process.env))if(/KEY|TOKEN|PROXY|NODE_OPTIONS|NODE_PATH/i.test(k))delete process.env[k];
const captured=process.argv.includes('--captured');
if(captured){
 const capture=path.join(e,'host-owned-74rbghbj/r47-natural-captures.json');
 const bytes=fs.readFileSync(capture);assert.equal(JSON.parse(bytes).length,4);
 const destination=path.join(own,'captures.json');fs.writeFileSync(destination,bytes);process.env.R47_SYNTHETIC_CAPTURE=destination;
 fs.writeFileSync(path.join(own,'capture-origin.json'),JSON.stringify({file:path.relative(e,capture),sha256:hash(bytes)}));
}
const specs=captured?[['scripts/r47-dsh-captured.test.cjs','desktop/r47-dsh-captured.test.cjs']]:[['desktop/r26-dsh-router.test.js','desktop/r26-dsh-router.test.js'],['desktop/r26-dsh-chat-bridge.test.js','desktop/r26-dsh-chat-bridge.test.js'],['desktop/dsh-readonly-bridge/index.test.js','desktop/dsh-readonly-bridge/index.test.js'],['scripts/test-r46-dsh.cjs','scripts/test-r46-dsh.cjs']];
const loaded=specs.map(([source,target])=>({source,target,code:fs.readFileSync(path.join(root,source),'utf8')}));
for(const rel of Object.keys(proof).filter(n=>/\.(?:js|cjs|mjs|json)$/.test(n))){const bytes=fs.readFileSync(path.join(app,rel));assert.equal(hash(bytes),proof[rel],rel);}
const counters={privateIoDenied:0,networkDenied:0,processDenied:0};
const within=(base,p)=>{const v=path.relative(base,p);return v===''||v!=='..'&&!v.startsWith('..'+path.sep)&&!path.isAbsolute(v);};
function check(p,write=false,metadata=false){if(typeof p==='number')return;if(p instanceof URL)p=require('node:url').fileURLToPath(p);if(Buffer.isBuffer(p))p=p.toString();const absolute=typeof p==='string'?path.resolve(p):'';const rel=absolute&&path.relative(app,absolute).replaceAll('\\','/');
 if(absolute&&(within(own,absolute)||!write&&Object.hasOwn(proof,rel)&&/\.(?:js|cjs|mjs|json)$/.test(rel)||metadata&&!write&&within(absolute,own)))return;
 counters.privateIoDenied++;throw Error('r47_private_io_denied');}
for(const name of ['readFileSync','readFile','openSync','open','statSync','stat','lstatSync','lstat','realpathSync','realpath','existsSync','accessSync','access','readdirSync','readdir','createReadStream']){const original=fs[name];if(!original)continue;const wrapped=function(p,...args){const f=/^open/.test(name)?args[0]:null;check(p,typeof f==='string'&&/[wax+]/.test(f)||typeof f==='number'&&(f&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND))!==0,/^(stat|lstat|realpath)/.test(name));return original.call(this,p,...args);};if(original.native)wrapped.native=function(p,...args){check(p,false,true);return original.native.call(this,p,...args);};fs[name]=wrapped;}
for(const name of ['writeFileSync','writeFile','appendFileSync','appendFile','mkdirSync','mkdir','unlinkSync','unlink','rmSync','rm','rmdirSync','rmdir','createWriteStream']){const original=fs[name];if(original)fs[name]=function(p,...args){check(p,true);return original.call(this,p,...args);};}
for(const name of ['renameSync','rename','copyFileSync','copyFile','linkSync','link','symlinkSync','symlink']){const original=fs[name];if(original)fs[name]=function(a,b,...args){check(a,name.startsWith('rename'));check(b,true);return original.call(this,a,b,...args);};}
for(const name of ['open','readFile','writeFile','appendFile','mkdir','stat','lstat','readdir','opendir','realpath','access']){const original=fs.promises[name];if(original)fs.promises[name]=async function(p,...args){check(p,['writeFile','appendFile','mkdir'].includes(name)||name==='open'&&/[wax+]/.test(String(args[0])),['stat','lstat','realpath'].includes(name));return original.call(this,p,...args);};}
for(const name of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork'])cp[name]=()=>{counters.processDenied++;throw Error('r47_process_denied');};
net.Socket.prototype.connect=function(){counters.networkDenied++;throw Error('r47_network_denied');};net.Server.prototype.listen=function(){throw Error('r47_listen_denied');};
require('node:dgram').Socket.prototype.send=function(){throw Error('r47_udp_denied');};global.fetch=async()=>{throw Error('r47_fetch_denied');};
assert.throws(()=>fs.readFileSync(path.join(root,'never-read-canary')),/r47_private_io_denied/);assert.throws(()=>cp.spawn('never-start-canary'),/r47_process_denied/);const socket=new net.Socket();assert.throws(()=>socket.connect({host:'example.invalid',port:443}),/r47_network_denied/);socket.destroy();
for(const item of loaded){let source=item.code;
 if(item.source==='scripts/test-r46-dsh.cjs'){
  source=source.replace('const base=process.env.R46_APP_SOURCE||stage,desktop=path.join(base,\'desktop\');','const base='+JSON.stringify(app)+',desktop=path.join(base,\'desktop\');');
  const old="fs.mkdtempSync(path.join(root,'.runtime-cache/r46-shared-proactive-dsh-20261114/','directory-owned-'))";assert.equal(source.split(old).length,2);source=source.replace(old,'fs.mkdtempSync(path.join('+JSON.stringify(own)+',\'directory-owned-\'))');
 }
 const filename=item.target.startsWith('desktop/')?path.join(app,item.target):path.join(root,item.target);const m=new Module(filename,module);m.filename=filename;m.paths=module.paths;m._compile(source,filename);
}
process.on('exit',()=>{fs.writeFileSync(path.join(own,'guard.json'),JSON.stringify({scope:'fake_model_executor_only',counters,realApiCalls:0,realDshStarts:0,productionPortUsed:false}));console.log(JSON.stringify({owned:own,counters}));});
