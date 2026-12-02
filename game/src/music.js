// Gapless Web Audio background music for the title, menu, settings and team-select screens.
// Prefers Vorbis OGG for sample-accurate looping; falls back to MP3 with exact loop bounds
// offset for encoder padding on browsers without OGG support (e.g. older iOS Safari).
import {
  getAudioContext,
  getMusicBus,
  musicEnabled as defaultMusicEnabled,
  onAudioChange as defaultOnAudioChange,
  soundEnabled as defaultSoundEnabled,
  startAudio as defaultStartAudio,
} from './audio.js';

export const MENU_TRACKS = Object.freeze([
  Object.freeze({ id: 'menu_1', samples: 3072000, sampleRate: 48000, mp3DelaySamples: 1105 }), // 64.0 s
  Object.freeze({ id: 'menu_2', samples: 2986097, sampleRate: 48000, mp3DelaySamples: 1105 }), // 62.210354 s
  Object.freeze({ id: 'menu_3', samples: 2880000, sampleRate: 48000, mp3DelaySamples: 1105 }), // 60.0 s
]);

export const MENU_PAGES = new Set([
  'title',
  'controls',
  'difficulty',
  'narration',
  'players',
  'teams',
  'tutorial',
]);

export const MENU_MUSIC_GAIN = 0.35;
export const FADE_OUT_SECONDS = 0.6;
export const FADE_IN_SECONDS = 0.55;
export const TOGGLE_FADE_SECONDS = 0.2;
export const HIDE_FADE_SECONDS = 0.08;

export function preferOgg(audioProbe) {
  try {
    const probe = audioProbe ?? (typeof document !== 'undefined' ? document.createElement('audio') : null);
    return Boolean(
      probe &&
      typeof probe.canPlayType === 'function' &&
      probe.canPlayType('audio/ogg; codecs=vorbis') !== '',
    );
  } catch {
    return false;
  }
}

export function trackAssetUrl(track, format) {
  return `assets/music/${track.id}.${format}`;
}

export function computeLoopBounds(track, format, bufferDuration) {
  const dur = Math.max(0, Number(bufferDuration) || 0);
  if (format === 'ogg') {
    return { loopStart: 0, loopEnd: dur };
  }
  const exactDuration = track.samples / track.sampleRate;
  const excess = dur - exactDuration;
  // Decoders that honor LAME Xing/Info headers strip encoder delay/padding automatically;
  // decoders that do not leave the leading encoder delay plus trailing frame padding.
  if (excess <= 0.012) {
    return { loopStart: 0, loopEnd: Math.min(dur, exactDuration) };
  }
  const delaySec = (track.mp3DelaySamples || 0) / track.sampleRate;
  const loopStart = Math.max(0, Math.min(delaySec, excess));
  const loopEnd = Math.min(dur, loopStart + exactDuration);
  return { loopStart, loopEnd };
}

function defaultFetchTrack(url) {
  return fetch(url).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);
    return res.arrayBuffer();
  });
}

