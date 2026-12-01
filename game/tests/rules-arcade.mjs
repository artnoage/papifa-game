import assert from 'node:assert/strict';
import { FOUL, ARCADE, PITCH, BALL } from '../src/config.js';
import { createMatch, step, tackle, slideTackle, knockOn, isInFoulCone } from '../src/sim.js';
import { packState, validState, applyState } from '../src/net-state.js';

const dt = 1 / 60;
const idle = { move: { x: 0, z: 0 } };
const deg = (d) => (d * Math.PI) / 180;

// 1. createMatch sets m.gameplay ('sim' default, 'arcade' when requested).
{
  assert.equal(createMatch(1).gameplay, 'sim');
  assert.equal(createMatch(1, { gameplay: 'arcade' }).gameplay, 'arcade');
  assert.equal(createMatch(1, { gameplay: 'sim' }).gameplay, 'sim');
  assert.equal(createMatch(1, { gameplay: 'bogus' }).gameplay, 'sim');
}

// 2. Foul cone geometry: ±FOUL.coneHalfDeg (22°) straight ahead and behind running direction (or facing when still).
{
  const moving = { pos: { x: 0, z: 0 }, vel: { x: 5, z: 0 }, facing: Math.PI / 2 }; // running +x despite facing +z
  // Running direction wins over facing:
  assert.equal(isInFoulCone(moving, { x: 1.5, z: 0 }), true, 'straight in front (0°)');
  assert.equal(isInFoulCone(moving, { x: -1.5, z: 0 }), true, 'straight behind (180°)');
  assert.equal(isInFoulCone(moving, { x: Math.cos(deg(20)), z: Math.sin(deg(20)) }), true, '+20° front inside ±22°');
  assert.equal(isInFoulCone(moving, { x: -Math.cos(deg(20)), z: -Math.sin(deg(20)) }), true, '-20° rear inside ±22°');
  assert.equal(isInFoulCone(moving, { x: Math.cos(deg(25)), z: Math.sin(deg(25)) }), false, '+25° front outside ±22°');
  assert.equal(isInFoulCone(moving, { x: -Math.cos(deg(25)), z: Math.sin(deg(25)) }), false, '+155° rear outside ±22°');
  assert.equal(isInFoulCone(moving, { x: 0, z: 1.5 }), false, '90° side tackle clean');
  assert.equal(isInFoulCone(moving, { x: 0, z: -1.5 }), false, '-90° side tackle clean');

  // Standing still falls back to facing:
  const still = { pos: { x: 2, z: -1 }, vel: { x: 0, z: 0 }, facing: Math.PI / 2 }; // facing +z
  assert.equal(isInFoulCone(still, { x: 2, z: 0.5 }), true, 'standing: straight ahead along facing');
  assert.equal(isInFoulCone(still, { x: 2, z: -2.5 }), true, 'standing: straight behind along facing');
  assert.equal(isInFoulCone(still, { x: 3.5, z: -1 }), false, 'standing: 90° from facing is clean');
}

