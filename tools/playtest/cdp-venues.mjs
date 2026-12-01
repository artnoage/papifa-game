// Usage: node tools/playtest/cdp-venues.mjs <stageDir> <outdir> [--venues a,b] [--tiers desktop,low,portrait,landscape] [--crowd]
// Venue look and cost check: for each venue and quality tier, enter a match in headless Chromium, take
// the match-camera screenshots and record draw calls, triangles, frame interval and renderer.render() time.
// Stage a build first (node scripts/build-web.mjs --worktree --stage DIR); it is served on loopback here.
// --crowd also takes a close-up of the courtyard crowd cheering (venue.react('goal')).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enterMatch } from './cdp-front.mjs';
import { observeGameCall } from './cdp-moves.mjs';
import { startLoopbackServer } from '../video/capture-lib.mjs';

const args = process.argv.slice(2);
const [stage, out] = args;
const opt = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1].split(',') : fallback; };
const venues = opt('--venues', ['courtyard', 'meteora', 'winter']);
const tiers = opt('--tiers', ['desktop', 'low', 'portrait', 'landscape']);
const crowdShot = args.includes('--crowd');
const tour = args.includes('--tour');
const goalCheck = args.includes('--goal');
const extra = args.includes('--eval') ? args[args.indexOf('--eval') + 1] : null;   // debug: JS run once the match is up
mkdirSync(out, { recursive: true });
const server = await startLoopbackServer(stage);
const profile = mkdtempSync(join(tmpdir(), 'papifa-venues-'));
const chrome = spawn('chromium', ['--headless=new', '--mute-audio', '--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1280,720', 'about:blank'], { stdio: 'ignore' });
const stopped = new Promise((resolve) => chrome.once('close', resolve));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws, id = 0;
const pending = new Map(), errors = [];
for (let i = 0; i < 50 && !ws; i++) {
  try {
    const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
    const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
    if (page) { ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r)); }
  } catch {}
  if (!ws) await sleep(200);
}
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === 'Runtime.exceptionThrown') errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
});
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  pending.set(i, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg)));
  ws.send(JSON.stringify({ id: i, method, params }));
});
async function evaluate(expression) {
  const { result } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
  return result.result.value;
}
async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(join(out, `${name}.png`), Buffer.from(r.result.data, 'base64'));
}
await send('Runtime.enable');
await send('Page.enable');

const VIEW = {
  desktop: { width: 1280, height: 720, mobile: false },
  low: { width: 1280, height: 720, mobile: false, query: '&quality=low' },
  portrait: { width: 390, height: 844, mobile: true },
  landscape: { width: 844, height: 390, mobile: true },
};

// Grab the renderer, scene and camera on the next frame and time every renderer.render() call.
const HOOK = `(async () => {
  const THREE = await import('three');
  const orig = THREE.Scene.prototype.onBeforeRender;
  await new Promise((resolve) => {
    THREE.Scene.prototype.onBeforeRender = function (...a) {
      window.flowScene = this; window.flowRenderer = a[0]; window.flowCamera = a[2];
      THREE.Scene.prototype.onBeforeRender = orig;
      resolve();
    };
  });
  const r = flowRenderer, render = r.render.bind(r);
  window.renderStats = { ms: 0, n: 0, calls: 0, tris: 0 };
  r.render = (s, c) => {
    const t = performance.now();
    render(s, c);
    const st = window.renderStats;
    st.ms += performance.now() - t; st.n++;
    if (s === flowScene) { st.calls = r.info.render.calls; st.tris = r.info.render.triangles; }
  };
})()`;

const MEASURE = `new Promise((resolve) => setTimeout(resolve, 2000)).then(() => new Promise((resolve) => {
  const st = window.renderStats; st.ms = 0; st.n = 0;
  let frames = 0; const t0 = performance.now();
  const f = () => { frames++; if (performance.now() - t0 < 4000) requestAnimationFrame(f); else resolve({
    fps: frames / ((performance.now() - t0) / 1000), renderMs: st.ms / Math.max(1, st.n), calls: st.calls, tris: st.tris,
    crowd: flowScene.getObjectByName('Crowd')?.userData.count ?? 0, programs: flowRenderer.info.programs.length,
  }); };
  requestAnimationFrame(f);
}))`;

// Pause the game loop and draw one frame from a fixed camera (venue animation advanced by t seconds).
async function view(from, to, t = 0) {
  await evaluate(`(async () => {
    const THREE = await import('three');
    if (!window.resumeFlow) {
      const raf = window.requestAnimationFrame;
      let held = null;
      window.requestAnimationFrame = (fn) => { held = fn; return 1; };
      window.resumeFlow = () => { window.requestAnimationFrame = raf; window.resumeFlow = null; if (held) raf(held); };
      await new Promise((r) => setTimeout(r, 1500));    // let the frame already queued go by
    }
    const cam = new THREE.PerspectiveCamera(42, innerWidth / innerHeight, 0.1, 300);
    cam.position.set(${from}); cam.lookAt(${to});
    flowScene.getObjectByName('Crowd')?.userData.tick?.(${t});
    flowRenderer.render(flowScene, cam);
  })()`);
}

