'use strict';

// Main-only foundation for a future trusted native event adapter. No hook,
// keystroke contents, coordinates, IPC or input authority is provided here.
// dwExtraInfo is forgeable metadata, not proof of ownership or authorization.
const MAX_MARKER = 0x7fffffff;
const SOURCES = Object.freeze({ tagged: 'self_tagged', physical: 'physical_candidate',
  foreign: 'foreign_injected', unknown: 'unknown' });
function validInputMarker(marker) { return Number.isInteger(marker) && marker >= 1 && marker <= MAX_MARKER; }
function classifyComputerInputSource(packet, marker) {
  if (!validInputMarker(marker) || !packet || typeof packet !== 'object' || Array.isArray(packet)
      || Object.keys(packet).some(key => !['kind', 'flags', 'extraInfo'].includes(key))
      || !['mouse', 'keyboard'].includes(packet.kind)
      || !Number.isInteger(packet.flags) || packet.flags < 0 || packet.flags > 0xffffffff
      || !Number.isSafeInteger(packet.extraInfo) || packet.extraInfo < 0) return SOURCES.unknown;
  // MSLLHOOKSTRUCT: injected bit 0; KBDLLHOOKSTRUCT: injected bit 4.
  // Keyboard extended/alt/up bits are not injection evidence. Reserved bits
  // and lower-integrity without injected are unsupported, never silently safe.
  const mask = packet.kind === 'mouse' ? 0x03 : 0xb3;
  const injectedBit = packet.kind === 'mouse' ? 0x01 : 0x10;
  if ((packet.flags & ~mask) !== 0) return SOURCES.unknown;
  const injected = Boolean(packet.flags & injectedBit);
  if ((packet.flags & 0x02) && !injected) return SOURCES.unknown;
  if (!injected) return packet.extraInfo === marker ? SOURCES.unknown : SOURCES.physical;
  return packet.extraInfo === marker ? SOURCES.tagged : SOURCES.foreign;
}

function createComputerInputSourceGate({ marker, generation } = {}) {
  if (!validInputMarker(marker) || !Number.isSafeInteger(generation) || generation < 0) throw TypeError('invalid input source scope');
  let interrupted = false, disposed = false;
  return Object.freeze({
    observe(packet, { currentGeneration, inputInFlight = false } = {}) {
      if (disposed || currentGeneration !== generation) return Object.freeze({ pause: false, source: 'stale' });
      if (interrupted) return Object.freeze({ pause: false, source: 'latched' });
      const source = classifyComputerInputSource(packet, marker);
      if (source === SOURCES.tagged && inputInFlight === true) return Object.freeze({ pause: false, source });
      // Physical candidates, foreign/unknown injection and unexpected tagged
      // events only reduce authority. No classifier result can resume a task.
      interrupted = true;
      return Object.freeze({ pause: true, source });
    },
    dispose() { disposed = true; },
  });
}
module.exports = { MAX_MARKER, SOURCES, validInputMarker, classifyComputerInputSource, createComputerInputSourceGate };
