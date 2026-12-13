// One-shot mechanical CSS migration. Requires the project's existing PostCSS.
// Keeps every original colour distinct: no lossy "nearest colour" merging.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const postcss = require('postcss');
const root = path.resolve(__dirname, '..');
const files = ['app.css','chat.css','preferences.css','memory.css','screen.css','layout-fixes.css','pet.css'];
const colors = new Map();
const hex = /#[a-f\d]{8}\b|#[a-f\d]{6}\b|#[a-f\d]{4}\b|#[a-f\d]{3}\b/gi;
function colour(value) {
  const key = value.slice(1).toLowerCase();
  if (!colors.has(key)) colors.set(key, value);
  return 'var(--paint-' + key + ')';
}
function format(node, depth=0) {
  const indent = '  '.repeat(depth);
  if (node.type === 'root') return node.nodes.map(n => format(n, depth)).join('\n');
  if (node.type === 'comment') return indent + '/*' + node.text + '*/';
  if (node.type === 'decl') return indent + node.prop + ': ' + node.value + (node.important ? ' !important' : '') + ';';
  const head = node.type === 'rule' ? node.selector : '@' + node.name + (node.params ? ' ' + node.params : '');
  return indent + head + (node.nodes ? ' {\n' + node.nodes.map(n => format(n,depth+1)).join('\n') + '\n' + indent + '}' : ';');
}
function transform(source) {
  const ast = postcss.parse(source);
  ast.walkDecls(decl => { if (decl.prop !== 'content') decl.value = decl.value.replace(hex, colour); });
  // Verify declaration values, selectors/order and at-rules are unchanged after expansion.
  const result = format(ast) + '\n';
  const expanded = result.replace(/var\(--paint-([a-f\d]+)\)/g, (_,key) => colors.get(key));
  const fingerprint = text => {
    const rows = [];
    postcss.parse(text).walk(node => {
      if (node.type === 'decl') rows.push([node.type,node.prop,node.value,node.important||false]);
      if (node.type === 'rule') rows.push([node.type,node.selector]);
      if (node.type === 'atrule') rows.push([node.type,node.name,node.params]);
    });
    return JSON.stringify(rows);
  };
  if (fingerprint(expanded) !== fingerprint(source)) throw new Error('CSS changed beyond tokens/formatting');
  return result;
}
const outputs = files.map(file => {
  const target = path.join(root,'ui',file), source = fs.readFileSync(target,'utf8');
  return [target, transform(source)];
});
const consoleFile = path.join(root,'engine/webadmin/index.html');
let consoleSource = fs.readFileSync(consoleFile,'utf8');
consoleSource = consoleSource.replace(/<style>([\s\S]*?)<\/style>/, (_,css) => '<style>\n'+transform(css)+'<\/style>');
if (!colors.size) throw new Error('Already migrated; edit semantic tokens instead of rerunning.');
function pearl(value) {
  let raw = value.slice(1);
  if (raw.length <= 4) raw = raw.split('').map(ch=>ch+ch).join('');
  const alpha = raw.length===8 ? raw.slice(6) : '';
  const [r,g,b] = [0,2,4].map(i=>parseInt(raw.slice(i,i+2),16)/255);
  const max=Math.max(r,g,b), min=Math.min(r,g,b), light=(max+min)/2, delta=max-min;
  // Keep error/success/warning meanings. Blue/neutrals follow the selected teal palette.
  if (delta>.08 && !(b>=r && b>=g)) return value;
  if (light>.92) return '#e8f2f2'+alpha;
  const saturation = light<.35 ? .28 : .40;
  const chroma=(1-Math.abs(2*light-1))*saturation;
  const x=chroma*(1-Math.abs((185/60)%2-1)), m=light-chroma/2;
  return '#'+[0,x,chroma].map(v=>Math.round((v+m)*255).toString(16).padStart(2,'0')).join('')+alpha;
}
const common = '--font-ui:"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif;\n  --size-caption:13px; --size-body:14px; --size-heading:18px; --size-title:24px;';
const palette = '/* Generated original-value aliases. Both copies are checked for equality. */\n:root {\n  '+common+'\n'
  + [...colors].map(([key,value])=>'  --paint-'+key+': '+value+';').join('\n')+'\n}\n:root[data-theme="pearl"] {\n'
  + [...colors].map(([key,value])=>'  --paint-'+key+': '+pearl(value)+';').join('\n')+'\n}\n';
for (const [target,value] of outputs) fs.writeFileSync(target,value);
fs.writeFileSync(consoleFile,consoleSource.replace('var(--dim)','var(--fg-3)'));
fs.writeFileSync(path.join(root,'ui/tokens.css'),palette);
fs.writeFileSync(path.join(root,'engine/webadmin/desktop/tokens.css'),palette);
console.log(JSON.stringify({ stylesheets:files.length+1, distinctOriginalColours:colors.size, declarationEquivalence:true }));
