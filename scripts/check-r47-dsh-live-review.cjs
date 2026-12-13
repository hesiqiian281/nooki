'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-live-candidate-20261116'),runtime=path.join(out,'candidate-source/runtime');
const python=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/bundle/win-unpacked/resources/runtime/python.exe'),checks=[];
const run=(name,exe,args,expected=0)=>{
  const r=cp.spawnSync(exe,args,{cwd:root,windowsHide:true,encoding:'utf8',timeout:15000});
  checks.push({name,command:[exe,...args],exit:r.status,expected,error:r.error?.code||null});
  if(r.status!==expected||r.error){fs.writeFileSync(path.join(out,'static-checks-failure-'+Date.now()+'.json'),JSON.stringify({checks,stderr:r.stderr},null,2),{flag:'wx'});}
  assert.equal(r.status,expected,r.stderr);assert(!r.error);return r;
};
for(const file of ['http-profile.cjs','http-runtime.mjs','live-child.mjs','network-canary.mjs','file-canary.mjs','boundary-listener.mjs'])run('syntax '+file,process.execPath,['--check',path.join(runtime,file)]);
const plan=run('default plan only',python,['-I','-B','scripts/run-r47-dsh-one-audit.py']);assert.equal(JSON.parse(plan.stdout).realStartupAuthorized,false);
const refused=run('no authorization refuses before event loop',python,['-I','-B','scripts/run-r47-dsh-one-audit.py','--approved-run'],1);assert(refused.stderr.includes('new_explicit_approval_required'));
for(const file of ['network-canary.mjs','boundary-listener.mjs','file-canary.mjs']){const r=run('default probe no I/O '+file,process.execPath,[path.join(runtime,file)]);assert.equal(JSON.parse(r.stdout).executed,false);}
run('PowerShell parse and default plan','powershell.exe',['-NoProfile','-Command',"$tokens=$null; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) '.runtime-cache/r47-dsh-live-candidate-20261116/candidate-source/runtime/review-firewall.ps1'),[ref]$tokens,[ref]$errors); if($errors.Count){throw 'parse errors'}; & '.runtime-cache/r47-dsh-live-candidate-20261116/candidate-source/runtime/review-firewall.ps1' -Action Plan"]);
assert(!fs.existsSync(path.join(out,'live-check-001')));assert(!fs.existsSync(path.join(out,'approved-boundary-evidence.json')));
fs.writeFileSync(path.join(out,'static-checks.json'),JSON.stringify({checks,realStartupAuthorized:false,realDshProcesses:0,securitySettingsChanges:0,liveRootAbsent:true},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checks:checks.length,allExpectedExit:true,liveRootAbsent:true}));
