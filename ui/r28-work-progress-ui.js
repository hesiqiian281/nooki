(function(root){'use strict';
const LABELS={awaiting_approval:'等待范围批准',approved:'本次范围已批准',starting:'正在启动DSH',model_request:'正在请求工作模型',model_returned:'工作模型已返回',reading:'正在执行本次只读工具',read_completed:'只读回执已返回',completed:'主机已核验完成',cancelled:'已取消，未自动重发',failed:'未完成，未自动重试',unknown:'结果未确认，请核对记录'};
function create(document,api,{persona,container}={}){
 const cards=new Map();
 const node=(tag,text='')=>{const e=document.createElement(tag);e.textContent=text;return e;};
 function render(value){
   if(!value||value.personaId!==persona()||!/^p_[a-f0-9]{8}$/.test(value.personaId)||!/^[a-f0-9-]{36}$/.test(value.id||'')||!Object.hasOwn(LABELS,value.status)||!['qq_process','directory_count','directory_list'].includes(value.operation))return;
  const target=container();if(!target)return;
  let card=cards.get(value.id);
  if(!card){const box=node('section'),state=node('p'),details=node('details'),summary=node('summary','查看DSH公开进度、调用摘要与结果'),body=node('div'),stop=node('button','停止只读任务');
   details.open=false;details.append(summary,body);box.append(state,stop,details);target.append(box);card={box,state,details,body,stop};cards.set(value.id,card);
   stop.type='button';stop.addEventListener('click',async()=>{if(stop.disabled)return;stop.disabled=true;card.state.textContent='正在停止，等待在途调用和工具结算';try{const r=await api.cancelReadonlyWork({taskId:value.id,personaId:value.personaId});if(value.personaId===persona())card.state.textContent=r?.ok===true?'停止已结算；请核对公开记录':'停止未确认，不自动重试';}catch{if(value.personaId===persona())card.state.textContent='停止未确认，不自动重试';}});
  }
  card.state.textContent=LABELS[value.status];card.stop.hidden=['completed','failed','cancelled','unknown'].includes(value.status);card.body.replaceChildren();
  const calls=Number.isInteger(value.calls)&&value.calls>=0&&value.calls<=2?value.calls:0;
  card.body.append(node('p',`官方DeepSeek · MAX · 模型通道尝试 ${calls}/2 次 · 零自动重试；扣费以供应商记录为准`));
  const list=node('ol');for(const e of (Array.isArray(value.events)?value.events:[]).slice(-20)){if(LABELS[e?.phase])list.append(node('li',LABELS[e.phase]));}card.body.append(list);
  if(value.status==='completed'&&value.result?.verified===true&&typeof value.result.narrative==='string')card.body.append(node('p',value.result.narrative.slice(0,500)));
   if(value.status==='completed'&&value.result?.verified===true&&value.operation==='directory_list'){
    const facts=value.result.facts,list=node('ul'),kinds={file:'文件',directory:'文件夹',link:'链接（未跟随）',other:'其他'};
    for(const item of (facts?.entries||[]).slice(0,100))list.append(node('li',String(item.name)+' ['+(kinds[item.kind]||'未知')+']'));
    card.body.append(node('p',facts?.truncated?'以下是节选；未列出的项目未显示。':'以下为本次读取的当前层项目。'),list);
    card.details.open=true;
   }
  else if(value.status==='unknown')card.body.append(node('p','可能已经发生模型调用/读取和费用。结果未核实，未自动补发。'));
 }
 function clear(){for(const c of cards.values()){if(c.box.remove)c.box.remove();else c.box.replaceChildren();}cards.clear();}
 return{render,clear};
}
if(typeof module==='object'&&module.exports)module.exports={create};else root.WhaleR28WorkProgress={create};
})(typeof window==='object'?window:globalThis);
