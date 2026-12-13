'use strict';

// Test-only in-memory host. It has no filesystem, network, process, Electron IPC, or model access.
function createSyntheticHost() {
  const records = [];
  return Object.freeze({
    records: () => Object.freeze(records.map(record => Object.freeze({ ...record }))),
    handlers: Object.freeze({
      local_fixture_echo: async args => {
        const record = Object.freeze({ id: `fixture-${records.length + 1}`, text: args.text });
        records.push(record);
        return { recordId: record.id, acceptedText: record.text };
      }
    })
  });
}

module.exports = { createSyntheticHost };
