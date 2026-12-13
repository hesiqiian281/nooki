#!/usr/bin/env node
'use strict';

// Q-3 guard: a call to a function name that no file in the tree ever defines.
// That is exactly the bug behind ui/app.js calling stopNapcatQrPoll() while the real
// function is stopNapcatQrPolling(): valid JavaScript, no error until that click path runs,
// and a test fixture that stubs the wrong name keeps it hidden forever.
//
// No parser is available offline (node_modules has no eslint/acorn), so this is a
// deliberately simple, scope-insensitive scan: strip comments and strings, collect every
// declared name across desktop/ and ui/, then compare every call site against that set.
// Names in scripts/undefined-calls-baseline.json are reviewed exceptions.

const fs = require('node:fs');
const path = require('node:path');

const ROOT = process.env.UNDEFINED_CALLS_ROOT ? path.resolve(process.env.UNDEFINED_CALLS_ROOT) : path.resolve(__dirname, '..');
const TARGETS = ['desktop', 'ui'];
const BASELINE = path.join(__dirname, 'undefined-calls-baseline.json');
const BACKTICK = String.fromCharCode(96);
const NEWLINE = String.fromCharCode(10);

const GLOBALS = new Set([
  'require', 'module', 'exports', 'process', 'console', 'Buffer', '__dirname', '__filename',
  'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate',
  'queueMicrotask', 'structuredClone', 'fetch', 'URL', 'URLSearchParams', 'TextEncoder',
  'TextDecoder', 'AbortController', 'AbortSignal', 'Intl',
  'Object', 'Array', 'JSON', 'Math', 'String', 'Number', 'Boolean', 'Date', 'RegExp', 'Error',
  'TypeError', 'RangeError', 'SyntaxError', 'EvalError', 'ReferenceError', 'Map', 'Set',
  'WeakMap', 'WeakSet', 'Symbol', 'BigInt', 'Reflect', 'Proxy', 'Promise', 'Function',
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
  'btoa', 'atob', 'document', 'window', 'navigator', 'localStorage', 'requestAnimationFrame',
  'cancelAnimationFrame', 'CustomEvent', 'Event', 'Node', 'Element', 'HTMLElement', 'Image',
  'Blob', 'File', 'FileReader', 'FormData', 'performance', 'crypto', 'alert', 'confirm',
  'Uint8Array', 'Uint8ClampedArray', 'Int8Array', 'Uint16Array', 'Int16Array', 'Uint32Array',
  'Int32Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'ArrayBuffer', 'DataView',
  'Audio', 'AudioContext', 'WebSocket', 'XMLHttpRequest', 'MutationObserver', 'ResizeObserver',
  'IntersectionObserver', 'getComputedStyle', 'matchMedia', 'history', 'location', 'screen',
  'globalThis', 'eval', 'arguments', 'WeakRef', 'FinalizationRegistry', 'ErrorEvent',
]);

function listFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue;
        walk(full);
      } else if (entry.isFile() && entry.name.endsWith('.js') && !entry.name.endsWith('.test.js')
        && !entry.name.endsWith('.bundle.js') && !entry.name.endsWith('.min.js')) {
        out.push(full);
      }
    }
  };
  walk(dir);
  return out;
}

// Strip comments and every string/template literal, so a name inside quotes is never counted.
function strip(source) {
  let out = '';
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === '/' && next === '/') { while (i < source.length && source[i] !== NEWLINE) i += 1; continue; }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === BACKTICK) {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') { i += 2; continue; }
        if (source[i] === quote) { i += 1; break; }
        i += 1;
      }
      out += ' ';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function addParams(list, add) {
  for (const part of list.split(',')) {
    const name = part.split('=')[0].trim().replace(/^\.\.\./, '');
    if (/^[A-Za-z_$][\w$]*$/.test(name)) add(name);
  }
}

function collectDeclarations(text, into) {
  const add = (name) => { if (name) into.add(name); };
  let m;
  const patterns = [
    /\bfunction\s+([A-Za-z_$][\w$]*)/g,
    /\bclass\s+([A-Za-z_$][\w$]*)/g,
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
    /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g,
    // A destructured parameter default (publishView = () => {}) declares the name too.
    /(?:^|[^.\w$])([A-Za-z_$][\w$]*)\s*=(?!=)/g,
    /(?:^|[{,])\s*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*\{/gm,
  ];
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    while ((m = pattern.exec(text))) add(m[1]);
  }
  const destruct = /\b(?:const|let|var)\s*[{[]([^}\]]*)[}\]]\s*=/g;
  while ((m = destruct.exec(text))) {
    for (const part of m[1].split(',')) {
      const pieces = part.split(':');
      const name = (pieces[pieces.length - 1] || '').trim();
      if (/^[A-Za-z_$][\w$]*$/.test(name)) add(name);
    }
  }
  const fnParams = /\bfunction\b[^(]*\(([^)]*)\)/g;
  while ((m = fnParams.exec(text))) addParams(m[1], add);
  const arrowParams = /\(([^()]*)\)\s*=>/g;
  while ((m = arrowParams.exec(text))) addParams(m[1], add);
  const singleArrow = /\b([A-Za-z_$][\w$]*)\s*=>/g;
  while ((m = singleArrow.exec(text))) add(m[1]);
}

const KEYWORDS = new Set(['new', 'await', 'return', 'typeof', 'void', 'delete', 'yield', 'case', 'instanceof', 'in', 'of', 'else', 'do', 'throw']);
// Only verb-shaped names are checked: a typo hides in those (stopNapcatQrPoll vs stopNapcatQrPolling),
// and narrowing to them keeps ordinary parameter and property names from drowning the report.
const VERB = /^(stop|start|refresh|update|apply|render|sync|load|save|build|publish|clear|toggle|show|hide|open|close|reset|init|handle|emit|begin|finish|ensure|resolve|read|write)[A-Z_]/;

function collectCalls(text) {
  const names = new Set();
  const calls = /(^|[^.\w$\]])([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = calls.exec(text))) {
    const name = m[2];
    const before = text.slice(0, m.index + m[1].length).trimEnd();
    const word = /([A-Za-z_$][\w$]*)$/.exec(before);
    if (word && KEYWORDS.has(word[1])) continue;
    if (!VERB.test(name)) continue;
    names.add(name);
  }
  return names;
}

function loadBaseline() {
  if (!fs.existsSync(BASELINE)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function main() {
  const files = TARGETS.flatMap((dir) => {
    const full = path.join(ROOT, dir);
    return fs.existsSync(full) ? listFiles(full) : [];
  });
  const declared = new Set(GLOBALS);
  const sources = new Map();
  for (const file of files) {
    const text = strip(fs.readFileSync(file, 'utf8'));
    sources.set(file, text);
    collectDeclarations(text, declared);
  }
  const baseline = loadBaseline();
  const failures = [];
  for (const [file, text] of sources) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/');
    const known = new Set(baseline[relative] || []);
    for (const name of collectCalls(text)) {
      if (declared.has(name) || known.has(name)) continue;
      failures.push(relative + ': ' + name + '() is never defined anywhere');
    }
  }
  if (failures.length) {
    console.error('Undefined call check failed (' + failures.length + '):');
    for (const line of failures.sort()) console.error('  ' + line);
    console.error('If the name really is provided at runtime, add it to scripts/undefined-calls-baseline.json.');
    process.exit(1);
  }
  console.log('Undefined call check passed: ' + sources.size + ' files, every called name is defined.');
}

main();
