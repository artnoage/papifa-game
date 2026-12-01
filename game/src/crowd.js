// The watching crowd, shared by all three venues: one low-poly person geometry drawn as a few
// InstancedMeshes (one draw call each). Every spectator is a mix of optional parts (robe or
// trousers, kalimavkion, nun's veil, headscarf, beard, cap, hair, team scarf, flag) switched per
// instance, with per-instance clothes, accent, hair and skin colours. All motion is in the vertex
// shader: idle sway and breathing, heads that follow the ball, seated people who stand up to
// celebrate, and reactions to the match (cheer and jump, hands on head, "ooh", applause).
// The CPU only eases a handful of uniforms per frame.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { randomSource } from './courtyard-textures.js';

// Feature bits (per instance) a part needs; a part with mask 0 is always drawn.
export const F = {
  ROBE: 1, LEGS: 2, KALIMAVKION: 4, VEIL: 8, HEADSCARF: 16, BEARD: 32, CAP: 64, HAIR: 128, FLAG: 256, SCARF: 512,
};
// Body parts (pivots in the shader) and colour roles.
const PART = { BODY: 0, HEAD: 1, ARM_L: 2, ARM_R: 3, LEG: 4 };
const ROLE = { FIXED: 0, CLOTH: 1, ACCENT: 2, SKIN: 3, HAIR: 4 };

