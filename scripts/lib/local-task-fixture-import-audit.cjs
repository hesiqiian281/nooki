'use strict';
// Build-time audit using the already installed ESLint parser. Never executes audited modules.
const { parse } = require('espree');
const path = require('node:path').posix;
function walk(node, visit, parent = null) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') visit(node, parent);
  for (const [key, value] of Object.entries(node)) {
    if (['loc', 'range', 'tokens', 'comments'].includes(key)) continue;
    if (Array.isArray(value)) value.forEach(item => walk(item, visit, node));
    else if (value && typeof value === 'object') walk(value, visit, node);
  }
}
function scanImports(source) {
  const imports = [], violations = [];
  let tree;
  try { tree = parse(source, { ecmaVersion: 'latest', sourceType: 'commonjs', loc: true }); }
  catch { return { imports, violations: [{ code: 'parse_failed', line: null }] }; }
  const bad = (code, node) => violations.push({ code, line: node.loc?.start.line || null });
  const name = node => node?.type === 'Identifier' ? node.name : node?.type === 'Literal' ? node.value : null;
  const direct = node => node?.type === 'CallExpression' && node.callee.type === 'Identifier' && node.callee.name === 'require';
  const importedNames = new Set();
  walk(tree, node => {
    if (node.type === 'VariableDeclarator' && direct(node.init) && node.id.type === 'Identifier') importedNames.add(node.id.name);
  });
  walk(tree, (node, parent) => {
    if (node.type === 'Identifier' && node.name === 'require') {
      if (!direct(parent) || parent.callee !== node) bad('require_alias_or_property', node);
    }
    if (direct(node)) {
      const value = node.arguments.length === 1 && node.arguments[0].type === 'Literal' ? node.arguments[0].value : null;
      if (typeof value !== 'string') bad('dynamic_require', node);
      else imports.push({ specifier: value, line: node.loc.start.line });
      if (parent?.type === 'VariableDeclarator' && parent.id.type === 'ObjectPattern') {
        for (const property of parent.id.properties) if (property.type !== 'Property' || property.computed || /ForTest$/.test(name(property.key) || '')) bad('test_or_dynamic_import_binding', property);
      }
    }
    if (node.type === 'ImportExpression' || node.type === 'ImportDeclaration') bad('dynamic_or_esm_import', node);
    if (['CallExpression', 'NewExpression'].includes(node.type) && ['eval', 'Function'].includes(name(node.callee))) bad('code_evaluation', node);
    if (node.type === 'MemberExpression') {
      const property = name(node.property);
      if (property === 'require') bad('indirect_require', node);
      if (importedNames.has(name(node.object)) || direct(node.object)) {
        if ((node.computed && node.property.type !== 'Literal') || /ForTest$/.test(property || '')) bad('test_or_dynamic_import_access', node);
      }
    }
  });
  return { imports, violations };
}
function resolveRelative(owner, specifier, files) {
  if (!specifier.startsWith('.')) return null;
  const target = path.normalize(path.join(path.dirname(owner), specifier));
  if (target.startsWith('../') || path.isAbsolute(target)) return null;
  const candidates = [target, target + '.js', target + '.cjs', target + '.json'].filter(file => files.has(file));
  return candidates.length === 1 ? candidates[0] : null;
}
function auditFixtureImports(sources, policy) {
  const violations = [], edges = [], visited = new Set();
  const names = Object.keys(policy.imports), allowed = new Set(names);
  const queue = [...policy.roots];
  if (policy.schema !== 'fixture-import-edges-v1' || !['C2-3A-offline-only', 'C2-3B-source-diagnostic'].includes(policy.phase)) throw new Error('invalid_import_policy');
  while (queue.length) {
    const file = queue.shift(); if (visited.has(file)) continue; visited.add(file);
    if (!allowed.has(file) || typeof sources[file] !== 'string') { violations.push({ file, code: 'source_missing' }); continue; }
    if (file.endsWith('.json')) {
      try { JSON.parse(sources[file]); } catch { violations.push({ file, code: 'json_invalid' }); }
      if (policy.imports[file].length) violations.push({ file, code: 'json_imports_invalid' });
      continue;
    }
    const scanned = scanImports(sources[file]); violations.push(...scanned.violations.map(row => ({ file, ...row })));
    const specs = [...new Set(scanned.imports.map(row => row.specifier))].sort();
    if (JSON.stringify(specs) !== JSON.stringify([...policy.imports[file]].sort())) violations.push({ file, code: 'import_set_changed', actual: specs });
    for (const row of scanned.imports) {
      if (!policy.imports[file].includes(row.specifier)) continue;
      const ordinary = policy.phase === 'C2-3B-source-diagnostic' && file === 'desktop/source-launch.js' && row.specifier === './main';
      if (ordinary) { edges.push({ from: file, to: 'desktop/main.js', line: row.line, boundary: 'ordinary-only-VM-verified' }); continue; }
      const target = resolveRelative(file, row.specifier, allowed);
      if (row.specifier.startsWith('.') && !target) violations.push({ file, code: 'relative_edge_unresolved', ...row });
      else if (target) queue.push(target);
      edges.push({ from: file, to: target || row.specifier, line: row.line });
    }
  }
  for (const file of names) if (!visited.has(file)) violations.push({ file, code: 'unreachable_policy_entry' });
  return { passed: violations.length === 0, modules: [...visited].sort(), edges, violations,
    boundary: 'Exact static imports in the current offline diagnostic closure only. Not a JS sandbox, production launch proof, side-effect proof or arbitrary-code permission.' };
}
module.exports = { scanImports, auditFixtureImports };
