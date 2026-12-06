// Title-screen site links: only well-formed same-site links are rendered; anything else is dropped.
import assert from 'node:assert/strict';
import { parseSiteLinks } from '../src/site-links.js';

const good = parseSiteLinks(JSON.stringify({
  home: { href: '/', label: 'Home' },
  promo: { label: 'More', games: [{ href: '/a/', title: 'A', desc: 'first', icon: '★' }, { href: '/b/', title: 'B' }] },
}));
assert.deepEqual(good.home, { href: '/', label: 'Home' });
assert.equal(good.promo.games.length, 2);
assert.equal(good.promo.games[0].desc, 'first');

assert.equal(parseSiteLinks('not json'), null);
assert.equal(parseSiteLinks('null'), null);
assert.equal(parseSiteLinks('{}'), null);
for (const bad of ['https://evil.example/', '//evil.example/', 'javascript:alert(1)', 'a/b', '/x"onmouseover=y']) {
  const out = parseSiteLinks(JSON.stringify({ home: { href: bad, label: 'x' }, promo: { games: [{ href: bad, title: 'y' }] } }));
  assert.equal(out, null, `drops ${bad}`);
}
const capped = parseSiteLinks(JSON.stringify({ promo: { games: Array.from({ length: 9 }, (_, i) => ({ href: `/g${i}/`, title: `G${i}` })) } }));
assert.equal(capped.promo.games.length, 4, 'at most 4 games');
assert.equal(capped.home, null);
console.log('site-links ok');