// 3. Arcade side-tackle steal (standing + slide), 0.6 s shield, loser stagger, no knock-on; Sim keeps chance roll.
{
  const m = createMatch(10, { gameplay: 'arcade', humans: [true, false] });
  const h = m.human, c = m.players.find((p) => p.team === 1 && p.slot === 4);
  for (const p of m.players) if (p !== h && p !== c && !p.isGK) p.pos = { x: p.team ? 22 : -22, z: p.pos.z };
  c.pos = { x: 0, z: 0 }; c.vel = { x: -4, z: 0 }; c.facing = Math.PI;
  h.pos = { x: 0, z: 1.2 }; h.vel = { x: 0, z: 0 }; h.facing = -Math.PI / 2; h.tackleCd = 0; h.stun = 0;
  m.ball.owner = c; m.ball.pos = { x: -0.75, y: BALL.radius, z: 0 };
  m.rand = () => 0.99; // even worst RNG roll MUST steal in Arcade!
  m.events.length = 0;
  tackle(m, h);
  assert.equal(m.phase, 'play', 'side tackle is clean (not a foul)');
  assert.equal(m.ball.owner, h, 'Arcade clean side tackle transfers ownership directly to tackler');
  assert.ok(c.stun >= ARCADE.loserStun - 0.01, 'loser gets short stagger');
  assert.ok(m.events.some((e) => e.type === 'steal' && e.team === 0 && e.arcade === true), 'emits arcade steal event');
  assert.equal(knockOn(m, h, { x: 1, z: 0 }), false, 'knockOn disabled in Arcade');

  // Immediate counter-tackle from the side while 0.6 s shield is active must NOT steal it straight back!
  c.stun = 0; c.tackleCd = 0; c.pos = { x: h.pos.x, z: h.pos.z + 1.1 }; h.vel = { x: 4, z: 0 }; h.facing = 0;
  tackle(m, c);
  assert.equal(m.ball.owner, h, 'shield protects new owner from instant re-steal');

  // Slide tackle from the side in Arcade also steals directly!
  const ms = createMatch(11, { gameplay: 'arcade', humans: [true, false] });
  const hs = ms.human, cs = ms.players.find((p) => p.team === 1 && p.slot === 4);
  for (const p of ms.players) if (p !== hs && p !== cs && !p.isGK) p.pos = { x: p.team ? 22 : -22, z: p.pos.z };
  cs.pos = { x: 0, z: 0 }; cs.vel = { x: 0, z: 0 }; cs.facing = Math.PI;
  hs.pos = { x: 0, z: -2.6 }; hs.vel = { x: 0, z: 0 }; hs.tackleCd = 0; hs.stun = 0;
  ms.ball.owner = cs; ms.ball.pos = { x: -0.75, y: BALL.radius, z: 0 };
  ms.rand = () => 0.99;
  assert.equal(slideTackle(ms, hs, { x: 0, z: 1 }), true);
  let stole = false;
  for (let i = 0; i < 30 && !stole; i++) {
    step(ms, [idle, idle], dt);
    if (ms.events.some((e) => e.type === 'steal' && e.team === 0 && e.arcade === true)) stole = true;
  }
  assert.equal(ms.phase, 'play', 'side slide is clean');
  assert.ok(stole && ms.ball.owner === hs, 'Arcade side slide steals straight to tackler');

  // Simulation keeps probability roll on clean side tackle.
  const msim = createMatch(12, { gameplay: 'sim', humans: [true, false] });
  const hsim = msim.human, csim = msim.players.find((p) => p.team === 1 && p.slot === 4);
  csim.pos = { x: 0, z: 0 }; csim.vel = { x: -4, z: 0 }; csim.facing = Math.PI;
  hsim.pos = { x: 0, z: 1.2 }; hsim.tackleCd = 0; hsim.stun = 0;
  msim.ball.owner = csim; msim.rand = () => 0.99;
  tackle(msim, hsim);
  assert.equal(msim.phase, 'play');
  assert.equal(msim.ball.owner, csim, 'Sim clean side tackle can still miss on bad RNG');
}

