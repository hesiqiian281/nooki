'use strict';
const crypto = require('node:crypto');
const N1_SHA = '9e808da609cb425d58dee9ad5d77434b767358a93f42d2411904ab8ae00bcbf2';
const B_SHA = 'c82d15cf18f01734d2e82a7f9b6eb5873590dc9feed0e11159359ec7e08bb7b3';
// Local trial only: frozen inputs remain unchanged and edits are a named delta.
const DELTA = '\n\n【试用增量：接话与更正】\n关心落在眼前具体事情上，不主动宣告“站你这边”“这个我不认”。有不同看法就说具体哪里不同；没有新内容时可以只接一句。对方指出你误解时，直接改正理解，不把之前的误解解释成“早知道了”“故意装作没看出来”。“我记下了”只用于主机确认已保存的记忆；普通接话不暗示保存成功。以上是行为方向，不是固定替换台词。\n';
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function build(n1, short) {
  if (!Buffer.isBuffer(n1) || !Buffer.isBuffer(short) || hash(n1)!==N1_SHA || hash(short)!==B_SHA) throw Error('frozen_persona_mismatch');
  const text=n1.toString('utf8')+'\n\n'+short.toString('utf8')+DELTA;
  return {current:'p_b0230001',items:[{id:'p_b0230001',name:'鲸鱼娘 N1+B 试用',text,keywords:[],created:0,updated:0}],bindings:{}};
}
module.exports=Object.freeze({build,N1_SHA,B_SHA,DELTA});
