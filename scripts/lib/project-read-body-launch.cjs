'use strict';
// One bounded transport for exact source entries; no renderer selects executable/argv/env.
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {classifyBodyUIClose}=require('../../desktop/project-read-close-evidence');
const {classifyWorkbenchClose,classifyWorkbenchRun,formatWorkbenchDiagnostic,workbenchLaunchFailure}=require('../../desktop/project-read-workbench-verdict');
const ROOT=path.resolve(__dirname,'../..');
const {R3_CASES,expectedR3Exit}=require('../../desktop/project-read-r3-probe-contract');
const {CASES:COPY_CASES,expectedExit:expectedCopyExit,validLaunchOptions}=require('../../desktop/project-read-copy-source-contract');
const CASES=['normal','metadata-denied','body-denied','late-body-cancel','source-change','navigation','window-close','renderer-crash','stale-ref','idle-start','close-idle','audit-failure','audit-start-cancel','hold-for-owner-death'];
const WORKBENCH_CASES=['interactive','normal','default-hidden','quit-during-launch','quit-after-metadata','audit-failure','owner-death','watchdog-completed','watchdog-idle'];
async function launchUI(kind,{scenario,signal,onStage=()=>{},onProcesses=async()=>{},quiet=false}={}) {
  const copySource=kind==='copy-source',bodyKind=kind==='body'||kind==='r3body'||copySource;
  if(!['body','r3body','workbench','copy-source'].includes(kind)||!(copySource?[...COPY_CASES,'interactive']:kind==='r3body'?R3_CASES:kind==='body'?[...CASES,'interactive']:WORKBENCH_CASES).includes(scenario)||signal&&!(signal instanceof AbortSignal))throw Error('launch_request_invalid');
  if(copySource&&scenario==='interactive'){
    const config=require('../../desktop/project-read-copy-source-config').configuration;
    if(config===null)throw Error('reviewed_scope_not_configured');
    const frozen=require('../../desktop/project-read-copy-source-contract').freezeConfiguration(config);
    if(frozen.codeDigest!==require('../../desktop/project-read-copy-source-integrity').codeDigest())throw Error('copy_code_changed');
  }
  if(signal?.aborted)return {exitCode:0,taskOutcome:'not_started',evidenceComplete:true,noProcessStarted:true};
  const base=path.join(ROOT,'.runtime-cache');fs.mkdirSync(base,{recursive:true});
  if(fs.lstatSync(base).isSymbolicLink()||fs.realpathSync(base)!==base)throw Error('cache_invalid');
  const stage=fs.mkdtempSync(path.join(base,copySource?'project-read-copy-source-':bodyKind?'project-read-r2c4-':'project-read-workbench-'));
  for(const dir of ['profile','session','crash','logs','temp'])fs.mkdirSync(path.join(stage,dir));
  onStage(path.basename(stage));
  if(copySource){
    const integrity=require('../../desktop/project-read-copy-source-integrity');
    fs.writeFileSync(path.join(stage,'source-launch-binding.json'),JSON.stringify({version:'copy-source-launch-binding-v1',
      codeDigest:integrity.codeDigest(),configurationDigest:integrity.configurationDigest()}),{flag:'wx'});
  }
  if(!quiet&&scenario==='interactive')console.log(`正在启动${copySource?'独立副本本地只读窗口':kind==='body'?'独立自有正文窗口':'隔离开发工作台（无真实后端）'}；资料：${stage}。QQ不用退出；只读原任务60秒，不续期。`);
  const {installedProjectPython}=require('../../desktop/project-read-native-port');
  const env={SystemRoot:process.env.SystemRoot,TEMP:path.join(stage,'temp'),TMP:path.join(stage,'temp')};
  let witness,child,witnessPending=null,witnessCode=null,witnessBuffer='',witnessStderr=0,witnessTail=Promise.resolve(),witnessExited=false;
  let witnessExit=Promise.resolve(),result=null;
  const closeWitness=async()=>{
    if(!witness)return;
    if(!witness.stdin.destroyed&&!witness.stdin.writableEnded)witness.stdin.end();
    let timer;try{await Promise.race([witnessExit,new Promise(resolve=>{timer=setTimeout(()=>{witness.kill();resolve();},1500);})]);}
    finally{clearTimeout(timer);}
    if(!witnessExited)await witnessExit;
  };
  try{
    witness=spawn(installedProjectPython(),['-I','-S','-B',path.join(ROOT,'scripts/fixtures/project-read-ui-exit-witness.py'),'--owned-ui-exit-witness'],
      {cwd:ROOT,windowsHide:true,env,stdio:['pipe','pipe','pipe']});
    witness.on('error',()=>{});witness.stdin.on('error',()=>{});witness.stderr.on('data',b=>{witnessStderr+=b.length;});
    witnessExit=new Promise(resolve=>witness.on('close',code=>{witnessExited=true;witnessCode=code;if(witnessPending){witnessPending.reject(Error('witness_closed'));witnessPending=null;}resolve();}));
    witness.stdout.on('data',b=>{
      witnessBuffer+=b.toString('utf8');if(witnessBuffer.length>8192){witness.kill();return;}
      let at;while((at=witnessBuffer.indexOf('\n'))>=0){const line=witnessBuffer.slice(0,at);witnessBuffer=witnessBuffer.slice(at+1);
        try{const r=JSON.parse(line);if(!witnessPending)throw Error();const p=witnessPending;witnessPending=null;p.resolve(r);}catch{witness.kill();}
      }
    });
    const rpc=(op,pids)=>new Promise((resolve,reject)=>{
      if(witnessExited||witnessPending){reject(Error('witness_unavailable'));return;}
      const timer=setTimeout(()=>{witness.kill();reject(Error('witness_timeout'));},5500);
      witnessPending={resolve:r=>{clearTimeout(timer);resolve(r);},reject:e=>{clearTimeout(timer);reject(e);}};
      witness.stdin.write(JSON.stringify({op,pids})+'\n',error=>{if(error&&witnessPending){const p=witnessPending;witnessPending=null;p.reject(Error('witness_write_failed'));}});
    });
    if(Number.isSafeInteger(witness.pid))await onProcesses([witness.pid],'exit-witness-started');
    result=await new Promise(resolve=>{
      const argv=copySource?[path.join(ROOT,'scripts/project-read-copy-source-electron.cjs'),'--copy-source-entry','--case',scenario,'--stage',stage]
        :bodyKind?[path.join(ROOT,'scripts/project-read-body-ui.cjs'),kind==='r3body'?'--owned-r3-body-ui':'--owned-body-ui','--case',scenario,'--stage',stage]
        :[ROOT,'--dev','--dev-project-read-owned','--dev-project-read-workbench','--stage',stage,'--case',scenario];
      child=spawn(path.join(ROOT,'node_modules/electron/dist/electron.exe'),argv,{cwd:ROOT,windowsHide:scenario!=='interactive',env,stdio:['ignore','pipe','pipe','ipc']});
      let stderr=0,out='',blankLines=0,protocolFailed=false,forced=false;
      const stop=()=>{if(child.connected)child.send({event:'owned-stop'},()=>{});};
      const rejectFrame=()=>{protocolFailed=true;child.kill();};
      signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)stop();
      child.on('error',()=>{});child.stderr.on('data',b=>{stderr+=b.length;});
      child.stdout.on('data',b=>{
        out+=b.toString('utf8');if(out.length>8192){rejectFrame();return;}let at;
        while((at=out.indexOf('\n'))>=0){const line=out.slice(0,at);out=out.slice(at+1);
          if((line===''||line==='\r')&&++blankLines<=16)continue;
          try{
            const m=JSON.parse(line);
            if(kind==='workbench'&&scenario==='owner-death'&&m.event==='owned-kill-ready'){
              witnessTail=witnessTail.then(()=>{forced=true;child.kill();});continue;
            }
            if(m.event!=='owned-metrics'||!Number.isSafeInteger(m.sequence)||!Array.isArray(m.pids)||!m.pids.includes(child.pid))throw Error();
            witnessTail=witnessTail.then(async()=>{
              const ack=await rpc('add',m.pids);if(!ack.ok)throw Error('witness_add_failed');
              await onProcesses(m.pids,m.label);
              child.send({sequence:m.sequence,ok:true},error=>{if(error)child.kill();});
            }).catch(rejectFrame);
          }catch{fs.writeFileSync(path.join(stage,'stdout-frame-rejected.json'),JSON.stringify({lineBytes:Buffer.byteLength(line)}));rejectFrame();}
        }
      });
      const timer=setTimeout(()=>{forced=true;child.kill();},scenario==='interactive'?140000:bodyKind?25000:30000);
      child.on('close',(code,exitSignal)=>{clearTimeout(timer);signal?.removeEventListener('abort',stop);
        resolve({exitCode:code,signal:exitSignal,stderrBytes:stderr,actualMainClose:true,protocolFailed,forced});});
    });
    fs.writeFileSync(path.join(stage,'launcher.json'),JSON.stringify(result)+'\n',{flag:'wx'});
    await witnessTail;
    const proof=await rpc('finish',[]);await closeWitness();
    fs.writeFileSync(path.join(stage,'exit-witness.json'),JSON.stringify({...proof,witnessExitCode:witnessCode,witnessStderrBytes:witnessStderr,actualMainClose:true})+'\n',{flag:'wx'});
    if(!proof.ok||proof.openWitnessHandles!==0||witnessCode!==0||result.protocolFailed)throw Error('owned_process_exit_unverified');
    if(kind==='workbench'&&scenario==='owner-death'){
      const nested=JSON.parse(fs.readFileSync(path.join(stage,'nested-stage.json')));
      if(!/^project-read-r2c4-[A-Za-z0-9]+$/.test(nested.name))throw Error('nested_stage_invalid');
      const checkpoint=JSON.parse(fs.readFileSync(path.join(base,nested.name,'owner-checkpoint.json')));
      if(!result.forced||checkpoint.nativePids.length!==2||!checkpoint.nativePids.every(pid=>proof.processes.some(row=>row.pid===pid&&row.exited===true)))throw Error('orphan_native_exit_unverified');
      const reportFile=path.join(base,nested.name,'report.json'),report=fs.existsSync(reportFile)?JSON.parse(fs.readFileSync(reportFile)):null;
      const finalCleanup=report?classifyBodyUIClose(report.after).evidenceComplete:false;
      const verdict={parentDied:true,allRegisteredProcessesExited:true,nativeWorkersRegisteredBeforeDeath:2,
        finalAuditEvidenceComplete:finalCleanup,finalReportAvailable:Boolean(report),goalVerified:false,productionReady:false};
      fs.writeFileSync(path.join(stage,'owner-death-verdict.json'),JSON.stringify(verdict)+'\n',{flag:'wx'});
      const summary={scenario,stage:path.relative(ROOT,stage),exitCode:3,actualChildExitCode:result.exitCode,actualChildSignal:result.signal,
        taskOutcome:'owner_died_result_unverified',evidenceComplete:false,resourceExitsVerified:true,witnessedProcesses:proof.processes.length,checks:5,expectedFailure:true,productionReady:false};
      if(!quiet)console.log(JSON.stringify(summary));return summary;
    }
    let report;
    try{report=JSON.parse(fs.readFileSync(path.join(stage,'report.json')));}
    catch{const error=Error('owned_final_report_unavailable');error.code='owned_final_report_unavailable';error.actualExitCode=result.exitCode;throw error;}
    const verdict=bodyKind?classifyBodyUIClose(report.after):classifyWorkbenchClose(report);
    if(JSON.stringify(verdict)!==JSON.stringify(report.closeVerdict))throw Error('close_verdict_mismatch');
    const runVerdict=kind==='workbench'?classifyWorkbenchRun(report):null;
    if(runVerdict&&JSON.stringify(runVerdict)!==JSON.stringify(report.runVerdict))throw Error('run_verdict_mismatch');
    const expectedExit=copySource?expectedCopyExit(scenario):kind==='r3body'?expectedR3Exit(scenario):scenario==='source-change'||kind==='workbench'&&['watchdog-completed','watchdog-idle'].includes(scenario)?1:scenario==='audit-failure'?3:0;
    if(result.exitCode!==expectedExit||scenario!=='interactive'&&!report.probeChecksPassed||scenario==='interactive'&&!report.passed){
      if(runVerdict){const diagnostic=workbenchLaunchFailure(runVerdict,result.exitCode);const error=Error(formatWorkbenchDiagnostic(diagnostic));error.code=diagnostic.reason;error.diagnostic=diagnostic;error.actualExitCode=result.exitCode;throw error;}
      const error=Error('own_ui_failed:'+verdict.reason);if(copySource){error.code='copy_source_run_failed';error.actualExitCode=result.exitCode;}throw error;
    }
    const summary={scenario,stage:path.relative(ROOT,stage),checks:report.checks.length+1,witnessedProcesses:proof.processes.length,
      exitCode:result.exitCode,taskOutcome:verdict.taskOutcome,evidenceComplete:verdict.evidenceComplete,expectedFailure:expectedExit!==0,
      ...(runVerdict?{diagnostic:runVerdict}:{})};
    if(!quiet)console.log(JSON.stringify(summary));return summary;
  }catch(error){
    fs.writeFileSync(path.join(stage,'launch-failure.json'),JSON.stringify({code:error.code||String(error.message).slice(0,128),message:String(error.message).slice(0,256),
      ...(error.diagnostic?{diagnostic:error.diagnostic}:{}),...(Number.isInteger(error.actualExitCode)?{actualExitCode:error.actualExitCode}:{}),childClose:result,witnessCode})+'\n');
    throw error;
  }finally{await closeWitness();}
}
const launchBodyUI=options=>launchUI('body',options),launchDevWorkbench=options=>launchUI('workbench',options);
const launchR3BodyUI=options=>launchUI('r3body',options);
function launchCopySource(options={}){
  if(!validLaunchOptions(options))throw Error('launch_request_invalid');
  return launchUI('copy-source',options);
}
module.exports={launchBodyUI,launchDevWorkbench,launchR3BodyUI,launchCopySource};

