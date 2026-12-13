const r = require('../.runtime-cache/eslint.json');
const path = require('node:path');
const byFile = {}, ids = new Set(), unused = [];
for (const f of r) {
  const name = path.basename(f.filePath);
  for (const m of f.messages) {
    if (m.ruleId === null) { console.log("PARSE", name, m.line, m.message.slice(0, 80)); continue; }
    byFile[name] = (byFile[name] || 0) + 1;
    if (m.ruleId === 'no-undef') { const g = /'([^']+)'/.exec(m.message); if (g) ids.add(g[1]); }
    if (m.ruleId === 'no-unused-vars') unused.push(name + ':' + m.line + ' ' + m.message.slice(0, 60));
  }
}
console.log('--- top files ---');
Object.entries(byFile).sort((a, b) => b[1] - a[1]).slice(0, 10).forEach(([f, n]) => console.log(n, f));
console.log('--- undefined identifiers ---');
console.log([...ids].join(", "));
console.log('--- unused (first 12) ---');
console.log(unused.slice(0, 12).join("\n"));