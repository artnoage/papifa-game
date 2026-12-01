import assert from 'node:assert/strict';
import { createMatch, step } from '../src/sim.js';
import { arcadeInput, arcadeLabels, ARCADE_CHIP_RANGE } from '../src/arcade-controls.js';
import { packInput, unpackInput, packState, validState, applyState } from '../src/net-state.js';
import { resolveGameplay, matchSetup } from '../src/fields.js';
import { setpieceBanner, penaltyCell } from '../src/setpiece-hud.js';
import { createInput } from '../src/input.js';

const dt = 1 / 60;
const idle = () => ({ move: { x: 0, z: 0 } });
const humanEvents = m => m.events.filter(e => e.human).map(e => `${e.type}:${e.kind}`);

// An Arcade match with team 0's priest on the ball at x (team 0 attacks +x; 5v5 goal line at x = 36.5).
function attacking(x = 0, seed = 3) {
  const m = createMatch(seed);
  m.gameplay = 'arcade';
  const h = m.human;
  h.pos = { x, z: 0 }; h.facing = 0;
  m.ball.owner = h; m.ball.pos = { x: x + 0.6, y: 0.11, z: 0 };
  m.players.find(p => p.team === 0 && p.slot === 2).pos = { x: x + 7, z: -3 };
  return { m, h };
}
// Team 1 has the ball beside team 0's controlled priest (clean side-tackle angle, outside the ±22° foul cone).
function defending(seed = 8) {
  const m = createMatch(seed);
  m.gameplay = 'arcade';
  const h = m.human, c = m.players.find(p => p.team === 1 && !p.isGK);
  h.pos = { x: 0, z: 0 }; h.tackleCd = 0; h.stun = 0;
  c.pos = { x: 0.6, z: 1.0 }; c.vel = { x: 0, z: 0 };
  m.ball.owner = c; m.ball.pos = { x: 0.3, y: 0.11, z: 1.0 };
  return { m, h, c };
}

// 1. A with the ball passes; without it switches priest.
{
  const { m, h } = attacking();
  step(m, { ...idle(), arcadeA: true }, dt);
  assert.deepEqual(humanEvents(m), ['pass:pass']);
  assert.ok(m.ball.owner !== h);
}
{
  const { m, h } = defending();
  step(m, { ...idle(), arcadeA: true }, dt);
  assert.notEqual(m.human, h, 'A off the ball switches priest');
  assert.ok(!m.events.some(e => e.type === 'tackle'), 'A off the ball never tackles');
}

// 2. B: a quick tap far from goal shoots in Arcade (Simulation knocks it on); off the ball it is a standing tackle.
for (const gameplay of ['arcade', 'sim']) {
  const { m } = attacking(-10);
  m.gameplay = gameplay;
  step(m, { ...idle(), shootPressed: true, shootHeld: true }, dt);
  step(m, { ...idle(), shootReleased: true }, dt);
  assert.deepEqual(humanEvents(m).map(k => k.split(':')[0]), [gameplay === 'arcade' ? 'kick' : 'knock'], `${gameplay}: far B tap`);
}
{
  const { m, h } = defending();
  step(m, { ...idle(), shootPressed: true, shootHeld: true }, dt);
  assert.equal(h.anim, 'tackle', 'B off the ball is a standing tackle');
  assert.ok(!m.events.some(e => e.type === 'tackle' && e.kind === 'slide'), 'never a slide');
  // Win the ball while still holding B: the release must not fire a shot.
  m.ball.owner = h; m.ball.pos = { x: h.pos.x + 0.6, y: 0.11, z: h.pos.z };
  step(m, { ...idle(), shootHeld: true }, dt);
  step(m, { ...idle(), shootReleased: true }, dt);
  assert.equal(m.ball.owner, h, 'a B press that started as a tackle never shoots');
  assert.equal(m.chargings[0], false);
  // The next B press with the ball shoots again.
  step(m, { ...idle(), shootPressed: true, shootHeld: true }, dt);
  step(m, { ...idle(), shootReleased: true }, dt);
  assert.notEqual(m.ball.owner, h);
}

// 3. C: a chip in range of goal, a through ball further out, a slide off the ball.
{
  const { m } = attacking(36.5 - ARCADE_CHIP_RANGE + 6);
  step(m, { ...idle(), arcadeC: true }, dt);
  assert.deepEqual(humanEvents(m), ['kick:chip']);
  for (let i = 0; i < 15; i++) step(m, idle(), dt);
  assert.ok(m.ball.pos.y > 2.5, 'a C tap is a proper lob, not a toe-poke');
}
{
  const { m } = attacking(-6);
  step(m, { ...idle(), move: { x: 1, z: 0 }, arcadeC: true }, dt);
  assert.deepEqual(humanEvents(m), ['pass:through']);
}
{
  const { m, h } = defending();
  step(m, { ...idle(), arcadeC: true }, dt);
  assert.equal(h.anim, 'slide');
  assert.ok(m.events.some(e => e.type === 'tackle' && e.kind === 'slide'));
}

