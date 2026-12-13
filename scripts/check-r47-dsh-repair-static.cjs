'use strict';
const fs=require('node:fs'),path=require('node:path'),cp=require('node:child_process'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),out=path.join(root,'.runtime-cache/r47-dsh-offline-repair-20261116'),runtime=path.join(out,'candidate-source/runtime');
const python=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r47-sticker-protocol/bundle/win-unpacked/resources/runtime/python.exe');
const cwd=fs.mkdtempSync(path.join(out,'static-cwd-')),checks=[];
function run(label,exe,args,work=root,expected=0){const r=cp.spawnSync(exe,args,{cwd:work,windowsHide:true,encoding:'utf8',timeout:15000});
  checks.push({label,command:[exe,...args],cwd:work,exit:r.status,error:r.error?.code||null,expected});
  if(r.status!==expected||r.error){fs.writeFileSync(path.join(out,'static-failure-'+Date.now()+'.json'),JSON.stringify({checks,stderr:r.stderr},null,2),{flag:'wx'});}
  assert.equal(r.status,expected,r.stderr);assert(!r.error);return r;}
for(const work of [root,cwd]){
  run('cold source and SDK checks',python,['-I','-B',path.join(root,'scripts/check-r47-dsh-repair-materials.py')],work);
  const r=run('default DSH plan only',python,['-I','-B',path.join(root,'scripts/run-r47-dsh-repaired-audit.py')],work);assert.equal(JSON.parse(r.stdout).realStartupAuthorized,false);
}
run('unapproved DSH rejected synchronously',python,['-I','-B',path.join(root,'scripts/run-r47-dsh-repaired-audit.py'),'--approved-run'],root,1);
const probe=path.join(out,'candidate-source/operator/probe-driver.py');
const plan=run('default probe plan only',python,['-I','-B',probe]);assert.equal(JSON.parse(plan.stdout).approved,false);
run('unapproved probes rejected before I/O',python,['-I','-B',probe,'--approved-run'],root,1);
for(const file of ['http-profile.cjs','http-runtime.mjs','runtime-metrics.mjs','live-child.mjs','network-canary.mjs','file-canary.mjs','boundary-listener.mjs'])run('syntax '+file,process.execPath,['--check',path.join(runtime,file)]);
run('PowerShell parse only','powershell.exe',['-NoProfile','-Command',"$tokens=$null; $errors=$null; [void][System.Management.Automation.Language.Parser]::ParseFile((Join-Path (Get-Location) '.runtime-cache/r47-dsh-offline-repair-20261116/candidate-source/runtime/review-firewall.ps1'),[ref]$tokens,[ref]$errors); if($errors.Count){throw 'parse errors'}"]);
assert(!fs.existsSync(path.join(out,'live-check-001')));assert(!fs.existsSync(path.join(out,'approved-boundary-evidence.json')));assert(!fs.existsSync(path.join(out,'probe-attempt-started.json')));
fs.writeFileSync(path.join(out,'static-checks.json'),JSON.stringify({checks,noLiveRoot:true,noApprovalIssued:true,realDsh:0,realProbes:0,firewallActions:0},null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({checks:checks.length,allExpectedExit:true,noLiveRoot:true}));
