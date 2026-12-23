#!/usr/bin/env node
// Unit & cross-platform (path.win32) dry-run tests for scripts/build-web.mjs and desktop/build.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  NARRATION_ASSET_LANGS,
  THREE_VERSION,
  buildReleaseId,
  buildWeb,
  normalizeBuildRelayUrl,
  parseArgs,
  readFileTable,
  readPrivateRelayDefault,
  resolveCacheDir,
  rewriteIndexHtml,
  resolveSiteConfig,
  validateSiteConfig,
} from './build-web.mjs';
import {
  buildMultiSizeIcoFromPng512,
  parseArgs as parseDesktopArgs,
  readPrivateDesktopAppId,
} from '../desktop/build.mjs';

const repoDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 1. CLI parsing & env handling (including PAPIFA_REF and --worktree)
{
  const d = parseArgs([], { PAPIFA_REF: 'd21bc96' });
  assert.equal(d.ref, 'd21bc96');
  assert.equal(d.stage, null);
  assert.equal(d.worktree, false);

  const s = parseArgs(['--ref', '33acec1', '--stage', 'X:\\temp\\papifa-stage'], {});
  assert.equal(s.ref, '33acec1');
  assert.equal(s.stage, 'X:\\temp\\papifa-stage');

  const w = parseArgs(['--worktree', '--stage', 'X:\\temp\\dirty'], {});
  assert.equal(w.worktree, true);

  assert.throws(() => parseArgs(['--worktree', '--ref', '33acec1'], {}), /Cannot combine/);
}

// 2. Windows path.win32 cache path resolution
{
  const c1 = resolveCacheDir({
    platform: 'win32',
    env: { LOCALAPPDATA: 'X:\\TestUser\\AppData\\Local' },
    home: 'X:\\TestUser',
    pathMod: path.win32,
  });
  assert.equal(c1, `X:\\TestUser\\AppData\\Local\\papifa-vendor\\three-${THREE_VERSION}`);

  const c2 = resolveCacheDir({
    platform: 'win32',
    env: {},
    home: 'X:\\TestUser',
    pathMod: path.win32,
  });
  assert.equal(c2, `X:\\TestUser\\AppData\\Local\\papifa-vendor\\three-${THREE_VERSION}`);

  const c3 = resolveCacheDir({
    platform: 'linux',
    env: {},
    home: '/tmp/user',
    pathMod: path.posix,
  });
  assert.equal(c3, `/tmp/user/.cache/papifa-vendor/three-${THREE_VERSION}`);
}

// 3. Release ID formatting
{
  assert.equal(buildReleaseId('33acec1441', false), '33acec1441');
  assert.equal(buildReleaseId('33acec1441', true), '33acec1441-dirty');
  assert.equal(buildReleaseId('', true), 'worktree-dirty');
}

