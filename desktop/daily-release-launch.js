'use strict';

const { app } = require('electron');
// This independent packaged channel never falls back to legacy startup/data.
try {
  require('./daily-dsh/admission.cjs').prepareDailyDsh(app, require('../package.json'));
  module.exports = require('./main');
} catch {
  process.stderr.write('[daily-dsh] isolated startup was refused\n');
  app.exit(2);
}