// 4. Own keeper holding the ball: A calls for it instead of switching.
{
  const m = createMatch(5);
  m.gameplay = 'arcade';
  const gk = m.players.find(p => p.team === 0 && p.isGK), h = m.human;
  m.ball.owner = gk; m.ball.pos = { x: gk.pos.x + 0.5, y: 0.11, z: gk.pos.z };
  h.pos = { x: gk.pos.x + 16, z: 0 };
  for (const p of m.players) if (p.team === 1) p.pos = { x: 20, z: p.pos.z };
  const out = arcadeInput(m, h, { ...idle(), arcadeA: true });
  assert.ok(out.passPressed && !out.switchPressed);
  assert.equal(arcadeLabels(m, 0).a, 'Call');
  step(m, { ...idle(), arcadeA: true }, dt);
  assert.equal(m.ball.receiver, h, 'the keeper plays it to you');
  assert.equal(m.human, h);
}

// 5. The translator leaves the device's input alone, and Simulation ignores the Arcade buttons.
{
  const { m, h } = attacking();
  const input = { ...idle(), arcadeA: true };
  arcadeInput(m, h, input);
  assert.equal(input.passPressed, undefined);
  m.gameplay = 'sim';
  step(m, input, dt);
  assert.equal(m.ball.owner, h, 'Simulation ignores arcadeA');
}
{
  const { m, h } = attacking();
  const out = arcadeInput(m, h, { ...idle(), knockOnPressed: true });
  assert.equal(out.knockOnPressed, false, 'no knock-ons in Arcade');
}

// 6. Labels follow possession and range.
{
  const { m } = attacking(36.5 - 10);
  assert.deepEqual(arcadeLabels(m, 0), { a: 'Pass', b: 'Shoot', c: 'Lob', d: 'Sprint' });
  m.human.pos.x = -20;
  assert.equal(arcadeLabels(m, 0).c, 'Through');
  const d = defending();
  assert.deepEqual(arcadeLabels(d.m, 0), { a: 'Switch', b: 'Tackle', c: 'Slide', d: 'Sprint' });
}

// 7. Network: the Arcade buttons survive the input bitmask; gameplay, phase and the set piece ride the snapshot.
{
  const back = unpackInput(packInput({ ...idle(), arcadeA: true, arcadeC: true, shootHeld: true, sprint: true }));
  assert.ok(back.arcadeA && back.arcadeC && back.shootHeld && back.sprint && !back.passPressed);
  const host = createMatch(11, { humans: [true, true] }), screen = createMatch(12, { humans: [true, true] });
  host.gameplay = 'arcade';
  host.phase = 'setpiece';
  const taker = host.players.find(p => p.team === 1 && p.slot === 3);
  host.setpiece = { kind: 'penalty', team: 1, spot: { x: -25.5, z: 0 }, taker };
  const snap = JSON.parse(JSON.stringify(packState(host, 'live')));
  assert.ok(validState(snap));
  applyState(screen, snap, snap, 0);
  assert.equal(screen.gameplay, 'arcade');
  assert.equal(screen.phase, 'setpiece');
  assert.deepEqual({ ...screen.setpiece, taker: screen.players.indexOf(screen.setpiece.taker) },
    { kind: 'penalty', team: 1, spot: { x: -25.5, z: 0 }, taker: host.players.indexOf(taker) });
  for (const phase of ['foul', 'play']) {
    host.phase = phase;
    if (phase === 'play') host.setpiece = null;
    const s = packState(host, 'live');
    assert.ok(validState(s), phase);
    applyState(screen, s, s, 0);
    assert.equal(screen.phase, phase);
  }
  assert.equal(screen.setpiece, null);
  assert.ok(!validState({ ...packState(host, 'live'), gameplay: 'chess' }));
  assert.ok(!validState({ ...packState(host, 'live'), setpiece: [2, 0, 0, 0, 0] }));
}

// 8. Menu default: the URL, then the saved choice, then Arcade on touch-only devices.
assert.equal(resolveGameplay(null, null, true), 'arcade');
assert.equal(resolveGameplay(null, null, false), 'sim');
assert.equal(resolveGameplay(null, 'sim', true), 'sim');
assert.equal(resolveGameplay(' Arcade ', 'sim', false), 'arcade');
assert.equal(resolveGameplay('bogus', 'arcade', false), 'arcade');
assert.equal(matchSetup(new URLSearchParams('size=3&gameplay=arcade')).gameplay, 'arcade');
assert.equal(matchSetup(new URLSearchParams(''), { touchOnly: true }).gameplay, 'arcade');

