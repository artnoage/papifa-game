import { choosePrayer, createMatch, setDifficulty, step } from './sim.js';
import { createRenderer } from './render.js';
import { createInput } from './input.js';
import { createMatchGuide, defaultControlDevice } from './control-guide.js';
import { createMatchHud } from './match-hud.js';
import { createSetpieceHud, setpieceBanner } from './setpiece-hud.js';
import { arcadeLabels } from './arcade-controls.js';
import { createPrayerHud } from './prayer-hud.js';
import { createPrayerApparition } from './prayer-apparition.js';
import { cameoFiles, createCameoOverlay } from './cameo.js';
import { createTouchControls } from './touch.js';
import { resolveLevel, teamsForKit } from './config.js';
import { readPreference, savePreference } from './preferences.js';
import { initAudio, narrationVolume, playEvents, setNarrationVolume } from './audio.js';
import { bilingual, createMatchNarration, narrationFiles, narrationLang, plannedNarration, setNarrationLang, uiLanguageForNarration } from './narration.js';
import { sceneFiles, squadFiles, waitForFiles } from './preload.js';
import { showResults } from './results.js';
import { FIELDS } from './fields.js';
import { MATCH } from './config.js';
import { createTutorialRunner } from './tutorial.js';
import { createTutorialUi } from './tutorial-ui.js';

const $ = (id) => document.getElementById(id);

// Kick-off waits this long for the players and the pitch, then a little for voices and cameos. Whatever is still
// missing keeps loading during the match; until a model is there its priest is a plain figure.
// An online host then holds the opening until the guest has loaded too.
const LOAD_CAP_MS = 20000, EXTRAS_CAP_MS = 4000, GUEST_CAP_MS = 25000;
// `players` are needed to show the match at all, `extras` (commentary, cameos) can come late.
export function matchFiles({ size, field, tutorial = false }) {
  return {
    players: [...squadFiles(size), ...sceneFiles(field)],
    extras: tutorial ? [] : [...narrationFiles(plannedNarration()), ...cameoFiles()],
  };
}

