import assert from 'node:assert/strict';
import {
  CROSSFADE_SECONDS,
  LOOP_PASSES,
  MUSIC_TRACKS,
  PRELOAD_LEAD_SECONDS,
  SONG_TRACKS,
  FADE_OUT_SECONDS,
  MENU_MUSIC_GAIN,
  MENU_TRACKS,
  computeLoopBounds,
  createMenuMusic,
  preferOgg,
} from '../src/music.js';

function createFakeAudioEnv({ ogg = true, extraMp3PaddingSec = 0.048, soundOn = true, musicOn = true } = {}) {
  let now = 10.0;
  let enabled = soundOn;
  let music = musicOn;
  const listeners = new Set();
  const sources = [];
  const fetchedUrls = [];
  const timers = new Map();
  let nextTimerId = 1;
  let startedAudio = false;

  const bus = { connected: [] };

  const ctx = {
    get currentTime() { return now; },
    state: 'running',
    resume: () => Promise.resolve(),
    createGain() {
      const ramps = [];
      const sets = [];
      const param = {
        value: 1,
        cancelScheduledValues() {},
        setValueAtTime(v, t) { this.value = v; sets.push({ v, t }); },
        linearRampToValueAtTime(v, t) { this.value = v; ramps.push({ v, t }); },
      };
      return {
        gain: param,
        ramps,
        sets,
        disconnected: false,
        connect(dest) { this.dest = dest; },
        disconnect() { this.disconnected = true; },
      };
    },
    createBufferSource() {
      const src = {
        buffer: null,
        loop: false,
        loopStart: 0,
        loopEnd: 0,
        started: null,
        stopped: false,
        disconnected: false,
        connect(dest) { this.dest = dest; },
        disconnect() { this.disconnected = true; },
        start(when = 0, offset = 0) { this.started = { when, offset, at: now }; },
        stop() { this.stopped = true; },
      };
      sources.push(src);
      return src;
    },
    async decodeAudioData(buf) {
      return { duration: buf.duration };
    },
  };

  function advanceTime(sec) {
    now += sec;
  }

  function flushTimers() {
    for (const [id, fn] of [...timers.entries()]) {
      timers.delete(id);
      fn();
    }
  }

  function emitAudioChange() {
    for (const fn of listeners) fn({ enabled, musicEnabled: music });
  }

  const pendingFetches = [];
  function fetchTrack(url, defer = false) {
    fetchedUrls.push(url);
    const m = url.match(/(menu_\d)\.(ogg|mp3)$/);
    assert.ok(m, `unexpected music URL: ${url}`);
    const track = MENU_TRACKS.find((t) => t.id === m[1]);
    const exact = track.samples / track.sampleRate;
    const duration = m[2] === 'mp3' ? exact + extraMp3PaddingSec : exact;
    if (defer) {
      return new Promise((resolve) => pendingFetches.push(() => resolve({ duration })));
    }
    return Promise.resolve({ duration });
  }

  return {
    ctx,
    bus,
    sources,
    fetchedUrls,
    pendingFetches,
    advanceTime,
    flushTimers,
    getAudioContext: () => (startedAudio ? ctx : null),
    getMusicBus: () => (startedAudio ? bus : null),
    startAudio: () => { startedAudio = true; },
    soundEnabled: () => enabled,
    setSoundEnabled(v) { enabled = Boolean(v); emitAudioChange(); },
    musicEnabled: () => music,
    setMusicEnabled(v) { music = Boolean(v); emitAudioChange(); },
    onAudioChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    canPlayOgg: () => ogg,
    fetchTrack: (url) => fetchTrack(url, false),
    deferredFetchTrack: (url) => fetchTrack(url, true),
    setTimer: (fn, ms) => { const id = nextTimerId++; timers.set(id, fn); return id; },
    clearTimer: (id) => { timers.delete(id); },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

// 1. Format preference helper
assert.equal(preferOgg({ canPlayType: () => 'probably' }), true);
assert.equal(preferOgg({ canPlayType: () => 'maybe' }), true);
assert.equal(preferOgg({ canPlayType: () => '' }), false);

// 2. Exact loop bounds for OGG and MP3 (padded and stripped decoders)
{
  const t2 = MENU_TRACKS[1]; // menu_2: 2986097 / 48000 = 62.210354166...
  const exact = t2.samples / t2.sampleRate;
  const oggBounds = computeLoopBounds(t2, 'ogg', exact);
  assert.equal(oggBounds.loopStart, 0);
  assert.equal(oggBounds.loopEnd, exact);

  const mp3Padded = computeLoopBounds(t2, 'mp3', exact + 0.048);
  assert.ok(Math.abs(mp3Padded.loopStart - 1105 / 48000) < 1e-9);
  assert.ok(Math.abs((mp3Padded.loopEnd - mp3Padded.loopStart) - exact) < 1e-9);

  const mp3Stripped = computeLoopBounds(t2, 'mp3', exact);
  assert.equal(mp3Stripped.loopStart, 0);
  assert.ok(Math.abs(mp3Stripped.loopEnd - exact) < 1e-9);
}

// 3. Menu -> match -> menu lifecycle, lazy loading, OGG preference, 0.6s fade-out, random track per visit
{
  const env = createFakeAudioEnv({ ogg: true });
  const picks = [0.05, 0.72]; // visit 1 -> menu_1, visit 2 -> menu_3
  let pickIdx = 0;
  const music = createMenuMusic({ tracks: MENU_TRACKS,
    ...env,
    rng: () => picks[pickIdx++] ?? 0.4,
    isHidden: () => false,
  });

  // Before gesture: idle, nothing fetched
  assert.equal(music.getState().state, 'idle');
  assert.equal(env.fetchedUrls.length, 0);

  // First gesture starts playback and lazy-loads ONLY one OGG track
  music.noteGesture();
  await tick();
  assert.equal(music.getState().state, 'playing');
  assert.equal(music.getState().trackId, 'menu_1');
  assert.deepEqual(env.fetchedUrls, ['assets/music/menu_1.ogg']);
  assert.equal(env.sources.length, 1);
  assert.equal(env.sources[0].loop, true);
  assert.equal(env.sources[0].loopStart, 0);
  assert.equal(env.sources[0].loopEnd, 64.0);
  assert.equal(env.sources[0].dest.gain.value, MENU_MUSIC_GAIN);

  // Navigating across menu/settings/team-select keeps same track uninterrupted
  for (const page of ['controls', 'difficulty', 'narration', 'players', 'teams', 'title']) {
    music.setMenuPage(page);
  }
  await tick();
  assert.equal(env.sources.length, 1);
  assert.equal(music.getState().state, 'playing');
  assert.equal(music.getState().trackId, 'menu_1');

  // Start match -> fade out over ~0.6s and stop
  const tBeforeFade = env.ctx.currentTime;
  music.leaveMenu();
  assert.equal(music.getState().state, 'fading_out');
  const lastRamp = env.sources[0].dest.ramps.at(-1);
  assert.equal(lastRamp.v, 0);
  assert.ok(Math.abs((lastRamp.t - tBeforeFade) - FADE_OUT_SECONDS) < 1e-6);
  env.flushTimers();
  assert.equal(env.sources[0].stopped, true);
  assert.equal(music.getState().state, 'idle');

  // Return to menu (e.g. after full time or quit) -> picks new random track and fades back in
  music.enterMenu();
  await tick();
  assert.equal(music.getState().state, 'playing');
  assert.equal(music.getState().trackId, 'menu_3');
  assert.deepEqual(env.fetchedUrls, ['assets/music/menu_1.ogg', 'assets/music/menu_3.ogg']);
  assert.equal(env.sources.length, 2);
  assert.equal(env.sources[1].dest.gain.value, MENU_MUSIC_GAIN);

  // Entering online lobby ('room') fades out; returning to 'teams' fades back in
  music.setMenuPage('room');
  assert.equal(music.getState().state, 'fading_out');
  env.flushTimers();
  assert.equal(music.getState().state, 'idle');
  music.setMenuPage('teams');
  await tick();
  assert.equal(music.getState().state, 'playing');

  music.dispose();
}

// 4. MP3 fallback with encoder-padding loopStart / loopEnd
{
  const env = createFakeAudioEnv({ ogg: false, extraMp3PaddingSec: 0.048 });
  const music = createMenuMusic({ tracks: MENU_TRACKS,
    ...env,
    rng: () => 0.4, // menu_2
    isHidden: () => false,
  });
  music.noteGesture();
  await tick();
  assert.deepEqual(env.fetchedUrls, ['assets/music/menu_2.mp3']);
  assert.equal(music.getState().format, 'mp3');
  const src = env.sources[0];
  const exact = 2986097 / 48000;
  assert.equal(src.loop, true);
  assert.ok(Math.abs(src.loopStart - 1105 / 48000) < 1e-9);
  assert.ok(Math.abs((src.loopEnd - src.loopStart) - exact) < 1e-9);
  assert.ok(Math.abs(src.started.offset - src.loopStart) < 1e-9);
  music.dispose();
}

// 5. Sound Off, Music Off, and Hidden Tab pause/resume
{
  const env = createFakeAudioEnv({ ogg: true });
  const music = createMenuMusic({ tracks: MENU_TRACKS,
    ...env,
    rng: () => 0.0, // menu_1
    isHidden: () => false,
  });
  music.noteGesture();
  await tick();
  assert.equal(music.getState().state, 'playing');

  // Advance 12.5s then toggle Sound Off -> silent & paused
  env.advanceTime(12.5);
  env.setSoundEnabled(false);
  assert.equal(music.getState().state, 'paused');
  assert.equal(env.sources[0].stopped, true);

  // Turn Sound back On -> resumes same track at ~12.5s without re-fetching
  env.setSoundEnabled(true);
  await tick();
  assert.equal(music.getState().state, 'playing');
  assert.equal(env.fetchedUrls.length, 1);
  assert.ok(Math.abs(env.sources[1].started.offset - 12.5) < 1e-6);

  // Advance 5.0s then toggle Music Off -> paused
  env.advanceTime(5.0);
  env.setMusicEnabled(false);
  env.flushTimers();
  assert.equal(music.getState().state, 'paused');
  assert.equal(env.sources[1].stopped, true);

  // Turn Music back On -> resumes at ~17.5s
  env.setMusicEnabled(true);
  await tick();
  assert.equal(music.getState().state, 'playing');
  assert.ok(Math.abs(env.sources[2].started.offset - 17.5) < 1e-6);

  // Hide tab -> pauses; unhide -> resumes same track from saved offset
  env.advanceTime(4.0);
  music.setTabHidden(true);
  env.flushTimers();
  assert.equal(music.getState().state, 'paused');
  assert.equal(env.sources[2].stopped, true);
  music.setTabHidden(false);
  await tick();
  assert.equal(music.getState().state, 'playing');
  assert.ok(Math.abs(env.sources[3].started.offset - 21.5) < 1e-6);

  // Leave menu while hidden, then unhide -> stays silent in match
  music.setTabHidden(true);
  env.flushTimers();
  music.leaveMenu();
  music.setTabHidden(false);
  await tick();
  assert.equal(music.getState().state, 'idle');

  music.dispose();
}

// 6. In-flight fetch cancelled if player starts a match before decode finishes
{
  const env = createFakeAudioEnv({ ogg: true });
  const music = createMenuMusic({ tracks: MENU_TRACKS,
    ...env,
    fetchTrack: env.deferredFetchTrack,
    rng: () => 0.0,
    isHidden: () => false,
  });
  music.noteGesture();
  assert.equal(music.getState().state, 'loading');
  music.leaveMenu();
  assert.equal(music.getState().state, 'idle');
  // Resolve the deferred fetch now — must NOT start playing in the match
  env.pendingFetches.shift()();
  await tick();
  assert.equal(music.getState().state, 'idle');
  assert.equal(env.sources.length, 0);
  music.dispose();
}

// 7. Starting with Sound Off or Music Off never fetches until enabled
{
  const env = createFakeAudioEnv({ ogg: true, musicOn: false });
  const music = createMenuMusic({ tracks: MENU_TRACKS, ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  await tick();
  assert.equal(env.fetchedUrls.length, 0);
  assert.equal(music.getState().state, 'idle');
  env.setMusicEnabled(true);
  await tick();
  assert.equal(env.fetchedUrls.length, 1);
  assert.equal(music.getState().state, 'playing');
  music.dispose();
}

// 8. Preference persistence for Music toggle (default On, saved in papifa.music.v1)
{
  const store = new Map();
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
    configurable: true,
  });
  const audioMod = await import('../src/audio.js?pref-test=1');
  assert.equal(audioMod.musicEnabled(), true, 'Music defaults to On');
  audioMod.setMusicEnabled(false);
  assert.equal(audioMod.musicEnabled(), false);
  assert.equal(store.get('papifa.music.v1'), 'off');
  audioMod.setMusicEnabled(true);
  assert.equal(audioMod.musicEnabled(), true);
  assert.equal(store.get('papifa.music.v1'), 'on');
}

// 9. Playlist rotation: every visit starts with a song, songs and loops alternate, songs play once,
//    loops LOOP_PASSES passes, crossfade, no immediate repeat,
//    pause/resume keeps the budget, a failed track is skipped, leaving the menu clears everything.
const SONG_SECONDS = { song_rasa: 155, song_autogkol: 165, song_glenti: 150 };
function createRotationEnv({ failIds = [] } = {}) {
  const env = createFakeAudioEnv({ ogg: true });
  const timers = new Map();
  let nextId = 1;
  env.setTimer = (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; };
  env.clearTimer = (id) => { timers.delete(id); };
  env.fetchTrack = (url) => {
    env.fetchedUrls.push(url);
    const id = url.match(/assets\/music\/(\w+)\.(ogg|mp3)$/)[1];
    if (failIds.includes(id)) return Promise.reject(new Error('404'));
    if (SONG_SECONDS[id]) return Promise.resolve({ duration: SONG_SECONDS[id] });
    const t = MENU_TRACKS.find((x) => x.id === id);
    return Promise.resolve({ duration: t.samples / t.sampleRate });
  };
  // Fire the pending timer whose delay is closest to ms (the advance and preload timers have distinct delays).
  env.fire = (ms) => {
    const entries = [...timers.entries()];
    assert.ok(entries.length, 'a timer is pending');
    const [id, t] = entries.reduce((a, b) => (Math.abs(b[1].ms - ms) < Math.abs(a[1].ms - ms) ? b : a));
    assert.ok(Math.abs(t.ms - ms) < 1, `timer at ${ms} ms pending (closest ${t.ms})`);
    timers.delete(id);
    t.fn();
  };
  env.pendingMs = () => [...timers.values()].map((t) => Math.round(t.ms)).sort((a, b) => a - b);
  return env;
}
{
  assert.equal(MUSIC_TRACKS.length, 6);
  assert.deepEqual(SONG_TRACKS.map((t) => t.id), ['song_rasa', 'song_autogkol', 'song_glenti']);

  // A song plays once (no loop); preload ~20 s before the end, crossfade 1.5 s before it.
  const env = createRotationEnv();
  const picks = [0.0, 0.0];          // a visit starts with a song (song_rasa); after a song, a loop (menu_1)
  let i = 0;
  const music = createMenuMusic({ ...env, rng: () => picks[i++] ?? 0.0, isHidden: () => false });
  music.noteGesture();
  await tick();
  assert.equal(music.getState().trackId, 'song_rasa');
  assert.equal(music.getState().trackKind, 'song');
  assert.equal(env.sources[0].loop, false);
  assert.deepEqual(env.pendingMs(), [(155 - CROSSFADE_SECONDS) * 1000, (155 - PRELOAD_LEAD_SECONDS) * 1000].sort((a, b) => a - b).map(Math.round));
  env.fire((155 - PRELOAD_LEAD_SECONDS) * 1000);
  await tick();
  assert.equal(music.getState().nextTrackId, 'menu_1');
  assert.ok(env.fetchedUrls.includes('assets/music/menu_1.ogg'), 'next track preloaded');
  env.fire((155 - CROSSFADE_SECONDS) * 1000);
  await tick();
  assert.equal(music.getState().trackId, 'menu_1');
  assert.equal(music.getState().lastTrackId, 'song_rasa');
  assert.equal(env.sources.length, 2);
  assert.equal(env.sources[1].loop, true);
  const oldRamp = env.sources[0].dest.ramps.at(-1);
  assert.equal(oldRamp.v, 0, 'old track fades to 0');
  assert.ok(Math.abs((oldRamp.t - env.ctx.currentTime) - CROSSFADE_SECONDS) < 1e-6);
  // A loop advances after LOOP_PASSES passes; the old song is stopped once its fade timer fires.
  assert.ok(env.pendingMs().includes(Math.round((LOOP_PASSES * 64 - CROSSFADE_SECONDS) * 1000)));
  env.fire((CROSSFADE_SECONDS + 0.05) * 1000);
  assert.equal(env.sources[0].stopped, true);
  music.dispose();
  assert.deepEqual(env.pendingMs(), [], 'dispose clears every timer');
}
{
  // Never the same track twice in a row, even when rng always says 0.
  const env = createRotationEnv();
  const music = createMenuMusic({ ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  await tick();
  const seen = [music.getState().trackId];
  for (let n = 0; n < 8; n++) {
    const pending = env.pendingMs();
    env.fire(pending.at(-1));        // the preload timer (the later of the two pending timers)
    await tick();
    env.fire(Math.min(...env.pendingMs()));
    await tick();
    for (const ms of env.pendingMs().filter((x) => x <= (CROSSFADE_SECONDS + 0.05) * 1000 + 1)) env.fire(ms);
    seen.push(music.getState().trackId);
  }
  for (let n = 1; n < seen.length; n++) assert.notEqual(seen[n], seen[n - 1], `no repeat at step ${n}: ${seen.join(',')}`);
  const songIds = new Set(SONG_TRACKS.map((t) => t.id));
  seen.forEach((id, n) => assert.equal(songIds.has(id), n % 2 === 0, `songs and loops alternate, song first: ${seen.join(',')}`));
  music.dispose();
}
{
  // Pause mid-loop (hidden tab) and resume: the remaining budget counts what already played.
  const env = createRotationEnv();
  const music = createMenuMusic({ ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  await tick();
  assert.equal(music.getState().trackId, 'song_rasa');
  env.fire(Math.max(...env.pendingMs()));   // preload
  await tick();
  env.fire(Math.min(...env.pendingMs()));   // crossfade into menu_1 (64 s)
  await tick();
  for (const ms of env.pendingMs().filter((x) => x <= (CROSSFADE_SECONDS + 0.05) * 1000 + 1)) env.fire(ms);
  assert.equal(music.getState().trackId, 'menu_1');
  env.advanceTime(30);
  music.setTabHidden(true);
  assert.deepEqual(env.pendingMs().filter((x) => x > 1000), [], 'no advance while paused');
  for (const ms of env.pendingMs()) env.fire(ms);
  music.setTabHidden(false);
  await tick();
  assert.equal(music.getState().trackId, 'menu_1');
  assert.ok(env.pendingMs().includes(Math.round((LOOP_PASSES * 64 - 30 - CROSSFADE_SECONDS) * 1000)), env.pendingMs().join(','));
  music.dispose();
}
{
  // A track that fails to load is skipped; the next one plays.
  const env = createRotationEnv({ failIds: ['song_rasa'] });
  const music = createMenuMusic({ ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  await tick(); await tick(); await tick();
  assert.equal(music.getState().state, 'playing');
  assert.notEqual(music.getState().trackId, 'song_rasa');
  music.dispose();
}
{
  // If every song fails to load, the instrumental loops still play.
  const env = createRotationEnv({ failIds: ['song_rasa', 'song_autogkol', 'song_glenti'] });
  const music = createMenuMusic({ ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  for (let n = 0; n < 8; n++) await tick();
  assert.equal(music.getState().state, 'playing');
  assert.ok(MENU_TRACKS.some((t) => t.id === music.getState().trackId), music.getState().trackId);
  music.dispose();
}
{
  // Every visit starts with a song, whatever rng says.
  for (const r of [0.0, 0.3, 0.5, 0.7, 0.99]) {
    const env = createRotationEnv();
    const music = createMenuMusic({ ...env, rng: () => r, isHidden: () => false });
    music.noteGesture();
    await tick();
    assert.equal(music.getState().trackKind, 'song', `rng ${r}: ${music.getState().trackId}`);
    music.leaveMenu();
    music.enterMenu();
    await tick();
    assert.equal(music.getState().trackKind, 'song', `second visit, rng ${r}`);
    music.dispose();
  }
}
{
  // Leaving the menu mid-crossfade clears the advance timers and stops the fading track;
  // the next visit starts a different track than the last one.
  const env = createRotationEnv();
  const music = createMenuMusic({ ...env, rng: () => 0.0, isHidden: () => false });
  music.noteGesture();
  await tick();
  env.fire(Math.max(...env.pendingMs()));
  await tick();
  env.fire(Math.min(...env.pendingMs()));
  await tick();
  const playing = music.getState().trackId;
  music.leaveMenu();
  assert.equal(env.sources[0].stopped, true, 'crossfading track stopped on leave');
  for (const ms of env.pendingMs()) env.fire(ms);
  assert.deepEqual(env.pendingMs(), []);
  music.enterMenu();
  await tick();
  assert.notEqual(music.getState().trackId, playing);
  music.dispose();
}

console.log('Menu music state machine, OGG/MP3 loop bounds, toggles, fade-out & tab visibility & playlist rotation tests PASSED.');
