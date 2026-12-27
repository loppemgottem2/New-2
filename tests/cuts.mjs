// The heart of the game: how the blade behaves inside a body.
import { makeWorld, finite, Fighter } from './harness.mjs';
import { Combat } from '../js/combat.js';
import { World } from '../js/physics.js';
import { path } from './combat.mjs';

// One scripted attack. Returns every cut made by A, with its depth frame by frame.
export function attack(script, { dist = 1.4, victim = [0, 1], seconds = 2.5, walk = 0, setup } = {}) {
  const w = makeWorld();
  const A = new Fighter(w, { z: -dist / 2 }), B = new Fighter(w, { z: dist / 2, yaw: Math.PI });
  A.opponent = B; B.opponent = A;
  if (setup) setup(A, B);
  const cm = new Combat(w, [A, B]), cuts = new Map();
  let ok = true, maxSpeed = 0;
  for (let i = 0; i < seconds * 60; i++) {
    [A.input.sx, A.input.sy] = script(i / 60); A.input.mz = walk;
    [B.input.sx, B.input.sy] = victim;
    A.update(1 / 60); B.update(1 / 60); w.step(1 / 60);
    for (const c of cm.cuts) if (c.attacker === A && !cuts.has(c)) cuts.set(c, { type: c.type, limb: c.limb, depth: [], out: false, ignored: true, trackErr: 0 });
    cm.update(1 / 60); cm.events.length = 0;
    for (const [c, r] of cuts) {
      if (r.why) continue;
      if (r.out && c.depth > r.outDepth + 0.012) r.deeperAfterOut = true;
      if (c.phase === 'out' && !r.out) { r.out = true; r.outDepth = c.depth; }
      r.depth.push(+(c.depth * 100).toFixed(1)); r.frac = c.frac; r.trackErr = Math.max(r.trackErr, c.err);
      if (!c.done && !w.ignore.has(World.pairKey(c.sword, c.body))) r.ignored = false;
      if (c.done) r.why = c.why;
    }
    for (const b of B.bodies) maxSpeed = Math.max(maxSpeed, b.vel.len());
    ok = ok && finite(A) && finite(B);
  }
  return { A, B, cuts: [...cuts.values()], ok, maxSpeed, clean: w.ignore.size === 0, detached: Object.keys(B.detached).filter((k) => B.detached[k]) };
}
export const sideSlash = (T, y = 0) => path([[0, 0, 0.72], [0.4, 1, y + 0.1], [0.8, 1, y + 0.1], [0.8 + T, -1, y], [2.5, -1, y]]);
export const thrust = path([[0, 0, 0.72], [0.6, 0, 0.72], [0.7, 0, 0], [1.5, 0, 0], [1.7, 0, 0.72], [3, 0, 0.72]]);
// average over the cuts on one limb kind
export const deepest = (r, re) => r.cuts.filter((c) => re.test(c.limb)).reduce((m, c) => Math.max(m, c.frac), 0);
if (import.meta.url === `file://${process.argv[1]}`) {
  const show = (n, r) => { console.log(n, 'hp', r.B.hp.toFixed(0), 'bleeding', r.B.bleedPending.toFixed(0), 'off', r.detached.join(',') || '-'); for (const c of r.cuts) console.log('  ', c.type, c.limb, c.frac.toFixed(2), c.why, c.depth.slice(0, 26).join(' ')); };
  for (const T of [0.1, 0.45, 0.7, 1.2]) show('slash ' + T, attack(sideSlash(T)));
  for (const d of [1.45, 1.6]) show('thrust ' + d, attack(thrust, { dist: d, victim: [1, 0] }));
}
