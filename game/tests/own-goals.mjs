import assert from 'node:assert/strict';
import { CLIPS, MATCH, TEAMS } from '../src/config.js';
import { createMatch, passTo, shoot, step } from '../src/sim.js';
import { applyState, packState, validState } from '../src/net-state.js';
import { createOnlineSession } from '../src/online-session.js';
import { createNarrationEngine, NARRATION_AUDIO_LANGS, NARRATION_CLIPS } from '../src/narration.js';
import { cameoForEvent } from '../src/cameo-core.js';

const IDLE = { move: { x: 0, z: 0 } };

// 0. Config registers 'dejected' (and 'cheer') in CLIPS.
assert.ok(CLIPS.includes('dejected'), 'CLIPS includes dejected');
assert.ok(CLIPS.includes('cheer'), 'CLIPS includes cheer');

// 1. Sim: defender back-pass into his own net gives ownGoal + ownGoalBy,
//    conceding players go 'dejected' (culprit og_self, keeper og_gk, mates og_mate),
//    and the benefiting team plays restrained 'cheer' (~1.5 s, then walks back) — NEVER 'celebrate'.
{
  const m = createMatch(42, { size: 5, level: 'normal', humans: [true, false] });
  const def = m.players.find((p) => p.team === 1 && p.info.id === 'giorgis');
  const gk = m.players.find((p) => p.team === 1 && p.isGK);
  const mate = m.players.find((p) => p.team === 1 && !p.isGK && p !== def);
  assert.ok(def && gk && mate, 'team 1 has defender, keeper, and teammate');

  // Place defender near his own goal (+HL) with ball, keeper slightly to the side so the back-pass rolls in.
  const hl = m.pitch.length / 2;
  for (const p of m.players) {
    p.pos = { x: -12, z: p.pos.z };
    p.vel = { x: 0, z: 0 };
  }
  def.pos = { x: hl - 3.5, z: 0 }; def.facing = 0;
  gk.pos = { x: hl - 1.2, z: 5.5 }; gk.facing = Math.PI;
  mate.pos = { x: hl - 10, z: -4 };
  m.ball.owner = def;
  m.ball.pos = { x: def.pos.x + 0.75, y: 0.3, z: 0 };
  m.ball.vel = { x: 0, y: 0, z: 0 };

  // Controlled back-pass toward his own goal mouth (simulate a bad pass back past the keeper).
  passTo(m, def, { pos: { x: hl + 4, z: 0 }, vel: { x: 0, z: 0 }, team: 1 });

  let ogEv = null;
  for (let i = 0; i < 90 && !ogEv; i++) {
    step(m, [IDLE, IDLE], 1 / 60);
    ogEv = m.events.find((e) => e.type === 'goal');
  }
  assert.ok(ogEv, 'defender back-pass into own net scores a goal');
  assert.equal(ogEv.team, 0, 'benefiting team is team 0');
  assert.equal(ogEv.ownGoal, true, 'marked as ownGoal');
  assert.equal(ogEv.ownGoalBy, 'giorgis', 'records ownGoalBy priest id');
  assert.equal(ogEv.scorer, undefined, 'no scorer on own goal');
  assert.equal(m.phase, 'goal');

  // Every conceding player goes 'dejected' with role-specific moveKind.
  for (const p of m.players) {
    if (p.team === 1) {
      assert.equal(p.anim, 'dejected', `conceding player ${p.info.id} must play dejected`);
    } else {
      assert.notEqual(p.anim, 'celebrate', `benefiting player ${p.info.id} must NOT play bespoke celebrate on own goal`);
      assert.equal(p.anim, 'cheer', `benefiting player ${p.info.id} plays restrained cheer`);
    }
  }
  assert.equal(def.moveKind, 'og_self', 'culprit plays primary kneeling dejected');
  assert.equal(gk.moveKind, 'og_gk', 'conceding keeper plays seated arms-spread dejected_gk');
  assert.equal(mate.moveKind, 'og_mate', 'conceding teammates play trudging dejected_mate');

  // Advance 1.6 s into the goal celebration window:
  // - benefiting team has finished their ~1.5 s cheer and is walking back (never celebrate);
  // - culprit & keeper are still holding dejected for the whole MATCH.celebrate window.
  for (let i = 0; i < Math.round(1.6 * 60); i++) {
    step(m, [IDLE, IDLE], 1 / 60);
  }
  assert.equal(m.phase, 'goal', 'still within MATCH.celebrate window');
  assert.equal(def.anim, 'dejected', 'culprit holds dejected for the full celebration window');
  assert.equal(gk.anim, 'dejected', 'keeper holds dejected for the full celebration window');
  assert.equal(mate.anim, 'dejected', 'teammate keeps dejected trudge');
  for (const p of m.players) {
    if (p.team === 0) {
      assert.notEqual(p.anim, 'celebrate', 'benefiting team never plays celebrate');
      assert.notEqual(p.anim, 'cheer', 'benefiting team finishes short cheer after ~1.5 s');
    }
  }
}

