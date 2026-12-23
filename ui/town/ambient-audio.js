'use strict';

(function (root) {
  const STORAGE_KEY = 'nooki_town_ambient_audio_v1';

  const INDOOR_SCENES = new Set(['home', 'library', 'teashop']);

  /**
   * Compute target layer gains & filter parameters for any (scene, weather, timeBucket).
   * Exported for deterministic unit testing and UI badge display.
   */
  function resolveSoundscapeMix({ scene = 'home', weather = null, timeBucket = 'day' } = {}) {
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
    try {
      const saved = JSON.parse(storage?.getItem(STORAGE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        if (typeof saved.volume === 'number' && Number.isFinite(saved.volume)) {
          volume = Math.max(0, Math.min(1, saved.volume));
        }
        // Keep persisted volume; require explicit click to unlock audio on fresh launch
        // unless user explicitly toggles on.
        enabled = Boolean(saved.enabled);
      }
    } catch { /* ignore */ }

    let unlocked = false;
    let audioCtx = null;
    let nodes = null;
    let suspendTimer = null;
    let crackleTimer = null;
    let currentContext = { scene: 'home', weather: null, timeBucket: 'day' };
    let currentMix = resolveSoundscapeMix(currentContext);
    let disposed = false;

    function persist() {
      try {
        storage?.setItem(STORAGE_KEY, JSON.stringify({
          enabled,
          volume: Number(volume.toFixed(2)),
        }));
      } catch { /* ignore */ }
    }

    function publish() {
      onStateChange({
        enabled,
        active: Boolean(enabled && unlocked && audioCtx && audioCtx.state === 'running' && !doc?.hidden),
        volume,
        label: currentMix.label,
        mix: currentMix,
      });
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

    function applyMixToNodes(tau = 0.42) {
      if (!audioCtx || !nodes) return;
      const now = audioCtx.currentTime;
      const shouldPlay = enabled && unlocked && volume > 0.001 && !doc?.hidden;
      const targetMaster = shouldPlay ? Math.max(0.0001, volume * 0.85) : 0.0001;
      nodes.masterGain.gain.setTargetAtTime(targetMaster, now, shouldPlay ? 0.18 : 0.06);
      nodes.rainGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.rain), now, tau);
      nodes.rainLp.frequency.setTargetAtTime(currentMix.rainCutoff, now, tau);
      nodes.hearthGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.hearth), now, tau);
      nodes.oceanGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.ocean), now, tau);
      nodes.oceanLfo.frequency.setTargetAtTime(currentMix.oceanRateHz, now, tau);
      nodes.airGain.gain.setTargetAtTime(Math.max(0.0001, currentMix.roomAir), now, tau);
    }

    function syncPowerState() {
      if (suspendTimer) {
        clearTimeout(suspendTimer);
        suspendTimer = null;
      }
      const shouldRun = Boolean(!disposed && enabled && unlocked && volume > 0.001 && !doc?.hidden);
      if (shouldRun) {
        if (!ensureGraph()) return;
        const doResume = audioCtx.state === 'suspended' ? audioCtx.resume() : Promise.resolve();
        Promise.resolve(doResume).then(() => {
          if (disposed) return;
          applyMixToNodes(0.35);
          scheduleCrackleLoop();
          publish();
        }).catch(() => {});
      } else {
        stopCrackleLoop();
        if (audioCtx && nodes) {
          applyMixToNodes(0.08);
          if (audioCtx.state === 'running') {
            suspendTimer = setTimeout(() => {
              suspendTimer = null;
              if (audioCtx && audioCtx.state === 'running' && (!enabled || !unlocked || volume <= 0.001 || doc?.hidden)) {
                Promise.resolve(audioCtx.suspend()).then(() => publish()).catch(() => {});
              }
            }, 180);
          }
        }
        publish();
      }
    }

    const onVisibility = () => syncPowerState();
    doc?.addEventListener?.('visibilitychange', onVisibility);

    return {
      updateContext(next = {}) {
        currentContext = {
          scene: next.scene ?? currentContext.scene,
          weather: next.weather !== undefined ? next.weather : currentContext.weather,
          timeBucket: next.timeBucket ?? currentContext.timeBucket,
        };
        currentMix = resolveSoundscapeMix(currentContext);
        if (audioCtx && nodes && audioCtx.state === 'running') {
          applyMixToNodes(0.45);
          if (currentMix.hearthCrackle) scheduleCrackleLoop();
          else stopCrackleLoop();
        }
        publish();
        return currentMix;
      },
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
      getState() {
        return {
          enabled,
          active: Boolean(enabled && unlocked && audioCtx && audioCtx.state === 'running' && !doc?.hidden),
          volume,
          label: currentMix.label,
          mix: currentMix,
          ctxState: audioCtx ? audioCtx.state : 'uninitialized',
        };
      },
      dispose() {
        disposed = true;
        stopCrackleLoop();
        if (suspendTimer) clearTimeout(suspendTimer);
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

  const exported = Object.freeze({ resolveSoundscapeMix, createAmbientAudio });
  if (typeof module !== 'undefined' && module.exports) module.exports = exported;
  else root.whaleTownAmbientAudio = exported;
})(typeof window !== 'undefined' ? window : globalThis);
