// Procedural Meteora sandstone: noise-displaced pillars with rounded crowns, horizontal strata and
// ledges, dark vertical weathering streaks and scrub on the tops, plus a hanging rope ladder and
// the wooden winch house the monasteries used. Everything is vertex-coloured (no textures) so it
// merges into the venue's static batches and takes the shared rock detail on desktop.
import * as THREE from 'three';
import { randomSource } from './courtyard-textures.js';

// Smooth periodic pseudo-noise around the pillar (angle a) and up it (height y, metres).
function noiseField(seed) {
  const r = randomSource(seed);
  const waves = Array.from({ length: 9 }, (_, i) => ({
    k: [2, 3, 4, 5, 7, 9, 11, 14, 19][i],
    f: 0.05 + r() * 0.22,
    p: r() * 6.283, q: r() * 6.283,
    amp: Math.pow([2, 3, 4, 5, 7, 9, 11, 14, 19][i], -0.85) * (0.6 + r() * 0.8),
  }));
  const total = waves.reduce((s, w) => s + w.amp, 0);
  return (a, y) => {
    let n = 0;
    for (const w of waves) n += w.amp * Math.sin(w.k * a + w.p + Math.sin(y * w.f + w.q) * 1.3);
    return n / total;                            // about -1..1
  };
}