// 4. index.html rewriting (CSP hash, base href, manifest path, CRLF input resilience, relay vs no-relay CSP)
{
  const sampleHtml = [
    '<!doctype html>',
    '<head>',
    '<meta charset="utf-8">',
    '<link rel="manifest" href="manifest.webmanifest">',
    '<script type="importmap">',
    '{ "imports": { "three": "https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js" } }',
    '</script>',
    '</head>',
  ].join('\r\n');
  const outNoRelay = rewriteIndexHtml(sampleHtml, '33acec1441-dirty');
  assert.ok(outNoRelay.includes('<base href="r/33acec1441-dirty/">'));
  assert.ok(outNoRelay.includes('<link rel="manifest" href="../../manifest.webmanifest">'));
  assert.ok(outNoRelay.includes("manifest-src 'self'"));
  assert.ok(outNoRelay.includes("connect-src 'self' data: blob:;"), 'no-relay CSP has no wss:');
  assert.ok(!outNoRelay.includes('wss:'), 'no-relay build contains zero wss: references');
  assert.ok(!outNoRelay.includes('papifa-relay'), 'no-relay build omits papifa-relay meta');
  assert.ok(!outNoRelay.includes('cdn.jsdelivr'));

  const outWithRelay = rewriteIndexHtml(sampleHtml, '33acec1441', { relayUrl: 'wss://relay.example/papifa/net' });
  assert.ok(outWithRelay.includes("connect-src 'self' wss://relay.example data: blob:;"));
  assert.ok(outWithRelay.includes('<meta name="papifa-relay" content="wss://relay.example/papifa/net">'));

  // Site links: injected only when given, escaped, paths only; --no-relay builds never carry them.
  assert.ok(!outNoRelay.includes('papifa-site'), 'builds without a site config omit papifa-site meta');
  const site = validateSiteConfig({ home: { href: '/', label: 'Home & "co"' }, promo: { label: 'More', games: [{ href: '/other/', title: 'Other <game>' }] } });
  const outWithSite = rewriteIndexHtml(sampleHtml, '33acec1441', { site });
  const siteMeta = outWithSite.match(/<meta name="papifa-site" content="([^"]*)">/);
  assert.ok(siteMeta, 'site meta injected');
  assert.ok(!siteMeta[1].includes('<'), 'site meta escapes <');
  assert.deepEqual(JSON.parse(siteMeta[1].replaceAll('&quot;', '"').replaceAll('&lt;', '<').replaceAll('&amp;', '&')), site);
  for (const bad of ['https://evil.example/', '//evil.example/', 'javascript:alert(1)', 'relative/']) {
    assert.throws(() => validateSiteConfig({ home: { href: bad, label: 'x' } }), /same-site path/, `rejects home href ${bad}`);
    assert.throws(() => validateSiteConfig({ promo: { games: [{ href: bad, title: 'x' }] } }), /same-site path/, `rejects game href ${bad}`);
  }
  assert.equal(resolveSiteConfig({ relay: 'none' }), null, '--no-relay implies no site links');
  assert.equal(resolveSiteConfig({ site: 'none' }), null, '--site none');

  const imapMatch = outNoRelay.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  assert.ok(imapMatch);
  const expectedDigest = createHash('sha256').update(imapMatch[1], 'utf8').digest('base64');
  assert.ok(outNoRelay.includes(`script-src 'self' 'sha256-${expectedDigest}'`));

  // Relay CLI flags, env, URL validation, and missing deploy/relay.json fallback.
  assert.equal(normalizeBuildRelayUrl('none'), null);
  assert.equal(normalizeBuildRelayUrl('wss://relay.example').url, 'wss://relay.example/papifa/net');
  assert.throws(() => normalizeBuildRelayUrl('http://relay.example/papifa/net'), /wss:\/\//);
  assert.equal(parseArgs(['--no-relay'], {}).relay, 'none');
  assert.equal(parseArgs(['--relay', 'wss://relay.example/papifa/net'], {}).relayExplicit, true);
  assert.equal(parseArgs([], { PAPIFA_RELAY_URL: 'wss://env.example/papifa/net' }).relay, 'wss://env.example/papifa/net');
  const tmpEmpty = mkdtempSync(join(tmpdir(), 'papifa-empty-repo-'));
  try {
    assert.equal(readPrivateRelayDefault(tmpEmpty), null, 'public repo without deploy/relay.json defaults to no relay');
    assert.equal(readPrivateDesktopAppId(tmpEmpty), 'io.github.artnoage.papifa', 'public repo uses generic appId');
  } finally {
    rmSync(tmpEmpty, { recursive: true, force: true });
  }
}

// 5. Platform and dirty publish guards
{
  await assert.rejects(
    () => buildWeb(parseArgs([], {}), { repo: repoDir, platform: 'win32' }),
    /Linux-only/,
  );
  await assert.rejects(
    () => buildWeb(parseArgs(['--worktree'], {}), { repo: repoDir, platform: 'linux' }),
    /Refusing to publish/,
  );
}