// 4. Foul outside the box -> 'foul' phase (referee foul_call, victim fouled) -> free kick (>= 6 m gap) -> play!
{
  const m = createMatch(20, { gameplay: 'arcade', humans: [true, false] });
  const vic = m.human, off = m.players.find((p) => p.team === 1 && p.slot === 1);
  for (const p of m.players) if (p !== vic && p !== off && !p.isGK) p.pos = { x: p.team ? 18 : -18, z: p.pos.z };
  vic.pos = { x: 4, z: 2 }; vic.vel = { x: 5, z: 0 }; vic.facing = 0;
  off.pos = { x: 2.6, z: 2 }; off.vel = { x: 0, z: 0 }; off.tackleCd = 0; off.stun = 0; // straight behind (180°)!
  m.ball.owner = vic; m.ball.pos = { x: 4.7, y: BALL.radius, z: 2 };
  m.events.length = 0;

  tackle(m, off);
  assert.equal(m.phase, 'foul');
  assert.equal(vic.anim, 'fouled');
  const foulEv = m.events.find((e) => e.type === 'foul');
  assert.ok(foulEv && foulEv.team === 1 && foulEv.penalty === false && foulEv.victim === vic.info.id && foulEv.pos,
    'foul event has exact shape for free kick');

  // Verify net-state packs & validates fouled / foul_call cleanly!
  let sawRefCall = false, spEv = null;
  for (let i = 0; i < 120 && m.phase === 'foul'; i++) {
    step(m, [idle, idle], dt);
    if (m.referee.anim === 'foul_call') sawRefCall = true;
    const snap = packState(m, 'live');
    assert.equal(validState(snap), true, 'snapshot valid during foul phase');
    const found = m.events.find((e) => e.type === 'setpiece');
    if (found) spEv = found;
  }
  assert.ok(sawRefCall, 'referee runs in and plays foul_call');
  assert.equal(m.phase, 'setpiece');
  assert.ok(spEv && spEv.kind === 'free' && spEv.team === 0, 'emits setpiece free event for fouled team');
  assert.equal(m.setpiece.kind, 'free');
  assert.equal(m.setpiece.team, 0);
  assert.equal(m.setpiece.taker, vic);

  // Opponents (outfield) pushed back at least FOUL.freeKickGap (6 m)!
  for (const opp of m.players.filter((p) => p.team === 1 && !p.isGK)) {
    const d = Math.hypot(opp.pos.x - m.setpiece.spot.x, opp.pos.z - m.setpiece.spot.z);
    assert.ok(d >= FOUL.freeKickGap - 0.05, `opponent pushed back >= ${FOUL.freeKickGap} m (got ${d.toFixed(2)} m)`);
  }

  // Human takes free kick with Arcade A (pass) -> resumes 'play'!
  step(m, [{ move: { x: 1, z: 0 }, arcadeA: true }, null], dt);
  assert.equal(m.phase, 'play', 'free kick transitions cleanly back to play on Arcade A pass');
  assert.equal(m.setpiece, null);

  // Also verify free-kick auto-plays after 5 s timeout if human does nothing.
  const m2 = createMatch(21, { gameplay: 'sim', humans: [true, false] });
  const v2 = m2.human, o2 = m2.players.find((p) => p.team === 1 && p.slot === 1);
  v2.pos = { x: 0, z: 0 }; v2.vel = { x: 5, z: 0 }; v2.facing = 0;
  o2.pos = { x: 1.4, z: 0 }; o2.tackleCd = 0; o2.stun = 0; // head-on foul!
  m2.ball.owner = v2;
  tackle(m2, o2);
  for (let i = 0; i < 420 && m2.phase !== 'play'; i++) step(m2, [idle, null], dt);
  assert.equal(m2.phase, 'play', 'free kick auto-plays after timeout');
}

