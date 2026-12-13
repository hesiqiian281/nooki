'use strict';
// Public phases only. Never render model reasoning, raw IPC or credentials.
(function(){
 const phases={awaiting_approval:'等待本次范围批准',approved:'本次范围已批准',starting:'正在启动 DSH',reading:'正在执行批准的只读检查',read_completed:'已获得只读回执',completed:'已完成并核验',cancelled:'任务已取消',failed:'任务未完成'};
 function render(document,receipt){
  const card=document.createElement('details');card.className='r24-work-receipt';
  const title=document.createElement('summary');title.textContent='DSH 工作记录';card.append(title);
  const info=document.createElement('p');info.textContent='工作过程单独保存，不加入普通聊天上下文。';card.append(info);
  const list=document.createElement('ol');
  for(const value of (receipt?.events||[]).slice(0,20)){const name=typeof value==='string'?value:value?.phase;if(!phases[name])continue;const row=document.createElement('li');row.textContent=phases[name];list.append(row);}
  card.append(list);return card;
 }
 window.whaleR24Work={render};
})();
