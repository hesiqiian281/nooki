'use strict';
// Main-private authority adapter. The shared memory core cannot issue permission.
const parents=require('./project-read-local-parent'),memory=require('./local-code-snapshot'),scopes=require('./local-code-scope');
function fail(code){throw new memory.SnapshotError(code);}
function createCapturedScope({enabled=false,parent,owner,capture}={}) {
  if(typeof enabled!=='boolean')fail('enablement_invalid');if(!enabled)return null;
  if(!parents.isBodyViewParent(parent))fail('scope_invalid');
  let inner,snapshot,closed=false,busy=false,signal;
  function retire(){if(closed)return;closed=true;inner?.close();if(snapshot)memory.releaseMemorySnapshot(snapshot);signal?.removeEventListener('abort',retire);}
  try {
    const context=parent.claimBodyView(owner,capture),{binding,deadline,expiresAtMs,clock,wall}=context;
    snapshot=memory.createMemorySnapshot({enabled:true,entries:context.entries});parent.checkView(owner);
    signal=parent.signal(owner);
    inner=scopes.createMemoryScope({enabled:true,snapshot,binding,deadline,expiresAtMs,clock,wall,
      current:()=>{parent.checkView(owner);return {snapshot,binding};}});
    signal.addEventListener('abort',retire,{once:true});if(signal.aborted){retire();fail('cancelled');}
    return Object.freeze({
      describe(){parent.checkView(owner);if(closed)fail('closed');return {...inner.describe(),source:'selected-copy-capture-only',binding:{...binding}};},
      status(){return {...inner.status(),source:'selected-copy-capture-only',closed,parent:parent.state(owner),runtimeAuthorizationIssued:true,modelSlots:0};},
      async close(){retire();parent.dispose();await parent.settled();return this.status();},
      async execute(request){
        const denied=code=>({version:scopes.VERSION,requestId:null,ok:false,code});
        if(busy)return denied('busy');if(closed)return denied('closed');
        if(!memory.dataObject(request)||!['list','read','search'].includes(request.operation))return denied('request_invalid');
        busy=true;let step=null;
        try {
          parent.checkView(owner);step=await parent.reserveAction(owner,'view_'+request.operation);
          const response=inner.execute(request);
          await parent.settleAction(owner,step,parent.state(owner).io);step=null;
          parent.checkView(owner);if(closed)fail('closed');
          return response.ok?{...response,code:'captured_read_verified',delivery:'captured-local-only'}:response;
        }catch{
          parent.dispose('source_unavailable');
          if(step)try{await parent.settleAction(owner,step,parent.state(owner).io);}catch{/* fixed stop reason and accounting retained */}
          retire();return denied('source_unavailable');
        }finally{busy=false;}
      }
    });
  }catch(error){retire();parent.dispose('source_unavailable');throw error;}
}
module.exports=Object.freeze({createCapturedScope});