// Sets a match up behind the menu. Call prepare(), then show #match-shell and call begin().
export function startGame({ size = 5, field = 'courtyard', gameplay = 'sim', devices = [defaultControlDevice()], online = null, kit, level, tutorial = false, onReturnToMenu = null } = {}, buildVenue) {
  const matchAc = new AbortController();
  const { signal: matchSignal } = matchAc;
  let rafId = 0;
  let closed = false;
  gameplay = gameplay === 'arcade' && !tutorial ? 'arcade' : 'sim';   // the tutorial teaches Simulation
  const files = matchFiles({ size, field, tutorial });      // before the narration takes its commentator
  const params = new URLSearchParams(location.search);
  const netDebug = params.getAll('net').some(v => v.split(',').includes('debug'));
  // ?cameo=always shows the goal/catch cameo on every trigger instead of 1 in 5 (for trying it out).
  if (params.get('cameo') === 'always') window.__papifaCameoForceProb = 1;
  // ?prayer=george (or jesus / mary / phanourios / ready) starts a match with a prayer ready or active at kick-off.
  const prayerSwitch = params.get('prayer')?.toLowerCase() ?? null;
  const applyPrayerSwitch = (m) => {
    if (guest || !m?.prayersEnabled || !prayerSwitch) return;
    const pr = m.prayers[0];
    if (!pr) return;
    if (prayerSwitch === 'ready') {
      pr.ready = true; pr.charge = 1;
    } else if (['jesus', 'mary', 'george', 'phanourios'].includes(prayerSwitch)) {
      pr.ready = true; pr.charge = 1;
      choosePrayer(m, 0, prayerSwitch);
      pr.remaining = 2; // keep full match allowance for repeat testing
    }
  };
  const guest = online?.role === 'guest';
  const localDevices = guest ? [null, devices.find(Boolean)] : devices;
  const teams = teamsForKit(kit ?? params.get('kit'));
  teams.forEach((team, i) => {
    $('name' + i).textContent = team.name;
    $('match-shell').style.setProperty('--team-' + i, '#' + team.ring.toString(16).padStart(6, '0'));
  });
  const newMatch = level => {
    const m = createMatch(undefined, { level, size, field, gameplay, humans: online ? [true, true] : devices.map(Boolean) });
    applyPrayerSwitch(m);
    return m;
  };
  const initialLevel = level !== undefined
    ? resolveLevel(level, 'normal')
    : params.has('level')
      ? resolveLevel(params.get('level'), 'normal')
      : resolveLevel(readPreference('level.v1'), 'normal');
  let match = newMatch(initialLevel);
  const view = createRenderer($('match-shell'), teams, {
    buildVenue, touchTeam: guest ? 1 : 0,
    indicatorTeams: online ? [!guest, guest] : [true, true],
    onContext: pictureChanged,
  });
  const hud = createMatchHud($('match-shell'));
  const setpieceHud = createSetpieceHud($('match-shell'), teams.map(team => team.name));
  const prayerHud = createPrayerHud($('match-shell'), localDevices);
  const prayerApparition = createPrayerApparition($('match-shell'));
  const cameo = createCameoOverlay($('match-shell'), { isGuest: guest });
  view.setPostRender((renderer, rdt) => cameo.renderOn(renderer, rdt, view.opening() || match.phase === 'over'));
  const narration = createMatchNarration({
    teams,
    localTeam: guest ? 1 : 0,
    isLocal2P: !online && devices.filter(Boolean).length >= 2,
  });
  const hasDevice = type => devices.some(device => device?.type === type);
  const touch = hasDevice('touch') ? createTouchControls($('touch-controls'), { gameplay }) : null;
  const help = $('move-help');
  const pauseMenu = $('pause-menu'), pauseButton = $('pause-button');
  const results = $('results-card');
  const liveMatch = () => (match.phase === 'play' || match.phase === 'setpiece') && !pauseMenu.open && !help.open && !view.opening() && !view.replaying() ? match : null;
  const owners = localDevices.flatMap((device, team) => device ? [{
    device, team, control: createInput(device, { touch, pitchTarget: view.pitchTarget, liveMatch, team, gameplay }),
  }] : []);
  const keyboardOwner = owners.find(({ device }) => device.type === 'keyboard');
  if (keyboardOwner) view.pitchTarget.setColor(teams[keyboardOwner.team].ring);
  const updateControlHint = createMatchGuide(owners, gameplay);
  // Gamepad tutorial: scripted demos, then the player's turn, one control at a time (clock frozen, no cameos or narration).
  $('match-shell').classList.toggle('tutorial', !!tutorial);
  $('quit-tutorial').hidden = !tutorial;
  if ($('quit-match')) $('quit-match').hidden = Boolean(tutorial);
  const tutorialUi = tutorial ? createTutorialUi($('match-shell'), { padIndex: devices[0]?.index ?? 0 }) : null;
  const tutor = tutorial ? createTutorialRunner() : null;
  function teardownMatch() {
    if (closed) return;
    closed = true;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    matchAc.abort();
    if (pauseMenu.open) pauseMenu.close();
    help.open = false;
    results.hidden = true;
    results.querySelector('tbody')?.replaceChildren();
    const guideOwner = $('guide-owner');
    if (guideOwner) {
      guideOwner.hidden = true;
      const sel = guideOwner.querySelector('select');
      if (sel) { sel.replaceChildren(); sel.onchange = null; }
    }
    const helpBar = $('help');
    if (helpBar) {
      while (helpBar.children.length > 1) helpBar.lastElementChild.remove();
    }
    $('replay').hidden = true;
    intro.hidden = true;
    $('network-status').hidden = true;
    clearTimeout(pictureTimer);
    $('picture-status').hidden = true;
    $('banner').textContent = '';
    $('banner').classList.remove('clash-banner', 'own-goal-banner');
    signal.hidden = true;
    pauseButton.textContent = 'Pause';
    $('change-level').hidden = false;
    $('rematch-button').hidden = false;
    $('skip-intro').hidden = false;
    $('match-shell').classList.remove('tutorial');
    narration.dispose();
    cameo.dispose();
    prayerApparition.dispose();
    prayerHud.dispose();
    setpieceHud.dispose();
    tutorialUi?.destroy();
    touch?.dispose();
    owners.forEach(({ control }) => control.dispose());
    view.dispose();
    online?.dispose?.();
  }
  const quitToMenu = () => {
    teardownMatch();
    if (onReturnToMenu) onReturnToMenu();
    else location.reload();
  };
  tutorialUi?.onMenu(quitToMenu);
  $('quit-tutorial').addEventListener('click', quitToMenu, { signal: matchSignal });
  $('quit-match')?.addEventListener('click', quitToMenu, { signal: matchSignal });
  $('results-menu')?.addEventListener('click', quitToMenu, { signal: matchSignal });
  let tutorInput = null;
  const resetInputs = () => owners.forEach(({ control }) => control.reset());
  function clearActions() {
    owners.forEach(({ control }) => control.clearActions());
    online?.clearRemoteActions();
  }
  function clearCharge() {
    match.chargings.fill(false);
    match.charges.fill(0);
  }
  const levels = [...$('difficulty').querySelectorAll('input')];
  levels.find(option => option.value === match.level).checked = true;
  const syncPauseNarration = () => {
    const lang = narrationLang();
    const r = $('pause-narration-lang')?.querySelector(`input[value="${lang}"]`);
    if (r) r.checked = true;
    const pct = Math.round(narrationVolume() * 100);
    if ($('pause-narration-vol')) $('pause-narration-vol').value = String(pct);
    if ($('pause-narration-vol-value')) $('pause-narration-vol-value').textContent = `${pct}%`;
  };
  syncPauseNarration();
  $('pause-narration-lang')?.addEventListener('change', event => {
    setNarrationLang(event.target.value);
    syncPauseNarration();
  }, { signal: matchSignal });
  $('pause-narration-vol')?.addEventListener('input', event => {
    setNarrationVolume(Number(event.target.value) / 100);
    syncPauseNarration();
  }, { signal: matchSignal });

  function chooseLevel(level) {
    setDifficulty(match, level);
    savePreference('level.v1', match.level);
    levels.find(option => option.value === match.level).checked = true;
    const url = new URL(location.href);
    url.searchParams.set('level', match.level);
    history.replaceState(history.state, '', url);
  }
  function setPaused(open) {
    if (open === pauseMenu.open) return;
    resetInputs();
    clearCharge();
    if (open) {
      help.open = false;
      syncPauseNarration();
      narration.stop();
      cameo.stop();
      const finished = match.phase === 'over';
      $('pause-title').textContent = finished ? 'Match difficulty' : 'Paused';
      $('resume-button').textContent = finished ? 'Back to results' : 'Resume';
      $('pad-pause-hint').textContent = tutorial ? 'A to resume · View to quit the tutorial'
        : finished ? 'D-pad to choose · A to return' : 'D-pad to choose · A to resume';
      tutor?.notePaused();
      $('pad-pause-hint').hidden = !hasDevice('gamepad');
      $('pause-connection').hidden = !online || !netDebug;
      if (online && netDebug) $('pause-connection').textContent = online.transport === 'direct' ? 'Connection: direct (P2P)' : 'Connection: via server';
      pauseMenu.showModal();
    } else {
      pauseMenu.close();
      if (document.activeElement === pauseButton) pauseButton.blur();
    }
  }
  let guestPauseRequest = false;
  pauseButton.addEventListener('click', () => { if (guest) guestPauseRequest = true; else setPaused(true); }, { signal: matchSignal });
  $('change-level').addEventListener('click', () => setPaused(true), { signal: matchSignal });
  $('rematch-button').addEventListener('click', rematch, { signal: matchSignal });
  results.addEventListener('keydown', event => {
    if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation();
  }, { signal: matchSignal });
  pauseButton.addEventListener('keydown', event => {
    if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation();
  }, { signal: matchSignal });
  $('resume-button').addEventListener('click', () => setPaused(false), { signal: matchSignal });
  $('difficulty').addEventListener('change', event => chooseLevel(event.target.value), { signal: matchSignal });
  pauseMenu.addEventListener('cancel', event => { event.preventDefault(); setPaused(false); }, { signal: matchSignal });
  pauseMenu.addEventListener('keydown', event => {
    if (event.code !== 'KeyM') event.stopPropagation();
    if (hasDevice('keyboard') && event.code === 'KeyP' && !event.repeat) { event.preventDefault(); setPaused(false); }
  }, { signal: matchSignal });
  help.addEventListener('keydown', (event) => {
    if (event.code === 'Escape' && help.open) {
      help.open = false;
      help.querySelector('summary').blur();
      event.stopPropagation();
    }
    if (event.code === 'Space' || event.code === 'Enter') event.stopPropagation();
  }, { signal: matchSignal });
  initAudio();
  const DT = 1 / 60;
  let acc = 0, last = performance.now(), bannerT = 0;

  // ---------- the picture is gone, or a frame failed ----------
  // Losing the graphics card holds a local match until the picture is back (online, the other player plays on).
  // If it does not come back by itself, only a reload helps: say so instead of showing a frozen or empty pitch.
  let pictureTimer = 0, failingSince = 0, failureShown = false, guestDeadline = 0;
  const reported = new Set();
  function pictureNotice(text, reload = false) {
    $('picture-status').querySelector('p').textContent = text;
    $('picture-reload').hidden = !reload;
    $('picture-status').hidden = false;
  }
  function pictureChanged(back) {
    clearTimeout(pictureTimer);
    if (closed) return;
    resetInputs();
    clearCharge();
    if (back) { $('picture-status').hidden = true; acc = 0; return; }
    pictureNotice('One moment, the picture is coming back…');
    pictureTimer = setTimeout(pictureNotice, 6000, 'The browser lost the graphics card. Reload to play on.', true);
  }
  $('picture-reload').addEventListener('click', () => location.reload(), { signal: matchSignal });
  function frameFailed(error) {
    const text = String(error?.stack ?? error);
    if (!reported.has(text)) { reported.add(text); console.error('Frame failed:', error); }
    acc = 0;
    try { clearActions(); } catch { /* the next frame tries again */ }
    failingSince ||= Date.now();
    if (!failureShown && Date.now() - failingSince > 2000) {      // two seconds without one good frame
      failureShown = true;
      pictureNotice('Something went wrong. Reload to play on.', true);
    }
  }
  let goalAt = null;          // match time of the last goal, until its slow-motion replay has been shown
  let signalT = 0;
  const signal = $('move-signal');
  const intro = $('venue-intro');
  $('venue-name').textContent = FIELDS[field].name;
  if (guest) {
    $('change-level').hidden = true;
    $('rematch-button').hidden = true;
    $('skip-intro').hidden = true;
  }

  function updateScoreboard() {
    hud.update(match);
  }
  function startOpening() {
    updateScoreboard();
    intro.hidden = !view.startOpening(match);
    if (intro.hidden) {
      prayerApparition.preload();
      cameo.preload();
      narration.beginMatch();
      reportEvents(match.events);
    }
  }
  function finishOpening() {
    view.skipOpening();
    intro.hidden = true;
    resetInputs();
    acc = 0;
    prayerApparition.preload();
    if (!tutorial) { cameo.preload(); narration.beginMatch(); }
    reportEvents(match.events);
    if (document.activeElement === $('skip-intro')) $('match-shell').focus({ preventScroll: true });
  }
  function skipFromInput(event) {
    if (guest || !view.opening()) return;
    if (!hasDevice(event.pointerType === 'touch' ? 'touch' : 'keyboard')) return;
    if (event.type === 'keydown' && (event.metaKey || event.ctrlKey || event.altKey)) return;
    if (event.type === 'pointermove' && ((!event.movementX && !event.movementY) || event.target === $('skip-intro'))) return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
    finishOpening();
  }
  for (const type of ['keydown', 'pointerdown', 'pointermove', 'wheel']) {
    addEventListener(type, skipFromInput, { capture: true, passive: false, signal: matchSignal });
  }
  $('skip-intro').addEventListener('click', () => { if (view.opening()) finishOpening(); }, { signal: matchSignal });

  function showMove(symbol, name, team = 0) {
    hud.showMove(symbol, name, team);
    signalT = 1.1;
  }

  function clashBannerText() {
    return bilingual(uiLanguageForNarration(narrationLang()), "Everyone is God's favorite child", 'Ο καθένας είναι το αγαπημένο παιδί του Θεού!');
  }

  let bannerQueue = [];
  function banner(text, secs = 1.6, team, clash = false, queue = false, ownGoal = false) {
    if (queue && bannerT > 0 && $('banner').textContent) { bannerQueue.push([text, secs, team]); return; }
    if (!queue) bannerQueue = [];
    const message = $('banner');
    message.textContent = text;
    message.classList.toggle('clash-banner', Boolean(clash));
    message.classList.toggle('own-goal-banner', Boolean(ownGoal));
    message.style.color = team === undefined ? '' : `var(--team-${team})`;
    bannerT = secs;
  }

  function rematch() {
    if (guest) return;
    online?.newRound();
    match = newMatch(match.level);
    results.hidden = true;
    resetInputs();
    signalT = 0;
    goalAt = null;
    acc = 0;
    prayerApparition.reset();
    cameo.reset(match.seed);
    narration.resetMatch();
    banner('Kick-off!');
    startOpening();
  }

  function reportEvents(events) {
    playEvents(events);
    if (!tutorial) {
      cameo.handleEvents(events, match);
      narration.handleEvents(events, match);
    }
    view.recordPrayerEvents(match, events);
    prayerApparition.recordEvents(match, events);
    for (const e of events) {
      if (online?.role === 'host' && (['goal', 'kickoff', 'fulltime', 'prayer', 'clash', 'maryBlock', 'foul', 'setpiece'].includes(e.type) || (e.type === 'kick' && e.jesus))) {
        online.hostSnapshot(match, 'live', true);
      }
      online?.hostEvent(e);
      if (e.human && e.type === 'pass' && e.kind === 'through') showMove('➜', 'Through ball', e.team);
      if (e.human && e.type === 'kick' && e.kind === 'chip') showMove('↷', 'Chip shot', e.team);
      if (e.type === 'clash') banner(clashBannerText(), 3.2, undefined, true);
      if (e.type === 'goal') {
        const text = e.ownGoal
          ? `${bilingual(uiLanguageForNarration(narrationLang()), 'OWN GOAL!', 'ΑΥΤΟΓΚΟΛ!')}\n${teams[e.team].name}`
          : `GOAL! ${teams[e.team].name}`;
        banner(text, 2, e.team, false, false, Boolean(e.ownGoal));
        if (!guest && !tutorial) goalAt = match.t;
      }
      if (e.type === 'fulltime') showFullTime();
      if (e.type === 'parry') banner('Saved!', 0.8);
      const call = setpieceBanner(e, teams.map(team => team.name));
      if (call) banner(call.text, call.secs, call.team, false, call.queue);
      if (e.type === 'replay' && view.startReplay(e.from, e.to)) { banner('', 0); $('replay').hidden = false; }
      if (e.type === 'replayEnd') view.skipReplay();
    }
  }
  function showFullTime() {
    banner('', 0);
    help.open = false;
    cameo.stop();
    if (!tutorial) narration.prepareRematch();
    showResults(results, match, teams);
  }

  let guestRound = 0, guestView = '', connected = true, hostReplay = false;
  function guestFrame(dt) {
    const inp = owners[0].control.poll();
    if (guestPauseRequest) { inp.pausePressed = true; guestPauseRequest = false; }
    online.guestInput(inp);
    clearActions();
    if (online.round !== guestRound) {
      guestRound = online.round;
      guestView = '';
      match = newMatch(match.level);
      results.hidden = true;
      prayerApparition.reset();
      cameo.reset(match.seed);
      narration.resetMatch();
      view.skipReplay();
    }
    const frame = online.present(match);
    if (!frame) { view.render(match, 0); return; }
    if (guestView !== frame.view) {
      if (!guestView) banner('', 0);
      if (frame.view === 'opening') intro.hidden = !view.startOpening(match);
      else { intro.hidden = true; view.skipOpening(); prayerApparition.preload(); cameo.preload(); narration.beginMatch(); }
      if (['replay', 'replayPaused'].includes(guestView) && !['replay', 'replayPaused'].includes(frame.view)) view.skipReplay();
      const paused = frame.view === 'pause' || frame.view === 'replayPaused';
      if (paused) { narration.stop(); cameo.stop(); banner('Paused', Infinity); }
      else if (pauseButton.textContent === 'Resume') {
        banner('', 0);
        if (document.activeElement === pauseButton) $('match-shell').focus({ preventScroll: true });
      }
      pauseButton.textContent = paused ? 'Resume' : 'Pause';
      guestView = frame.view;
    }
    reportEvents(frame.events);
    if (frame.view === 'live') narration.observeMatch(match);
    if (results.hidden && match.phase === 'over') showFullTime();
    drawMatch(dt, frame.view === 'pause' || frame.view === 'replayPaused', [null, inp]);
  }

  // The next frame is booked before this one runs: an error costs one frame, never the match.
  function frame(now) {
    if (closed) return;
    rafId = requestAnimationFrame(frame);
    try {
      playFrame(now);
      if (failureShown) $('picture-status').hidden = !view.lost();
      failingSince = 0; failureShown = false;
    } catch (error) { frameFailed(error); }
  }

  function playFrame(now) {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    if (online && !online.connected) {
      if (connected) { resetInputs(); clearCharge(); banner(guest ? 'Connection lost' : 'Waiting for guest', Infinity); }
      connected = false;
      view.render(match, 0);
      return;
    }
    if (!connected) { connected = true; banner('', 0); acc = 0; }
    if (!online && view.lost()) return;
    if (guest) { guestFrame(dt); return; }
    if (guestDeadline) {
      if (!online.guestPlaying && Date.now() < guestDeadline) {
        banner('Waiting for guest', Infinity);
        view.render(match, 0);
        online.hostSnapshot(match, 'opening');
        return;
      }
      guestDeadline = 0;
      banner('', 0);
      startOpening();
    }
    if (view.opening()) {
      if (owners.some(({ control }) => control.padActive())) finishOpening();
      view.render(match, dt);
      if (!intro.hidden && !view.opening()) finishOpening();
      online?.hostSnapshot(match, view.opening() ? 'opening' : 'live');
      return;
    }
    const inputs = owners.map(({ control }) => control.poll());
    if (online) inputs[1] = online.remoteInput();
    if (tutor) {
      const pad = tutorialUi.pollButtons();
      if (pad.view && pauseMenu.open) { quitToMenu(); return; }
      if (tutor.state().phase === 'complete' && (pad.a || inputs[0].passPressed)) { quitToMenu(); return; }
      if (pad.view && !pauseMenu.open) { tutor.skip(match); resetInputs(); }
    }
    const pausePressed = inputs.some(input => input.pausePressed);
    const menuStep = inputs.find(input => input.menuStep)?.menuStep;
    if (pausePressed) setPaused(!pauseMenu.open);
    else if (pauseMenu.open && inputs.some(input => input.menuConfirm)) setPaused(false);
    else if (pauseMenu.open && menuStep) {
      const index = levels.findIndex(option => option.checked);
      chooseLevel(levels[(index + menuStep + levels.length) % levels.length].value);
    }
    const paused = pauseMenu.open;
    if (paused || pausePressed) {
      clearActions();
      clearCharge();
    }

    // Goal replay: near the end of the live celebration the simulation holds while the renderer replays the goal.
    if (!paused && goalAt !== null && match.phase === 'goal' && match.phaseT < 0.3) {
      const from = goalAt - 3.2, to = goalAt + 1.0;
      if (view.startReplay(from, to)) {
        banner('', 0); $('replay').hidden = false;
        online?.hostEvent({ type: 'replay', from, to });
        hostReplay = true;
      }
      goalAt = null;
    }
    if (view.replaying()) {
      if (inputs.some(input => input.passPressed || input.arcadeA || input.shootReleased)) view.skipReplay();
      clearActions();
      acc = 0;
      if (!view.replaying()) $('replay').hidden = true;
    } else if (!paused) {
      if (match.phase === 'over' && (online ? [inputs[0]] : inputs).some(input => input.passPressed || input.arcadeA || input.shootReleased)) {
        rematch();
        return;
      }
      acc += dt;
      while (acc >= DT) {
        let stepInputs = inputs;
        if (tutor) {
          match.clock = MATCH.seconds;
          tutorInput = tutor.input(match, inputs[0]);
          stepInputs = [tutorInput, ...inputs.slice(1)];
        }
        step(match, stepInputs, DT);
        clearActions();
        acc -= DT;
        reportEvents(match.events);
        tutor?.after(match, match.events, tutorInput, DT);
        if (!tutorial) narration.observeMatch(match);
      }
    }

    drawMatch(dt, paused, tutor && tutorInput ? [tutorInput, ...inputs.slice(1)] : inputs);
    if (hostReplay && !view.replaying()) { online?.hostEvent({ type: 'replayEnd' }); hostReplay = false; }
    if (online) {
      const presentation = view.replaying() ? (paused ? 'replayPaused' : 'replay') : (paused ? 'pause' : 'live');
      online.hostSnapshot(match, presentation);
    }
  }

  // Where each controlled priest's next pass or shot goes: the aim point, else the stick, else his facing.
  function controlArrow(inp, h) {
    if (!inp || !h) return null;
    const auto = !!inp.autoRun;
    if (inp.aim) {
      const dx = inp.aim.x - h.pos.x, dz = inp.aim.z - h.pos.z, d = Math.hypot(dx, dz);
      if (d > 0.3) return { x: dx / d, z: dz / d, auto };
    }
    const L = Math.hypot(inp.move.x, inp.move.z);
    if (L > 0.2) return { x: inp.move.x / L, z: inp.move.z / L, auto };
    return auto ? { x: Math.cos(h.facing ?? 0), z: Math.sin(h.facing ?? 0), auto } : null;
  }

  // Small debug badge in online matches (shown only with ?net=debug): P2P vs Server.
  const netBadge = $('net-badge');
  function showTransport() {
    if (!online || !netDebug) { netBadge.hidden = true; return; }
    const t = online.transport;
    if (netBadge.dataset.transport === t && !netBadge.hidden) return;
    netBadge.hidden = false;
    netBadge.dataset.transport = t;
    netBadge.textContent = t === 'direct' ? 'P2P' : 'Server';
    netBadge.title = t === 'direct' ? 'Connected directly to the other player' : 'Connected through the match server';
  }

  function drawMatch(dt, paused, inputs) {
    showTransport();
    view.setControlArrows([0, 1].map(t => controlArrow(inputs?.[t], match.humans?.[t])));
    view.render(match, paused ? 0 : dt);
    if (!view.replaying()) $('replay').hidden = true;
    if (touch && gameplay === 'arcade') {
      const labels = arcadeLabels(match, owners[0].team);
      if (view.replaying()) labels.a = 'Skip';
      else if (match.phase === 'over' && !guest) labels.a = 'Restart';
      touch.setArcadeLabels(labels);
    } else if (touch) {
      let label = 'Pass';
      if (view.replaying()) label = 'Skip';
      else if (match.phase === 'over' && !guest) label = 'Restart';
      else if (match.phase === 'play' && match.ball.owner !== match.humans[owners[0].team]) label = 'Tackle';
      touch.setPassLabel(label);
    }
    touch?.updatePrayer(match.prayers?.[owners[0].team], match.prayersEnabled && match.phase === 'play' && !view.replaying());
    updateScoreboard();
    setpieceHud.update(match, inputs, { hidden: view.opening() || view.replaying() });
    prayerHud.update(match, { hidden: view.opening() || view.replaying(), lang: narrationLang() });
    const displayT = view.replaying() ? view.replayTime() : match.t;
    prayerApparition.update(displayT, { hidden: view.opening() || match.phase === 'over', lang: narrationLang() });
    updateControlHint(match, inputs);
    tutorialUi?.update(tutor.state(), tutor.padState());
    if (!paused) signalT = Math.max(0, signalT - dt);
    signal.hidden = paused || signalT === 0 || match.phase !== 'play' || view.replaying();
    if (!paused && bannerT > 0) {
      bannerT -= dt;
      if (bannerT <= 0) { $('banner').textContent = ''; $('banner').classList.remove('clash-banner', 'own-goal-banner'); }
      if (bannerT <= 0 && bannerQueue.length) banner(...bannerQueue.shift(), false, true);
    }
  }

  // Everything the match needs, downloaded, built and warmed up. Never fails and never waits for ever.
  async function prepare(onProgress = null) {
    try {
      const inTime = await waitForFiles(files.players, { cap: LOAD_CAP_MS, onProgress });
      if (closed) return;
      const pictures = prayerApparition.preload();
      await waitForFiles(files.extras, { cap: inTime ? EXTRAS_CAP_MS : 0 });     // a slow line: the voices would not make it either
      if (closed) return;
      await view.prepare(match, tutorial ? null : cameo.prepare);
      await Promise.race([
        Promise.all([pictures, tutorial ? null : narration.prepare()]),
        new Promise((resolve) => { setTimeout(resolve, 2000); }),
      ]);
    } catch (error) { console.warn('Starting without a full warm-up:', error); }
  }
  function begin() {
    if (closed) return;
    resetInputs();
    last = performance.now();
    if (guest) banner('Waiting for host', Infinity);
    else if (online) guestDeadline = Date.now() + GUEST_CAP_MS;
    else if (tutor) { updateScoreboard(); finishOpening(); tutor.begin(match, 0); }
    else startOpening();
    rafId = requestAnimationFrame(frame);
  }
  return { prepare, begin, dispose: teardownMatch };
}
