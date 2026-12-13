'use strict';
const PERSONA='p_b0230001';
function valid(id){return !id||id===PERSONA;}
function create(model){
 return {
  personas:()=>({ok:true,personas:[{id:PERSONA,name:'鲸鱼娘 N1+B'}],trial:true}),
  history:id=>valid(id)?model.history():({ok:false,error:'本试用仅使用鲸鱼娘 N1+B'}),
  status:()=>({ok:true,status:'expired',error:'试用不自动恢复或重试请求；请查看本次内存历史。'}),
  valid,
 };
}
module.exports={create,PERSONA,valid};