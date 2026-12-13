'use strict';
// Protocol source: https://api-docs.deepseek.com/guides/thinking_mode/ (2026-11-11).
// Tools require all prior assistant reasoning, including non-tool turns. Never
// return reasoning to DSH, UI, persistence, diagnostics, or ordinary chat history.
function createReasoningBroker({taskId,sessionId,transport,maxTokens=100000}) {
 if(typeof taskId!=='string'||!taskId||typeof sessionId!=='string'||!sessionId||typeof transport!=='function'||!Number.isInteger(maxTokens)||maxTokens<1||maxTokens>100000)throw Error('broker_contract');
 let closed=false,busy=false;const turns=[],ids=new Set();
 const visible=m=>({role:'assistant',content:m.content??'',...(m.tool_calls?.length?{tool_calls:m.tool_calls}:{})});
 const canonical=m=>JSON.stringify(visible(m));
 async function modelCall({task,messages,tools}){
  if(closed||busy||task?.id!==taskId||!Array.isArray(messages)||!Array.isArray(tools)||tools.length!==1)throw Error('broker_scope');
  busy=true;
  try{
   let n=0;const replay=messages.map(m=>{
    if(Object.hasOwn(m,'reasoning_content'))throw Error('untrusted_reasoning');
    if(m.role==='tool' && !ids.has(m.tool_call_id))throw Error('tool_result_identity');
    if(m.role!=='assistant')return structuredClone(m);
    const prior=turns[n++];if(!prior||prior.visible!==canonical(m))throw Error('assistant_history_mismatch');
    return {...structuredClone(m),reasoning_content:prior.reasoning};
   });
   if(n!==turns.length)throw Error('assistant_history_missing');
   const raw=await transport({model:'deepseek-flash',thinking:{type:'enabled'},reasoning_effort:'max',max_tokens:maxTokens,messages:replay,tools:structuredClone(tools),parallel_tool_calls:false});
   if(closed)throw Error('broker_closed');
   const choice=raw?.choices?.[0],m=choice?.message;
   if(raw?.choices?.length!==1||!m||typeof m.reasoning_content!=='string'||m.reasoning_content.length>1000000||!['stop','tool_calls'].includes(choice.finish_reason)||(m.content!==null&&typeof m.content!=='string'))throw Error('reasoning_response_contract');
   const calls=m.tool_calls||[];
   if(!Array.isArray(calls)||calls.length>1)throw Error('tool_contract');
   for(const c of calls){if(c.type!=='function'||typeof c.id!=='string'||!c.id||ids.has(c.id)||c.function?.name!==tools[0]?.function?.name||typeof c.function.arguments!=='string')throw Error('tool_identity');ids.add(c.id);}
   if((choice.finish_reason==='tool_calls')!==Boolean(calls.length))throw Error('tool_finish_mismatch');
   const clean=visible(m);turns.push({visible:canonical(clean),reasoning:m.reasoning_content});
   return {message:clean,usage:structuredClone(raw.usage),finish:choice.finish_reason};
  }finally{busy=false;}
 }
 function close(){closed=true;for(const t of turns)t.reasoning='';turns.length=0;ids.clear();}
 return Object.freeze({modelCall,close});
}
module.exports={createReasoningBroker};
