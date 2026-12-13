'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { resources: names } = require('./intent');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
function inventory(directory) {
  const root = path.resolve(directory);
  if (fs.realpathSync(root).toLowerCase() !== root.toLowerCase()) throw Error('resource_root_link');
  return Object.fromEntries(Object.entries(names).map(([id, name]) => {
    const file = path.join(root, id === 'requirements' ? 'requirements.txt' : 'checklist.txt');
    if (fs.lstatSync(file).isSymbolicLink()) throw Error('resource_link');
    const body = fs.readFileSync(file); if (body.length > 32000) throw Error('resource_size');
    return [id, Object.freeze({ id, name, file, sha256: sha(body), bytes: body.length })];
  }));
}
function read(resource) {
  if (fs.lstatSync(resource.file).isSymbolicLink()) throw Error('resource_link');
  const body = fs.readFileSync(resource.file);
  if (sha(body) !== resource.sha256) throw Error('resource_changed');
  return body.toString('utf8');
}
function verify(candidate, task, receipt, resource) {
  if (!candidate || candidate.schema !== 1 || candidate.taskId !== task.id
      || !['completed', 'partial', 'pending', 'failed', 'cancelled', 'uncertain'].includes(candidate.status)
      || !Array.isArray(candidate.facts) || candidate.facts.length > 100) throw Error('result_schema');
  if (!receipt || receipt.resourceId !== resource.id || receipt.sha256 !== resource.sha256) throw Error('read_receipt_missing');
  const text = read(resource); if (receipt.content !== text) throw Error('read_receipt_body');
  const lines = text.split(/\r?\n/);
  const expected = lines.flatMap((quote, n) => /^待(?:明确|验证)：/.test(quote)
    ? [{ resourceId: resource.id, line: n + 1, quote, sha256: resource.sha256 }] : []);
  const seen = new Set();
  for (const fact of candidate.facts) {
    if (Object.keys(fact).sort().join(',') !== 'line,quote,resourceId,sha256' || fact.resourceId !== resource.id
        || fact.sha256 !== resource.sha256 || !Number.isInteger(fact.line) || fact.line < 1
        || lines[fact.line - 1] !== fact.quote || !/^待(?:明确|验证)：/.test(fact.quote)
        || seen.has(fact.line)) throw Error('fact_not_verified');
    seen.add(fact.line);
  }
  const complete = candidate.status === 'completed' && candidate.facts.length === expected.length;
  return { status: !['completed', 'partial'].includes(candidate.status) ? candidate.status
      : complete ? 'completed' : candidate.facts.length ? 'partial' : 'uncertain',
    facts: candidate.facts, artifacts: [{ resourceId: resource.id, name: resource.name, sha256: resource.sha256 }],
    unverified: ['仅核对合成材料的字面标注；真实模型理解与现实效果未验证。'],
    missingItems: expected.filter(item => !seen.has(item.line)).length };
}
function report(result) {
  const prefix = result.status === 'completed' ? '本鲸核对完这份样例了，下面这些能和原文对上：'
    : result.status === 'partial' ? '本鲸只核实了下面这些，剩下的还不能算完成：'
      : '这次还没有能核对的完整结果，本鲸先不把它算完成。';
  return prefix + (result.facts?.length ? '\n' + result.facts.map(f => `${f.resourceId}:${f.line}  ${f.quote}`).join('\n') : '')
    + '\n' + (result.unverified || []).join('\n');
}
module.exports = { inventory, read, verify, report, sha };
