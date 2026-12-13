'use strict';
// Read-only dependency licence inventory. Scans the dist-info metadata of the BOTH Python
// environments that matter for distribution (.venv for development, runtime/ for packaging),
// and reports name / version / declared licence / copyleft class. Never installs anything,
// never touches the network, never modifies a file.
//
// Usage:  node scripts/audit-python-licenses.cjs [--json]
const fs = require('node:fs'), path = require('node:path');

const ROOTS = [
  { label: '.venv (development)', dir: path.join(__dirname, '..', 'engine', '.venv', 'Lib', 'site-packages') },
  { label: 'runtime (packaged)', dir: path.join(__dirname, '..', 'runtime', 'Lib', 'site-packages') },
];

// Weak-copyleft families need attribution + replaceability, not source disclosure of OUR code.
const WEAK = /LGPL|MPL|EPL|CDDL|MPL-2\.0|GNU Lesser/i;
// Strong copyleft would actually constrain closed distribution - flag loudly if ever seen.
const STRONG = /\bGPL\b|AGPL|GNU General Public/i;

function readMetadata(metaPath) {
  const out = { name: '', version: '', license: '' };
  let text = '';
  try { text = fs.readFileSync(metaPath, 'utf8'); } catch { return out; }
  for (const line of text.split('\n')) {
    if (!out.name && line.startsWith('Name: ')) out.name = line.slice(6).trim();
    else if (!out.version && line.startsWith('Version: ')) out.version = line.slice(9).trim();
    else if (!out.license && line.startsWith('License-Expression:')) out.license = line.split(':').slice(1).join(':').trim();
    else if (!out.license && line.startsWith('License:')) out.license = line.slice(8).trim();
    else if (line.startsWith('Classifier: License ::')) {
      const value = line.split('::').slice(1).join('::').trim();
      if (!out.license || /^unknown$/i.test(out.license)) out.license = value;
    }
  }
  out.license = (out.license || 'UNKNOWN').replace(/\s+/g, ' ').trim();
  return out;
}

function scan(root) {
  let entries = [];
  try { entries = fs.readdirSync(root.dir); } catch { return null; }
  const rows = [];
  for (const entry of entries.filter(name => name.endsWith('.dist-info')).sort()) {
    const meta = readMetadata(path.join(root.dir, entry, 'METADATA'));
    if (!meta.name) continue;
    const weak = WEAK.test(meta.license), strong = STRONG.test(meta.license);
    rows.push({ name: meta.name, version: meta.version, license: meta.license,
      copyleft: strong ? 'strong' : weak ? 'weak' : 'permissive' });
  }
  return rows;
}

const report = { generatedFor: 'qq-deepseek-desktop', roots: [], weak: [], strong: [] };
for (const root of ROOTS) {
  const rows = scan(root);
  report.roots.push({ label: root.label, present: rows !== null, packages: rows ? rows.length : 0 });
  if (!rows) continue;
  for (const row of rows) {
    if (row.copyleft === 'weak') report.weak.push({ root: root.label, ...row });
    if (row.copyleft === 'strong') report.strong.push({ root: root.label, ...row });
  }
  if (process.argv.includes('--json') !== true) {
    console.log(`\n=== ${root.label} :: ${rows.length} packages ===`);
    for (const row of rows.sort((a, b) => a.name.localeCompare(b.name)))
      console.log(`${row.copyleft === 'permissive' ? '   ' : row.copyleft === 'weak' ? ' ! ' : ' !!'}${row.name.padEnd(26)} ${row.version.padEnd(12)} ${row.license}`);
  }
}

if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
else {
  console.log('\n=== summary ===');
  const uniq = rows => [...new Map(rows.map(row => [row.name, row])).values()];
  const weak = uniq(report.weak), strong = uniq(report.strong);
  console.log(`weak copyleft (attribution + replaceability): ${weak.length}`);
  for (const row of weak) console.log(`  ! ${row.name} ${row.version} - ${row.license}`);
  console.log(`strong copyleft (would constrain closed distribution): ${strong.length}`);
  if (strong.length) for (const row of strong) console.log(`  !! ${row.name} ${row.version} - ${row.license}`);
  else console.log('  (none)');
  process.exitCode = strong.length ? 1 : 0;
}
