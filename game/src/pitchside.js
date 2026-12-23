// Pitch-side dressing along the far touchline, the strip the broadcast camera actually sees in play:
// wooden benches for a seated front row, an icon kiosk (proskynetarion) at the halfway line with a
// painted icon, and brass candle stands with flickering flames. Static parts are one merged
// vertex-coloured mesh; the icon is one small textured quad; the flames are one tiny draw.
import * as THREE from 'three';
import { drawnTexture } from './drawn-texture.js';
import { GeometryBatch } from './courtyard-buildings.js';

let iconCache = null;
export function disposePitchsideCache() {
  iconCache?.dispose();
  iconCache = null;
}
export function iconTexture() {
  if (iconCache) return iconCache;
  const c = document.createElement('canvas');
  c.width = 128; c.height = 160;
  const g = c.getContext('2d', { willReadFrequently: true });
  // Gilded ground with a darker border, a haloed saint in a red cloak over a blue tunic.
  const gold = g.createLinearGradient(0, 0, 128, 160);
  gold.addColorStop(0, '#e9c46a'); gold.addColorStop(0.5, '#d4a64a'); gold.addColorStop(1, '#b8862f');
  g.fillStyle = '#5a3a1e'; g.fillRect(0, 0, 128, 160);
  g.fillStyle = gold; g.fillRect(8, 8, 112, 144);
  g.strokeStyle = '#8a1f1f'; g.lineWidth = 2; g.strokeRect(12, 12, 104, 136);
  g.fillStyle = '#f3dc8f';
  g.beginPath(); g.arc(64, 50, 24, 0, Math.PI * 2); g.fill();
  g.strokeStyle = '#a77a2a'; g.lineWidth = 1.5; g.stroke();
  g.fillStyle = '#2c4f86';
  g.beginPath(); g.moveTo(36, 150); g.lineTo(44, 84); g.lineTo(84, 84); g.lineTo(92, 150); g.fill();
  g.fillStyle = '#9c2a22';
  g.beginPath(); g.moveTo(30, 150); g.quadraticCurveTo(34, 92, 50, 80); g.lineTo(64, 96); g.lineTo(78, 80);
  g.quadraticCurveTo(94, 92, 98, 150); g.lineTo(84, 150); g.lineTo(70, 104); g.lineTo(58, 104); g.lineTo(44, 150); g.fill();
  g.fillStyle = '#c99a72';
  g.beginPath(); g.ellipse(64, 54, 11, 14, 0, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#4a3324';
  g.beginPath(); g.ellipse(64, 44, 12, 7, 0, Math.PI, 0); g.fill();
  g.beginPath(); g.moveTo(55, 60); g.quadraticCurveTo(64, 78, 73, 60); g.fill();
  g.fillStyle = '#c99a72'; g.fillRect(58, 104, 12, 8);
  g.fillStyle = '#8a1f1f'; g.font = 'bold 12px serif'; g.textAlign = 'center';
  g.fillText('Ο', 30, 34); g.fillText('ΑΓ', 98, 34);
  const map = drawnTexture(g);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 2;
  iconCache = map;
  return map;
}

// The flames flicker in the vertex shader; the CPU only advances one uniform.
function flameMaterial(time) {
  const m = new THREE.MeshBasicMaterial({ color: 0xffc865 });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = time;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;\nattribute float aSeed;')
      .replace('#include <begin_vertex>', `vec3 transformed = position;
        float f = .82 + .18 * sin(uTime * 13. + aSeed * 17.) * sin(uTime * 7.3 + aSeed * 5.);
        transformed.y *= f;
        transformed.x += transformed.y * .25 * sin(uTime * 3.1 + aSeed * 9.);`);
  };
  m.customProgramCacheKey = () => 'papifa-flame';
  return m;
}

