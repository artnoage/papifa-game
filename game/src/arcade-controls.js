// Arcade gameplay: four context buttons, translated into the simulation's own actions.
//   A  with the ball: pass             without: switch priest (or call for it while your keeper holds the ball)
//   B  with the ball: shoot (hold)     without: standing tackle (never a slide)
//   C  with the ball: chip in range, else a through ball      without: slide tackle
//   D  sprint (the devices map it straight onto input.sprint)
// The sim calls this at the top of humanActions, so the context (does my priest own the ball?) is read
// where the match really runs: the host's simulation, also in online play, where the guest only sends buttons.

// Same reach as the sim's quick-tap knock-on (KNOCK_TAP.range): inside it a tap shoots, so C chips.
export const ARCADE_CHIP_RANGE = 24;
// A C tap has no hold to charge from; this is the charge a quick chip with the mouse aim gets (a normal lob).
export const ARCADE_CHIP_CHARGE = 0.6;

// A B press that started without the ball stays a tackle until it is released: winning the ball mid-press
// must not fire a weak shot on release. Kept per match outside the match state (only the host simulates).
const tackleHolds = new WeakMap();

export function arcadeDistanceToGoal(m, h) {
  const goalX = (h.team === 0 ? 1 : -1) * m.pitch.length / 2;
  return Math.hypot(goalX - h.pos.x, h.pos.z);
}

// Returns a new input object; the device's own object is left untouched.
export function arcadeInput(m, h, input) {
  if (!h || !input) return input;
  const owner = m.ball.owner, own = owner === h;
  const keeperHolds = !own && !!owner?.isGK && owner.team === h.team;
  // The ball sticks to his feet: no knock-ons. No LT autopilot either: only the pad had it, which was unfair.
  const out = { ...input, standTackle: false, knockOnPressed: false, autoRun: false };
  const t = h.team;
  let holds = tackleHolds.get(m);
  if (!holds) tackleHolds.set(m, holds = [false, false]);

  if (input.arcadeA) {
    if (own || keeperHolds) out.passPressed = true;     // a pass, or (keeper holding it) "give it to me"
    else out.switchPressed = true;
  }

  if (input.shootPressed && !own) {
    holds[t] = true;
    if (!owner || owner.team !== t) out.standTackle = true;   // not while a team-mate has it
  }
  if (holds[t]) {
    if (!input.shootHeld || input.shootReleased) holds[t] = false;
    out.shootPressed = out.shootHeld = out.shootReleased = false;
  }

  if (input.arcadeC) {
    if (own && !h.isGK && arcadeDistanceToGoal(m, h) <= ARCADE_CHIP_RANGE) {
      // The sim fires a chip from the shot charge: start the charge at a normal lob and release it this tick.
      m.charges[t] = Math.max(m.charges[t], ARCADE_CHIP_CHARGE);
      out.shootPressed = true;
      out.chipReleased = true;
    } else if (own) {
      out.throughPressed = true;
    } else {
      out.chipReleased = true;                          // off the ball the sim reads chipReleased as the slide
    }
  }
  return out;
}

// What each button does right now for team's controlled priest (the touch buttons show it). Display only:
// the sim decides again when the press arrives.
export function arcadeLabels(m, team) {
  const h = m.humans?.[team] ?? null, owner = m.ball.owner, own = !!h && owner === h;
  const keeperHolds = !own && !!owner?.isGK && owner.team === team;
  return {
    a: own ? 'Pass' : keeperHolds ? 'Call' : 'Switch',
    b: own ? (h.isGK ? 'Punt' : 'Shoot') : 'Tackle',
    c: own ? (!h.isGK && arcadeDistanceToGoal(m, h) <= ARCADE_CHIP_RANGE ? 'Lob' : 'Through') : 'Slide',
    d: 'Sprint',
  };
}