export function createMenuMusic(deps = {}) {
  const tracks = deps.tracks ?? MENU_TRACKS;
  const getCtx = deps.getAudioContext ?? getAudioContext;
  const getBus = deps.getMusicBus ?? getMusicBus;
  const ensureAudio = deps.startAudio ?? defaultStartAudio;
  const isSoundOn = deps.soundEnabled ?? defaultSoundEnabled;
  const isMusicOn = deps.musicEnabled ?? defaultMusicEnabled;
  const subscribeAudio = deps.onAudioChange ?? defaultOnAudioChange;
  const fetchTrack = deps.fetchTrack ?? defaultFetchTrack;
  const canPlayOgg = deps.canPlayOgg ?? (() => preferOgg());
  const rng = deps.rng ?? Math.random;
  const readHidden = deps.isHidden ?? (() => Boolean(typeof document !== 'undefined' && document.hidden));
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id));
  const gainLevel = deps.gain ?? MENU_MUSIC_GAIN;
  const fadeOutSeconds = deps.fadeOutSeconds ?? FADE_OUT_SECONDS;
  const fadeInSeconds = deps.fadeInSeconds ?? FADE_IN_SECONDS;

  let inMenu = true;
  let gestureUnlocked = false;
  let tabHidden = Boolean(readHidden());
  let state = 'idle'; // 'idle' | 'loading' | 'playing' | 'fading_out' | 'paused'
  let visitTrack = null;
  let pausedOffset = null;
  let loadSeq = 0;

  let activeSource = null;
  let activeGain = null;
  let activeBounds = null;
  let startedAtCtxTime = 0;
  let startedOffset = 0;
  let stopTimer = null;

  const bufferCache = new Map(); // `${track.id}.${format}` -> AudioBuffer
  const pendingLoads = new Map();
  let chosenFormat = null;

  function format() {
    if (chosenFormat === null) chosenFormat = canPlayOgg() ? 'ogg' : 'mp3';
    return chosenFormat;
  }

  function wantsPlay() {
    return inMenu && gestureUnlocked && !tabHidden && Boolean(isSoundOn()) && Boolean(isMusicOn());
  }

  function pickTrack() {
    const raw = Number(rng());
    const clamped = Number.isFinite(raw) ? Math.max(0, Math.min(0.999999999, raw)) : 0;
    return tracks[Math.floor(clamped * tracks.length)] ?? tracks[0];
  }

  function currentPlaybackOffset() {
    if (!activeSource || !activeBounds) return pausedOffset;
    const ctx = getCtx();
    const len = activeBounds.loopEnd - activeBounds.loopStart;
    if (!ctx || len <= 0) return activeBounds.loopStart;
    const elapsed = Math.max(0, ctx.currentTime - startedAtCtxTime);
    const rel = ((startedOffset - activeBounds.loopStart) + elapsed) % len;
    return activeBounds.loopStart + (rel < 0 ? rel + len : rel);
  }

  function clearStopTimer() {
    if (stopTimer !== null) {
      clearTimer(stopTimer);
      stopTimer = null;
    }
  }

  function stopSourceNow() {
    clearStopTimer();
    const src = activeSource;
    const g = activeGain;
    activeSource = null;
    activeGain = null;
    if (src) {
      try { src.stop(); } catch {}
      try { src.disconnect(); } catch {}
    }
    if (g) {
      try { g.disconnect(); } catch {}
    }
  }

  function currentGainValue(gainNode, now) {
    const r = gainNode?.__ramp;
    if (!r) return typeof gainNode?.gain?.value === 'number' ? gainNode.gain.value : 0;
    if (now <= r.startT) return r.startVal;
    if (now >= r.endT || r.endT <= r.startT) return r.endVal;
    const frac = (now - r.startT) / (r.endT - r.startT);
    return r.startVal + (r.endVal - r.startVal) * frac;
  }

  function rampGain(gainNode, toValue, durationSec) {
    const ctx = getCtx();
    if (!ctx || !gainNode?.gain) return;
    const now = ctx.currentTime;
    const param = gainNode.gain;
    const anchor = currentGainValue(gainNode, now);
    try {
      if (typeof param.cancelScheduledValues === 'function') param.cancelScheduledValues(now);
      if (typeof param.setValueAtTime === 'function') param.setValueAtTime(anchor, now);
      if (durationSec > 0 && typeof param.linearRampToValueAtTime === 'function') {
        param.linearRampToValueAtTime(toValue, now + durationSec);
      } else {
        param.value = toValue;
      }
      gainNode.__ramp = { startVal: anchor, endVal: toValue, startT: now, endT: now + Math.max(0, durationSec) };
    } catch {
      param.value = toValue;
      gainNode.__ramp = { startVal: toValue, endVal: toValue, startT: now, endT: now };
    }
  }

  function fadeOutAndStop(durationSec, nextState) {
    clearStopTimer();
    if (!activeSource) {
      state = nextState;
      return;
    }
    const ctx = getCtx();
    if (!ctx || durationSec <= 0 || ctx.state === 'suspended') {
      stopSourceNow();
      state = nextState;
      return;
    }
    const src = activeSource;
    const g = activeGain;
    state = nextState === 'idle' ? 'fading_out' : nextState;
    rampGain(g, 0, durationSec);
    stopTimer = setTimer(() => {
      stopTimer = null;
      if (activeSource === src) {
        stopSourceNow();
        if (state === 'fading_out') state = 'idle';
      } else {
        try { src.stop(); } catch {}
        try { src.disconnect(); } catch {}
        try { g?.disconnect(); } catch {}
      }
    }, Math.ceil((durationSec + 0.03) * 1000));
  }

  async function loadBuffer(track, fmt) {
    const key = `${track.id}.${fmt}`;
    if (bufferCache.has(key)) return bufferCache.get(key);
    if (pendingLoads.has(key)) return pendingLoads.get(key);
    const p = (async () => {
      const url = trackAssetUrl(track, fmt);
      const raw = await fetchTrack(url);
      const ctx = getCtx();
      if (!ctx) throw new Error('AudioContext unavailable');
      const decoded = await ctx.decodeAudioData(raw.slice ? raw.slice(0) : raw);
      bufferCache.set(key, decoded);
      return decoded;
    })();
    pendingLoads.set(key, p);
    try {
      return await p;
    } finally {
      pendingLoads.delete(key);
    }
  }

  function startBufferPlayback(track, fmt, buffer, fadeSec) {
    const ctx = getCtx();
    const bus = getBus();
    if (!ctx || !bus || !wantsPlay()) return;
    stopSourceNow();

    const bounds = computeLoopBounds(track, fmt, buffer.duration);
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.loopStart = bounds.loopStart;
    src.loopEnd = bounds.loopEnd;

    const g = ctx.createGain();
    const now = ctx.currentTime;
    try {
      g.gain.value = 0;
      if (typeof g.gain.setValueAtTime === 'function') {
        g.gain.setValueAtTime(0, now);
        g.gain.linearRampToValueAtTime(gainLevel, now + fadeSec);
      } else {
        g.gain.value = gainLevel;
      }
      g.__ramp = { startVal: 0, endVal: gainLevel, startT: now, endT: now + Math.max(0, fadeSec) };
    } catch {
      g.gain.value = gainLevel;
      g.__ramp = { startVal: gainLevel, endVal: gainLevel, startT: now, endT: now };
    }

    src.connect(g);
    g.connect(bus);

    let offset = bounds.loopStart;
    if (pausedOffset !== null && pausedOffset >= bounds.loopStart && pausedOffset < bounds.loopEnd) {
      offset = pausedOffset;
    }
    pausedOffset = null;

    src.start(0, offset);
    activeSource = src;
    activeGain = g;
    activeBounds = bounds;
    startedAtCtxTime = now;
    startedOffset = offset;
    state = 'playing';
  }

  function beginPlay(fadeSec = fadeInSeconds) {
    if (!wantsPlay()) return;
    ensureAudio();
    const ctx = getCtx();
    const bus = getBus();
    if (!ctx || !bus) return;
    if (state === 'playing' && activeSource) {
      rampGain(activeGain, gainLevel, Math.min(0.25, fadeSec));
      return;
    }
    if (state === 'fading_out' && activeSource) {
      stopSourceNow();
    }

    if (!visitTrack) visitTrack = pickTrack();
    const track = visitTrack;
    const fmt = format();
    const key = `${track.id}.${fmt}`;

    if (bufferCache.has(key)) {
      startBufferPlayback(track, fmt, bufferCache.get(key), fadeSec);
      return;
    }

    const seq = ++loadSeq;
    state = 'loading';
    loadBuffer(track, fmt)
      .then((buffer) => {
        if (seq !== loadSeq || !wantsPlay() || visitTrack !== track) return;
        startBufferPlayback(track, fmt, buffer, fadeSec);
      })
      .catch(() => {
        if (seq === loadSeq && state === 'loading') state = 'idle';
      });
  }

  function pausePlayback(fadeSec) {
    loadSeq++;
    if (state === 'playing' && activeSource) {
      pausedOffset = currentPlaybackOffset();
      fadeOutAndStop(fadeSec, 'paused');
    } else if (state === 'loading') {
      state = 'paused';
    } else if (state === 'fading_out') {
      stopSourceNow();
      state = 'paused';
    }
  }

  function syncAudioPrefs() {
    if (wantsPlay()) {
      beginPlay(TOGGLE_FADE_SECONDS);
    } else if (inMenu && gestureUnlocked) {
      const fade = isSoundOn() ? TOGGLE_FADE_SECONDS : 0;
      pausePlayback(fade);
    }
  }

  const unsubAudio = subscribeAudio(() => syncAudioPrefs());

  function noteGesture() {
    if (gestureUnlocked) return;
    gestureUnlocked = true;
    ensureAudio();
    if (wantsPlay()) beginPlay(fadeInSeconds);
  }

  function enterMenu() {
    if (inMenu) {
      if (wantsPlay() && state !== 'playing' && state !== 'loading') beginPlay(fadeInSeconds);
      return;
    }
    inMenu = true;
    visitTrack = null;
    pausedOffset = null;
    loadSeq++;
    stopSourceNow();
    state = 'idle';
    if (wantsPlay()) beginPlay(fadeInSeconds);
  }

  function leaveMenu() {
    if (!inMenu) return;
    inMenu = false;
    visitTrack = null;
    pausedOffset = null;
    loadSeq++;
    if (activeSource) {
      fadeOutAndStop(fadeOutSeconds, 'idle');
    } else {
      state = 'idle';
    }
  }

  function setMenuPage(page) {
    if (MENU_PAGES.has(page)) enterMenu();
    else leaveMenu();
  }

  function setTabHidden(hidden) {
    const next = Boolean(hidden);
    if (tabHidden === next) return;
    tabHidden = next;
    if (tabHidden) {
      if (state === 'playing' || state === 'loading') {
        pausePlayback(HIDE_FADE_SECONDS);
      }
    } else if (wantsPlay()) {
      beginPlay(0.25);
    }
  }

  function attachBrowserListeners(targetWin = globalThis, targetDoc = globalThis.document) {
    const ac = new AbortController();
    const { signal } = ac;
    const onGesture = () => {
      noteGesture();
      if (gestureUnlocked) {
        targetWin?.removeEventListener?.('pointerdown', onGesture, true);
        targetWin?.removeEventListener?.('keydown', onGesture, true);
        targetWin?.removeEventListener?.('touchstart', onGesture, true);
      }
    };
    targetWin?.addEventListener?.('pointerdown', onGesture, { capture: true, passive: true, signal });
    targetWin?.addEventListener?.('keydown', onGesture, { capture: true, passive: true, signal });
    targetWin?.addEventListener?.('touchstart', onGesture, { capture: true, passive: true, signal });
    targetDoc?.addEventListener?.('visibilitychange', () => setTabHidden(Boolean(targetDoc.hidden)), { signal });
    return () => ac.abort();
  }

  function getState() {
    return {
      state,
      inMenu,
      gestureUnlocked,
      tabHidden,
      soundEnabled: Boolean(isSoundOn()),
      musicEnabled: Boolean(isMusicOn()),
      trackId: visitTrack?.id ?? null,
      format: chosenFormat,
      loadedTracks: [...bufferCache.keys()],
      targetGain: gainLevel,
      loopBounds: activeBounds ? { ...activeBounds } : null,
    };
  }

  function dispose() {
    loadSeq++;
    stopSourceNow();
    unsubAudio?.();
    state = 'idle';
  }

  return {
    noteGesture,
    enterMenu,
    leaveMenu,
    setMenuPage,
    setTabHidden,
    attachBrowserListeners,
    getState,
    dispose,
  };
}