// kind 'needle': tall, tapering, domed; 'mesa': broad with a rounded flat top; 'seat': flat top at
// `height` for a monastery to sit on. The pillar stands from y = bottom to y = height, origin at its foot axis.
export function pillarGeometry({ seed = 1, radius = 7, height = 20, bottom = -38, kind = 'needle', low = false, squash = 0.85 }) {
  const seg = low ? 18 : 30, rows = low ? 16 : 30;
  const field = noiseField(seed), streaks = noiseField(seed + 101), r = randomSource(seed + 7);
  const span = height - bottom;
  const strataPhase = r() * 10, strataStep = 2.6 + r() * 1.6;
  const positions = [], colors = [], index = [];
  const sand = new THREE.Color(0xc2a57f), pale = new THREE.Color(0xdcc8a2), dark = new THREE.Color(0x5e5045);
  const grey = new THREE.Color(0x9d9384), scrub = new THREE.Color(0x6f7a4a), c = new THREE.Color();
  // Radius profile: a flared foot, near-vertical walls, then a crown rounded only at the very top.
  function profile(t) {
    const foot = 1 + 0.3 * Math.pow(1 - t, 4);
    const round = (start, keep) => (t > start ? keep + (1 - keep) * Math.sqrt(Math.max(0, 1 - Math.pow((t - start) / (1 - start), 2))) : 1);
    if (kind === 'needle') return foot * (1 - 0.2 * t) * round(0.86, 0.0);
    if (kind === 'mesa') return foot * (1 - 0.08 * t) * round(0.93, 0.55);
    return foot * (1 - 0.1 * t) * (t > 0.97 ? 0.95 : 1);   // seat: a square-ish top edge for the buildings
  }
  // Deep vertical fissures that split the pillar into lobes, as at Meteora.
  const fissures = Array.from({ length: kind === 'seat' ? 3 : 4 + Math.floor(r() * 3) }, () => ({
    a: r() * Math.PI * 2, w: 0.07 + r() * 0.1, d: 0.1 + r() * 0.13, from: r() * 0.4,
  }));
  const angleGap = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
  for (let j = 0; j <= rows; j++) {
    // Rows bunch up near the crown, where the silhouette is seen most.
    const t = 1 - Math.pow(1 - j / rows, 1.35), y = bottom + t * span;
    // Strata: soft steps every few metres; ledges cut in a little and the layer above overhangs.
    const band = (y + strataPhase) / strataStep, frac = band - Math.floor(band);
    const ledge = frac < 0.14 ? -0.07 * (1 - frac / 0.14) : 0.02 * Math.sin(frac * Math.PI);
    for (let i = 0; i <= seg; i++) {
      const a = (i / seg) * Math.PI * 2, n = field(a, y);
      let rad = radius * profile(t) * (1 + 0.13 * n + ledge), cleft = 0;
      for (const f of fissures) {
        if (t < f.from) continue;
        const g = angleGap(a, f.a) / f.w;
        cleft = Math.max(cleft, f.d * Math.exp(-g * g) * Math.min(1, (t - f.from) * 4));
      }
      rad *= 1 - cleft - 0.03 * Math.pow(Math.abs(Math.sin(a * 11 + n * 3)), 8);
      const x = Math.cos(a) * rad, z = Math.sin(a) * rad * squash;
      positions.push(x, y, z);
      // Colour: sandstone bands, grey conglomerate, dark rain streaks running down from the crown and the clefts.
      const s = streaks(a * 3.1, y * 0.15);
      c.copy(sand).lerp(pale, 0.5 + 0.5 * Math.sin(band * 2.1));
      c.lerp(grey, 0.3 + 0.25 * n);
      const streak = Math.max(0, s - 0.05) * (0.45 + 0.55 * t) + cleft * 3;
      c.lerp(dark, Math.min(0.75, streak * 1.5));
      if (frac < 0.14) c.multiplyScalar(0.8);
      if (kind !== 'seat' && t > 0.95) c.lerp(scrub, 0.45);
      c.multiplyScalar(0.82 + 0.18 * t);          // the feet sit in shade and haze
      colors.push(c.r, c.g, c.b);
    }
  }
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < seg; i++) {
      const a = j * (seg + 1) + i, b = a + seg + 1;
      index.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  // Close the crown with a fan.
  const centre = positions.length / 3, ring = rows * (seg + 1);
  const topY = positions[(ring + 0) * 3 + 1];
  positions.push(0, kind === 'seat' ? height : topY + radius * (kind === 'needle' ? 0.04 : 0.02), 0);
  c.copy(kind === 'seat' ? sand : scrub);
  colors.push(c.r, c.g, c.b);
  for (let i = 0; i < seg; i++) index.push(ring + i, centre, ring + i + 1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  return geo;
}

// A rope ladder hanging down a face (local -z side of a pillar), and a wooden winch house jutting
// out over the drop at the top: the way up to the old monasteries.
export function ladderAndWinch(batch, { x = 0, z = 0, top = 7.5, length = 22, yaw = 0, sway = 0.25 }) {
  const rope = 0x6b5638, wood = 0x6e4a2e, roof = 0x9a3b2a;
  const dx = Math.sin(yaw), dz = Math.cos(yaw), px = Math.cos(yaw), pz = -Math.sin(yaw);
  const steps = Math.floor(length / 0.55);
  for (const side of [-0.28, 0.28]) {
    const ropeGeo = new THREE.CylinderGeometry(0.03, 0.03, length, 4);
    ropeGeo.translate(0, -length / 2, 0);
    ropeGeo.rotateX(sway * 0.06);
    batch.add(ropeGeo, rope, x + px * side, top, z + pz * side, yaw);
  }
  for (let k = 1; k < steps; k++) {
    const y = top - k * 0.55, out = Math.sin((k / steps) * Math.PI) * sway * 0.6 * (k / steps);
    batch.box(x + dx * out, y, z + dz * out, 0.62, 0.05, 0.05, wood, yaw);
  }
  // Winch house: a timber box on beams cantilevered over the edge, tiled roof, and the hoist rope.
  const hx = x + dx * 1.3, hz = z + dz * 1.3;
  for (const s of [-0.9, 0.9]) batch.box(hx + px * s - dx * 0.6, top + 0.15, hz + pz * s - dz * 0.6, 0.18, 0.18, 3.4, wood, yaw);
  batch.box(hx, top + 1.25, hz, 2.4, 2.0, 1.9, 0x8a6440, yaw);
  batch.box(hx + dx * 0.96, top + 1.05, hz + dz * 0.96, 1.0, 1.0, 0.05, 0x2b1d14, yaw);
  const gable = new THREE.Shape();
  gable.moveTo(-1.45, 0); gable.lineTo(1.45, 0); gable.lineTo(0, 0.9); gable.closePath();
  batch.add(new THREE.ExtrudeGeometry(gable, { depth: 2.3, bevelEnabled: false }).translate(0, 0, -1.15), roof, hx, top + 2.25, hz, yaw);
  const hoist = new THREE.CylinderGeometry(0.025, 0.025, length * 0.75, 4).translate(0, -length * 0.375, 0);
  batch.add(hoist, rope, hx + dx * 1.25, top + 0.6, hz + dz * 1.25, yaw);
  batch.add(new THREE.SphereGeometry(0.45, 6, 4).scale(1, 1.2, 1), 0x8f7a52, hx + dx * 1.25, top + 0.6 - length * 0.55, hz + dz * 1.25);   // the net
}

// Drop the triangles of a kit piece that lie entirely below `y` (its old box rock), keeping the building.
export function keepAbove(geo, y) {
  const pos = geo.getAttribute('position'), idx = geo.index;
  const keep = [];
  const count = idx ? idx.count : pos.count;
  for (let i = 0; i < count; i += 3) {
    const a = idx ? idx.getX(i) : i, b = idx ? idx.getX(i + 1) : i + 1, c = idx ? idx.getX(i + 2) : i + 2;
    if (Math.max(pos.getY(a), pos.getY(b), pos.getY(c)) > y) keep.push(a, b, c);
  }
  geo.setIndex(keep);
  return geo;
}
