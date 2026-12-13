'use strict';
// 测试里「按源码文本切一段」的唯一入口：锚点找不到就**立刻抛错**。
// 直接写 source.slice(source.indexOf(a), source.indexOf(b)) 时，a 找不到会得到 -1，
// 于是 slice(-1, ...) 变成空串或垃圾，而依赖它的 vm 断言常常仍然「通过」——
// 断言的静默失效比断言变红危险得多（批次 4 拆分期间实测踩到）。

function findAnchor(source, anchor, label) {
  const at = source.indexOf(anchor);
  if (at < 0) throw new Error('test-slice: ' + label + ' 锚点在源码里找不到: ' + anchor);
  return at;
}

function sliceBetween(source, from, to) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  const start = findAnchor(source, from, 'from');
  const end = findAnchor(source, to, 'to');
  if (end <= start) throw new Error('test-slice: to 锚点位于 from 之前: ' + from + ' / ' + to);
  const out = source.slice(start, end);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + from);
  return out;
}

function sliceFrom(source, from) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  const start = findAnchor(source, from, 'from');
  const out = source.slice(start);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + from);
  return out;
}

// to 锚点在 from 锚点之后才开始找：用于「同一个字符串在文件里出现多次」的场景。
function sliceBetweenAfter(source, from, to) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  const start = findAnchor(source, from, 'from');
  const end = findAnchor(source.slice(start + from.length), to, 'to');
  const out = source.slice(start, start + from.length + end);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + from);
  return out;
}

// 固定长度的窗口：锚点找不到就抛错，而不是source.slice(-1, N) 得到垃圾。
function sliceWindow(source, anchor, length) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  if (!Number.isInteger(length) || length <= 0) throw new Error('test-slice: length 必须是正整数');
  const start = findAnchor(source, anchor, 'anchor');
  const out = source.slice(start, start + length);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + anchor);
  return out;
}

// 从 anchor 之后开始切到 to 之前：保留「不含锚点本身」的旧语义，但锚点找不到就抛错。
function sliceAfterAnchor(source, anchor, to) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  const at = findAnchor(source, anchor, 'anchor');
  const start = at + anchor.length;
  const end = start + findAnchor(source.slice(start), to, 'to');
  const out = source.slice(start, end);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + anchor);
  return out;
}

// 从 after 锚点之后的另一个 anchor 开始切到文件末尾。
function sliceFromAfter(source, after, anchor) {
  if (typeof source !== 'string' || !source) throw new Error('test-slice: 源码为空');
  const at = findAnchor(source, after, 'after');
  const start = at + findAnchor(source.slice(at), anchor, 'anchor');
  const out = source.slice(start);
  if (!out.trim()) throw new Error('test-slice: 切出来的片段是空的: ' + anchor);
  return out;
}

module.exports = { find: findAnchor, sliceAfterAnchor, sliceBetween, sliceBetweenAfter, sliceFrom, sliceFromAfter, sliceWindow };