// 2. Sim: an attacking shot that goes in off a keeper's parry (or defender deflection) within ~2 s
//    credits the shooter — NOT an own goal!
{
  const m = createMatch(77, { size: 5, level: 'normal', humans: [true, false] });
  const shooter = m.players.find((p) => p.team === 0 && p.info.id === 'nikolai');
  const gk = m.players.find((p) => p.team === 1 && p.isGK);
  const hl = m.pitch.length / 2;
  for (const p of m.players) { p.pos = { x: -20, z: p.pos.z }; p.vel = { x: 0, z: 0 }; }
  shooter.pos = { x: hl - 12, z: 0 }; shooter.facing = 0;
  gk.pos = { x: hl - 1.5, z: 4.5 }; // keep out of auto-save circle while we inject exact parry state
  m.ball.owner = shooter;
  m.ball.pos = { x: shooter.pos.x + 0.75, y: 0.3, z: 0 };
  m.ball.vel = { x: 0, y: 0, z: 0 };

  shoot(m, shooter, 0.7, 0);
  assert.ok(m.ball.lastShot, 'shot sets short-lived lastShot record');
  assert.equal(m.ball.lastShot.shooter, shooter);

  // Advance 0.25 s, then simulate keeper parry (clears b.shot, sets b.lastTouch = gk) rolling into the net.
  for (let i = 0; i < 15; i++) step(m, [IDLE, IDLE], 1 / 60);
  m.ball.shot = null;
  m.ball.lastTouch = gk;
  m.ball.pos = { x: hl - 0.8, y: 0.3, z: 0 };
  m.ball.vel = { x: 4.5, y: 0, z: 0 };

  let goalEv = null;
  for (let i = 0; i < 40 && !goalEv; i++) {
    step(m, [IDLE, IDLE], 1 / 60);
    goalEv = m.events.find((e) => e.type === 'goal');
  }
  assert.ok(goalEv, 'parried shot rolling in scores');
  assert.equal(goalEv.team, 0);
  assert.equal(Boolean(goalEv.ownGoal), false, 'parried shot is NOT an own goal');
  assert.equal(goalEv.ownGoalBy, undefined, 'no ownGoalBy on parried shot');
  assert.equal(goalEv.scorer, 'nikolai', 'credits the attacking shooter');
  assert.equal(shooter.anim, 'celebrate', 'real goal plays bespoke celebration');
}

// 2b. Sim: if a defender gains a controlled touch after a shot and THEN puts it into his own net,
//     that controlled touch clears lastShot and DOES count as an own goal.
{
  const m = createMatch(78, { size: 5, level: 'normal', humans: [true, false] });
  const shooter = m.players.find((p) => p.team === 0 && p.info.id === 'nikolai');
  const def = m.players.find((p) => p.team === 1 && p.info.id === 'ioannis');
  const hl = m.pitch.length / 2;
  for (const p of m.players) { p.pos = { x: -20, z: p.pos.z }; p.vel = { x: 0, z: 0 }; }
  shooter.pos = { x: hl - 16, z: 0 }; shooter.facing = 0;
  m.ball.owner = shooter;
  m.ball.pos = { x: shooter.pos.x + 0.75, y: 0.3, z: 0 };
  shoot(m, shooter, 0.5, 0);

  // Defender takes controlled possession near the box, then passes it into his own net.
  def.pos = { x: hl - 4, z: 0 }; def.facing = 0;
  m.ball.pos = { x: def.pos.x, y: 0.3, z: 0 };
  m.ball.vel = { x: 0, y: 0, z: 0 };
  step(m, [IDLE, IDLE], 1 / 60); // pickups() -> controlled touch clears lastShot
  assert.equal(m.ball.owner, def, 'defender gained controlled possession');
  assert.equal(m.ball.lastShot, null, 'controlled touch clears lastShot');
  passTo(m, def, { pos: { x: hl + 4, z: 0 }, vel: { x: 0, z: 0 }, team: 1 });

  let ogEv = null;
  for (let i = 0; i < 60 && !ogEv; i++) {
    step(m, [IDLE, IDLE], 1 / 60);
    ogEv = m.events.find((e) => e.type === 'goal');
  }
  assert.ok(ogEv, 'controlled back-pass scores');
  assert.equal(ogEv.ownGoal, true, 'controlled back-pass after shot is an own goal');
  assert.equal(ogEv.ownGoalBy, 'ioannis');
}

