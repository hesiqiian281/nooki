'use strict';

(function (root) {
  const STORAGE_KEY = 'nooki_town_ambient_audio_v1';

  const INDOOR_SCENES = new Set(['home', 'library', 'teashop', 'vinyl_room']);

  const VINYL_AMBIENT_PRESETS = Object.freeze({
    vinyl_rain_lofi: {
      id: 'vinyl_rain_lofi',
      title: '雨夜低保真爵士',
      label: '💿 黑胶 · 雨夜低保真爵士',
      rain: 0.30,
      rainCutoff: 760,
      hearth: 0.24,
      hearthCrackle: true,
      ocean: 0.0,
      oceanRateHz: 0.11,
      roomAir: 0.14,
      chordMode: 'lofi',
    },
    vinyl_late_radio: {
      id: 'vinyl_late_radio',
      title: '凌晨三点电台底噪',
      label: '💿 黑胶 · 凌晨三点电台底噪',
      rain: 0.08,
      rainCutoff: 1180,
      hearth: 0.26,
      hearthCrackle: true,
      ocean: 0.0,
      oceanRateHz: 0.11,
      roomAir: 0.28,
      chordMode: 'radio',
    },
    vinyl_ocean_synth: {
      id: 'vinyl_ocean_synth',
      title: '灯塔海风合成器',
      label: '💿 黑胶 · 灯塔海风合成器',
      rain: 0.0,
      rainCutoff: 800,
      hearth: 0.10,
      hearthCrackle: false,
      ocean: 0.44,
      oceanRateHz: 0.09,
      roomAir: 0.16,
      chordMode: 'synth',
    },
    vinyl_hearth_vinyl: {
      id: 'vinyl_hearth_vinyl',
      title: '壁炉黑胶噼啪声',
      label: '💿 黑胶 · 壁炉黑胶噼啪声',
      rain: 0.0,
      rainCutoff: 640,
      hearth: 0.38,
      hearthCrackle: true,
      ocean: 0.0,
      oceanRateHz: 0.11,
      roomAir: 0.12,
      chordMode: 'warm',
    },
  });

  /**
   * Compute target layer gains & filter parameters for any (scene, weather, timeBucket, vinylPreset).
   * Exported for deterministic unit testing and UI badge display.
   */
  function resolveSoundscapeMix({ scene = 'home', weather = null, timeBucket = 'day', vinylPreset = '' } = {}) {
    const vpKey = String(vinylPreset || '').trim();
    if (vpKey && VINYL_AMBIENT_PRESETS[vpKey]) {
      const vp = VINYL_AMBIENT_PRESETS[vpKey];
      return {
        scene: String(scene || 'vinyl_room'),
        indoor: true,
        vinylPreset: vp.id,
        chordMode: vp.chordMode,
        rain: vp.rain,
        rainCutoff: vp.rainCutoff,
        hearth: vp.hearth,
        hearthCrackle: vp.hearthCrackle,
        ocean: vp.ocean,
        oceanRateHz: vp.oceanRateHz,
        roomAir: vp.roomAir,
        label: vp.label,
      };
    }
    const sc = String(scene || 'home');
    const indoor = INDOOR_SCENES.has(sc);
    const w = weather && typeof weather === 'object' ? weather : {};
    const cond = String(w.condition || (w.is_rain ? 'rain' : (w.is_snow ? 'snow' : 'clear'))).toLowerCase();
    const isRain = Boolean(w.is_rain || cond === 'rain' || cond === 'storm' || cond === 'thunder');
    const isSnow = Boolean(w.is_snow || cond === 'snow');
    const intensity = String(w.intensity || 'moderate').toLowerCase();
    const rainFactor = intensity === 'heavy' ? 1.0 : (intensity === 'light' ? 0.48 : 0.74);
    const isCozyEvening = timeBucket === 'night' || timeBucket === 'dusk';

    let rain = 0;
    let rainCutoff = indoor ? 660 : 2150;
    let hearth = 0;
    let hearthCrackle = false;
    let ocean = 0;
    let oceanRateHz = 0.11;
    let roomAir = 0;
    let label = '微风轻语';

    if (isRain) {
      rain = (indoor ? 0.36 : 0.44) * rainFactor;
      if (intensity === 'heavy') rainCutoff = indoor ? 780 : 2550;
      else if (intensity === 'light') rainCutoff = indoor ? 560 : 1750;
    }

    if (sc === 'home') {
      hearth = (isRain || isSnow || isCozyEvening) ? 0.30 : 0.16;
      hearthCrackle = isRain || isSnow || isCozyEvening;
      roomAir = isSnow ? 0.14 : 0.08;
      if (isRain) label = intensity === 'heavy' ? '隔窗大雨 · 壁炉暖音' : '隔窗细雨 · 壁炉暖音';
      else if (isSnow) label = '窗外落雪 · 壁炉轻噼啪';
      else label = isCozyEvening ? '夜色壁炉 · 室内暖噪' : '阳光公寓 · 柔和室风';
    } else if (sc === 'library') {
      hearth = 0.10;
      roomAir = 0.18;
      if (isRain) {
        rain = 0.32 * rainFactor;
        rainCutoff = 620;
        label = '图书馆 · 观雨静读';
      } else if (isSnow) {
        roomAir = 0.20;
        label = '图书馆 · 雪夜静谧书房';
      } else {
        label = '图书馆 · 静谧暖光书房';
      }
    } else if (sc === 'teashop') {
      hearth = 0.14;
      roomAir = 0.22;
      if (isRain) {
        rain = 0.28 * rainFactor;
        rainCutoff = 640;
        label = '奶茶店 · 雨天暖室低语';
      } else {
        label = '奶茶店 · 柔和暖店底噪';
      }
    } else if (sc === 'vinyl_room') {
      hearth = 0.26;
      hearthCrackle = true;
      roomAir = 0.20;
      if (isRain) {
        rain = 0.28 * rainFactor;
        rainCutoff = 680;
        label = '黑胶电台屋 · 雨夜黑胶噼啪';
      } else if (isSnow) {
        label = '黑胶电台屋 · 雪夜暖管唱机';
      } else {
        label = isCozyEvening ? '黑胶电台屋 · 深夜模拟电台' : '黑胶电台屋 · 复古黑胶暖噪';
      }
    } else if (sc === 'west_peninsula') {
      ocean = isRain ? 0.46 : 0.56;
      oceanRateHz = isRain ? 0.13 : 0.105;
      roomAir = isSnow ? 0.14 : 0.06;
      if (isRain) label = '河西海角 · 雨落海潮';
      else if (isSnow) label = '河西灯塔 · 冬海潮汐';
      else label = isCozyEvening ? '夜海灯塔 · 慢潮呼吸' : '河西海湾 · 碧海潮汐';
    } else if (sc === 'town') {
      ocean = 0.24;
      oceanRateHz = 0.14;
      roomAir = 0.08;
      if (isRain) label = intensity === 'heavy' ? '溪畔慢街 · 骤雨流水' : '溪畔慢街 · 细雨溪声';
      else if (isSnow) label = '溪畔慢街 · 静雪潺溪';
      else label = '溪畔慢街 · 流水与海风';
    } else {
      // sandbox valley
      ocean = 0.18;
      oceanRateHz = 0.095;
      roomAir = 0.10;
      if (isRain) label = '山谷领地 · 林间细雨';
      else if (isSnow) label = '山谷领地 · 静谧雪风';
      else label = '山谷领地 · 柔和谷风';
    }

    return {
      scene: sc,
      indoor,
      rain: Number(rain.toFixed(3)),
      rainCutoff,
      hearth: Number(hearth.toFixed(3)),
      hearthCrackle,
      ocean: Number(ocean.toFixed(3)),
      oceanRateHz,
      roomAir: Number(roomAir.toFixed(3)),
      label,
    };
  }

  function createNoiseBuffer(audioCtx, kind = 'pink', seconds = 4) {
    const rate = audioCtx.sampleRate || 44100;
    const len = Math.max(rate, Math.floor(rate * seconds));
    const buf = audioCtx.createBuffer(2, len, rate);
    for (let ch = 0; ch < 2; ch += 1) {
      const out = buf.getChannelData(ch);
      if (kind === 'brown') {
        let last = 0;
        for (let i = 0; i < len; i += 1) {
          const white = Math.random() * 2 - 1;
          last = (last + 0.02 * white) / 1.02;
          out[i] = last * 3.1;
        }
      } else {
        // Paul Kellet refined pink noise approximation — silky, natural spectral slope
        let b0 = 0; let b1 = 0; let b2 = 0; let b3 = 0; let b4 = 0; let b5 = 0; let b6 = 0;
        for (let i = 0; i < len; i += 1) {
          const white = Math.random() * 2 - 1;
          b0 = 0.99886 * b0 + white * 0.0555179;
          b1 = 0.99332 * b1 + white * 0.0750759;
          b2 = 0.96900 * b2 + white * 0.1538520;
          b3 = 0.86650 * b3 + white * 0.3104856;
          b4 = 0.55000 * b4 + white * 0.5329522;
          b5 = -0.7616 * b5 - white * 0.0168980;
          out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.055;
          b6 = white * 0.115926;
        }
      }
      // 120ms crossfade tail into head so loop boundary is 100% seamless (zero click)
      const fadeSamples = Math.min(Math.floor(rate * 0.12), Math.floor(len / 8));
      for (let i = 0; i < fadeSamples; i += 1) {
        const t = i / fadeSamples;
        out[i] = out[i] * t + out[len - fadeSamples + i] * (1 - t);
      }
    }
    return buf;
  }

  function createAmbientAudio(opts = {}) {
    const AudioCtxCtor = opts.AudioContext || (typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null);
    const storage = opts.storage || (typeof window !== 'undefined' ? window.localStorage : null);
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const onStateChange = typeof opts.onStateChange === 'function' ? opts.onStateChange : () => {};

    let enabled = false;
    let volume = 0.42;
    let vinylPreset = '';
    try {
      const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        if (typeof saved.volume === 'number' && Number.isFinite(saved.volume)) {
          volume = Math.max(0, Math.min(1, saved.volume));
        }
        if (typeof saved.vinylPreset === 'string' && VINYL_AMBIENT_PRESETS[saved.vinylPreset]) {
          vinylPreset = saved.vinylPreset;
        }
        enabled = Boolean(saved.enabled);
      }
    } catch { /* ignore */ }

    let unlocked = false;
    let audioCtx = null;
    let nodes = null;
    let suspendTimer = null;
    let mediaRestoreTimer = null;
    let mediaDucked = false;
    let crackleTimer = null;
    let vinylChordTimer = null;
    let vinylChordIdx = 0;
    let currentContext = { scene: 'home', weather: null, timeBucket: 'day', vinylPreset };
    let currentMix = resolveSoundscapeMix(currentContext);
    let disposed = false;
    const mediaDuckFadeMs = Math.max(50, Number(opts.mediaDuckFadeMs) || 1200);
    const mediaRestoreDelayMs = Math.max(50, Number(opts.mediaRestoreDelayMs) || 3000);

    function persist() {
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify({
          enabled,
          volume: Number(volume.toFixed(2)),
          vinylPreset,
        }));
      } catch { /* ignore */ }
    }

    function publish() {
      onStateChange({
        enabled,
        mediaDucked,
        active: Boolean(enabled && unlocked && !mediaDucked && audioCtx && audioCtx.state === 'running' && !doc?.hidden),
        volume,
        vinylPreset,
        label: currentMix.label,
        mix: currentMix,
      });
    }

    function stopVinylChordLoop() {
      if (vinylChordTimer) {
        clearTimeout(vinylChordTimer);
        vinylChordTimer = null;
      }
    }

    function playSoftVinylChord() {
      if (!audioCtx || !nodes || audioCtx.state !== 'running' || !enabled || doc?.hidden) return;
      const mode = currentMix.chordMode;
      if (!mode) return;
      const progressions = {
        lofi: [[261.63, 329.63, 392.0, 493.88], [220.0, 261.63, 329.63, 392.0], [174.61, 220.0, 261.63, 329.63], [196.0, 246.94, 293.66, 349.23]],
        synth: [[196.0, 293.66, 392.0], [220.0, 329.63, 440.0], [174.61, 261.63, 349.23], [164.81, 246.94, 329.63]],
        radio: [[293.66, 440.0], [261.63, 392.0], [246.94, 369.99]],
        warm: [[196.0, 246.94, 293.66], [174.61, 220.0, 261.63]],
      };
      const chords = progressions[mode] || progressions.lofi;
      const notes = chords[vinylChordIdx % chords.length];
      vinylChordIdx += 1;
      try {
        const now = audioCtx.currentTime;
        const dur = mode === 'synth' ? 3.8 : 2.6;
        const lp = audioCtx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.setValueAtTime(mode === 'radio' ? 920 : 1280, now);
        const chordGain = audioCtx.createGain();
        const peak = mode === 'radio' ? 0.022 : 0.036;
        chordGain.gain.setValueAtTime(0.0001, now);
        chordGain.gain.linearRampToValueAtTime(peak, now + 0.35);
        chordGain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        lp.connect(chordGain);
        chordGain.connect(nodes.masterWarmth);
        for (const freq of notes) {
          const osc = audioCtx.createOscillator();
          osc.type = mode === 'synth' ? 'triangle' : 'sine';
          osc.frequency.setValueAtTime(freq, now);
          osc.connect(lp);
          osc.start(now);
          osc.stop(now + dur + 0.05);
        }
      } catch { /* ignore */ }
    }

    function scheduleVinylChordLoop() {
      stopVinylChordLoop();
      if (disposed || !enabled || !unlocked || doc?.hidden || !currentMix.chordMode) return;
      const delayMs = currentMix.chordMode === 'synth' ? 4200 : 3400;
      vinylChordTimer = setTimeout(() => {
        vinylChordTimer = null;
        playSoftVinylChord();
        scheduleVinylChordLoop();
      }, delayMs);
    }

    function playStageInstrument(kind = 'guitar') {
      if (disposed || !AudioCtxCtor) return false;
      try {
        if (!audioCtx) ensureGraph();
        if (!audioCtx) return false;
        const resumeP = audioCtx.state === 'suspended' ? audioCtx.resume() : Promise.resolve();
        Promise.resolve(resumeP).then(() => {
          if (!audioCtx) return;
          const now = audioCtx.currentTime;
          const out = audioCtx.createGain();
          out.gain.setValueAtTime(Math.max(0.14, volume * 0.45), now);
          out.connect(audioCtx.destination);
          if (kind === 'drums') {
            // Punchy kick + crisp snare + shimmer hi-hat fill
            const kick = audioCtx.createOscillator();
            const kg = audioCtx.createGain();
            kick.frequency.setValueAtTime(140, now);
            kick.frequency.exponentialRampToValueAtTime(44, now + 0.14);
            kg.gain.setValueAtTime(0.7, now);
            kg.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
            kick.connect(kg); kg.connect(out);
            kick.start(now); kick.stop(now + 0.2);

            const nBuf = createNoiseBuffer(audioCtx, 'pink', 0.25);
            [0.16, 0.30, 0.42].forEach((offset, idx) => {
              const s = audioCtx.createBufferSource();
              s.buffer = nBuf;
              const f = audioCtx.createBiquadFilter();
              f.type = idx === 1 ? 'bandpass' : 'highpass';
              f.frequency.setValueAtTime(idx === 1 ? 1650 : 5200, now + offset);
              const g = audioCtx.createGain();
              g.gain.setValueAtTime(idx === 1 ? 0.42 : 0.24, now + offset);
              g.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.12);
              s.connect(f); f.connect(g); g.connect(out);
              s.start(now + offset); s.stop(now + offset + 0.14);
            });
          } else if (kind === 'synth') {
            // Retro 80s arpeggio triad
            [329.63, 415.30, 493.88, 659.25].forEach((freq, i) => {
              const osc = audioCtx.createOscillator();
              const lp = audioCtx.createBiquadFilter();
              const g = audioCtx.createGain();
              osc.type = 'sawtooth';
              osc.frequency.setValueAtTime(freq, now + i * 0.085);
              lp.type = 'lowpass';
              lp.frequency.setValueAtTime(1900, now + i * 0.085);
              g.gain.setValueAtTime(0.18, now + i * 0.085);
              g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.085 + 0.34);
              osc.connect(lp); lp.connect(g); g.connect(out);
              osc.start(now + i * 0.085); osc.stop(now + i * 0.085 + 0.38);
            });
          } else if (kind === 'mic') {
            // Warm studio broadcast 2-tone chime
            [523.25, 659.25].forEach((freq, i) => {
              const osc = audioCtx.createOscillator();
              const g = audioCtx.createGain();
              osc.type = 'sine';
              osc.frequency.setValueAtTime(freq, now + i * 0.11);
              g.gain.setValueAtTime(0.24, now + i * 0.11);
              g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.11 + 0.45);
              osc.connect(g); g.connect(out);
              osc.start(now + i * 0.11); osc.stop(now + i * 0.11 + 0.5);
            });
          } else {
            // Warm indie electric guitar strum (E-minor9 chord)
            [164.81, 246.94, 293.66, 369.99, 493.88].forEach((freq, i) => {
              const osc = audioCtx.createOscillator();
              const lp = audioCtx.createBiquadFilter();
              const g = audioCtx.createGain();
              osc.type = 'triangle';
              osc.frequency.setValueAtTime(freq, now + i * 0.032);
              lp.type = 'lowpass';
              lp.frequency.setValueAtTime(2400, now + i * 0.032);
              lp.frequency.exponentialRampToValueAtTime(650, now + i * 0.032 + 0.65);
              g.gain.setValueAtTime(0.22, now + i * 0.032);
              g.gain.exponentialRampToValueAtTime(0.001, now + i * 0.032 + 0.72);
              osc.connect(lp); lp.connect(g); g.connect(out);
              osc.start(now + i * 0.032); osc.stop(now + i * 0.032 + 0.78);
            });
          }
        }).catch(() => {});
        return true;
      } catch {
        return false;
      }
    }

    function stopCrackleLoop() {
      if (crackleTimer) {
        clearTimeout(crackleTimer);
        crackleTimer = null;
      }
    }

    function triggerSoftEmberPop() {
      if (!audioCtx || !nodes || audioCtx.state !== 'running' || !enabled || doc?.hidden) return;
      if (!currentMix.hearthCrackle || currentMix.hearth <= 0.05) return;
      try {
        const now = audioCtx.currentTime;
        const dur = 0.028;
        const len = Math.max(64, Math.floor(audioCtx.sampleRate * dur));
        const buf = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < len; i += 1) {
          const env = Math.exp(-i / (len * 0.22));
          ch[i] = (Math.random() * 2 - 1) * env;
        }
        const src = audioCtx.createBufferSource();
        src.buffer = buf;
        const bp = audioCtx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1450 + Math.random() * 1400, now);
        bp.Q.setValueAtTime(2.6, now);
        const g = audioCtx.createGain();
        const amp = (0.03 + Math.random() * 0.05) * currentMix.hearth;
        g.gain.setValueAtTime(0.0001, now);
        g.gain.linearRampToValueAtTime(amp, now + 0.003);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        src.connect(bp);
        bp.connect(g);
        g.connect(nodes.masterWarmth);
        src.start(now);
        src.stop(now + dur + 0.005);
      } catch { /* ignore */ }
    }

    function scheduleCrackleLoop() {
      stopCrackleLoop();
      if (disposed || !enabled || !unlocked || doc?.hidden || !currentMix.hearthCrackle) return;
      const delayMs = 700 + Math.floor(Math.random() * 2300);
      crackleTimer = setTimeout(() => {
        crackleTimer = null;
        triggerSoftEmberPop();
        scheduleCrackleLoop();
      }, delayMs);
    }

    function ensureGraph() {
      if (nodes || !AudioCtxCtor) return Boolean(nodes);
      try {
        audioCtx = new AudioCtxCtor();
        const now = audioCtx.currentTime;
        const pinkBuf = createNoiseBuffer(audioCtx, 'pink', 4);
        const brownBuf = createNoiseBuffer(audioCtx, 'brown', 4);

        const masterGain = audioCtx.createGain();
        masterGain.gain.setValueAtTime(0.0001, now);

        const lowShelf = audioCtx.createBiquadFilter();
        lowShelf.type = 'lowshelf';
        lowShelf.frequency.setValueAtTime(180, now);
        lowShelf.gain.setValueAtTime(2.2, now);

        const highShelf = audioCtx.createBiquadFilter();
        highShelf.type = 'highshelf';
        highShelf.frequency.setValueAtTime(4200, now);
        highShelf.gain.setValueAtTime(-4.5, now);

        lowShelf.connect(highShelf);
        highShelf.connect(masterGain);
        masterGain.connect(audioCtx.destination);

        // 1. Rain layer (pink noise -> bandpass + lowpass + slow gust LFO)
        const rainSrc = audioCtx.createBufferSource();
        rainSrc.buffer = pinkBuf;
        rainSrc.loop = true;
        const rainHp = audioCtx.createBiquadFilter();
        rainHp.type = 'highpass';
        rainHp.frequency.setValueAtTime(240, now);
        const rainLp = audioCtx.createBiquadFilter();
        rainLp.type = 'lowpass';
        rainLp.frequency.setValueAtTime(currentMix.rainCutoff, now);
        const rainGain = audioCtx.createGain();
        rainGain.gain.setValueAtTime(0.0001, now);
        const rainLfo = audioCtx.createOscillator();
        rainLfo.type = 'sine';
        rainLfo.frequency.setValueAtTime(0.075, now);
        const rainLfoDepth = audioCtx.createGain();
        rainLfoDepth.gain.setValueAtTime(140, now);
        rainLfo.connect(rainLfoDepth);
        rainLfoDepth.connect(rainLp.frequency);
        rainSrc.connect(rainHp);
        rainHp.connect(rainLp);
        rainLp.connect(rainGain);
        rainGain.connect(lowShelf);
        rainSrc.start(now);
        rainLfo.start(now);

        // 2. Hearth / warm indoor low rumble (brown noise -> lowpass 195Hz)
        const hearthSrc = audioCtx.createBufferSource();
        hearthSrc.buffer = brownBuf;
        hearthSrc.loop = true;
        const hearthLp = audioCtx.createBiquadFilter();
        hearthLp.type = 'lowpass';
        hearthLp.frequency.setValueAtTime(195, now);
        const hearthGain = audioCtx.createGain();
        hearthGain.gain.setValueAtTime(0.0001, now);
        hearthSrc.connect(hearthLp);
        hearthLp.connect(hearthGain);
        hearthGain.connect(lowShelf);
        hearthSrc.start(now);

        // 3. Ocean tide / creek breeze (brown noise -> LFO-swept lowpass)
        const oceanSrc = audioCtx.createBufferSource();
        oceanSrc.buffer = brownBuf;
        oceanSrc.loop = true;
        const oceanLp = audioCtx.createBiquadFilter();
        oceanLp.type = 'lowpass';
        oceanLp.frequency.setValueAtTime(360, now);
        oceanLp.Q.setValueAtTime(0.65, now);
        const oceanWaveGain = audioCtx.createGain();
        oceanWaveGain.gain.setValueAtTime(0.68, now);
        const oceanGain = audioCtx.createGain();
        oceanGain.gain.setValueAtTime(0.0001, now);
        const oceanLfo = audioCtx.createOscillator();
        oceanLfo.type = 'sine';
        oceanLfo.frequency.setValueAtTime(currentMix.oceanRateHz, now);
        const oceanFreqMod = audioCtx.createGain();
        oceanFreqMod.gain.setValueAtTime(165, now);
        const oceanAmpMod = audioCtx.createGain();
        oceanAmpMod.gain.setValueAtTime(0.28, now);
        oceanLfo.connect(oceanFreqMod);
        oceanFreqMod.connect(oceanLp.frequency);
        oceanLfo.connect(oceanAmpMod);
        oceanAmpMod.connect(oceanWaveGain.gain);
        oceanSrc.connect(oceanLp);
        oceanLp.connect(oceanWaveGain);
        oceanWaveGain.connect(oceanGain);
        oceanGain.connect(lowShelf);
        oceanSrc.start(now);
        oceanLfo.start(now);

        // 4. Soft room / snow air layer (pink noise -> 380Hz lowpass)
        const airSrc = audioCtx.createBufferSource();
        airSrc.buffer = pinkBuf;
        airSrc.loop = true;
        const airLp = audioCtx.createBiquadFilter();
        airLp.type = 'lowpass';
        airLp.frequency.setValueAtTime(380, now);
        const airGain = audioCtx.createGain();
        airGain.gain.setValueAtTime(0.0001, now);
        airSrc.connect(airLp);
        airLp.connect(airGain);
        airGain.connect(lowShelf);
        airSrc.start(now);

        nodes = {
          masterGain,
          masterWarmth: lowShelf,
          rainLp,
          rainGain,
          hearthGain,
          oceanLfo,
          oceanGain,
          airGain,
          sources: [rainSrc, rainLfo, hearthSrc, oceanSrc, oceanLfo, airSrc],
        };
        return true;
      } catch {
        audioCtx = null;
        nodes = null;
        return false;
      }
    }

    function applyMixToNodes(tau = 0.42, masterTauOverride = null) {
      if (!audioCtx || !nodes) return;
      const now = audioCtx.currentTime;
      const shouldPlay = enabled && unlocked && !mediaDucked && volume > 0.001 && !doc?.hidden;
      const targetMaster = shouldPlay ? Math.max(0.0001, volume * 0.85) : 0.0001;
      const masterTau = Number.isFinite(masterTauOverride) && masterTauOverride > 0
        ? masterTauOverride
        : (shouldPlay ? 0.18 : 0.06);
      nodes.masterGain.gain.setTargetAtTime(targetMaster, now, masterTau);
      nodes.rainGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.rain), now, tau);
      nodes.rainLp.frequency.setTargetAtTime(currentMix.rainCutoff, now, tau);
      nodes.hearthGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.hearth), now, tau);
      nodes.oceanGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.ocean), now, tau);
      nodes.oceanLfo.frequency.setTargetAtTime(currentMix.oceanRateHz, now, tau);
      nodes.airGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.roomAir), now, tau);
    }

    function syncPowerState(optsSync = {}) {
      if (suspendTimer) {
        clearTimeout(suspendTimer);
        suspendTimer = null;
      }
      const shouldRun = Boolean(!disposed && enabled && unlocked && !mediaDucked && volume > 0.001 && !doc?.hidden);
      if (shouldRun) {
        if (!ensureGraph()) return;
        const doResume = audioCtx.state === 'suspended' ? audioCtx.resume() : Promise.resolve();
        Promise.resolve(doResume).then(() => {
          if (disposed || mediaDucked) return;
          applyMixToNodes(0.35, Number.isFinite(optsSync.fadeInTau) ? optsSync.fadeInTau : null);
          scheduleCrackleLoop();
          scheduleVinylChordLoop();
          publish();
        }).catch(() => {});
      } else {
        stopCrackleLoop();
        stopVinylChordLoop();
        if (audioCtx && nodes) {
          const fadeOutMs = Number.isFinite(optsSync.fadeOutMs) ? Math.max(50, optsSync.fadeOutMs) : 180;
          const fadeOutTau = Number.isFinite(optsSync.fadeOutTau) ? optsSync.fadeOutTau : 0.08;
          applyMixToNodes(fadeOutTau, fadeOutTau);
          if (audioCtx.state === 'running') {
            suspendTimer = setTimeout(() => {
              suspendTimer = null;
              if (audioCtx && audioCtx.state === 'running' && (!enabled || !unlocked || mediaDucked || volume <= 0.001 || doc?.hidden)) {
                Promise.resolve(audioCtx.suspend()).then(() => publish()).catch(() => {});
              }
            }, fadeOutMs);
          }
        }
        publish();
      }
    }

    function setMediaDucking(ducked) {
      if (disposed) return mediaDucked;
      const wantDuck = Boolean(ducked);
      if (mediaRestoreTimer) {
        clearTimeout(mediaRestoreTimer);
        mediaRestoreTimer = null;
      }
      if (wantDuck) {
        if (mediaDucked) return true;
        mediaDucked = true;
        const fadeTau = Math.max(0.05, (mediaDuckFadeMs / 1000) / 3.2);
        syncPowerState({ fadeOutMs: mediaDuckFadeMs, fadeOutTau: fadeTau });
        return true;
      }
      if (!mediaDucked) return false;
      mediaRestoreTimer = setTimeout(() => {
        mediaRestoreTimer = null;
        if (disposed) return;
        mediaDucked = false;
        syncPowerState({ fadeInTau: 0.45 });
      }, mediaRestoreDelayMs);
      return false;
    }

    const onVisibility = () => syncPowerState();
    doc?.addEventListener?.('visibilitychange', onVisibility);

    return {
      updateContext(next = {}) {
        currentContext = {
          scene: next.scene ?? currentContext.scene,
          weather: next.weather !== undefined ? next.weather : currentContext.weather,
          timeBucket: next.timeBucket ?? currentContext.timeBucket,
          vinylPreset: next.vinylPreset !== undefined ? next.vinylPreset : vinylPreset,
        };
        currentMix = resolveSoundscapeMix(currentContext);
        if (audioCtx && nodes && audioCtx.state === 'running') {
          applyMixToNodes(0.45);
          if (currentMix.hearthCrackle) scheduleCrackleLoop();
          else stopCrackleLoop();
          if (currentMix.chordMode) scheduleVinylChordLoop();
          else stopVinylChordLoop();
        }
        publish();
        return currentMix;
      },
      setVinylPreset(presetId = '') {
        const key = String(presetId || '').trim();
        vinylPreset = VINYL_AMBIENT_PRESETS[key] ? key : '';
        currentContext = { ...currentContext, vinylPreset };
        currentMix = resolveSoundscapeMix(currentContext);
        if (vinylPreset && !enabled) {
          enabled = true;
          unlocked = true;
        }
        persist();
        syncPowerState();
        if (audioCtx && nodes && audioCtx.state === 'running') {
          applyMixToNodes(0.35);
          if (currentMix.chordMode) {
            playSoftVinylChord();
            scheduleVinylChordLoop();
          } else {
            stopVinylChordLoop();
          }
        }
        publish();
        return currentMix;
      },
      playStageInstrument,
      unlockIfEnabled() {
        if (!enabled || unlocked || disposed) return;
        unlocked = true;
        syncPowerState();
      },
      setEnabled(nextEnabled) {
        enabled = Boolean(nextEnabled);
        if (enabled) unlocked = true;
        persist();
        syncPowerState();
      },
      toggle() {
        this.setEnabled(!enabled);
        return enabled;
      },
      setVolume(nextVol) {
        const clamped = Math.max(0, Math.min(1, Number(nextVol)));
        if (!Number.isFinite(clamped)) return;
        volume = clamped;
        if (volume > 0 && !enabled) {
          enabled = true;
          unlocked = true;
        }
        persist();
        syncPowerState();
      },
      setMediaDucking,
      getState() {
        return {
          enabled,
          mediaDucked,
          active: Boolean(enabled && unlocked && !mediaDucked && audioCtx && audioCtx.state === 'running' && !doc?.hidden),
          volume,
          vinylPreset,
          label: currentMix.label,
          mix: currentMix,
          ctxState: audioCtx ? audioCtx.state : 'uninitialized',
        };
      },
      dispose() {
        disposed = true;
        stopCrackleLoop();
        stopVinylChordLoop();
        if (suspendTimer) clearTimeout(suspendTimer);
        if (mediaRestoreTimer) clearTimeout(mediaRestoreTimer);
        doc?.removeEventListener?.('visibilitychange', onVisibility);
        try {
          nodes?.sources?.forEach((s) => { try { s.stop(); } catch { /* ignore */ } });
          if (audioCtx && typeof audioCtx.close === 'function') void audioCtx.close();
        } catch { /* ignore */ }
        nodes = null;
        audioCtx = null;
      },
    };
  }

  const exported = Object.freeze({ VINYL_AMBIENT_PRESETS, resolveSoundscapeMix, createAmbientAudio });
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else root.whaleTownAmbientAudio = exported;
})(typeof window !== 'undefined' ? window : globalThis);