// opts: { pitch, z: bench line (negative, far side), wood, brass, snow, low, iconZ }
// Returns { group, seats: [{ x, y, z, yaw, seated: true }], update(dt) }.
export function addPitchside(parent, { pitch, z, wood = 0x7a5536, brass = 0xc59a4a, snow = false, low = false, iconZ = z }) {
  const group = new THREE.Group();
  group.name = 'Pitch-side benches and icon stand';
  const L = pitch.length / 2, b = new GeometryBatch(), seats = [];
  const dark = new THREE.Color(wood).multiplyScalar(0.72).getHex();
  const kiosk = 2.6;                                   // clear the halfway line for the icon kiosk
  const benchLength = 3.6, spacing = 4.4;
  for (const side of [-1, 1]) {
    for (let x0 = kiosk + 0.6; x0 + benchLength < L - 4; x0 += spacing) {
      const cx = side * (x0 + benchLength / 2);
      b.box(cx, 0.43, z, benchLength, 0.06, 0.34, wood);
      b.box(cx, 0.78, z - 0.2, benchLength, 0.18, 0.05, dark);
      for (const dx of [-benchLength / 2 + 0.2, 0, benchLength / 2 - 0.2]) {
        b.box(cx + dx, 0.2, z + 0.1, 0.06, 0.4, 0.06, dark);
        b.box(cx + dx, 0.4, z - 0.17, 0.06, 0.8, 0.06, dark);
      }
      if (snow) b.box(cx, 0.885, z - 0.2, benchLength + 0.02, 0.04, 0.08, 0xf2f6fa);
      for (let k = 0; k < 5; k++) seats.push({ x: cx + (k - 2) * (benchLength / 5) + (k % 2 ? 0.05 : -0.05), y: 0, z: z - 0.02, yaw: 0, seated: true });
    }
  }
  // Icon kiosk: two posts, a shelf, a gabled roof, the icon under it and a lamp.
  const kz = iconZ;
  b.box(0, 0.05, kz, 1.5, 0.1, 0.8, 0xb9a88a);
  for (const x of [-0.55, 0.55]) b.box(x, 1.1, kz - 0.15, 0.1, 2.1, 0.1, dark);
  b.box(0, 1.0, kz, 1.2, 0.08, 0.4, wood);
  b.box(0, 0.55, kz - 0.15, 1.1, 0.9, 0.06, wood);
  const roof = new THREE.Shape();
  roof.moveTo(-0.78, 0); roof.lineTo(0.78, 0); roof.lineTo(0, 0.42); roof.closePath();
  b.add(new THREE.ExtrudeGeometry(roof, { depth: 0.8, bevelEnabled: false }).translate(0, 2.15, kz - 0.5), 0x9a4b32);
  b.box(0, 2.62, kz - 0.1, 0.05, 0.3, 0.05, 0xe5b95b);
  b.box(0, 2.68, kz - 0.1, 0.18, 0.04, 0.04, 0xe5b95b);
  b.cylinder(0, 1.62, kz + 0.12, 0.05, 0.035, 0.1, 0x9c2a22, 6);         // red oil lamp in front of the icon
  // Brass candle stands either side of the kiosk.
  const flames = [];
  for (const x of [-1.4, 1.4]) {
    b.cylinder(x, 0.04, kz + 0.1, 0.22, 0.26, 0.08, brass, 10);
    b.cylinder(x, 0.6, kz + 0.1, 0.035, 0.045, 1.1, brass, 8);
    b.cylinder(x, 1.18, kz + 0.1, 0.32, 0.26, 0.08, brass, 12);
    b.cylinder(x, 1.24, kz + 0.1, 0.3, 0.3, 0.05, 0xd8c8a0, 12);          // sand
    for (let k = 0; k < (low ? 4 : 7); k++) {
      const a = k * 2.4, rr = 0.08 + (k % 3) * 0.07, h = 0.14 + (k % 4) * 0.05;
      const cx = x + Math.cos(a) * rr, cz = kz + 0.1 + Math.sin(a) * rr;
      b.cylinder(cx, 1.26 + h / 2, cz, 0.012, 0.012, h, 0xf3e3b8, 4);
      flames.push([cx, 1.27 + h, cz]);
    }
  }
  const mesh = new THREE.Mesh(b.finish(), new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.name = 'Benches, kiosk and candle stands';
  group.add(mesh);

  const icon = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.78), new THREE.MeshBasicMaterial({ map: iconTexture() }));
  icon.position.set(0, 1.5, kz - 0.11);
  icon.name = 'Kiosk icon';
  group.add(icon);

  const time = { value: 0 };
  const flameGeo = new THREE.ConeGeometry(0.022, 0.07, 5).translate(0, 0.035, 0);
  const parts = flames.map(([x, y, fz], i) => {
    const g = flameGeo.clone().translate(x, y, fz);
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(new Array(g.getAttribute('position').count).fill(i * 0.37), 1));
    return g;
  });
  // Merge by hand: the flames share one material and need only position + seed.
  const flameMesh = new THREE.Mesh(mergeFlames(parts), flameMaterial(time));
  flameMesh.name = 'Candle flames';
  group.add(flameMesh);
  parent.add(group);
  return { group, seats, update(dt) { time.value += dt; } };
}

function mergeFlames(parts) {
  const pos = [], seed = [], idx = [];
  for (const g of parts) {
    const base = pos.length / 3, p = g.getAttribute('position'), s = g.getAttribute('aSeed');
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); seed.push(s.getX(i)); }
    for (let i = 0; i < g.index.count; i++) idx.push(base + g.index.getX(i));
    g.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aSeed', new THREE.Float32BufferAttribute(seed, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}
