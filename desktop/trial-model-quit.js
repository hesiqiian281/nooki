'use strict';
function install(app, model, report) {
  let complete=false, waiting=false, uncertain=false;
  app.on('before-quit', event => {
    if(complete)return;
    event.preventDefault();
    if(waiting||uncertain)return;
    waiting=true;
    Promise.resolve().then(()=>model.close()).then(()=>{
      complete=true;waiting=false;app.quit();
    },()=>{
      waiting=false;uncertain=true;
      report('模型任务尚未确认全部结束，退出已暂停。请保留窗口并检查任务状态；不要将此提示视为费用或进程已回收。');
    });
  });
}
module.exports={install};
