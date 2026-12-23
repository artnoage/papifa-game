// Loading ahead (preload.js): one download per file, background files first come slowly, a waiting player gets them
// faster and first, a broken or very slow file never holds the match up, and a failed file can be asked for again.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const asked = [], open = new Map();
let running = 0, most = 0;
globalThis.fetch = (url, options) => {
  asked.push([url, options?.priority ?? 'normal']);
  most = Math.max(most, ++running);
  return new Promise((resolve, reject) => {
    const close = (fn, value) => () => { running--; open.delete(url); fn(value); };
    open.set(url, {
      ok: close(resolve, new Response(`bytes of ${url}`)),
      missing: close(resolve, new Response('', { status: 404 })),
      broken: close(reject, new TypeError('network')),
    });
  });
};
const settle = () => new Promise((r) => setTimeout(r, 5));
const { fetchBytes, fetchFile, isFetched, preload, sceneFiles, squadFiles, waitForFiles, HORSE_FILE } = await import('../src/preload.js');

// In the background: three at a time, low priority, each file once.
const list = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];
preload(list);
preload(list);
assert.deepEqual(asked, [['a', 'low'], ['b', 'low'], ['c', 'low']]);
open.get('a').ok(); await settle();
assert.deepEqual(asked.at(-1), ['d', 'low']);
assert.ok(isFetched('a') && !isFetched('b'));
assert.equal(Buffer.from(await fetchBytes('a')).toString(), 'bytes of a');

// A player waits: what the match needs jumps the queue, eight at a time, with honest progress.
const shares = [];
const waiting = waitForFiles(['a', 'k', 'l'], { cap: 1000, onProgress: (s) => shares.push(s) });
assert.deepEqual(asked.slice(4, 6), [['k', 'normal'], ['l', 'normal']]);
assert.ok(running <= 8);
await settle();
open.get('k').ok(); open.get('l').ok();
assert.equal(await waiting, true);
assert.equal(shares.at(-1), 1);
assert.ok(shares.every((s, i) => i === 0 || s >= shares[i - 1]), 'progress never runs backwards');
assert.equal(asked.filter(([url]) => url === 'k').length, 1);
while (open.size) { [...open.values()].forEach((f) => f.ok()); await settle(); }
assert.ok(most <= 8);

// A file that never answers: the match starts when the cap is over.
const from = Date.now();
assert.equal(await waitForFiles(['stuck'], { cap: 60 }), false);
assert.ok(Date.now() - from < 1000 && !isFetched('stuck'));
open.get('stuck').ok(); await settle();
assert.ok(isFetched('stuck'), 'it is still used when it arrives late');

// A file that is not there resolves to null at once, and the next match asks again.
const gone = fetchFile('gone'); open.get('gone').missing();
assert.equal(await gone, null);
assert.ok(!isFetched('gone'));
const again = fetchFile('gone'); open.get('gone').ok();
assert.ok(await again);

// A dropped connection is tried once more by itself.
const flaky = fetchFile('flaky'); open.get('flaky').broken();
await new Promise((r) => setTimeout(r, 1300));
open.get('flaky').ok();
assert.ok(await flaky);

// Two priests at a time, in the order asked for: on a slow line some are complete when the wait is over.
const priests = ['p1', 'p2', 'p3', 'p4'].map((id) => `assets/models/${id}.glb`);
const squad = waitForFiles(priests, { cap: 1000 });
assert.deepEqual([...open.keys()], priests.slice(0, 2));
open.get(priests[0]).ok(); await settle();
assert.deepEqual([...open.keys()], priests.slice(1, 3));
while (open.size) { [...open.values()].forEach((f) => f.ok()); await settle(); }
assert.equal(await squad, true);

// The lists name files that exist.
const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const { narrationFiles, NARRATION_AUDIO_LANGS } = await import('../src/narration.js');
const { CAMEO_SPECS } = await import('../src/cameo-core.js');
assert.equal(squadFiles(5).length, 16);
assert.equal(squadFiles(3).length, 10);
assert.equal(sceneFiles('courtyard')[0], HORSE_FILE);
for (const file of [
  ...squadFiles(5), ...['courtyard', 'meteora', 'winter'].flatMap(sceneFiles), ...NARRATION_AUDIO_LANGS.flatMap(narrationFiles),
  ...Object.values(CAMEO_SPECS).flatMap((spec) => [spec.glb, ...Object.values(spec.audio)]),
]) assert.ok(existsSync(join(root, file)), file);
for (const lang of NARRATION_AUDIO_LANGS) assert.equal(new Set(narrationFiles(lang)).size, 98, lang);
assert.deepEqual(narrationFiles('off'), []);

console.log('preload.mjs: background loading, priorities, caps, retries and file lists passed.');