// ---------- geometry ----------
function personGeometry(low) {
  const parts = [];
  const s = low ? 5 : 6;                       // radial segments: people are 30-60 px tall in play
  function add(geo, part, role, mask, color = 0xffffff) {
    geo.deleteAttribute('uv');
    const n = geo.getAttribute('position').count, c = new THREE.Color(color);
    const tag = new Float32Array(n * 3), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      tag.set([part, role, mask], i * 3);
      col.set([c.r, c.g, c.b], i * 3);
    }
    geo.setAttribute('aTag', new THREE.BufferAttribute(tag, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    parts.push(geo);
  }
  // Open-ended tubes wherever the ends are hidden inside another part: the triangles go where they show.
  const tube = (rt, rb, h, y, x = 0, z = 0, seg = s, hs = 1, open = true) => new THREE.CylinderGeometry(rt, rb, h, seg, hs, open).translate(x, y, z);
  const ball = (r, x, y, z, sx = 1, sy = 1, sz = 1, w = s, h = 4) => new THREE.SphereGeometry(r, w, h).scale(sx, sy, sz).translate(x, y, z);
  const cap = (r, x, y, z, sy = 1, w = s) => new THREE.SphereGeometry(r, w, 2, 0, Math.PI * 2, 0, Math.PI / 2).scale(1, sy, 1).translate(x, y, z);
  // Legs, or a long robe / dress. Both have vertices at the knee (0.45) and the hip (0.85) so they bend.
  for (const x of [-0.095, 0.095]) add(tube(0.07, 0.062, 0.85, 0.425, x, 0, 5, 2), PART.LEG, ROLE.FIXED, F.LEGS, 0x3a3631);
  add(tube(0.2, 0.27, 0.9, 0.45, 0, 0, s, 4).scale(1.1, 1, 0.85), PART.LEG, ROLE.CLOTH, F.ROBE);
  // Torso with sloping shoulders, neck and head.
  add(tube(0.2, 0.19, 0.53, 1.105, 0, 0, s).scale(1.12, 1, 0.8), PART.BODY, ROLE.CLOTH, 0);
  add(tube(0.1, 0.2, 0.1, 1.42, 0, 0, s).scale(1.12, 1, 0.8), PART.BODY, ROLE.CLOTH, 0);
  add(tube(0.052, 0.058, 0.1, 1.48, 0, 0, 5), PART.HEAD, ROLE.SKIN, 0, 0xe0b090);
  add(ball(0.122, 0, 1.6, 0.005, 0.92, 1.12, 0.98, s + 1, 4), PART.HEAD, ROLE.SKIN, 0, 0xe0b090);
  // Arms hang from the shoulders (pivots at x = +-0.255, y = 1.36); hands are skin.
  for (const [x, part] of [[-0.255, PART.ARM_L], [0.255, PART.ARM_R]]) {
    add(tube(0.058, 0.05, 0.56, 1.1, x, 0, 5), part, ROLE.CLOTH, 0);
    add(ball(0.055, x, 0.79, 0, 0.9, 1.2, 0.9, 4, 2), part, ROLE.SKIN, 0, 0xe0b090);
  }
  // Hand-held team flag in the right hand (double-sided by two quads).
  add(tube(0.012, 0.012, 1.0, 1.05, 0.255, 0.07, 3), PART.ARM_R, ROLE.FIXED, F.FLAG, 0x7a5a3a);
  add(new THREE.PlaneGeometry(0.42, 0.28).translate(0.255 + 0.21, 1.41, 0.07), PART.ARM_R, ROLE.ACCENT, F.FLAG);
  add(new THREE.PlaneGeometry(0.42, 0.28).rotateY(Math.PI).translate(0.255 + 0.21, 1.41, 0.07), PART.ARM_R, ROLE.ACCENT, F.FLAG);
  // Team scarf: a collar and one hanging end.
  add(tube(0.125, 0.15, 0.08, 1.43, 0, 0, s).scale(1.05, 1, 0.9), PART.BODY, ROLE.ACCENT, F.SCARF);
  add(new THREE.PlaneGeometry(0.075, 0.3).translate(0.07, 1.26, 0.165), PART.BODY, ROLE.ACCENT, F.SCARF);
  // Headwear and hair.
  add(tube(0.13, 0.124, 0.17, 1.775, 0, -0.005, s), PART.HEAD, ROLE.ACCENT, F.KALIMAVKION);
  add(tube(0.148, 0.148, 0.025, 1.865, 0, -0.005, s, 1, false), PART.HEAD, ROLE.ACCENT, F.KALIMAVKION);
  add(ball(0.143, 0, 1.62, -0.025, 1, 1.12, 1.02, s, 3), PART.HEAD, ROLE.ACCENT, F.VEIL);           // nun's apostolnik
  add(tube(0.15, 0.235, 0.24, 1.42, 0, -0.02, s).scale(1.1, 1, 0.85), PART.BODY, ROLE.ACCENT, F.VEIL);
  add(cap(0.137, 0, 1.6, -0.022, 1.25), PART.HEAD, ROLE.ACCENT, F.HEADSCARF);
  add(new THREE.ConeGeometry(0.12, 0.24, 4, 1, true).rotateX(Math.PI).translate(0, 1.5, -0.09), PART.HEAD, ROLE.ACCENT, F.HEADSCARF);
  add(new THREE.ConeGeometry(0.085, 0.26, 5, 1, true).rotateX(Math.PI).translate(0, 1.45, 0.075), PART.HEAD, ROLE.HAIR, F.BEARD);
  add(cap(0.128, 0, 1.635, -0.012, 0.85), PART.HEAD, ROLE.HAIR, F.HAIR);
  add(tube(0.133, 0.133, 0.055, 1.71, 0, 0, s, 1, false), PART.HEAD, ROLE.ACCENT, F.CAP);
  add(new THREE.PlaneGeometry(0.2, 0.1).rotateX(-Math.PI / 2 + 0.2).translate(0, 1.69, 0.16), PART.HEAD, ROLE.ACCENT, F.CAP);
  const merged = mergeGeometries(parts);
  for (const p of parts) p.dispose();
  return merged;
}

// ---------- material ----------
const VERTEX_HEAD = /* glsl */`
attribute vec3 aTag;
attribute vec4 aInfo;     // features, phase, team (0, 1; 2 = neutral), seated
attribute vec4 aAccent;   // accent rgb, energy
attribute vec4 aHair;     // hair rgb, skin tone
uniform float uTime;
uniform vec2 uCheer;      // per team: jump, wave, stand up
uniform vec2 uGloom;      // per team: hands on head
uniform float uOoh;       // everyone: arms half up
uniform float uClap;      // everyone: applause
uniform vec2 uBall;
mat3 crowdRotX(float a) { float c = cos(a), s = sin(a); return mat3(1., 0., 0., 0., c, s, 0., -s, c); }
mat3 crowdRotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0., -s, 0., 1., 0., s, 0., c); }
mat3 crowdRotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0., -s, c, 0., 0., 0., 1.); }
`;

const VERTEX_BODY = /* glsl */`
  vec3 crowdP = position;
  vec3 crowdN = normal;
  {
    float part = aTag.x;
    int pm = int(aTag.z + .5), im = int(aInfo.x + .5);
    float phase = aInfo.y, team = aInfo.z, energy = aAccent.w;
    float t = uTime + phase * 7.0;
    float cheer = team < .5 ? uCheer.x : team < 1.5 ? uCheer.y : .55 * max(uCheer.x, uCheer.y);
    float gloom = team < .5 ? uGloom.x : team < 1.5 ? uGloom.y : 0.;
    cheer *= energy;
    // Not everybody reacts on the same frame.
    float late = clamp(cheer * 1.6 - fract(phase * 3.7) * .6, 0., 1.);
    float seat = aInfo.w * (1. - smoothstep(.15, .7, late));
    float ooh = uOoh * (.6 + .4 * energy), clap = uClap * (1. - late) * (1. - gloom);
    // Seated: thighs swing forward around the hip, shins follow the knee, the body drops onto the bench.
    if (part > 3.5) {
      if (crowdP.y < .85) {
        float a = seat * 1.5708;
        if (crowdP.y > .45) {
          mat3 r = crowdRotX(-a);
          crowdP = vec3(0., .85, 0.) + r * (crowdP - vec3(0., .85, 0.));
          crowdN = r * crowdN;
        } else crowdP += vec3(0., .4 - .4 * cos(a), .4 * sin(a));
      }
    }
    // Arms: idle swing, raised and waving, hands on head, half up, clapping.
    if (part > 1.5 && part < 3.5) {
      float side = part < 2.5 ? -1. : 1.;
      float wave = sin(t * 10. + side) * .35;
      float up = late * (2.55 + wave) + ooh * 1.25;
      float fwd = .07 * sin(t * 1.3 + side) + gloom * 2.65 + clap * 1.15;
      float inward = gloom * .42 + clap * (.3 + .17 * sin(t * 15.));
      mat3 r = crowdRotZ(side * (up - inward)) * crowdRotX(-fwd);
      vec3 shoulder = vec3(side * .255, 1.36, 0.);
      crowdP = shoulder + r * (crowdP - shoulder);
      crowdN = r * crowdN;
    }
    // Heads (and a little of the body) follow the ball.
    vec3 axisX = vec3(instanceMatrix[0].x, instanceMatrix[0].y, instanceMatrix[0].z);
    vec3 axisZ = vec3(instanceMatrix[2].x, instanceMatrix[2].y, instanceMatrix[2].z);
    vec2 toBall = uBall - vec2(instanceMatrix[3].x, instanceMatrix[3].z);
    float yaw = atan(dot(vec3(toBall.x, 0., toBall.y), axisX) / dot(axisX, axisX), dot(vec3(toBall.x, 0., toBall.y), axisZ) / dot(axisZ, axisZ));
    yaw = clamp(yaw, -1.1, 1.1) + .12 * sin(t * .37);
    if (part > .5 && part < 1.5) {
      mat3 r = crowdRotY(yaw * .7) * crowdRotX(gloom * .25 - .05 * sin(t * .8));
      vec3 neck = vec3(0., 1.43, 0.);
      crowdP = neck + r * (crowdP - neck);
      crowdN = r * crowdN;
    }
    // Whole body: turn a little towards the play, sway, breathe, jump.
    mat3 body = crowdRotY(yaw * .3) * crowdRotZ(.025 * sin(t * .9) + late * .06 * sin(t * 9.)) * crowdRotX(.05 * gloom);
    crowdP = body * crowdP;
    crowdN = body * crowdN;
    crowdP.y += .008 * sin(t * 2.1) + late * .3 * max(0., sin(t * 9. + phase)) * (1. - aInfo.w * .7) - .4 * seat;
    if (pm != 0 && (im & pm) == 0) crowdP = vec3(0.);
  }
`;

function crowdMaterial(uniforms) {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + VERTEX_HEAD)
      .replace('#include <beginnormal_vertex>', VERTEX_BODY + '\nvec3 objectNormal = crowdN;')
      .replace('#include <begin_vertex>', 'vec3 transformed = crowdP;')
      .replace('#include <color_vertex>', `
        {
          float role = aTag.y;
          vec3 tint = role < .5 ? vec3(1.) : role < 1.5 ? instanceColor.rgb : role < 2.5 ? aAccent.rgb : role < 3.5 ? vec3(aHair.a) : aHair.rgb;
          vColor = color * tint;
        }`);
  };
  material.customProgramCacheKey = () => 'papifa-crowd';
  return material;
}

