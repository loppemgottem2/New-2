// How hard is each bot level really? Plays single rounds between bots, and against stand-ins
// for human players of fixed skill.   node tests/ladder.mjs 10:5 7:6 novice:1 average:5 …  [rounds=16]
import { Match } from '../js/match.js';
import { Bot } from '../js/bot.js';
import { makeRng, V3 } from '../js/math.js';

// A person: sees things late, walks at you, swings big strokes or stabs at a steady rhythm,
// blocks now and then. It uses none of the bots' code or level settings.
const PEOPLE = {
  novice: { react: 0.45, gap: 1.3, block: 0.1, aim: 0.35, stroke: 0.3, stab: 0.15, spacing: 0 },
  average: { react: 0.3, gap: 0.75, block: 0.4, aim: 0.18, stroke: 0.18, stab: 0.25, spacing: 0.5 },
  expert: { react: 0.2, gap: 0.4, block: 0.7, aim: 0.08, stroke: 0.1, stab: 0.35, spacing: 1 },
};
class Person {
  constructor(kind, rng) { Object.assign(this, PEOPLE[kind]); this.rng = rng; this.t = 0; this.next = 0.8; this.past = []; this.plan = null; this.guardT = 0; this.side = 1; }
  update(dt, f, match) {
    const o = f.opponent, I = f.input, q = this.rng; this.t += dt;
    const tip = o.sword.localToWorld(new V3(0, 0.8, 0), new V3());
    this.past.push({ t: this.t, p: o.parts.torso.pos.clone(), tip, v: o.sword.pointVelocity(tip, new V3()) });
    while (this.past.length > 1 && this.past[1].t < this.t - this.react) this.past.shift();
    const s = this.past[0], me = f.parts.torso.pos, dx = s.p.x - me.x, dz = s.p.z - me.z, g = Math.hypot(dx, dz) || 1;
    const attacking = this.plan || this.next < 0.25;
    const want = !o.alive ? 0 : attacking ? 1.3 : 1.35 + 0.65 * this.spacing, k = Math.max(-1, Math.min(1, (g - want) * 4));
    I.mx = (dx / g) * k; I.mz = (dz / g) * k;
    let x = 0, y = 0.72;
    this.next -= dt; this.guardT -= dt;
    if (match.state === 'fight' && !f.fallen && this.next <= 0 && g < 1.65 && !this.plan) {
      const n = () => (q() - 0.5) * 2 * this.aim; this.side = q() < 0.5 ? -1 : 1;
      if (q() < this.stab) { const a = [n(), [0.02, 0.2, -0.15][Math.floor(q() * 3)] + n() * 0.5]; this.plan = { t: 0, a, b: a, wind: 0.1, end: 0.95 }; }
      else { const h = 0.1 + n(), over = q() < 0.3; this.plan = over ? { t: 0, a: [n() * 0.4, 0.98], b: [n(), -0.6], wind: 0.45, end: 1.05 } : { t: 0, a: [0.95 * this.side, h + 0.15], b: [-0.95 * this.side, h], wind: 0.45, end: 1.05 }; }
    }
    if (this.plan) {
      const p = this.plan; p.t += dt; const u = Math.max(0, Math.min(1, (p.t - p.wind) / this.stroke));
      x = p.a[0] + (p.b[0] - p.a[0]) * u; y = p.a[1] + (p.b[1] - p.a[1]) * u;
      if (p.t > p.end) { this.plan = null; this.next = this.gap * (0.7 + 0.6 * q()); }
    } else if (o.alive) {
      const rx = s.tip.x - me.x, rz = s.tip.z - me.z, close = Math.hypot(rx, rz) < 1.5;
      if (close && s.v.len() > 5 && this.guardT <= 0) { this.guardT = 0.5; this.hold = q() < this.block; this.gx = Math.max(-0.8, Math.min(0.8, ((-dz * rx + dx * rz) / g) * 1.5)); this.gy = s.tip.y > me.y + 0.3 ? 0.5 : 0.35; }
      if (this.guardT > 0 && this.hold) { x = this.gx; y = this.gy; }
    }
    const l = Math.max(1, Math.hypot(x, y)); I.sx = x / l; I.sy = y / l;
  }
}
// Someone who only walks at you and spams: circles of one size ("c0.3"), or flat full strokes
// from side to side without ever stopping ("strokes") or up and down ("chops").
class Spammer {
  constructor(size, rng, down) { this.size = size; this.down = down; this.rng = rng; this.a = rng() * 6.28; this.n = 0; }
  update(dt, f, match) {
    const o = f.opponent.parts.torso.pos, p = f.parts.torso.pos, dx = o.x - p.x, dz = o.z - p.z, g = Math.hypot(dx, dz) || 1, q = this.rng, I = f.input;
    const k = g > 1.3 ? 1 : g < 1 ? -0.4 : 0; I.mx = (dx / g) * k; I.mz = (dz / g) * k;
    if ((this.n -= dt) < 0) { this.n = 1.5 + 2 * q(); this.hz = 1 + 2.5 * q(); this.way = q() < 0.5 ? 1 : -1; this.c = [(q() - 0.5) * 0.7, -0.2 + 0.8 * q()]; }
    if (match.state === 'fight') this.a += dt * (this.size ? this.hz * this.way : 1.1) * 6.283;
    const x = this.size ? this.c[0] + this.size * Math.sin(this.a) : 0.95 * Math.sign(Math.sin(this.a)), y = this.size ? this.c[1] + this.size * Math.cos(this.a) : 0.15, l = Math.max(1, Math.hypot(x, y));
    I.sx = x / l; I.sy = y / l;
    if (this.down) { I.sx = 0; I.sy = 0.95 * Math.sign(Math.sin(this.a)); }
  }
}
const player = (n, rng) => (PEOPLE[n] ? new Person(n, rng) : /^c\d|^strokes|^chops/.test(n) ? new Spammer(n[1] > '9' ? 0 : +n.slice(1), rng, n === 'chops') : new Bot(+n, rng));
export function rounds(a, b, n = 16, seed0 = 1) {
  const r = { a: 0, b: 0, draw: 0, secs: 0, stuck: 0 };
  for (let s = 0; s < n; s++) {
    const rng = makeRng((seed0 + s) * 101), flip = s % 2, m = new Match(), P = [player(a, rng), player(b, rng)];
    m.controllers = flip ? [P[1], P[0]] : P;
    let t = 0; for (; t < 75 && m.scores[0] + m.scores[1] === 0 && m.round < 2; t += 1 / 60) { m.step(1 / 60); m.combat.events.length = 0; m.events.length = 0; }
    const w = m.scores[0] ? 0 : m.scores[1] ? 1 : -1; r.secs += t / n;
    if (w < 0) { r.draw++; if (t >= 75) r.stuck++; } else if ((w === 1) === !!flip) r.a++; else r.b++;
  }
  r.share = (r.a + r.draw / 2) / n;
  return r;
}
if (import.meta.url === `file://${process.argv[1]}`) {
  const n = +(process.argv.find((x) => x.startsWith('rounds=')) || '=16').split('=')[1];
  for (const p of process.argv.slice(2).filter((x) => x.includes(':'))) {
    const [a, b] = p.split(':'), r = rounds(a, b, n);
    console.log(`${p.padEnd(11)} ${a} wins ${String(Math.round(r.share * 100)).padStart(3)}%  (${r.a}-${r.b}, ${r.draw} draws, ${r.stuck} unfinished)  ${r.secs.toFixed(0)} s/round`);
  }
}
