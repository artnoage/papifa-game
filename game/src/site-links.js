// Optional site links on the title screen: a home button (top left) and a strip of other games (bottom).
// The web build bakes them into <meta name="papifa-site"> from a private config; builds without it show nothing.

const MAX_TEXT = 80;
const MAX_GAMES = 4;

// Only same-site paths ("/x/"): no other origins, no protocol-relative "//host", no javascript: URLs.
const sitePath = (href) => typeof href === 'string' && /^\/(?!\/)[A-Za-z0-9._~\-/]*$/.test(href);
const text = (s) => (typeof s === 'string' ? s.trim().slice(0, MAX_TEXT) : '');

// Parse and validate the JSON from the meta tag. Anything malformed is dropped, never rendered.
export function parseSiteLinks(raw) {
  let data;
  try { data = JSON.parse(raw); } catch { return null; }
  if (!data || typeof data !== 'object') return null;
  const home = data.home && sitePath(data.home.href) && text(data.home.label)
    ? { href: data.home.href, label: text(data.home.label) }
    : null;
  const games = Array.isArray(data.promo?.games)
    ? data.promo.games
      .filter((g) => g && sitePath(g.href) && text(g.title))
      .slice(0, MAX_GAMES)
      .map((g) => ({ href: g.href, title: text(g.title), desc: text(g.desc), icon: text(g.icon).slice(0, 4) }))
    : [];
  const promo = games.length ? { label: text(data.promo.label), games } : null;
  return home || promo ? { home, promo } : null;
}

export function applySiteLinks(doc = globalThis.document) {
  if (!doc) return null;
  const meta = doc.querySelector('meta[name="papifa-site"]');
  const links = meta ? parseSiteLinks(meta.getAttribute('content')) : null;
  if (!links) return null;

  const home = doc.getElementById('site-home');
  if (home && links.home) {
    home.href = links.home.href;
    home.title = `Back to ${links.home.label}`;
    const arrow = doc.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '←';
    home.replaceChildren(arrow, ` ${links.home.label}`);
    home.hidden = false;
  }

  const promo = doc.getElementById('site-promo');
  if (promo && links.promo) {
    const parts = [];
    if (links.promo.label) {
      const label = doc.createElement('span');
      label.className = 'site-promo-label';
      label.textContent = links.promo.label;
      parts.push(label);
    }
    for (const game of links.promo.games) {
      const a = doc.createElement('a');
      a.className = 'site-promo-link';
      a.href = game.href;
      a.target = '_blank';
      a.rel = 'noopener';
      a.title = game.desc ? `${game.title}: ${game.desc}` : game.title;
      if (game.icon) {
        const icon = doc.createElement('span');
        icon.setAttribute('aria-hidden', 'true');
        icon.textContent = game.icon;
        a.append(icon, ' ');
      }
      const title = doc.createElement('b');
      title.textContent = game.title;
      a.append(title);
      if (game.desc) {
        const desc = doc.createElement('span');
        desc.className = 'site-promo-desc';
        desc.textContent = ` · ${game.desc}`;
        a.append(desc);
      }
      const out = doc.createElement('span');
      out.setAttribute('aria-hidden', 'true');
      out.textContent = ' ↗';
      a.append(out);
      parts.push(a);
    }
    promo.replaceChildren(...parts);
    promo.hidden = false;
  }
  return links;
}
