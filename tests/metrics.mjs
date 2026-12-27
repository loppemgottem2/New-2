// Movement quality numbers: walking speed / drift / smoothness, sword tracking, push recovery.
import { makeWorld, finite, Fighter, V3 } from './harness.mjs';
import { SWORD_GEO, SWORD_GUARD } from '../js/fighter.js';
const dt = 1 / 60;
export function walkMetric(dir, seconds = 5) {
  const w = makeWorld(); w.arenaRadius = 100;
  const f = new Fighter(w, {}); f.opponent = { parts: { torso: { pos: new V3(0, 1, 5000) } } };
  let n = 0, tiltS = 0, tiltM = 0, ym = 9, yM = 0, x0, z0, falls = 0, was = false, jerk = 0, slip = 0; const pv = new V3();
  for (let i = 0; i < seconds * 60; i++) {
    f.input.mx = dir[0]; f.input.mz = dir[1]; f.update(dt); w.step(dt);
    if (f.fallen && !was) falls++; was = f.fallen;
    if (i === 60) { x0 = f.com.x; z0 = f.com.z; }
    if (i > 60) { n++; tiltS += f.tilt; tiltM = Math.max(tiltM, f.tilt); const y = f.parts.torso.pos.y; ym = Math.min(ym, y); yM = Math.max(yM, y); jerk += f.comVel.distTo(pv); for (const s of 'RL') { const b = f.parts['foot' + s]; if (b.grounded && f.gait.swing !== s) slip += Math.hypot(b.vel.x, b.vel.z) * dt; } }
    pv.copy(f.comVel);
  }
  const T = seconds - 1, vx = (f.com.x - x0) / T, vz = (f.com.z - z0) / T, L = Math.hypot(...dir);
  const along = (vx * dir[0] + vz * dir[1]) / L, side = Math.abs(vx * dir[1] - vz * dir[0]) / L;
  return { dir: dir.map((v) => +v.toFixed(1)).join(','), speed: +along.toFixed(2), drift: +side.toFixed(2), tiltAvg: +(tiltS / n).toFixed(2), tiltMax: +tiltM.toFixed(2), bob: +(yM - ym).toFixed(3), slip: +(slip / T).toFixed(2), steps: f.gait.stepCount, falls, ok: finite(f) };
}
export function pushMetric(J, ang, assist = true) {
  const w = makeWorld(); const f = new Fighter(w, {}); f.opponent = { parts: { torso: { pos: new V3(0, 1, 5000) } } };
  if (!assist) f._torsoAssist = () => {};
  let fell = false, steps0;
  for (let i = 0; i < 240; i++) {
    if (i === 40) { steps0 = f.gait.stepCount; f.parts.torso.vel.x += J * Math.sin(ang) / 32; f.parts.torso.vel.z += J * Math.cos(ang) / 32; }
    f.update(dt); w.step(dt); if (f.fallen) fell = true;
  }
  return { fell, steps: f.gait.stepCount - steps0 };
}
// speed of the tip through one swing: how many times it slows down and speeds up again on the way
export function flowMetric(from, to, thumb) {
  const w = makeWorld(), f = new Fighter(w, {}); f.opponent = { parts: { torso: { pos: new V3(0, 1.1, 1.6) }, head: { pos: new V3(0, 1.68, 1.6) } }, detached: {} };
  const T = new V3(0, SWORD_GEO.tipY, 0), tip = new V3(), v = new V3(), sp = []; let low = 9;
  for (let i = 0; i < 90; i++) {
    const u = Math.max(0, Math.min(1, (i / 60 - 0.85) / thumb)), s = i < 24 ? [0, 0.72] : [from[0] + (to[0] - from[0]) * u, from[1] + (to[1] - from[1]) * u];
    f.input.sx = s[0]; f.input.sy = s[1]; f.update(dt); w.step(dt); f.sword.localToWorld(T, tip); f.sword.pointVelocity(tip, v);
    if (i > 50) { sp.push(v.len()); low = Math.min(low, tip.y); }
  }
  let stalls = 0; for (let i = 1; i < sp.length - 1; i++) if (sp[i] < sp[i - 1] && sp[i] <= sp[i + 1] && Math.min(Math.max(...sp.slice(0, i)), Math.max(...sp.slice(i))) - sp[i] > 4) stalls++;
  return { peak: +Math.max(...sp).toFixed(1), stalls, lowestTip: +low.toFixed(2) };
}
export function swingMetric(from, to) {
  const w = makeWorld(); const f = new Fighter(w, {}); f.opponent = { parts: { torso: { pos: new V3(0, 1, 5000) } } };
  const tip = new V3(), v = new V3(), T = new V3(0, SWORD_GEO.tipY, 0); let peak = 0, t90 = -1, over = 0, jit = 0;
  const axis = new V3(), axis0 = new V3();
  for (let i = 0; i < 230; i++) {
    const s = i < 60 ? from : to; f.input.sx = s[0]; f.input.sy = s[1]; f.update(dt); w.step(dt);
    f.sword.localToWorld(T, tip); f.sword.pointVelocity(tip, v);
    axis.set(0, 1, 0).applyQuat(f.sword.q);
    if (i >= 60) { peak = Math.max(peak, v.len()); const e = Math.acos(Math.min(1, axis.dot(f.tipDir))); if (t90 < 0 && i > 65 && e < 0.12 && Math.hypot(f.aim.x - to[0], f.aim.y - to[1]) < 0.08) t90 = (i - 60) * dt; if (i > 170) jit = Math.max(jit, v.len()); if (i === 229) over = e; }
  }
  return { swing: from + '>' + to, peak: +peak.toFixed(1), settle: +t90.toFixed(2), restErr: +over.toFixed(2), restSpeed: +jit.toFixed(2), fell: f.fallen, steps: f.gait.stepCount };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  for (const a of [[0, 1], [0, -1], [1, 0], [-1, 0], [0.7, 0.7], [-0.7, -0.7], [0, 0.5]]) console.log(JSON.stringify(walkMetric(a)));
  for (const as of [true, false]) for (const J of [30, 60, 90, 120, 160, 200]) { let fell = 0, st = 0; for (let k = 0; k < 8; k++) { const r = pushMetric(J, k * Math.PI / 4, as); fell += r.fell; st += r.steps; } console.log('push', J, 'assist', as, 'fell', fell + '/8', 'steps', (st / 8).toFixed(1)); }
  const g = [SWORD_GUARD.x, SWORD_GUARD.y];
  for (const [a, b] of [[g, [1, 0]], [[1, 0], [-1, 0]], [[-1, 0], [1, 0]], [[0, 1], [0, -1]], [[0.7, 0.7], [-0.7, -0.7]], [g, [0, 0]], [[0, 0], g]]) console.log(JSON.stringify(swingMetric(a, b)));
}
