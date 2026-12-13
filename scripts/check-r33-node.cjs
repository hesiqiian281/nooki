'use strict';
// Reuse R32's candidate remapping; retain original tests and their safety cases.
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),assert=require('node:assert/strict');
const original=path.join(__dirname,'check-r32-node.cjs');let code=fs.readFileSync(original,'utf8');
code=code.replaceAll('candidate-ph1-r32-chat-repairs','candidate-ph1-r33-daily-experience').replaceAll('r32-chat-repairs-20261112','r33-daily-experience-20261112').replaceAll('鲸鱼娘 R32 · 图库提醒与分条修复','鲸鱼娘 R33 · 提醒与日常体验');
const directParts="path.join(root, 'desktop/r32-chat-parts.test.js')";assert(code.includes(directParts));
code=code.replace(', '+directParts,'');
const readStep="let source = fs.readFileSync(from, 'utf8')";assert(code.includes(readStep));
code=code.replace(readStep,readStep+".replaceAll('candidate-ph1-r32-chat-repairs','candidate-ph1-r33-daily-experience')");
const marker="for (const name of ['desktop/chat-persona-memory-ui.test.js'";assert(code.includes(marker));
code=code.replace(marker,"files.push(path.join(root, 'desktop/r33-daily-experience.test.js'));\nfor (const name of ['desktop/r32-chat-parts.test.js', 'desktop/chat-delivery.test.js', 'desktop/r28-daily-ui.test.js', 'desktop/r26-capabilities-ui.test.js', 'desktop/r26-capability-ipc.test.js', 'desktop/r27-daily-ipc.test.js', 'desktop/chat-persona-memory-ui.test.js'");
const hook='  // Only actual require statements, not source.indexOf';assert(code.includes(hook));
code=code.replace(hook,`  if (name === 'desktop/r29-gallery-ui.test.js') {
    const old = 'assert.match(f.status.textContent, /由你点击发送/)';
    if(source.split(old).length !== 2)throw Error('selection expectation moved');
    source=source.replace(old,'assert.equal(f.panel.hidden, true)');
  }
  if(name==='desktop/r32-chat-parts.test.js') {
    const collapsed=".replaceAll('candidate-ph1-r33-daily-experience', 'candidate-ph1-r33-daily-experience')";
    if(source.split(collapsed).length!==2)throw Error('nested fixture mapping moved');
    source=source.replace(collapsed,".replaceAll('candidate-ph1-r30-daily-integration', 'candidate-ph1-r33-daily-experience')");
  }
  if(name === 'desktop/r28-daily-ui.test.js') {
    const old='box.children[0].src';
    if(source.split(old).length !== 2)throw Error('image selector moved');
    source=source.replace(old,"box.children.find(e => e.tag === 'img').src");
    const start=source.indexOf("test('host epoch change, hidden view and invalid asset payload"),end=source.indexOf("test('late tick reply",start);
    if(start<0||end<start)throw Error('media failure test moved');
    let block=source.slice(start,end);const count='assert.equal(box.children.length, 0);';
    if(block.split(count).length!==2)throw Error('media child assertion moved');
    block=block.replace(count,"assert.equal(box.children.filter(e => e.tag === 'img').length, 0); assert.match(box.children.find(e => e.tag === 'small').textContent, /未能显示/);");
    source=source.slice(0,start)+block+source.slice(end);
  }
  if(name==='desktop/chat-delivery.test.js') {
    source=source.replace("source.indexOf('  const pendingAttachments', start)","source.indexOf('  window.whaleR27Daily?.localActivity();', start)");
  }
  if(name==='desktop/r27-daily-ui.test.js') {
    const old='assert.equal(box.children[4].children.length,0);check.checked=true;';
    if(source.split(old).length!==2)throw Error('empty overview assertion moved');
    source=source.replace(old,"assert.equal(box.children[4].children.length,1);assert.match(box.children[4].children[0].textContent,/暂无提醒/);check.checked=true;");
  }
  // Only actual require statements, not source.indexOf`);
const compiled=new Module(original,module);compiled.filename=original;compiled.paths=module.paths;compiled._compile(code,original);