// 5. Foul inside defending box -> penalty -> both SCORED and SAVED resolve cleanly with penalty_run & penaltyResult!
function setupPenaltyMatch(seed, humans = [true, true]) {
  const m = createMatch(seed, { gameplay: 'arcade', humans });
  const HL = m.pitch.length / 2;
  const vic = m.human, off = m.players.find((p) => p.team === 1 && p.slot === 1);
  vic.pos = { x: HL - 5, z: 1 }; vic.vel = { x: 5, z: 0 }; vic.facing = 0;
  off.pos = { x: HL - 6.3, z: 1 }; off.tackleCd = 0; off.stun = 0; // rear foul inside team 1's box!
  m.ball.owner = vic;
  tackle(m, off);
  assert.equal(m.phase, 'foul');
  const fev = m.events.find((e) => e.type === 'foul');
  assert.equal(fev?.penalty, true, 'foul inside box awards penalty');
  let spEv = null;
  for (let i = 0; i < 100 && m.phase === 'foul'; i++) {
    step(m, [idle, humans[1] ? idle : null], dt);
    const f = m.events.find((e) => e.type === 'setpiece');
    if (f) spEv = f;
  }
  assert.equal(m.phase, 'setpiece');
  assert.equal(m.setpiece.kind, 'penalty');
  assert.ok(spEv && spEv.kind === 'penalty' && spEv.team === 0);
  // Everyone except taker & defending keeper must be outside defending box.
  const defGK = m.players.find((p) => p.team === 1 && p.isGK);
  for (const p of m.players) {
    if (p === m.setpiece.taker || p === defGK) continue;
    assert.ok(p.pos.x < HL - PITCH.boxDepth + 0.01, `non-participant outside box (x=${p.pos.x.toFixed(1)})`);
  }
  return m;
}

// 5a. Penalty SCORED (taker aims top/left -1, human keeper dives bottom/right +1).
{
  const m = setupPenaltyMatch(30, [true, true]);
  assert.equal(m.humans[1].isGK, true, 'defending human controls keeper at penalty');
  const taker = m.setpiece.taker;
  // Hold B aiming up (-z < -0.35 -> cell -1), keeper steers down (+z > 0.35 -> cell +1), then release B!
  step(m, [{ move: { x: 0, z: -0.8 }, shootPressed: true, shootHeld: true }, { move: { x: 0, z: 0.8 } }], dt);
  for (let i = 0; i < 12; i++) step(m, [{ move: { x: 0, z: -0.8 }, shootHeld: true }, { move: { x: 0, z: 0.8 } }], dt);
  step(m, [{ move: { x: 0, z: -0.8 }, shootReleased: true }, { move: { x: 0, z: 0.8 } }], dt);

  let sawRun = false, res = null;
  for (let i = 0; i < 150 && !res; i++) {
    step(m, [idle, idle], dt);
    if (taker.anim === 'penalty_run') {
      sawRun = true;
      const snap = packState(m, 'live');
      assert.equal(validState(snap), true, 'snapshot valid during penalty_run');
      const guest = createMatch(30, { gameplay: 'arcade' });
      applyState(guest, snap, snap, 0);
      assert.equal(guest.players[m.players.indexOf(taker)].anim, 'penalty_run', 'penalty_run round-trips through net-state');
    }
    const r = m.events.find((e) => e.type === 'penaltyResult');
    if (r) res = r;
  }
  assert.ok(sawRun, 'taker plays penalty_run');
  assert.deepEqual(res, { type: 'penaltyResult', team: 0, scored: true });
  assert.equal(m.score[0], 1, 'scored penalty increments score');
}

// 5b. Penalty SAVED (taker aims -1, human keeper steers -1 at the moment of the shot -> locks & saves!).
{
  const m = setupPenaltyMatch(31, [true, true]);
  m.rand = () => 0.1; // ensure save succeeds when keeper guesses right
  step(m, [{ move: { x: 0, z: -0.8 }, shootPressed: true, shootHeld: true }, { move: { x: 0, z: -0.8 } }], dt);
  for (let i = 0; i < 6; i++) step(m, [{ move: { x: 0, z: -0.8 }, shootHeld: true }, { move: { x: 0, z: -0.8 } }], dt);
  step(m, [{ move: { x: 0, z: -0.8 }, shootReleased: true }, { move: { x: 0, z: -0.8 } }], dt);
  // Keeper changing stick AFTER the shot must NOT unlock his dive!
  let res = null;
  for (let i = 0; i < 150 && !res; i++) {
    step(m, [idle, { move: { x: 0, z: 0.9 } }], dt);
    const r = m.events.find((e) => e.type === 'penaltyResult');
    if (r) res = r;
  }
  assert.deepEqual(res, { type: 'penaltyResult', team: 0, scored: false });
  assert.equal(m.score[0], 0, 'saved penalty does not score');
  assert.equal(m.phase, 'play', 'saved penalty resumes live play');
}

