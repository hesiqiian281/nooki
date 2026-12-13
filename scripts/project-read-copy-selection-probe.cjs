'use strict';
// Serial raw private-worker refusals over own fixtures only, never a user root.
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { createOwnedCopySelectionPortForTest, installedProjectPython } = require('../desktop/project-read-native-port');
const ROOT = path.resolve(__dirname,'..');
if (process.argv.length !== 2) throw Error('arguments_invalid');
const stage=fs.mkdtempSync(path.join(ROOT,'.runtime-cache/project-read-c2-native-'));
const cases=['prepare-before-selection','authorize-before-selection','selected-wrong-digest','selection-replay','unlisted-file'];
const rows=[];
(async()=>{
  for(const name of cases){
    const abort=new AbortController();
    const port=createOwnedCopySelectionPortForTest({enabled:true,python:installedProjectPython(),expiresAtMs:Date.now()+10000,signal:abort.signal});
    let answer;
    try{
      assert.equal((await port.seed()).ok,true);
      if(name==='prepare-before-selection')answer=await port.prepare();
      if(name==='authorize-before-selection')answer=await port.authorize('0'.repeat(64));
      if(name==='selected-wrong-digest'){
        assert.equal((await port.selectFiles(['docs/info.md'])).ok,true);
        const metadata=await port.prepare(); assert.equal(metadata.result.files.length,1);
        assert.equal(metadata.result.files[0].relative,'docs/info.md');
        answer=await port.authorize('0'.repeat(64));
      }
      if(name==='selection-replay'){
        assert.equal((await port.selectFiles(['src/a.js'])).ok,true);
        answer=await port.selectFiles(['docs/info.md']);
      }
      if(name==='unlisted-file')answer=await port.selectFiles(['unselected/omitted.txt']);
      const expected=name==='prepare-before-selection'?'selection_invalid':name.includes('authorize')||name==='selected-wrong-digest'?'approval_invalid':'protocol_invalid';
      assert.equal(answer.ok,false); assert.equal(answer.code,expected);
      assert.equal(answer.state.readBytes,0); assert.equal(answer.state.readCalls,0);
      await port.close(); assert.equal(port.state().exited,true);
      assert.equal(port.state().exitCode,expected==='protocol_invalid'?2:0);
      rows.push({case:name,passed:true,code:answer.code,state:port.state()});
      fs.writeFileSync(path.join(stage,'report.json'),JSON.stringify({passed:rows.length===cases.length,count:rows.length,cases:rows,stage,realUserRootsRead:false,realApiCalled:false},null,2)+'\n');
      process.stdout.write(name+': pass\n');
    } finally {abort.abort();await port.close();}
  }
  process.stdout.write('Evidence: '+stage+'\n');
})().catch(e=>{fs.writeFileSync(path.join(stage,'failure.txt'),e.stack||String(e));process.stderr.write((e.stack||String(e))+'\n');process.exitCode=1;});
