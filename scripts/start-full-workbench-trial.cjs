'use strict';
const fs = require('node:fs'), path = require('node:path'), net = require('node:net');
const { spawn } = require('node:child_process');
const { PORT, PROFILE } = require('../desktop/full-workbench-trial-profile');
const ROOT = path.resolve(__dirname, '..');
function launchEnvironment(source) {
 const allowed = new Set(['systemroot','windir','path','comspec','pathext','temp','tmp','userprofile','homedrive','homepath','appdata','localappdata','programfiles','programfiles(x86)','programw6432','number_of_processors','processor_architecture','os']);
 const env = {};
 for (const [key,value] of Object.entries(source)) if (allowed.has(key.toLowerCase()) && typeof value === 'string') env[key]=value;
 return {...env, WHALE_FULL_WORKBENCH_TRIAL:'1', WHALE_ENGINE_PORT:String(PORT)};
}
async function main(args = process.argv.slice(2)) {
 if (args.length && !(args.length === 1 && args[0] === '--check')) throw Error('trial_arguments_invalid');
 const entry=path.join(ROOT,'desktop/full-workbench-trial-entry.cjs');
 const electron=path.join(ROOT,'node_modules/electron/dist/electron.exe');
 // Entry is supplied only after host, backend and network isolation are implemented.
 for (const file of [entry,electron]) if (!fs.existsSync(file)) throw Error('trial_integration_not_ready');
 await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen({host:'127.0.0.1',port:PORT,exclusive:true},()=>server.close(error=>error?reject(error):resolve()));});
 if (args[0] === '--check') { console.log(JSON.stringify({profile:PROFILE,port:PORT,started:false})); return 0; }
 const child=spawn(electron,[entry,'--dev'],{cwd:ROOT,env:launchEnvironment(process.env),shell:false,stdio:'inherit'});
 return new Promise(resolve=>{child.once('error',()=>resolve(2));child.once('close',code=>resolve(Number.isSafeInteger(code)?code:2));});
}
if(require.main===module) main().then(code=>{process.exitCode=code;},error=>{console.error(error.message);process.exitCode=2;});
module.exports={launchEnvironment,main};