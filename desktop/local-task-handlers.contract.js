'use strict';

// 非合成 handler 的固定注入点（设计 §1 候选 C）：实现只能来自这个随包固定的模块，
// 调用方不能传。表里今天只有一条 local_read，它的唯一实现来自
// desktop/local-task-host-read.contract.js —— 本文件只做登记，本身不读盘、不写日志，
// 也不改变回执形状（{ bytes, sha256, dev, ino, mtimeMs } 由被登记的实现给出）。
const { readFixture } = require('./local-task-host-read.contract');

module.exports = Object.freeze({ handlers: Object.freeze({ local_read: readFixture }) });