// 5c. Penalty auto-shoots after 4 s timeout and resolves!
{
  const m = setupPenaltyMatch(32, [true, false]);
  let res = null;
  for (let i = 0; i < 360 && !res; i++) {
    step(m, [idle, null], dt);
    const r = m.events.find((e) => e.type === 'penaltyResult');
    if (r) res = r;
  }
  assert.ok(res && res.type === 'penaltyResult' && res.team === 0 && typeof res.scored === 'boolean',
    'penalty auto-shoots and resolves after timeout');
}

// 6. Fixed-seed determinism in BOTH 'arcade' and 'sim' modes!
for (const gameplay of ['arcade', 'sim']) {
  const run = () => {
    const m = createMatch(777, { gameplay, level: 'normal', humans: [false, false] });
    const evLog = [];
    for (let i = 0; i < 600; i++) {
      step(m, null, dt);
      for (const e of m.events) evLog.push(`${i}:${e.type}:${e.team ?? ''}:${e.kind ?? ''}:${e.penalty ?? ''}:${e.scored ?? ''}`);
    }
    return {
      score: [...m.score], clock: Math.round(m.clock * 1000), phase: m.phase,
      ball: [m.ball.pos.x, m.ball.pos.y, m.ball.pos.z].map((v) => Math.round(v * 1000)),
      players: m.players.map((p) => [Math.round(p.pos.x * 1000), Math.round(p.pos.z * 1000), p.anim]),
      evLog,
    };
  };
  assert.deepEqual(run(), run(), `fixed-seed determinism holds in ${gameplay} mode`);
}

console.log('rules-arcade ok: cone geometry, arcade side steals & shield, fouls & free kicks, penalties (scored/saved/timeout), net-state anims, and determinism in both modes.');

// Arcade slows the CPU team only (10% at normal, more on easier levels, none at hard) and ignores LT autopilot.
{
  const { arcadeInput } = await import('../src/arcade-controls.js');
  const speeds = (gameplay, level) => {
    const m = createMatch(77, { size: 5, level, gameplay, humans: [true, false], prayers: false });
    const mate = m.players.find((p) => p.team === 0 && !p.isGK && p !== m.humans[0]);
    const opp = m.players.find((p) => p.team === 1 && !p.isGK && p.slot === mate.slot);
    m.ball.owner = null; m.ball.pos = { x: 25, y: 0.3, z: 0 }; m.ball.vel = { x: 0, y: 0, z: 0 };
    mate.pos = { x: -10, z: -8 }; mate.vel = { x: 0, z: 0 };
    opp.pos = { x: -10, z: 8 }; opp.vel = { x: 0, z: 0 };
    const idle = { move: { x: 0, z: 0 }, sprint: false };
    for (let i = 0; i < 40; i++) step(m, idle, 1 / 60);
    return { mate: mate.speed, opp: opp.speed };
  };
  for (const [level, slow] of [['normal', 0.1], ['easy', 0.15], ['veryEasy', 0.2], ['hard', 0]]) {
    const sim = speeds('sim', level), arc = speeds('arcade', level);
    assert.ok(Math.abs(arc.opp / sim.opp - (1 - slow)) < 0.03, `${level}: CPU ${(100 * (1 - arc.opp / sim.opp)).toFixed(1)}% slower in Arcade, want ${slow * 100}%`);
    assert.ok(Math.abs(arc.mate - sim.mate) < 0.05, `${level}: the human's teammates are not slowed`);
  }
  const m = createMatch(5, { gameplay: 'arcade', humans: [true, false] });
  assert.equal(arcadeInput(m, m.humans[0], { move: { x: 1, z: 0 }, autoRun: true }).autoRun, false, 'no LT autopilot in Arcade');
}
console.log('arcade CPU slowdown and no-autopilot ok');
