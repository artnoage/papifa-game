// The files a match needs, fetched ahead of time and kept in memory, so nothing is downloaded once the ball rolls.
// The menu starts this quietly in the background; kick-off waits for whatever is still missing (see main.js).
// Files are kept as Blobs: every reader gets its own copy of the bytes, and the browser may park them on disk.
import { REFEREE, ROSTER, SQUADS, TEAMS } from './config.js';
import { FIELDS } from './fields.js';

const BACKGROUND = 3, URGENT = 8;   // downloads at once: behind the menu, and while a player waits for kick-off
const LOAD_KB = 4500;               // and at most two priests at once: a slow line then finishes some instead of starting all
const RETRY_MS = 1200;
const files = new Map();            // url -> { url, promise, done, part, start }
const waiting = [];
let running = 0, load = 0, urgent = false;

// Rough sizes in kB, for the progress bar and for how much to load at once.
const weightOf = (url) => /\/models\/venue/.test(url) ? 250 : /\/models\//.test(url) ? 2000 : /\/cameos\/.*glb$/.test(url) ? 1100
  : /\/textures\//.test(url) ? 160 : /\/ui\//.test(url) ? 60 : 40;

async function download(file) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(file.url, urgent ? undefined : { priority: 'low' });
      if (res.ok) {
        const type = res.headers?.get?.('content-type') ?? '', size = Number(res.headers?.get?.('content-length')) || 0;
        if (!res.body?.getReader || !size) return await res.blob();
        const reader = res.body.getReader(), chunks = [];
        for (let got = 0; ;) {
          const { done, value } = await reader.read();
          if (done) return new Blob(chunks, { type });
          chunks.push(value);
          got += value.length;
          file.part = Math.min(0.99, got / size);
        }
      }
      if (res.status >= 400 && res.status < 500) return null;   // not there: asking again will not help
    } catch { /* offline or cut off: try once more */ }
    file.part = 0;
    if (attempt === 0) await new Promise((r) => setTimeout(r, RETRY_MS));
  }
  return null;
}

function pump() {
  while (waiting.length && running < (urgent ? URGENT : BACKGROUND)) {
    const file = waiting[0], weight = weightOf(file.url);
    if (running && load + weight > LOAD_KB) return;
    waiting.shift();
    running++;
    load += weight;
    download(file).then((blob) => {
      running--;
      load -= weight;
      file.done = true;
      if (!blob) files.delete(file.url);      // a later request may try again
      file.finish(blob);
      pump();
    });
  }
}

function request(url, first) {
  let file = files.get(url);
  if (!file) {
    file = { url, done: false, part: 0 };
    file.promise = new Promise((resolve) => { file.finish = resolve; });
    files.set(url, file);
    if (first) waiting.unshift(file);
    else waiting.push(file);
  } else if (first) {
    const i = waiting.indexOf(file);
    if (i > 0) { waiting.splice(i, 1); waiting.unshift(file); }
  }
  return file.promise;
}
// The file as a Blob, or null if it cannot be loaded. The same file is only ever downloaded once.
export function fetchFile(url, { first = false } = {}) {
  const promise = request(url, first);
  pump();
  return promise;
}
export const fetchBytes = async (url, opts) => (await fetchFile(url, opts))?.arrayBuffer() ?? null;
export const isFetched = (url) => files.get(url)?.done === true;

// Wait for a list of files, but never longer than `cap` ms: a match starts with placeholders rather than not at all.
export async function waitForFiles(urls, { cap = 20000, onProgress = null } = {}) {
  const total = urls.reduce((n, url) => n + weightOf(url), 0) || 1;
  const settled = new Set();
  const report = () => onProgress?.(Math.min(1, urls.reduce((n, url) => n + weightOf(url) * (settled.has(url) ? 1 : files.get(url)?.part ?? 0), 0) / total));
  urgent = true;
  // Queue the whole list before anything starts, last file first, so the downloads begin with the first.
  const all = Promise.all([...urls].reverse().map((url) => request(url, true).then(() => { settled.add(url); report(); })));
  pump();
  report();
  const ticker = setInterval(report, 200);
  let timer;
  const complete = await Promise.race([
    all.then(() => true),
    new Promise((resolve) => { timer = setTimeout(resolve, cap, false); }),
  ]);
  clearTimeout(timer);
  clearInterval(ticker);
  urgent = false;
  return complete;
}

// ---------- what a match consists of ----------
const model = (id) => `assets/models/${id}.glb`;
export const kitFile = (id, kit) => `assets/textures/${id}_${kit}.webp`;
export const squadFiles = (size) => {
  const ids = SQUADS[size].map((slot) => ROSTER[slot].id);
  return [...ids.flatMap((id) => [model(id), ...TEAMS.map((team) => kitFile(id, team.kit))]), model(REFEREE.id)];
};
export const HORSE_FILE = model('st_george_horse');
export const sceneFiles = (field) => [HORSE_FILE, ...(FIELDS[field]?.files ?? [])];

// Background loading from the menu. Stops asking for more when the visitor saves data.
export function preload(urls) {
  if (globalThis.navigator?.connection?.saveData) return;
  for (const url of urls) fetchFile(url);
}