// 3. Net: dejected (+ og_self/og_gk/og_mate), cheer, and ownGoal/ownGoalBy event round-trip to a guest.
{
  const hostMatch = createMatch(11, { humans: [true, true] });
  const guestMatch = createMatch(12, { humans: [true, true] });
  const culprit = hostMatch.players.find((p) => p.team === 1 && p.info.id === 'giorgis');
  const gk = hostMatch.players.find((p) => p.team === 1 && p.isGK);
  const mate = hostMatch.players.find((p) => p.team === 1 && !p.isGK && p !== culprit);
  const benef = hostMatch.players.find((p) => p.team === 0 && !p.isGK);

  culprit.anim = 'dejected'; culprit.moveKind = 'og_self';
  gk.anim = 'dejected'; gk.moveKind = 'og_gk';
  mate.anim = 'dejected'; mate.moveKind = 'og_mate';
  benef.anim = 'cheer'; benef.moveKind = null;
  hostMatch.phase = 'goal'; hostMatch.phaseT = MATCH.celebrate;

  const snap = packState(hostMatch, 'live');
  assert.ok(validState(snap), 'snapshot containing dejected/cheer/og_* is valid');
  applyState(guestMatch, snap, snap, 0.5);
  assert.equal(guestMatch.players[hostMatch.players.indexOf(culprit)].anim, 'dejected');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(culprit)].moveKind, 'og_self');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(gk)].anim, 'dejected');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(gk)].moveKind, 'og_gk');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(mate)].anim, 'dejected');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(mate)].moveKind, 'og_mate');
  assert.equal(guestMatch.players[hostMatch.players.indexOf(benef)].anim, 'cheer');

  // Online session event round-trip for ownGoal + ownGoalBy.
  let elapsed = 0;
  const pending = [];
  class Link extends EventTarget {
    readyState = 1;
    bufferedAmount = 0;
    send(text) { pending.push({ to: this.peer, at: elapsed + 20, text }); }
  }
  const a = new Link(), b = new Link(); a.peer = b; b.peer = a;
  const host = createOnlineSession(a, 'host', () => elapsed);
  const guest = createOnlineSession(b, 'guest', () => elapsed + 500);
  const delivered = [];
  for (let frame = 0; frame < 30; frame++) {
    elapsed = frame * 1000 / 60;
    for (const item of [...pending]) if (item.at <= elapsed) {
      item.to.dispatchEvent(new MessageEvent('message', { data: item.text }));
      pending.splice(pending.indexOf(item), 1);
    }
    if (frame === 1) {
      host.hostSnapshot(hostMatch, 'live', true);
      host.hostEvent({ type: 'goal', team: 0, ownGoal: true, ownGoalBy: 'giorgis' });
    }
    host.hostSnapshot(hostMatch, 'live');
    const frameState = guest.present(guestMatch);
    if (frameState?.events?.length) delivered.push(...frameState.events);
  }
  const netOg = delivered.find((e) => e.type === 'goal');
  assert.deepEqual(netOg, { type: 'goal', team: 0, ownGoal: true, ownGoalBy: 'giorgis' });
}

// 4. Narration: own_goal is queued from the real shipped NARRATION_CLIPS, NEVER goal_*, and NO priest call-out follows it.
{
  for (const lang of NARRATION_AUDIO_LANGS) {
    assert.equal(NARRATION_CLIPS[lang].own_goal.length, 4, `${lang}.own_goal ships 4 clips`);
    const played = [];
    let t = 0;
    let finishCur = null;
    const engine = createNarrationEngine({
      lang,
      now: () => t,
      random: () => 0.1,
      playClip: (l, clipId, done, meta) => {
        played.push({ lang: l, clipId, category: meta.category });
        finishCur = done;
        return { clipId };
      },
    });
    engine.handleEvents([{ type: 'goal', team: 0, ownGoal: true, ownGoalBy: 'giorgis', scorer: 'nikolai' }], { teams: TEAMS });
    assert.equal(played.length, 1, `${lang}: own_goal plays one clip`);
    assert.ok(played[0].clipId.startsWith('own_goal_'), `${lang}: played ${played[0].clipId}, expected own_goal_*`);
    assert.ok(!played[0].clipId.startsWith('goal_'), `${lang}: must never play goal_* on own goal`);
    assert.equal(engine.pending, null, `${lang}: no priest call-out queued after own goal`);
    t += 2.0;
    finishCur?.();
    assert.equal(played.length, 1, `${lang}: no follow-up plays after own goal`);
  }
}

// 5. Cameo: own goal skips celebratory 'petsokopses' cameo (while 4th+ goal 'karvouno' still applies).
assert.equal(cameoForEvent({ type: 'goal', team: 0, ownGoal: true, ownGoalBy: 'giorgis' }, { score: [1, 0] }), null);
assert.deepEqual(cameoForEvent({ type: 'goal', team: 0, ownGoal: true, ownGoalBy: 'giorgis' }, { score: [4, 0] }), { id: 'karvouno', team: 1 });

console.log('own-goals ok (sim back-pass, parry credit, controlled touch, net round-trip, narration own_goal, cameo)');