// ---------- people ----------
// Palettes are lists of hex colours; `skin` is a range of tone multipliers.
export const CROWD_PALETTES = {
  greek: {
    shirts: [0xf1ede2, 0xdfe6ee, 0x9fb8cf, 0x7d8f5a, 0xc89b5c, 0xb5654a, 0x5d6f8c, 0xe8dcc0, 0x8a5a44],
    dresses: [0x2f3b5c, 0x6b2f37, 0x4c5a3a, 0x7d6a8a, 0x31414d, 0x9a6a3c],
    scarves: [0xc0392b, 0xe7c66b, 0xf2efe6, 0x4f7cac, 0x8b5aa0, 0xd9884a],
    hats: [0x3a3631, 0x5b4a3a, 0x6b6e70, 0xd8d0bc],
    hair: [0x2a221c, 0x3b2d22, 0x5a4634, 0x8f8a84, 0xbdb8b0],
    kids: [0xe8453c, 0x3c8ce8, 0xf2c43d, 0x48a860, 0xf28a3d, 0xe05a9c],
    black: 0x1e1d1f, skin: [0.78, 1.05],
  },
  russian: {
    shirts: [0x4a3b30, 0x2f3a4a, 0x5a2e2e, 0x5b5f63, 0x3f4a3a, 0x7a5a3a, 0x8a8478],
    dresses: [0x5a2e2e, 0x2f3a4a, 0x46404a, 0x6b4f2f],
    scarves: [0xc23a32, 0xe9e0cf, 0xd8a33c, 0x2f5a8a, 0x8c2f4a, 0xf0d8c0],
    hats: [0x3b2f26, 0x55483c, 0x2a2a2e, 0x7a6a58],
    hair: [0x3b2d22, 0x6a5440, 0x9a8a70, 0xbdb8b0],
    kids: [0xd8402f, 0x2f6fd8, 0xe8b830, 0x3a9a58, 0xe07a30],
    black: 0x1c1c20, skin: [0.92, 1.12],
  },
};

