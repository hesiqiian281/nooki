'use strict';
const assert=require('node:assert/strict');
module.exports=function patch(source){
 const anchor=" const readRoots=[owned,path.join(root,'derived-copy')];";assert.equal(source.split(anchor).length,2);
 let code=source.replace(anchor,` const diagnosticWrite=fs.writeFileSync.bind(fs);
 const privateDiagnostic=require('./joint-io-diagnostic.cjs').create({owned,derived:path.join(root,'derived-copy'),systemRoot:process.env.SystemRoot||process.env.SYSTEMROOT,
  moduleRoot:path.join(process.resourcesPath,'app.asar'),moduleFiles:meta.whaleJointIsolation.diagnosticModules,
  sink:value=>diagnosticWrite(path.join(owned,'io-denials.json'),JSON.stringify(value,null,2))});
${anchor}`);
 code=code.replace('function check(p,write=false){','function check(p,write=false,operation){');
 const denial="observed.privateIoDenied++;throw Error('joint_private_io_denied');";assert.equal(code.split(denial).length,2);
 code=code.replace(denial,"observed.privateIoDenied++;try{privateDiagnostic.denied(operation,p,write);}catch{}throw Error('joint_private_io_denied');");
 const read='fs.constants.O_APPEND))!==0);return original.call';assert.equal(code.split(read).length,2);
 code=code.replace(read,'fs.constants.O_APPEND))!==0,name);return original.call')
  .replaceAll('check(p);return original.native',"check(p,false,name+'.native');return original.native")
  .replaceAll('check(p,true);return original.call','check(p,true,name);return original.call')
  .replaceAll("check(a,name.startsWith('rename'));check(b,true);","check(a,name.startsWith('rename'),name);check(b,true,name);")
  .replaceAll("String(args[0])));if(['rename','copyFile'].includes(name))check(args[0],true);","String(args[0])),name);if(['rename','copyFile'].includes(name))check(args[0],true,name);");
 const phase=" app.on('web-contents-created'";assert.equal(code.split(phase).length,2);code=code.replace(phase," privateDiagnostic.setPhase('runtime');\n"+phase);
 assert(code.includes('assert.equal(observed.privateIoDenied,1)'));return code;
};