const results = [];
for (const venue of venues) {
  for (const tier of tiers) {
    const v = VIEW[tier];
    await send('Emulation.setDeviceMetricsOverride', { width: v.width, height: v.height, mobile: v.mobile, deviceScaleFactor: 1 });
    await send('Emulation.setTouchEmulationEnabled', { enabled: v.mobile, maxTouchPoints: v.mobile ? 5 : 1 });
    await send('Page.navigate', { url: `${server.url}?field=${venue}${v.query ?? ''}` });
    await sleep(300);
    await enterMatch(evaluate, send);
    await evaluate(HOOK);
    if (extra) console.log('eval:', JSON.stringify(await evaluate(extra)));
    await sleep(7000);                                  // priests and venue kit load, kick-off settles
    const stats = await evaluate(MEASURE);
    const handheld = await evaluate(`matchMedia('(pointer: coarse)').matches`);
    await shot(`${venue}-${tier}`);
    if (tier === 'desktop') {
      // Carry the ball to the far side of the east half: the camera follows towards the far stand and the east landmark.
      await send('Debugger.enable');
      await observeGameCall(send, 'sim', 'step', '(window.flowMatch = m, false)');
      await sleep(1500);
      await send('Debugger.disable');
      await evaluate(`(() => {
        const m = window.flowMatch; if (!m) return;
        const p = m.ball.owner ?? m.players.find((q) => q.team === 0 && !q.isGK);
        p.pos.x = m.pitch.length / 2 - 12; p.pos.z = -m.pitch.width / 2 + 5;
        m.ball.pos.x = p.pos.x + 0.6; m.ball.pos.z = p.pos.z;
      })()`);
      await sleep(4000);
      await shot(`${venue}-${tier}-attack`);
    }
    const row = { venue, tier, handheld, ...stats };
    results.push(row);
    console.log(JSON.stringify(row));
    if (tour && tier === 'desktop') {
      // Fixed cameras: the opening shot of the east landmark, a replay-height look at the far stand, the west end.
      const L = venue === 'courtyard' ? 36.5 : 36.5, W = 22;
      for (const [name, from, to] of [
        ['east', [L - 14, 9, 10], [L + 12, 4, -6]],
        ['far-stand', [-4, 1.8, -12], [-8, 2.2, -30]],
        ['west', [-L + 16, 6, 6], [-L - 8, 2, -4]],
        ['wide-far', [8, 22, 34], [0, 0, -28]],
      ]) {
        await view(from, to);
        await shot(`${venue}-tour-${name}`);
      }
      await evaluate('window.resumeFlow?.()');
    }
    if (goalCheck && tier === 'desktop') {
      // A real goal through the simulation: the event must reach venue.react and the crowd must cheer.
      if (!(await evaluate('!!window.flowMatch'))) {
        await send('Debugger.enable');
        await observeGameCall(send, 'sim', 'step', '(window.flowMatch = m, false)');
        await sleep(1500);
        await send('Debugger.disable');
      }
      for (let attempt = 0; attempt < 6; attempt++) {
        const scored = await evaluate(`(() => {
          const m = flowMatch, b = m.ball, HL = m.pitch.length / 2;
          if (m.score[0] + m.score[1] > 0) return true;
          if (m.phase === 'play') { b.owner = null; b.shot = null; b.pos = { x: HL - 1.2, y: 0.6, z: 0.5 }; b.vel = { x: 14, y: 0, z: 0 }; }
          return false;
        })()`);
        if (scored) break;
        await sleep(800);
      }
      await sleep(2500);
      const state = await evaluate(`flowScene.getObjectByName('Crowd').userData.state()`);
      const score = await evaluate(`flowMatch.score.join(':')`);
      console.log('goal check', venue, score, JSON.stringify(state));
      if (!(state.cheer[0] > 0.3 || state.cheer[1] > 0.3)) { console.log('FAIL: the crowd did not react to the goal'); process.exitCode = 1; }
      await shot(`${venue}-goal-live`);
      await sleep(5000);
      await shot(`${venue}-goal-replay`);
    }
    if (crowdShot && venue === 'courtyard' && tier === 'desktop') {
      const ok = await evaluate(`!!flowScene.getObjectByName('Crowd')?.userData.react`);
      await evaluate(`flowScene.getObjectByName('Crowd')?.userData.react?.([{ type: 'goal', team: 0 }])`);
      for (const [i, wait] of [[1, 900], [2, 700], [3, 700]]) {
        await sleep(wait);
        await view([-6, 2.2, -14], [-12, 2.4, -27], 0.25 + i * 0.35);
        await shot(`crowd-cheer-${i}`);
        await evaluate('window.resumeFlow?.()');
      }
      console.log('crowd react hook', ok);
    }
  }
}
writeFileSync(join(out, 'perf.json'), JSON.stringify(results, null, 2));
if (errors.length) console.log('PAGE ERRORS', errors);
ws.close();
chrome.kill();
await stopped;
server.close();
rmSync(profile, { recursive: true, force: true });
