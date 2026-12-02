// Fouls and set pieces on screen: the big banners (FOUL!, FREE KICK, PENALTY!, then GOAL! or SAVED!),
// a small tag under the clock while a set piece is on, and at a penalty an aim (taker) or dive (keeper)
// marker for each local human. The match only supplies m.phase, m.setpiece and the events, so the same
// code runs on an online guest, which only sees snapshots.

// The banner for one sim event, or null. queue: wait for the banner on screen (FOUL! then FREE KICK).
export function setpieceBanner(e, teamNames = []) {
  if (e.type === 'foul') return { text: 'FOUL!', secs: 1.2 };
  if (e.type === 'setpiece') {
    return { text: e.kind === 'penalty' ? 'PENALTY!' : 'FREE KICK', secs: 1.6, team: e.team, queue: true };
  }
  if (e.type === 'penaltyResult') {
    return e.scored ? { text: `GOAL! ${teamNames[e.team] ?? ''}`.trim(), secs: 2, team: e.team } : { text: 'SAVED!', secs: 1.6 };
  }
  return null;
}

// -1 top of the goal on screen (stick up, -z), 0 centre, 1 bottom. Mouse aim wins over the stick.
export function penaltyCell(input) {
  if (!input) return 0;
  const z = input.aim ? input.aim.z / 3.5 : input.move?.z ?? 0;   // aim: a third of the goal mouth off centre
  return z < -0.35 ? -1 : z > 0.35 ? 1 : 0;
}

const takerOf = (m, sp) => typeof sp.taker === 'number' ? m.players[sp.taker] ?? null : sp.taker ?? null;

export function createSetpieceHud(root, teamNames = []) {
  const make = (tag, className, parent, attrs = {}) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    Object.assign(el, attrs);
    parent.append(el);
    return el;
  };
  const clock = root.querySelector('#clock');
  const tag = make('div', 'setpiece-tag', clock?.parentElement ?? root, { id: 'setpiece-tag', hidden: true });
  if (clock) clock.insertAdjacentElement('afterend', tag);
  const markers = [0, 1].map(team => {
    const box = make('div', 'penalty-aim', root, { id: 'penalty-aim-' + team, hidden: true });
    box.dataset.team = String(team);
    box.setAttribute('aria-hidden', 'true');
    const title = make('b', '', box);
    const goal = make('div', 'penalty-goal', box);
    const cells = [-1, 0, 1].map(c => make('i', '', goal, { textContent: c < 0 ? '▲' : c > 0 ? '▼' : '●' }));
    const hint = make('small', '', box);
    return { box, title, cells, hint, role: '', cell: null };
  });

  function update(m, inputs = [], { hidden = false } = {}) {
    const sp = m.setpiece, live = !hidden && sp && m.phase === 'setpiece';
    let text = '';
    if (!hidden && m.phase === 'foul') text = 'Foul';
    else if (live) text = `${sp.kind === 'penalty' ? 'Penalty' : 'Free kick'} · ${teamNames[sp.team] ?? ''}`;
    if (tag.textContent !== text) tag.textContent = text;
    tag.hidden = !text;

    const penalty = live && sp.kind === 'penalty', taker = penalty ? takerOf(m, sp) : null;
    for (const [team, mk] of markers.entries()) {
      const h = m.humans?.[team];
      const role = !penalty || !inputs[team] || !h ? '' : h === taker ? 'aim' : team !== sp.team && h.isGK ? 'dive' : '';
      mk.box.hidden = !role;
      if (!role) { mk.role = ''; continue; }
      if (mk.role !== role) {
        mk.role = role;
        mk.box.dataset.role = role;
        mk.title.textContent = role === 'aim' ? 'Aim' : 'Dive';
        mk.hint.textContent = role === 'aim' ? 'Steer, then shoot · hold for a high one' : 'Steer · locks at the shot';
      }
      const cell = penaltyCell(inputs[team]);
      if (mk.cell !== cell) {
        mk.cell = cell;
        mk.cells.forEach((el, i) => el.classList.toggle('on', i - 1 === cell));
      }
    }
  }

  return {
    update,
    dispose() {
      tag.remove();
      for (const mk of markers) mk.box.remove();
    },
  };
}
