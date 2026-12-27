// Is spamming the sword in circles any good? Every size, speed and place on the stick, at three
// distances, against someone who holds his sword up, holds it aside, or stands with it low.
//   node tests/circles.mjs [part/parts]
import { trial } from './power.mjs';
const TAU = Math.PI * 2;
export const SIZES = [0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.65, 0.8, 1], SPEEDS = [1, 1.5, 2, 3, 4.5];
const PLACES = { middle: [0, 0.1], high: [0, 0.45], guard: [0, 0.72], right: [0.5, 0.1], left: [-0.5, 0.1], low: [0, -0.4] };
const VICTIMS = [[0, 0.72], [1, -0.5], [0, -0.5]];
// circling starts out of reach and he then walks in, so only the circles themselves can hit
export function circle(size, hz, [cx, cy], dist, victim, way = 1, seconds = 6) {
  return trial((t) => { const a = t * TAU * hz * way, x = cx + size * Math.sin(a), y = cy + size * Math.cos(a), l = Math.max(1, Math.hypot(x, y)); return [x / l, y / l]; }, { victim, dist, from: 2.6, walk: 0.8, seconds: seconds + 1.5 });
}
export function row(size, hz, full = true) {
  const out = []; let worst = { hp: -1 };
  for (const [place, c] of Object.entries(PLACES)) for (const dist of full ? [1, 1.25, 1.5] : [1.2]) for (const v of full ? VICTIMS : VICTIMS.slice(0, 2)) {
    const r = circle(size, hz, c, dist, v, out.length % 2 ? 1 : -1); out.push(r.hpLost);
    if (r.hpLost > worst.hp) worst = { hp: r.hpLost, place, dist, bite: Math.max(0, ...r.list.map((h) => h.v)) };
  }
  return { size, hz, mean: out.reduce((a, b) => a + b, 0) / out.length, kills: out.filter((x) => x >= 100).length, n: out.length, worst };
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const [i, n] = (process.argv[2] || '0/1').split('/').map(Number); let k = 0;
  for (const size of SIZES) for (const hz of SPEEDS) if (k++ % n === i) { const r = row(size, hz); console.log(`size ${String(size).padEnd(4)} ${String(hz).padEnd(3)}/s  mean ${r.mean.toFixed(0).padStart(3)} hp in 6 s  kills ${r.kills}/${r.n}  worst ${r.worst.hp} (${r.worst.place}, ${r.worst.dist} m, ${r.worst.bite.toFixed(0)} m/s)`); }
}