// The cast: weights for monks, nuns, yiayias, village men, village women, children.
const CAST = [
  ['monk', 0.24], ['nun', 0.1], ['yiayia', 0.16], ['man', 0.22], ['woman', 0.16], ['child', 0.12],
];

function pick(list, r) { return list[Math.floor(r() * list.length) % list.length]; }

function person(r, palette, teams, team, castWeights = CAST) {
  let roll = r() * castWeights.reduce((a, [, w]) => a + w, 0), kind = castWeights[0][0];
  for (const [k, w] of castWeights) { if ((roll -= w) <= 0) { kind = k; break; } }
  const black = palette.black, fan = team < 2 ? teams[team] : null;
  const teamColour = fan ? (fan.trim ?? fan.ring) : null;
  let features = 0, cloth, accent = pick(palette.scarves, r), hair = pick(palette.hair, r), height = 0.97 + r() * 0.1;
  const shade = 0.82 + r() * 0.25;
  switch (kind) {
    case 'monk':
      features = F.ROBE | F.KALIMAVKION | F.BEARD;
      cloth = black; accent = black; hair = r() < 0.5 ? pick(palette.hair, r) : 0x8f8a84; height = 1.0 + r() * 0.08;
      break;
    case 'nun':
      features = F.ROBE | F.VEIL; cloth = black; accent = black; height = 0.95 + r() * 0.06;
      break;
    case 'yiayia':
      features = F.ROBE | F.HEADSCARF; cloth = black; accent = r() < 0.75 ? black : 0x3a3a40; height = 0.86 + r() * 0.06;
      break;
    case 'man':
      features = F.LEGS | (r() < 0.45 ? F.CAP : F.HAIR) | (r() < 0.3 ? F.BEARD : 0);
      cloth = pick(palette.shirts, r); accent = pick(palette.hats, r);
      break;
    case 'woman':
      features = F.ROBE | (r() < 0.6 ? F.HEADSCARF : F.HAIR); cloth = pick(palette.dresses, r);
      height = 0.93 + r() * 0.07;
      break;
    default:
      features = (r() < 0.5 ? F.LEGS : F.ROBE) | F.HAIR; cloth = pick(palette.kids, r); height = 0.58 + r() * 0.12;
  }
  // Supporters wear their team's colour: a scarf, a headscarf or a flag.
  if (teamColour !== null && kind !== 'nun') {
    const roll2 = r();
    if (kind === 'child' || roll2 < 0.35) { features |= F.FLAG; accent = teamColour; }
    else if (kind !== 'monk' && roll2 < 0.75) {
      if (features & F.HEADSCARF) accent = teamColour;
      else { features |= F.SCARF; accent = teamColour; }
    }
    if ((features & F.FLAG) && (features & F.KALIMAVKION)) features &= ~F.FLAG;   // monks keep their hats; no flags
  }
  return {
    kind, features, height,
    cloth: new THREE.Color(cloth).multiplyScalar(cloth === black ? 1 : shade),
    accent: new THREE.Color(accent),
    hair: new THREE.Color(hair),
    skin: palette.skin[0] + r() * (palette.skin[1] - palette.skin[0]),
    energy: kind === 'child' ? 1 : kind === 'monk' || kind === 'nun' ? 0.55 + r() * 0.3 : kind === 'yiayia' ? 0.5 + r() * 0.3 : 0.75 + r() * 0.25,
  };
}