// 9. HUD: banners for the foul events, and the penalty aim from the stick (up = top of the goal on screen).
assert.equal(setpieceBanner({ type: 'foul', team: 1 }).text, 'FOUL!');
assert.deepEqual(setpieceBanner({ type: 'setpiece', kind: 'penalty', team: 0 }), { text: 'PENALTY!', secs: 1.6, team: 0, queue: true });
assert.equal(setpieceBanner({ type: 'setpiece', kind: 'free', team: 1 }).text, 'FREE KICK');
assert.equal(setpieceBanner({ type: 'penaltyResult', team: 1, scored: true }, ['Gold Cross', 'Blue Dome']).text, 'GOAL! Blue Dome');
assert.equal(setpieceBanner({ type: 'penaltyResult', team: 1, scored: false }).text, 'SAVED!');
assert.equal(setpieceBanner({ type: 'goal', team: 0 }), null);
assert.equal(penaltyCell({ move: { x: 0, z: -1 } }), -1);
assert.equal(penaltyCell({ move: { x: 1, z: 0.1 } }), 0);
assert.equal(penaltyCell({ move: { x: 0, z: 0.8 } }), 1);
assert.equal(penaltyCell({ move: { x: 0, z: 0 }, aim: { x: 30, z: -2 } }), -1);

// 10. Devices in Arcade: keyboard Space / F / E / Shift and pad A / B / X / RT or RB; LB still switches.
{
  const events = new EventTarget();
  globalThis.addEventListener = events.addEventListener.bind(events);
  let now = 1000;
  Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
  const pad = { connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })) };
  Object.defineProperty(globalThis, 'navigator', { value: { getGamepads: () => [pad] }, configurable: true });
  const key = (code, down) => events.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }));
  const kb = createInput({ type: 'keyboard' }, { gameplay: 'arcade' });
  key('Space', true);
  let i = kb.poll();
  assert.ok(i.arcadeA && !i.passPressed);
  kb.clearActions(); key('Space', false);
  key('KeyE', true); i = kb.poll();
  assert.ok(i.arcadeC && !i.throughPressed);
  kb.clearActions(); key('KeyE', false);
  key('KeyF', true); i = kb.poll();
  assert.ok(i.shootPressed && i.shootHeld);
  kb.clearActions(); key('KeyF', false); i = kb.poll();
  assert.ok(i.shootReleased && !i.shootHeld);
  kb.clearActions();
  for (let n = 0; n < 2; n++) { key('ShiftLeft', true); now += 60; i = kb.poll(); assert.ok(i.sprint); key('ShiftLeft', false); now += 60; kb.poll(); }
  assert.ok(!kb.poll().knockOnPressed, 'double-tap Shift is only sprint in Arcade');
  key('KeyQ', true); key('KeyC', true); i = kb.poll();
  assert.ok(!i.oneTwoPressed && !i.shootPressed && !i.switchPressed, 'Q and C are Simulation keys');
  key('KeyQ', false); key('KeyC', false); now += 400; kb.poll(); kb.clearActions();

  const gp = createInput({ type: 'gamepad', index: 0 }, { gameplay: 'arcade' });
  const btn = (n, down) => { pad.buttons[n].pressed = down; pad.buttons[n].value = down ? 1 : 0; };
  const press = n => { btn(n, true); now += 16; const r = { ...gp.poll() }; gp.clearActions(); btn(n, false); now += 16; gp.poll(); gp.clearActions(); return r; };
  assert.ok(press(0).arcadeA);
  assert.ok(press(2).arcadeC);
  assert.ok(!press(3).throughPressed, 'Y is unused in Arcade');
  assert.ok(press(4).switchPressed === false);
  btn(4, true); now += 16; gp.poll(); btn(4, false); now += 16;
  assert.ok(gp.poll().switchPressed, 'tap LB switches');
  gp.clearActions();
  for (const n of [5, 7]) { btn(n, true); now += 16; const r = gp.poll(); assert.ok(r.sprint && !r.pressPressed, `button ${n} sprints`); btn(n, false); now += 16; gp.poll(); gp.clearActions(); }
  btn(1, true); now += 16; i = gp.poll();
  assert.ok(i.shootPressed && i.shootHeld);
  gp.clearActions(); btn(1, false); now += 16; i = gp.poll();
  assert.ok(i.shootReleased && !i.chipReleased);
}

console.log('Arcade: A/B/C/D by possession (pass/switch/call, shoot/tackle, lob/through/slide), far B tap shoots, no tackle-to-shot, devices, net sync, menu default and set-piece HUD.');
