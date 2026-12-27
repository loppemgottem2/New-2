// Does damage follow the real speed of the blade? Compares lazy stick wiggling with full swings.
import { makeWorld, finite, Fighter, V3 } from './harness.mjs';
import { Combat } from '../js/combat.js';
import { SWORD_GEO } from '../js/fighter.js';
import { World } from '../js/physics.js';
const TAU = Math.PI * 2, tri = (u) => (u % 1 < 0.5 ? 1 - 4 * (u % 1) : 4 * (u % 1) - 3);
export const STYLES = {
  'small circles': (t) => [0.3 * Math.sin(t * TAU * 3), 0.1 + 0.3 * Math.cos(t * TAU * 3)],
  'tiny circles': (t) => [0.15 * Math.sin(t * TAU * 4), 0.1 + 0.15 * Math.cos(t * TAU * 4)],
  'small wiggle': (t) => [0.3 * Math.sin(t * TAU * 3), 0.1],
  'medium strokes': (t) => [t % 1.1 < 0.55 ? 0.55 : -0.55, 0.1],
  'full strokes': (t) => [t % 1.6 < 0.8 ? 1 : -1, 0.1],
  'big circles': (t) => [Math.sin(t * TAU * 1.5), Math.cos(t * TAU * 1.5)],
  thrusts: (t) => (t % 1.6 < 0.8 ? [0, 0.45] : [0, 0.02]),
  chops: (t) => (t % 1.6 < 0.9 ? [0.05, 1] : [0, -0.7]),
};
export function trial(style, { seconds = 6, dist = 1.4, victim = [1, -0.5], walk = 0.35, from = dist } = {}) {
  const w = makeWorld(), A = new Fighter(w, { z: -from / 2 }), B = new Fighter(w, { z: from / 2, yaw: Math.PI });
  A.opponent = B; B.opponent = A; const cm = new Combat(w, [A, B]);
  const hits = []; let peak = 0, kill = 0, ok = true; const tip = new V3(), v = new V3(), T = new V3(0, SWORD_GEO.tipY, 0);
  const start = cm._start.bind(cm);
  cm._start = (c, ...a) => { hits.push({ c, v: a[0] }); start(c, ...a); };
  for (let i = 0; i < seconds * 60; i++) {
    [A.input.sx, A.input.sy] = style(i / 60); [B.input.sx, B.input.sy] = victim;
    A.input.mz = B.parts.torso.pos.distTo(A.parts.torso.pos) > dist ? walk : 0;
    A.update(1 / 60); B.update(1 / 60); w.step(1 / 60); cm.update(1 / 60); cm.events.length = 0;
    A.sword.localToWorld(T, tip); A.sword.pointVelocity(tip, v); peak = Math.max(peak, v.len());
    if (!B.alive && !kill) kill = i / 60; ok = ok && finite(A) && finite(B);
  }
  const mean = (f) => (hits.length ? hits.reduce((s, h) => s + f(h), 0) / hits.length : 0);
  return { peak: +peak.toFixed(1), hits: hits.length, biteSpeed: +mean((h) => h.v).toFixed(1), depth: +mean((h) => h.c.frac).toFixed(2), hpLost: +(100 - Math.max(0, B.hp - B.bleedPending)).toFixed(0), killedAt: +kill.toFixed(1), off: Object.values(B.detached).filter(Boolean).length, fell: A.fallen, ok, list: hits };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [vn, vic] of [['open', [1, -0.5]], ['guard', [0, 0.72]]]) for (const [n, s] of Object.entries(STYLES)) { const { list, ...r } = trial(s, { victim: vic }); console.log(vn.padEnd(6), n.padEnd(15), JSON.stringify(r)); if (process.argv[2]) console.log('   ', list.map((h) => `${h.c.type[1]}${h.c.limb} ${h.v.toFixed(1)}m/s>${h.c.frac.toFixed(2)}`).join('  ')); }
}