// places: [{ x, y, z, yaw, seated, team (0, 1 or 2 neutral), cast? }] in venue (world) coordinates.
// Returns { group, update(dt, match), react(kind, event) }.
export function createCrowd(placeGroups, { palette = CROWD_PALETTES.greek, teams, low = false, seed = 1, name = 'Crowd' }) {
  const uniforms = {
    uTime: { value: 0 }, uCheer: { value: new THREE.Vector2() }, uGloom: { value: new THREE.Vector2() },
    uOoh: { value: 0 }, uClap: { value: 0 }, uBall: { value: new THREE.Vector2() },
  };
  const material = crowdMaterial(uniforms);
  const base = personGeometry(low);
  const group = new THREE.Group();
  group.name = name;
  const r = randomSource(seed), dummy = new THREE.Object3D();
  let count = 0;
  for (const [label, places] of Object.entries(placeGroups)) {
    if (!places.length) continue;
    const geo = base.clone(), n = places.length;
    const info = new Float32Array(n * 4), accent = new Float32Array(n * 4), hair = new Float32Array(n * 4);
    const mesh = new THREE.InstancedMesh(geo, material, n);
    places.forEach((place, i) => {
      const p = person(r, palette, teams, place.team ?? 2, place.cast);
      const h = p.height * (place.scale ?? 1);
      dummy.position.set(place.x, place.y ?? 0, place.z);
      dummy.rotation.set(0, place.yaw ?? 0, 0);
      dummy.scale.set(h * (0.95 + r() * 0.12), h, h);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
      mesh.setColorAt(i, p.cloth);
      info.set([p.features, r(), place.team ?? 2, place.seated ? 1 : 0], i * 4);
      accent.set([p.accent.r, p.accent.g, p.accent.b, p.energy], i * 4);
      hair.set([p.hair.r, p.hair.g, p.hair.b, p.skin], i * 4);
    });
    geo.setAttribute('aInfo', new THREE.InstancedBufferAttribute(info, 4));
    geo.setAttribute('aAccent', new THREE.InstancedBufferAttribute(accent, 4));
    geo.setAttribute('aHair', new THREE.InstancedBufferAttribute(hair, 4));
    mesh.computeBoundingSphere();
    mesh.boundingSphere.radius += 1.5;          // raised arms, flags and jumps
    mesh.name = `${name}: ${label}`;
    group.add(mesh);
    count += n;
  }
  base.dispose();

  // Reaction envelopes: each eases towards its target while its timer runs.
  const timers = { cheer: [0, 0], gloom: [0, 0], ooh: 0, clap: 0 };
  const ball = new THREE.Vector2();
  function ease(current, target, dt, up = 6, down = 1.6) {
    return current + (target - current) * (1 - Math.exp(-(target > current ? up : down) * dt));
  }
  function update(dt, m) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    uniforms.uTime.value += dt;
    for (const i of [0, 1]) {
      timers.cheer[i] -= dt;
      timers.gloom[i] -= dt;
      uniforms.uCheer.value.setComponent(i, ease(uniforms.uCheer.value.getComponent(i), timers.cheer[i] > 0 ? 1 : 0, dt, 7, 1.3));
      uniforms.uGloom.value.setComponent(i, ease(uniforms.uGloom.value.getComponent(i), timers.gloom[i] > 0 ? 1 : 0, dt, 5, 1.5));
    }
    timers.ooh -= dt;
    timers.clap -= dt;
    uniforms.uOoh.value = ease(uniforms.uOoh.value, timers.ooh > 0 ? 1 : 0, dt, 9, 2.5);
    uniforms.uClap.value = ease(uniforms.uClap.value, timers.clap > 0 ? 1 : 0, dt, 6, 2);
    const b = m?.ball?.pos;
    if (b) {
      ball.set(b.x, b.z);
      uniforms.uBall.value.lerp(ball, 1 - Math.exp(-4 * dt));
    }
  }
  function react(kind, e = {}) {
    const team = e.team === 0 || e.team === 1 ? e.team : null;
    if (kind === 'goal' && team !== null) {
      timers.cheer[team] = 6.5;
      timers.gloom[1 - team] = 4;
      timers.clap = 9;                            // applause once the jumping fades
    } else if (kind === 'catch' || kind === 'parry' || kind === 'clash' || kind === 'maryBlock' || (kind === 'kick' && e.jesus) || kind === 'prayer') {
      timers.ooh = Math.max(timers.ooh, kind === 'prayer' ? 1.4 : 0.9);
      if (kind === 'parry' || kind === 'catch') timers.clap = Math.max(timers.clap, 2.6);
    } else if (kind === 'kickoff') {
      timers.clap = Math.max(timers.clap, 2.2);
    } else if (kind === 'fulltime') {
      timers.clap = 8;
      if (team !== null) timers.cheer[team] = 6;
    }
  }
  // For screenshots and tests: advance the animation by t seconds without a match.
  group.userData.react = (events) => { for (const e of events) react(e.type, e); };
  group.userData.tick = (t) => { for (let i = 0; i < Math.ceil(t / 0.05); i++) update(Math.min(0.05, t), null); };
  group.userData.count = count;
  group.userData.state = () => ({ cheer: uniforms.uCheer.value.toArray(), gloom: uniforms.uGloom.value.toArray(), ooh: uniforms.uOoh.value, clap: uniforms.uClap.value });
  return { group, update, react, count };
}

// ---------- placement helpers ----------
// A row of people along a line from (x0, z0) to (x1, z1), facing yaw; jitter keeps it organic.
export function crowdRow(r, { x0, z0, x1, z1, y = 0, yaw = 0, spacing = 0.8, gap = 0.1, seated = false, team = (x) => (x < 0 ? 0 : 1), depthJitter = 0.15, skip = () => false, cast }) {
  const out = [], length = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(length / spacing));
  for (let i = 0; i < n; i++) {
    if (r() < gap) continue;
    const t = (i + 0.5 + (r() - 0.5) * 0.45) / n;
    const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
    const nx = -Math.sin(yaw) * (r() - 0.5) * depthJitter, nz = -Math.cos(yaw) * (r() - 0.5) * depthJitter;
    if (skip(x, z)) continue;
    const tm = typeof team === 'function' ? team(x, z, r) : team;
    out.push({ x: x + nx, y, z: z + nz, yaw: yaw + (r() - 0.5) * 0.5, seated, team: r() < 0.2 ? 2 : tm, cast });
  }
  return out;
}
