import assert from 'node:assert/strict';
import { observeGameCall } from './cdp-moves.mjs';
import { enterMatch, reloadPage } from './cdp-front.mjs';

// Arcade on a phone: four context buttons A-D plus Pray. Checks the layout in portrait and landscape, that the
// labels follow possession, and that each button reaches the sim as the right move (pass, shot, chip, through
// ball, standing tackle, slide, sprint), plus the set-piece HUD.
export async function runArcadePlaytest({ url, send, evaluate, shot }) {
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    let frame, now = performance.now();
    Object.defineProperty(performance, 'now', { value: () => now });
    window.requestAnimationFrame = (fn) => { frame = fn; return 1; };
    window.advanceTouchTest = (ms, count = 1) => {
      if (!frame) return false;
      for (let i = 0; i < count; i++) { now += ms; frame(now); }
      return true;
    };
  })()` });
  const advance = (ms = 1000 / 60, count = 1) => evaluate(`advanceTouchTest(${ms}, ${count})`);
  const fingers = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints });
  const point = (b, id, dx = 0, dy = 0) => ({ id, x: b.x + dx, y: b.y + dy });
  const screen = (width, height) => send('Emulation.setDeviceMetricsOverride', {
    width, height, mobile: true, deviceScaleFactor: 1, screenWidth: width, screenHeight: height,
  });
  const arcadeUrl = (() => { const u = new URL(url); u.searchParams.set('gameplay', 'arcade'); return u.href; })();

  async function load() {
    const { result } = await send('Page.navigate', { url: arcadeUrl });
    if (!result.loaderId) await reloadPage(send, evaluate);
    await enterMatch(evaluate, send);
    for (let i = 0; i < 150; i++) {
      if (await evaluate('window.advanceTouchTest?.(0) && !!document.querySelector("#controlled")?.textContent')) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    // Wait for the skinned priests so the screenshots show the real layout over the real pitch.
    for (let i = 0; i < 300; i++) {
      await advance(0);
      const ready = await evaluate(`(async () => {
        const { Scene } = await import('three');
        let scene;
        const original = Scene.prototype.onBeforeRender;
        Scene.prototype.onBeforeRender = function (...args) { scene = this; return original.apply(this, args); };
        try { advanceTouchTest(0); } finally { Scene.prototype.onBeforeRender = original; }
        const actors = 2 * Number(document.querySelector('#match-size :checked').value) + 1;
        return scene?.children.filter(obj => obj.getObjectByProperty('isSkinnedMesh', true)).length === actors;
      })()`);
      if (ready) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The skinned lineup did not load');
  }
  async function targets() {
    const found = await evaluate(`Object.fromEntries([...document.querySelectorAll('#touch-controls [data-control]')]
      .filter(el => el.getClientRects().length).map(el => {
        const b = el.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
        return [el.dataset.control, { x, y, w: b.width, h: b.height, visible: b.left >= 0 && b.top >= 0 &&
          b.right <= innerWidth && b.bottom <= innerHeight && el.contains(document.elementFromPoint(x, y)) }];
      }))`);
    assert.deepEqual(Object.keys(found).sort(), ['arcade-a', 'arcade-b', 'arcade-c', 'arcade-d', 'move', 'pray']);
    for (const [name, b] of Object.entries(found)) {
      assert.ok(b.visible && b.w >= 48 && b.h >= 48, `${name} is hard to reach: ${JSON.stringify(b)}`);
    }
    return found;
  }
  const labels = () => evaluate(`Object.fromEntries([...document.querySelectorAll('[data-arcade]')]
    .map(el => [el.dataset.arcade, el.firstElementChild.textContent]))`);
  async function tap(b, frames = 0) {
    await fingers('touchStart', point(b, 1));
    if (frames) await advance(1000 / 60, frames);
    await fingers('touchEnd');
    await advance();
  }

  await send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await screen(390, 844);
  await load();
  assert.equal(await evaluate("document.querySelector('#match-gameplay :checked').value"), 'arcade');
  assert.equal(await evaluate("document.querySelector('#touch-controls').dataset.gameplay"), 'arcade');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.stick-hint')).visibility"), 'hidden');
  let b = await targets();
  assert.deepEqual(await labels(), { a: 'Pass', b: 'Shoot', c: 'Through', d: 'Sprint' }, 'kick-off: on the ball');
  await shot('arcade-portrait');

  await send('Debugger.enable');
  await evaluate('window.testInputs = []; window.testActions = []');
  await observeGameCall(send, 'sim', 'step', '(window.testMatch = m, testInputs.push({...(Array.isArray(input) ? input[0] : input)}), false)');
  await observeGameCall(send, 'audio', 'playEvents', '(testActions.push(...events.filter(e => e.human || e.type === "tackle")), false)');
  await advance();
  const kinds = () => evaluate('testActions.map(e => e.kind || e.type)');
  // Team 0's priest on the ball at x metres from the centre (team 0 attacks +x), team-mates spread ahead.
  const attack = (x) => evaluate(`(async () => {
    const { kickoff } = await import('./src/sim.js');
    kickoff(testMatch, 0);
    const h = testMatch.human;
    h.pos = { x: ${x}, z: 0 }; h.facing = 0;
    Object.assign(testMatch.ball, { owner: h, pos: { x: ${x} + 0.6, y: 0.11, z: 0 } });
    testMatch.players.find(p => p.team === 0 && p.slot === (testMatch.size === 3 ? 1 : 2)).pos = { x: ${x} + 7, z: -3 };
    testActions.length = testInputs.length = 0;
  })()`);
  // An opponent on the ball right beside our priest.
  const defend = () => evaluate(`(() => {
    const h = testMatch.human, c = testMatch.players.find(p => p.team === 1 && !p.isGK);
    h.tackleCd = 0; h.stun = 0; h.slideDone = true;
    c.pos = { x: h.pos.x + 1.2, z: h.pos.z + 0.4 }; c.vel = { x: 0, z: 0 }; c.stun = 0;
    Object.assign(testMatch.ball, { owner: c, receiver: null, pos: { x: c.pos.x + 0.3, y: 0.11, z: c.pos.z } });
    testActions.length = testInputs.length = 0;
  })()`);

  // D sprints; the stick rim alone no longer does.
  await attack(-20);
  const run = async (withD) => {
    const stick = point(b.move, 1, b.move.w * 0.6, 0);
    await fingers('touchStart', point(b.move, 1));
    await fingers('touchMove', stick);
    if (withD) await fingers('touchStart', stick, point(b['arcade-d'], 2));
    await advance(1000 / 60, 30);
    const speed = await evaluate('testMatch.human.speed');
    const sprint = await evaluate('testInputs.at(-1).sprint');
    await fingers('touchEnd');
    await advance();
    return { speed, sprint };
  };
  const rim = await run(false), dash = await run(true);
  assert.ok(!rim.sprint && dash.sprint && dash.speed > rim.speed + 0.5, `D sprints, the rim does not: ${JSON.stringify({ rim, dash })}`);

  // A passes; B (even a quick tap far out) shoots; C chips within range and plays a through ball further out.
  await attack(-6);
  await tap(b['arcade-a']);
  assert.deepEqual(await kinds(), ['pass']);
  await attack(-15);
  await tap(b['arcade-b']);
  assert.deepEqual(await kinds(), ['shot'], 'a quick B tap far from goal shoots (no knock-on in Arcade)');
  await attack(-15);
  await fingers('touchStart', point(b['arcade-b'], 1));
  await advance(1000 / 60, 30);
  assert.ok(await evaluate("document.querySelector('#power').style.visibility === 'visible'"), 'holding B charges the shot');
  await shot('arcade-charging');
  await fingers('touchEnd');
  await advance();
  assert.deepEqual(await kinds(), ['shot']);
  const near = await evaluate('testMatch.pitch.length / 2 - 14');
  await attack(near);
  await advance();
  assert.equal((await labels()).c, 'Lob', 'C reads Lob within shooting range');
  await tap(b['arcade-c']);
  assert.deepEqual(await kinds(), ['chip']);
  await attack(-6);
  await tap(b['arcade-c']);
  assert.deepEqual(await kinds(), ['through']);

  // Off the ball: A switches, B is a standing tackle (never a slide), C slides. The labels follow.
  await attack(0);
  await defend();
  await advance();
  assert.deepEqual(await labels(), { a: 'Switch', b: 'Tackle', c: 'Slide', d: 'Sprint' }, 'labels follow possession');
  await shot('arcade-defending');
  await tap(b['arcade-b']);
  await advance();
  assert.ok(await evaluate("testMatch.human.anim === 'tackle' || testMatch.human.tackleCd > 0"),
    'B off the ball tackles: ' + await evaluate('JSON.stringify({ anim: testMatch.human.anim, cd: testMatch.human.tackleCd, stun: testMatch.human.stun, owner: testMatch.ball.owner?.team, b: testInputs.filter(i => i.shootPressed).length })'));
  assert.ok(!(await kinds()).includes('slide'), 'B never slides');
  await advance(100, 12);
  await attack(0);
  await defend();
  await tap(b['arcade-c']);
  assert.ok((await kinds()).includes('slide'), 'C off the ball slides');
  await advance(100, 15);
  await attack(0);
  await defend();
  const before = await evaluate('testMatch.human.info.id');
  await tap(b['arcade-a']);
  assert.notEqual(await evaluate('testMatch.human.info.id'), before, 'A off the ball switches priest');
  assert.ok(!(await kinds()).includes('slide'));

  // Set-piece HUD (driven by m.phase / m.setpiece, so it shows the same on an online guest).
  await attack(10);
  await evaluate(`Object.assign(testMatch, { phase: 'setpiece', setpiece: { kind: 'penalty', team: 0, spot: { x: 25, z: 0 }, taker: testMatch.human } }); void 0`);
  await fingers('touchStart', point(b.move, 1));
  await fingers('touchMove', point(b.move, 1, 0, -b.move.w * 0.5));
  await advance();
  assert.equal(await evaluate("document.querySelector('#setpiece-tag').textContent"), 'Penalty · Gold Cross');
  assert.equal(await evaluate("document.querySelector('#penalty-aim-0 .on')?.textContent"), '▲', 'stick up aims at the top of the goal');
  await shot('arcade-penalty-hud');
  await fingers('touchEnd');
  await evaluate("Object.assign(testMatch, { phase: 'play', setpiece: null }); void 0");
  await advance();
  assert.ok(await evaluate("document.querySelector('#setpiece-tag').hidden && document.querySelector('#penalty-aim-0').hidden"));
  await send('Debugger.disable');

  // Landscape and a small phone keep every button reachable.
  for (const [w, h, name] of [[844, 390, 'arcade-landscape'], [320, 568, 'arcade-small']]) {
    await screen(w, h);
    await load();
    b = await targets();
    assert.equal((await labels()).a, 'Pass');
    await shot(name);
    await tap(b['arcade-a']);
    await advance(1000 / 60, 3);
  }
  console.log('Arcade touch passed at 390×844, 844×390 and 320×568: A/B/C/D labels follow possession; pass, shot, charge, lob, through ball, tackle, slide, switch and sprint reach the sim; set-piece HUD.');
}
