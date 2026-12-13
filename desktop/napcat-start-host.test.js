'use strict';
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const { EventEmitter } = require('node:events');
const { preflight, createNapcatStartHost } = require('./napcat-start-host');
test('preflight accepts only exact successful bounded output and hides its own console', async () => {
  for(const [code,output,clear] of [[0,'clear\r\n',true],[1,'clear',false],[0,'busy',false],[0,'unknown',false]]) {
    let options; const result=await preflight((_cmd,_args,o)=> { options=o; const child=new EventEmitter(); child.stdout=new EventEmitter();
      queueMicrotask(()=>{child.stdout.emit('data',Buffer.from(output));child.emit('close',code);}); return child; },path.win32,'C:\\Windows');
    assert.equal(result.clear,clear);assert.equal(options.windowsHide,true);
  }
});
test('unreviewed directory, disabled channel and disposed host cannot read or launch', async () => {
  let reads=0,spawned=0,enabled=false,dir='D:\\other';
  const host=createNapcatStartHost({path:path.win32,fs:{get promises(){reads++;throw Error('no');}},spawn(){spawned++;},
    dialog:{},parent:()=>null,enabled:()=>enabled,currentDir:()=>dir,systemRoot:'C:\\Windows'});
  assert.equal((await host.start()).ok,false);enabled=true;assert.equal((await host.start()).ok,false);
  host.dispose();assert.equal((await host.start()).ok,false);assert.equal(reads,0);assert.equal(spawned,0);
});
