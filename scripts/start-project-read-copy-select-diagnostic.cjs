'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawn } = require('node:child_process');
const delivery = require('../desktop/project-read-copy-delivery');
const ROOT = path.resolve(__dirname, '..');
function showReport(name) {
  const summary=delivery.validateSummary(delivery.readRecord(ROOT,name,'session-summary.json'),name);
  const launcher=delivery.readRecord(ROOT,name,'launcher.json');
  if(launcher?.schema!=='owned-copy-launcher-v1' || launcher.stageName!==name || launcher.childCloseObserved!==true
    || !Number.isInteger(launcher.exitCode) || launcher.exitCode<0 || launcher.exitCode>255) throw Error('launcher_record_invalid');
  process.stdout.write(JSON.stringify({ ...summary, childExitCode:launcher.exitCode,
    source:'saved-diagnostic-record-not-a-permit', revalidatedNativeProcesses:false })+'\n');
  return launcher.exitCode===0 && summary.evidenceComplete ? 0 : 3;
}
async function run(scenario=null) {
  const base=path.join(ROOT,'.runtime-cache');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink() || fs.realpathSync(base)!==path.join(fs.realpathSync(ROOT),'.runtime-cache')) throw Error('cache_not_owned');
  const stage=fs.mkdtempSync(path.join(base,'project-read-t2c2-ui-')), name=path.basename(stage);
  const temp=path.join(stage,'temp');fs.mkdirSync(temp);
  const env={ ...Object.fromEntries(['SystemRoot','PATH','WINDIR','COMSPEC'].filter(k=>process.env[k]).map(k=>[k,process.env[k]])),TEMP:temp,TMP:temp };
  process.stdout.write(`正在启动${scenario?'隐藏自有样例探针 '+scenario:'自有样例测试窗口'}；原任务期限 60 秒，不续期。\n本次资料：${stage}\n关闭该独立窗口后本命令才会结束；QQ 工作台不用退出。\n${scenario?'':'若启动后没有窗口，请提供资料编号；启动阶段会单独记录。\n'}`);
  const result=await new Promise(resolve=>{
    const child=spawn(path.join(ROOT,'node_modules/electron/dist/electron.exe'),[path.join(__dirname,'project-read-copy-select-electron.cjs'),
      '--owned-copy-select',...(scenario?['--probe','--case',scenario]:[]),'--stage',stage],{cwd:ROOT,env,windowsHide:scenario!==null,stdio:'inherit'});
    child.on('error',()=>process.stderr.write('无法启动已安装的独立 Electron；不安装或回落正式工作台。\n'));
    child.on('close',(code,signal)=>resolve({code:code??2,signal:signal===null?null:'signal_received'}));
  });
  delivery.writeRecord(ROOT,name,'launcher.json',{schema:'owned-copy-launcher-v1',stageName:name,
    childCloseObserved:true,exitCode:result.code,signal:result.signal,closedAtMs:Date.now()});
  try {
    const code=showReport(name);
    process.stdout.write(`本次诊断已退出；集中反馈时提供资料编号：${name}\n`);
    return code;
  } catch {
    process.stderr.write(`本次诊断缺少有效关闭摘要；保留该次资料，不自动重跑。资料编号：${name}\n`);
    return result.code || 3;
  }
}
async function main() {
  let args;
  try { args=delivery.parseArgs(process.argv.slice(2)); }
  catch { process.stderr.write('参数无效；支持无参数、--help、--probe [固定场景]、--probe-all、--report 本次资料编号。\n');return 2; }
  if(args.mode==='help') {
    process.stdout.write(`无参数：独立自有样例窗口；仅选择本次样例文件，原任务60秒。\n--probe [${delivery.SCENARIOS.join('|')}]：隐藏替身探针。\n--probe-all：七场串行，首败停止。\n--report project-read-t2c2-ui-XXXXXX：仅读取该次小型关闭摘要，不读取profile/正文/用户目录。\n`);return 0;
  }
  if(args.mode==='report')return showReport(args.stageName);
  if(args.mode==='probe-all') {
    for(const scenario of delivery.SCENARIOS) {const code=await run(scenario);if(code!==0)return code;}
    process.stdout.write('七场隐藏探针全部完成；替身结果不代表真人验收或真实目录开放。\n');return 0;
  }
  return run(args.mode==='probe'?args.scenario:null);
}
main().then(code=>{process.exitCode=code;}).catch(()=>{process.stderr.write('诊断资料无效或本机入口不可用；未回落普通工作台，不自动重试。\n');process.exitCode=2;});