// 6. Desktop build.mjs platform defaults (Windows builds Windows natively; Linux builds Linux + Windows; macOS builds macOS)
{
  const winDefaults = parseDesktopArgs([], { platform: 'win32', env: {} });
  assert.equal(winDefaults.win, true);
  assert.equal(winDefaults.linux, false);
  assert.equal(winDefaults.mac, false);

  const linuxDefaults = parseDesktopArgs([], { platform: 'linux', env: {} });
  assert.equal(linuxDefaults.linux, true);
  assert.equal(linuxDefaults.win, true);
  assert.equal(linuxDefaults.mac, false);

  const macDefaults = parseDesktopArgs([], { platform: 'darwin', env: {} });
  assert.equal(macDefaults.mac, true);
  assert.equal(macDefaults.linux, false);
  assert.equal(macDefaults.win, false);

  const noRelayDesk = parseDesktopArgs(['--no-relay'], { platform: 'linux', env: {} });
  assert.equal(noRelayDesk.relay, 'none');
  assert.equal(noRelayDesk.relayExplicit, true);
}

// 7. Pure-Node multi-size ICO generator produces a valid 5-frame ICO (256, 128, 64, 32, 16)
{
  const tmp = mkdtempSync(join(tmpdir(), 'papifa-ico-test-'));
  try {
    const icoPath = join(tmp, 'icon.ico');
    buildMultiSizeIcoFromPng512(join(repoDir, 'game', 'assets', 'icons', 'papifa-512.png'), icoPath);
    const ico = readFileSync(icoPath);
    assert.equal(ico.readUInt16LE(0), 0);
    assert.equal(ico.readUInt16LE(2), 1);
    assert.equal(ico.readUInt16LE(4), 5);
    const expectedSizes = [256, 128, 64, 32, 16];
    for (let i = 0; i < expectedSizes.length; i++) {
      const e = 6 + i * 16;
      const w = ico.readUInt8(e) || 256;
      const h = ico.readUInt8(e + 1) || 256;
      const size = ico.readUInt32LE(e + 8);
      const offset = ico.readUInt32LE(e + 12);
      assert.equal(w, expectedSizes[i]);
      assert.equal(h, expectedSizes[i]);
      const png = ico.subarray(offset, offset + size);
      assert.deepEqual(png.subarray(0, 8), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      assert.equal(png.readUInt32BE(16), expectedSizes[i]);
      assert.equal(png.readUInt32BE(20), expectedSizes[i]);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 8. Narration asset languages include all 4 sets (en, el, el-church, el-street) and stage build copies them all
{
  assert.deepEqual(NARRATION_ASSET_LANGS, ['en', 'el', 'el-church', 'el-street']);
  const tmpStage = mkdtempSync(join(tmpdir(), 'papifa-stage-n2-'));
  try {
    const res = await buildWeb(parseArgs(['--worktree', '--stage', tmpStage, '--no-relay'], {}), { repo: repoDir, platform: 'linux' });
    for (const lang of NARRATION_ASSET_LANGS) {
      const dir = join(tmpStage, 'r', res.rel, 'assets', 'narration', lang);
      assert.ok(existsSync(dir), `staged build must contain assets/narration/${lang}`);
      const mp3s = readdirSync(dir).filter((f) => f.endsWith('.mp3'));
      assert.equal(mp3s.length, 98, `staged assets/narration/${lang} must contain 98 MP3s`);
    }
    const musicDir = join(tmpStage, 'r', res.rel, 'assets', 'music');
    assert.ok(existsSync(musicDir), 'staged build must contain assets/music');
    const musicFiles = readdirSync(musicDir).sort();
    assert.deepEqual(
      musicFiles,
      ['menu_1.mp3', 'menu_1.ogg', 'menu_2.mp3', 'menu_2.ogg', 'menu_3.mp3', 'menu_3.ogg',
        'song_autogkol.mp3', 'song_autogkol.ogg', 'song_glenti.mp3', 'song_glenti.ogg', 'song_rasa.mp3', 'song_rasa.ogg'],
      'staged assets/music must contain all 6 tracks (3 loops, 3 songs) in OGG and MP3',
    );
    // A download without a relay is self-contained: no lasting addresses, no store, relative paths only.
    assert.deepEqual(readdirSync(join(tmpStage, 'r')), [res.rel]);
    assert.ok(!existsSync(join(tmpStage, 'r', res.rel, 'files.js')));
    const page = readFileSync(join(tmpStage, 'index.html'), 'utf8');
    assert.ok(!page.includes('files.js') && page.includes('"three": "./vendor/three/three.module.js"') && page.includes('src="assets/ui/'));
  } finally {
    rmSync(tmpStage, { recursive: true, force: true });
  }
}

// 9. Lasting addresses: an update brings only what changed, and a published release folder is never written again
{
  const tmp = mkdtempSync(join(tmpdir(), 'papifa-store-test-'));
  try {
    const repo = join(tmp, 'repo'), target = join(tmp, 'www'), releases = join(target, 'r');
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8' }).trim();
    const put = (file, text) => { mkdirSync(path.dirname(join(repo, 'game', file)), { recursive: true }); writeFileSync(join(repo, 'game', file), text); };
    mkdirSync(repo); mkdirSync(target);
    git('init', '-q');
    cpSync(join(repoDir, 'game', 'index.html'), join(repo, 'game', 'index.html'));
    put('src/menu.js', 'export {};'); put('src/hud.js', 'export const icon = `<img src="assets/ui/ioannis_home.webp" alt=""><img src="assets/none.webp">`;');
    put('assets/models/a.glb', 'model a'); put('assets/models/b.glb', 'model b');
    put('assets/ui/ioannis_home.webp', 'poster'); put('assets/narration/en/kickoff_1.mp3', 'voice');
    let day = 0;
    const publish = async (extra = []) => {
      const res = await buildWeb(parseArgs(['--target', target, '--relay', 'wss://relay.example/papifa/net', '--site', 'none', ...extra], {}), { repo, platform: 'linux', env: process.env });
      const at = new Date(Date.UTC(2020, 0, ++day)); utimesSync(join(releases, res.rel), at, at);
      return res.rel;
    };
    const commit = (text) => { git('add', '-A'); git('commit', '-qm', text); };
    const store = () => readdirSync(join(releases, 'f')).sort();

    commit('one');
    const one = await publish(), table = readFileTable(join(releases, one)), first = store();
    assert.deepEqual(Object.keys(table), ['assets/models/a.glb', 'assets/models/b.glb', 'assets/narration/en/kickoff_1.mp3', 'assets/ui/ioannis_home.webp']);
    assert.deepEqual(first, Object.values(table).sort());
    for (const [file, name] of Object.entries(table)) {
      assert.equal(name.split('.')[0], createHash('sha256').update(readFileSync(join(releases, one, file))).digest('hex').slice(0, 16));
      assert.equal(statSync(join(releases, 'f', name)).ino, statSync(join(releases, one, file)).ino, 'the store costs no extra space');
    }
    const page = readFileSync(join(target, 'index.html'), 'utf8'), vendor = readFileSync(join(releases, one, 'vendor.txt'), 'utf8').trim();
    assert.ok(page.indexOf('<base ') < page.indexOf('<script src="files.js">') && page.indexOf('<script src="files.js">') < page.indexOf('<script type="importmap">'));
    assert.ok(page.includes(`"three": "../${vendor}/three.module.js"`) && page.includes(`src="../f/${table['assets/ui/ioannis_home.webp']}"`));
    assert.ok(existsSync(join(releases, vendor, 'addons', 'loaders', 'GLTFLoader.js')) && existsSync(join(releases, one, 'vendor', 'three', 'three.module.js')));

    assert.ok(readFileSync(join(releases, one, 'src', 'hud.js'), 'utf8').includes(`<img src="../f/${table['assets/ui/ioannis_home.webp']}" alt=""><img src="assets/none.webp">`));

    // files.js in a page: own assets go to the store, everything else is left alone.
    const asked = [];
    class Img { set src(v) { asked.push(v); } get src() { return ''; } }
    class Media { set src(v) { asked.push(v); } get src() { return ''; } }
    const window = { fetch: (u) => { asked.push(u.url ?? String(u)); } }, base = `https://play.example/games/papifa/r/${one}/`;
    vm.runInNewContext(readFileSync(join(releases, one, 'files.js'), 'utf8'), { window, document: { baseURI: base }, URL, Request, HTMLImageElement: Img, HTMLMediaElement: Media });
    window.fetch('assets/models/a.glb'); window.fetch(new Request(base + 'assets/models/b.glb')); new Img().src = 'assets/ui/ioannis_home.webp';
    window.fetch('assets/none.glb'); window.fetch('https://other.example/assets/models/a.glb'); new Media().src = 'blob:x';
    const f = 'https://play.example/games/papifa/r/f/';
    assert.deepEqual(asked, [f + table['assets/models/a.glb'], f + table['assets/models/b.glb'], f + table['assets/ui/ioannis_home.webp'], 'assets/none.glb', 'https://other.example/assets/models/a.glb', 'blob:x']);

    put('assets/models/a.glb', 'model a, better'); commit('two');
    const before = statSync(join(releases, one, 'files.js')).mtimeMs, two = await publish();
    assert.deepEqual(store().filter((name) => !first.includes(name)), [readFileTable(join(releases, two))['assets/models/a.glb']], 'one changed file, one new address');
    assert.equal(statSync(join(releases, one, 'files.js')).mtimeMs, before, 'the older release is untouched');

    // Publishing the same commit again switches the page only.
    writeFileSync(join(releases, two, 'marker'), 'x');
    await publish();
    assert.ok(existsSync(join(releases, two, 'marker')), 'a published folder is never written again');

    put('src/menu.js', 'export const v = 3;'); commit('three'); await publish();
    put('src/menu.js', 'export const v = 4;'); commit('four'); await publish();
    assert.ok(!existsSync(join(releases, one)) && existsSync(join(releases, two)), 'three releases stay');
    assert.ok(!store().includes(table['assets/models/a.glb']) && store().includes(table['assets/models/b.glb']), 'the store keeps what the three releases use');
    assert.ok(existsSync(join(releases, vendor)));

    // A staged build is self-contained also with a relay (desktop app); --store adds the store to try it out.
    const relay = ['--relay', 'wss://relay.example/papifa/net', '--site', 'none', '--stage', join(tmp, 'stage')];
    const alone = await buildWeb(parseArgs(relay, {}), { repo, platform: 'linux', env: process.env });
    assert.deepEqual(readdirSync(join(tmp, 'stage', 'r')), [alone.rel]);
    assert.ok(!existsSync(join(tmp, 'stage', 'r', alone.rel, 'files.js')));
    await buildWeb(parseArgs([...relay, '--store'], {}), { repo, platform: 'linux', env: process.env });
    assert.ok(readdirSync(join(tmp, 'stage', 'r')).includes('f') && readFileSync(join(tmp, 'stage', 'index.html'), 'utf8').includes('files.js'));

    // A folder published before the store existed gets a page that works without it.
    rmSync(join(releases, two, 'files.js'));
    await publish(['--ref', two]);
    const old = readFileSync(join(target, 'index.html'), 'utf8');
    assert.ok(old.includes(`<base href="r/${two}/">`) && !old.includes('files.js') && old.includes('./vendor/three/three.module.js'));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

console.log('build-web.mjs & desktop/build.mjs cross-platform unit + path.win32 dry-run tests PASSED.');
