'use strict';
// Pure projection: never reads target files, serializes arguments or emits stacks.
const path=require('node:path');
const OPS=new Set(['readFileSync','readFile','openSync','open','statSync','stat','lstatSync','lstat','realpathSync','realpath','realpathSync.native','realpath.native','existsSync','accessSync','access','readdirSync','readdir','createReadStream','writeFileSync','writeFile','appendFileSync','appendFile','mkdirSync','mkdir','unlinkSync','unlink','rmSync','rm','rmdirSync','rmdir','createWriteStream','renameSync','rename','copyFileSync','copyFile','linkSync','link','symlinkSync','symlink']);
function capture(){
 const previous=Error.prepareStackTrace;
 try{Error.prepareStackTrace=(_error,frames)=>frames;const e=new Error();Error.captureStackTrace(e,capture);return e.stack;}
 finally{Error.prepareStackTrace=previous;}
}
function create({owned,derived,systemRoot,moduleRoot,moduleFiles,sink,captureFrames=capture,pathApi=path}){
 const within=(base,target)=>{const r=pathApi.relative(base,pathApi.resolve(target));return r===''||r!=='..'&&!r.startsWith('..'+pathApi.sep)&&!pathApi.isAbsolute(r);};
 const known=new Map(moduleFiles.filter(n=>/^desktop\/[a-z0-9_-]+\.(?:js|cjs)$/i.test(n)).map(n=>[pathApi.resolve(moduleRoot,n).toLowerCase(),n]));
 const excluded=new Set(['desktop/isolated-joint.cjs','desktop/joint-io-diagnostic.cjs']);
 let phase='admission',count=0,dropped=0;const events=[];
 function category(target){
  if(typeof target==='number')return 'descriptor';
  if(typeof target!=='string')return 'invalid';
  if(/^\\\\[?.]\\/.test(target))return 'extended_namespace';
  if(within(owned,target))return 'owned';if(within(derived,target))return 'derived';
  if(systemRoot&&within(systemRoot,target))return 'system_resource';return 'outside';
 }
 function caller(){
  let runtime=false;const accepted=[];
  for(const frame of captureFrames().slice(0,24)){
   let file,line;try{file=frame.getFileName();line=frame.getLineNumber();}catch{continue;}
   if(typeof file!=='string')continue;
   if(file.startsWith('node:')){runtime=true;continue;}
   const id=known.get(pathApi.resolve(file).toLowerCase());if(!id||excluded.has(id))continue;
   accepted.push({module:id,line:Number.isSafeInteger(line)&&line>0&&line<10000000?line:null});if(accepted.length===3)break;
  }
  return accepted.length?accepted:[{module:runtime?'node-runtime':'unattributed',line:null}];
 }
 return Object.freeze({
  setPhase(value){if(!['admission','runtime'].includes(value))throw Error('diagnostic_phase_invalid');phase=value;},
  denied(operation,target,write){
   count++;const event={sequence:count,phase,operation:OPS.has(operation)?operation:'other',access:write===true?'write':'read',targetCategory:category(target),callers:caller()};
   if(events.length<16)events.push(event);else dropped++;
   // Only explicitly built enum/known-module fields can reach the sink.
   sink({schema:1,count,dropped,events:events.map(e=>({...e,callers:e.callers.map(c=>({...c}))}))});
  },
 });
}
module.exports={create};
