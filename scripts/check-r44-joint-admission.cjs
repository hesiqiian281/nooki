'use strict';
// Read-only artifact proof before the sole possible application launch.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),assert=require('node:assert/strict'),vm=require('node:vm');
const root=path.resolve(__dirname,'..'),e=path.join(root,'.runtime-cache/r44-joint-start-audit-20261114');
const read=p=>JSON.parse(fs.readFileSync(p,'utf8')),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const p=read(path.join(e,'preflight.json')),c=p.sourceCandidate,app=p.app,bundle=p.bundle;
assert(p.preflightOnly&&p.regularEntryWillNotBeRun&&p.port>=20000&&p.port!==18298);
assert.equal(fs.realpathSync(e),e);assert.equal(fs.realpathSync(p.owned),p.owned);
assert.equal(hash(fs.readFileSync(path.join(c,'manifest.json'))),'7d269ab6863159fbd39918041f764637f8ba8a6225b16aad0ca8f62aa9342733');
const old=read(path.join(c,'asar-stage-proof.json')),allowed=['package.json','desktop/daily-release.js','desktop/runtime-status-export.js','desktop/daily-release-launch.js','desktop/backend-bridge.js'];
const actual=Object.keys(old).filter(n=>hash(fs.readFileSync(path.join(app,n)))!==old[n]);assert.deepEqual(actual.sort(),allowed.sort());
const text=n=>fs.readFileSync(path.join(app,n),'utf8');const launch=text('desktop/daily-release-launch.js');
assert(launch.indexOf(".prepare(require('electron').app)")<launch.indexOf('bootNote'));
assert(launch.indexOf(".finish()")<launch.indexOf("module.exports = require('./main')"));
assert.equal(text('desktop/backend-bridge.js'),fs.readFileSync(path.join(c,'stage/app/desktop/backend-bridge.js'),'utf8')
 .replace("deps.path.join(engine, 'bot.py')","deps.path.join(engine, 'isolated_joint.py')")
 .replace("DESKTOP_QQ_ENABLED: deps.preferences.qqChannelEnabled === true ? '1' : '0'","DESKTOP_QQ_ENABLED: '0'"));
const release=text('desktop/daily-release.js');assert(!release.includes('WhaleBuddy-R28-Unified-Daily-20261112'));assert(release.includes('port: '+p.port));
const shim=text('desktop/isolated-joint.cjs');
for(const token of ["app.setPath(name,path.join(owned,dir))","assert.equal(app.getPath('appData')","joint_external_socket_denied","joint_private_io_denied","joint_native_net_denied","joint_udp_denied","backendSpawns===0","DESKTOP_QQ_ENABLED:'0'","negativeProbesBlocked:3","app.quit()"] )assert(shim.includes(token),token);
new vm.Script(shim);for(const n of allowed.filter(n=>n.endsWith('.js')))new vm.Script(text(n));
const python=fs.readFileSync(path.join(bundle,'resources/engine/isolated_joint.py'),'utf8');
for(const token of ["assert OWN==ROOT/'owned-run'","sys.addaudithook(audit)","offline connection denied","offline write denied","private read denied","socket.sendto","runpy.run_path(str(ENGINE/'bot.py')"] )assert(python.includes(token),token);
for(const n of ['data/personas.json','preferences.json','settings/.env']){const file=path.join(p.profile,'鲸鱼娘工作台',n);assert(fs.realpathSync(file).startsWith(p.owned+path.sep));}
assert.equal(read(path.join(p.profile,'鲸鱼娘工作台/preferences.json')).qqChannelEnabled,false);
assert.equal(fs.readFileSync(path.join(p.profile,'鲸鱼娘工作台/settings/.env'),'utf8'),'LLM_PROVIDER=deepseek\nLLM_MODEL=deepseek-flash\nLLM_BASE_URL=https://api.deepseek.com\nDEEPSEEK_API_KEY=\nLLM_RETRIES=0\n');
assert(!fs.existsSync(path.join(p.profile,'active-data-dir.json')));assert(!fs.existsSync(path.join(e,'launch-once.json')));
const result={ok:true,kind:p.kind,port:p.port,explicitAppSetPathBeforeRelease:true,profileOwned:true,noDataLocationPointer:true,blankSyntheticCredentialField:true,qqHardDisabled:true,networkAndIoGuards:true,businessAndPermissionHandlersUnchanged:true,allowedAppEdits:allowed,originalR44Untouched:true,applicationStarts:0};
fs.writeFileSync(path.join(e,'admission-proof.json'),JSON.stringify(result,null,2),{flag:'wx'});console.log(JSON.stringify(result));
