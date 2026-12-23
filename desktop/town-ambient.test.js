'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const ambient = require('../ui/town/ambient-audio');

function createMockAudioContextClass() {
  const instances = [];
  const makeParam = () => ({
    value: 0,
    setValueAtTime(v) { this.value = v; },
    setTargetAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
  });
  class MockAudioContext {
    constructor() {
      this.state = 'running';
      this.currentTime = 0;
      this.sampleRate = 8000;
      this.destination = {};
      this.suspendCount = 0;
      this.resumeCount = 0;
      this.closed = false;
      instances.push(this);
    }
    createBuffer(channels, length) {
      const chs = Array.from({ length: channels }, () => new Float32Array(length));
      return { getChannelData: (i) => chs[i] };
    }
    createBufferSource() {
      return { buffer: null, loop: false, connect() {}, start() {}, stop() {} };
    }
    createOscillator() {
      return { type: 'sine', frequency: makeParam(), connect() {}, start() {}, stop() {} };
    }
    createBiquadFilter() {
      return { type: 'lowpass', frequency: makeParam(), Q: makeParam(), gain: makeParam(), connect() {} };
    }
    createGain() {
      return { gain: makeParam(), connect() {} };
    }
    async suspend() {
      this.state = 'suspended';
      this.suspendCount += 1;
    }
    async resume() {
      this.state = 'running';
      this.resumeCount += 1;
    }
    async close() {
      this.state = 'closed';
      this.closed = true;
    }
  }
  return { MockAudioContext, instances };
}

test('resolveSoundscapeMix adapts across all 6 scenes and 3 rain intensities', () => {
  const homeRainLight = ambient.resolveSoundscapeMix({ scene: 'home', weather: { condition: 'rain', is_rain: true, intensity: 'light' }, timeBucket: 'day' });
  const homeRainHeavy = ambient.resolveSoundscapeMix({ scene: 'home', weather: { condition: 'rain', is_rain: true, intensity: 'heavy' }, timeBucket: 'night' });
  const townRainHeavy = ambient.resolveSoundscapeMix({ scene: 'town', weather: { condition: 'rain', is_rain: true, intensity: 'heavy' }, timeBucket: 'day' });
  const westClear = ambient.resolveSoundscapeMix({ scene: 'west_peninsula', weather: { condition: 'clear' }, timeBucket: 'night' });
  const libRain = ambient.resolveSoundscapeMix({ scene: 'library', weather: { condition: 'rain', is_rain: true, intensity: 'moderate' }, timeBucket: 'day' });
  const teaClear = ambient.resolveSoundscapeMix({ scene: 'teashop', weather: { condition: 'clear' }, timeBucket: 'day' });
  const valleySnow = ambient.resolveSoundscapeMix({ scene: 'sandbox', weather: { condition: 'snow', is_snow: true }, timeBucket: 'dusk' });

  assert.ok(homeRainHeavy.rain > homeRainLight.rain, 'heavy rain must be louder than light rain');
  assert.ok(homeRainHeavy.rainCutoff < townRainHeavy.rainCutoff, 'indoor window rain must be warmer/more muffled than outdoor rain');
  assert.equal(homeRainHeavy.hearthCrackle, true);
  assert.ok(westClear.ocean >= 0.5, 'west_peninsula must highlight coastal surf tide');
  assert.ok(libRain.rain > 0 && libRain.roomAir > 0);
  assert.ok(teaClear.roomAir > 0);
  assert.ok(valleySnow.label.includes('雪'));
});

test('createAmbientAudio suspends on document.hidden and resumes on visible', async () => {
  const { MockAudioContext, instances } = createMockAudioContextClass();
  const listeners = new Map();
  const mockDoc = {
    hidden: false,
    addEventListener(ev, fn) { listeners.set(ev, fn); },
    removeEventListener(ev) { listeners.delete(ev); },
  };
  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, v),
  };

  const ctrl = ambient.createAmbientAudio({
    AudioContext: MockAudioContext,
    document: mockDoc,
    storage: mockStorage,
  });

  assert.equal(ctrl.getState().enabled, false);
  ctrl.toggle();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(instances.length, 1);
  assert.equal(instances[0].state, 'running');

  // Minimize / hide window -> auto-suspends after fade-out
  mockDoc.hidden = true;
  listeners.get('visibilitychange')?.();
  await new Promise((r) => setTimeout(r, 240));
  assert.equal(instances[0].state, 'suspended');
  assert.equal(instances[0].suspendCount, 1);

  // Restore window -> auto-resumes smoothly
  mockDoc.hidden = false;
  listeners.get('visibilitychange')?.();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(instances[0].state, 'running');
  assert.equal(instances[0].resumeCount, 1);

  ctrl.dispose();
  assert.equal(instances[0].closed, true);
});

test('ambient audio UI controls and script tag are wired cleanly without innerHTML', () => {
  const html = fs.readFileSync(path.join(__dirname, '../ui/index.html'), 'utf8');
  assert.ok(html.includes('src="town/ambient-audio.js"'));
  assert.ok(html.includes('id="life-terrarium-audio-btn"'));
  assert.ok(html.includes('id="life-town-audio-btn"'));
  assert.ok(html.includes('id="life-town-audio-popover"'));
  assert.ok(html.includes('id="life-town-audio-volume"'));
  const src = fs.readFileSync(path.join(__dirname, '../ui/town/ambient-audio.js'), 'utf8');
  assert.doesNotMatch(src, /\.innerHTML\s*=/);
});

test('Phase 3 celebration FX and library 0-token theater replay are wired cleanly', () => {
  const rendererApi = require('../ui/life-town-renderer');
  const r = rendererApi.createRenderer();
  assert.equal(typeof r.triggerCelebrationFx, 'function');
  r.triggerCelebrationFx('fireworks_tea', 100, 100, 'home');
  r.triggerCelebrationFx('emerald_lamp', 80, 80, 'library');

  const libSrc = fs.readFileSync(path.join(__dirname, '../ui/town/library-panel.js'), 'utf8');
  assert.ok(libSrc.includes('▶ 重演这一幕'));
  assert.ok(libSrc.includes('deps.replayTheater'));
  assert.doesNotMatch(libSrc, /\.innerHTML\s*=/);

  const terrariumSrc = fs.readFileSync(path.join(__dirname, '../ui/life-terrarium.js'), 'utf8');
  assert.ok(terrariumSrc.includes('function replayTheaterFromArchive('));
  assert.ok(terrariumSrc.includes('last_celebration'));
});
