// Usage: node tools/playtest/cdp-picture.mjs http://127.0.0.1:8790/ <outdir> [--gpu]
// The browser takes the graphics card away during a match, or a frame fails: the match must hold and come back complete
// by itself, or offer a reload. --gpu uses the real graphics card instead of the software renderer.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { enterMatch } from './cdp-front.mjs';

const [url, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'papifa-picture-'));
const software = process.argv.includes('--gpu') ? ['--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=vulkan'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const chrome = spawn('chromium', ['--headless=new', '--mute-audio', '--no-sandbox', '--disable-gpu-process-crash-limit', ...software,
  `--user-data-dir=${profile}`, '--remote-debugging-port=0', '--window-size=1280,720', 'about:blank'], { stdio: 'ignore' });
const stopped = new Promise((resolve) => chrome.once('close', resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pending = new Map(), errors = [];
let ws, id = 0;
const send = (method, params = {}) => new Promise((resolve) => {
  pending.set(++id, resolve);
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const reply = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (reply.exceptionDetails) throw new Error(reply.exceptionDetails.exception?.description ?? expression);
  return reply.result.value;
};
const waitFor = async (expression, reason, seconds = 15) => {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(100)) if (await evaluate(expression)) return;
  throw new Error(reason);
};

const NOTICE = "(document.querySelector('#picture-status').hidden ? '' : document.querySelector('#picture-status p').textContent)";
const RELOAD = "(!document.querySelector('#picture-status').hidden && !document.querySelector('#picture-reload').hidden)";
const clock = () => evaluate("document.querySelector('#clock').textContent");

try {
  for (let i = 0; i < 50 && !ws; i++) {
    await sleep(200);
    try {
      const port = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split('\n')[0];
      const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page');
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((resolve) => ws.addEventListener('open', resolve));
    } catch { ws = null; }
  }
  ws.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) { pending.get(message.id)?.(message.result ?? {}); pending.delete(message.id); }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const open = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (kind, ...rest) {
      const gl = open.call(this, kind, ...rest);
      if (kind === 'webgl2' && gl) window.matchGl = gl;   // the match opens its canvas last
      return gl;
    };
    window.badFrames = 0;
    const draw = WebGL2RenderingContext.prototype.useProgram;
    WebGL2RenderingContext.prototype.useProgram = function (...args) {
      if (window.badFrames > 0) { window.badFrames--; throw new Error('Test: a frame failed'); }
      return draw.apply(this, args);
    };` });
  await send('Page.navigate', { url });
  await enterMatch(evaluate, send);
  await waitFor("document.querySelector('#controlled')?.textContent && document.querySelector('#venue-intro').hidden", 'The match did not start');
  await sleep(1500);
  assert.equal(await evaluate('matchGl.canvas.isConnected'), true, 'the test watches the match canvas');

  // A paused match stands still, so the picture before and after can be compared point by point.
  await evaluate("document.querySelector('#pause-button').click(); document.head.append(Object.assign(document.createElement('style'), { textContent: 'dialog, dialog::backdrop { display: none !important }' }))");
  await sleep(500);
  const photo = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(out, name + '.png'), Buffer.from(data, 'base64'));
    return data;
  };
  const difference = (a, b) => evaluate(`(async () => {
    const [a, b] = await Promise.all([${JSON.stringify(a)}, ${JSON.stringify(b)}].map(async (png) => {
      const image = new Image(); image.src = 'data:image/png;base64,' + png; await image.decode();
      const g = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }).getContext('2d');
      g.drawImage(image, 0, 0, 320, 180);
      return g.getImageData(0, 0, 320, 180).data;
    }));
    let far = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) far++;
    return 100 * far / (a.length / 4);
  })()`);
  const before = await photo('1-before');
  const noise = await difference(before, await photo('1-before-again'));
  const complete = async (name) => {
    await waitFor(`!matchGl.isContextLost() && ${NOTICE} === ''`, name + ': the picture did not come back');
    await sleep(1500);
    const share = await difference(before, await photo(name));
    assert.ok(share < noise + 0.5, `${name}: ${share.toFixed(2)}% of the picture changed (without a loss ${noise.toFixed(2)}%)`);
    return share.toFixed(2);
  };

  await evaluate("window.taken = matchGl.getExtension('WEBGL_lose_context'); taken.loseContext()");
  await waitFor(`/picture is coming back/.test(${NOTICE})`, 'No notice while the picture is gone', 3);
  await sleep(1200);
  await evaluate('taken.restoreContext()');
  console.log(`1/4 Context lost and restored: everything is back (${await complete('2-restored')}% of the picture differs).`);

  send('Browser.crashGpuProcess');
  await sleep(1500);
  console.log(`2/4 Graphics process crashed: everything is back (${await complete('3-crashed')}% of the picture differs).`);

  // The match itself: it runs on after a failed frame, and holds while the picture is gone.
  await evaluate("document.querySelector('#resume-button').click()");
  let from = await clock();
  await waitFor(`document.querySelector('#clock').textContent !== ${JSON.stringify(from)}`, 'The match did not run on after the pictures were lost', 30);
  await evaluate('window.badFrames = 3');
  await waitFor('badFrames === 0', 'The failed frames did not happen');
  from = await clock();
  await waitFor(`document.querySelector('#clock').textContent !== ${JSON.stringify(from)}`, 'One failed frame stopped the match');
  await evaluate('window.badFrames = 1e9');
  await waitFor(RELOAD, 'No reload button while every frame fails', 60);
  await evaluate('window.badFrames = 0');
  await waitFor(`${NOTICE} === ''`, 'The notice stayed although the frames work again');
  console.log('3/4 Failed frames cost a frame, not the match; if all fail, a reload is offered.');

  await evaluate("taken.loseContext()");
  await waitFor(`/picture is coming back/.test(${NOTICE})`, 'No notice while the picture is gone', 3);
  from = await clock();
  await waitFor(RELOAD, 'No reload button when the picture stays away', 10);
  assert.equal(await clock(), from, 'a local match holds while there is no picture');
  await photo('4-gone');
  await evaluate("window.oldPage = true; document.querySelector('#picture-reload').click()");
  await sleep(500);
  await waitFor("!window.oldPage && document.querySelector('#front')?.dataset.ready === 'true'", 'The reload button did not reload');
  console.log('4/4 Picture gone for good: the match holds and the reload button works.');
  assert.deepEqual(errors, []);
} finally {
  ws?.close();
  chrome.kill();
  await stopped;
  rmSync(profile, { recursive: true, force: true });
}
