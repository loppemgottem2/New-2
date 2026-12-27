// =====================================================================
//  BOT.JS — computer opponents, level 1 (clumsy) .. 10 (deadly).
//
//  Bots play by the same rules as people: every frame they only set the
//  two joysticks (move + sword), with the same body and the same sword.
//  They see everything with a reaction delay. All levels think the same
//  way; what differs (CONFIG.BOT) is how fast they notice things, how
//  steady their thumb is, how fast they swipe, how long they dither
//  between attacks, and how often they do the clever thing:
//    - strike while the opponent's blade is out of the way
//    - pick the attack his blade doesn't cover, and aim it at the neck
//    - put the blade in the way of a cut, or stab first
//    - hit back at once, and not stay stretched out after an attack
//  tests/ladder.mjs measures how hard each level really is.
// =====================================================================
import { V3, clamp, lerp } from './math.js';
import { SWORD_GEO, SWORD_GUARD } from './fighter.js';
import { CONFIG } from './config.js';

const SLASH_RANGE = 1.42, STAB_RANGE = 1.72; // m between the chests at which an attack can start

export class Bot {
  constructor(level = 5, rng = Math.random) {
    this.rng = rng;
    this.setLevel(level);
    this.time = 0;
    this.history = [];
    this.plan = null;
    this.wait = 0.5 + rng() * 0.6;  // s until he wants to attack again
    this.defend = null; this.watchT = 0;
    this.strafe = 0; this.strafeT = 0;
    this.noise = { x: 0, y: 0, t: 0 };
  }

  setLevel(level) {
    this.level = clamp(Math.round(level), 1, 10);
    const at = (this.level - 1) / 9 * 3, i = Math.min(2, Math.floor(at)); // 4 columns: level 1, 4, 7, 10
    for (const [k, v] of Object.entries(CONFIG.BOT)) this[k.toLowerCase()] = lerp(v[i], v[i + 1], i === 2 ? (at - i) ** 1.6 : at - i); // the last steps are the biggest
  }

  // what the bot sees: the state some reaction time ago
  _perceive(o) {
    const tip = o.sword.localToWorld(new V3(0, SWORD_GEO.tipY, 0), new V3()), hilt = o.sword.localToWorld(SWORD_GEO.gripCenter, new V3());
    this.history.push({ t: this.time, pos: o.parts.torso.pos.clone(), vel: o.comVel.clone(), tip, hilt, tipVel: o.sword.pointVelocity(tip, new V3()), alive: o.alive, armed: o.swordHeld, fallen: o.fallen });
    while (this.history.length > 2 && this.history[1].t <= this.time - this.reaction) this.history.shift();
    return this.history[0];
  }

  update(dt, f, match) {
    this.time += dt;
    const inp = f.input, rnd = this.rng;
    if (!f.alive) { inp.mx = inp.mz = 0; inp.sx = SWORD_GUARD.x; inp.sy = SWORD_GUARD.y; return; }
    const seen = this._perceive(f.opponent), me = f.parts.torso.pos;
    const fwd = new V3(seen.pos.x - me.x, 0, seen.pos.z - me.z), dist = fwd.len();
    if (dist > 1e-4) fwd.scale(1 / dist); else fwd.set(0, 0, 1);
    const right = new V3(-fwd.z, 0, fwd.x);
    const fighting = match.state === 'fight', threat = seen.alive && seen.armed && !seen.fallen;

    // his blade: is it between us, and is it coming at me?
    const rel = new V3().subVectors(seen.tip, me), tipFar = rel.len(), speed = seen.tipVel.len();
    const closing = -seen.tipVel.dot(rel) / Math.max(0.2, tipFar);
    const blade = new V3().subVectors(seen.tip, seen.hilt).normalize();
    const inLine = -blade.dot(fwd);                       // 1 = pointing at me, < 0 = wound up behind him
    const open = !threat || inLine < 0.15 || (speed > 5 && closing < -1);

    // ---------------- defence, once per attack: he sees the wind-up (or, slower, the blade coming)
    const wound = threat && fighting && inLine < 0.15 && dist < 2, coming = threat && fighting && tipFar < 1.7 && speed > 4 && closing > 0.8;
    this.watchT -= dt;
    if (!wound && !coming) this.answered = false;
    else if (!this.answered && this.watchT <= 0 && !(this.plan && this.plan.t > this.plan.commit * 0.5)) {
      this.answered = true; this.watchT = 0.3;
      if (rnd() < this.block) {
        const side = rel.dot(right), above = Math.abs(side) < 0.4;
        // a cut from the side is stopped by a blade leaning a little toward it; one from above
        // goes past any guard: stab first, or get out from under it
        if (!above) { this.plan = null; this.defend = { t: 0.7, back: false, x: 0.3 * Math.sign(side), y: 0.33 }; }
        else if (dist < STAB_RANGE && f.swordHeld && !f.fallen && f.power > 0.4 && rnd() < this.stopthrust) { this.defend = null; this._choosePlan(f, seen, dist, open, rel, right, 'stabChest'); }
        else { this.plan = null; this.defend = { t: 0.5, back: rnd() < this.footwork, x: 0.1, y: 0.6 }; }
      }
    }
    // his swing is over (it was stopped or went past): stop guarding
    if (this.defend) { if (coming) this.defend.met = true; else if (this.defend.met && (speed < 3 || closing < 0) && rnd() < this.counter) this.defend.t = 0; }
    if (this.defend && (this.defend.t -= dt) <= 0) {
      // he has just swung and missed or been stopped: hit back at once
      if (rnd() < this.counter) this.wait = 0;
      this.defend = null;
    }

    // ---------------- attack
    this.wait -= dt;
    // a clever bot goes the moment it sees an opening instead of waiting for its next turn
    if (open && threat && dist < STAB_RANGE + 0.1 && this.wait > 0.05 && rnd() < this.counter * dt * 9) this.wait = 0;
    const ready = fighting && seen.alive && f.swordHeld && !f.fallen && !this.defend && !this.plan;
    if (ready && this.wait <= 0 && f.power > this.pace) this._choosePlan(f, seen, dist, open, rel, right);

    // ---------------- footwork
    let want; // the distance he wants to be at
    if (!seen.alive || match.state !== 'fight') want = Math.max(2.2, Math.min(dist, 2.8));
    else if (this.defend) want = this.defend.back ? 2.3 : dist;
    else if (this.plan) want = this.plan.stab ? 1.35 : 1.12;
    else if (this.wait < 0.3 || !threat) want = 1.3;
    else want = lerp(1.35, 1.9, this.footwork); // wait outside his reach
    let go = clamp((dist - want) * 4, -1, 1); if (Math.abs(go) < 0.12) go = 0;
    this.strafeT -= dt;
    if (this.strafeT <= 0) { this.strafe = rnd() < 0.5 * this.footwork ? (rnd() < 0.5 ? -0.45 : 0.45) : 0; this.strafeT = 0.8 + rnd() * 1.4; }
    const mv = new V3().addScaled(fwd, go).addScaled(right, this.plan || this.defend || dist > 2.6 ? 0 : this.strafe);
    const rr = Math.hypot(me.x, me.z); // stay away from the edge
    if (rr > CONFIG.PHYSICS.WALL_RADIUS - 1.6) { mv.x -= (me.x / rr) * 1.2; mv.z -= (me.z / rr) * 1.2; }
    if (f.fallen || match.state === 'intro') mv.set(0, 0, 0);
    const ml = mv.len(); if (ml > 1) mv.scale(1 / ml);
    inp.mx = mv.x; inp.mz = mv.z;

    // ---------------- sword stick
    let sx = SWORD_GUARD.x, sy = SWORD_GUARD.y;
    if (this.plan) {
      const P = this.plan, p = P.pts; P.t += dt;
      let k = 0; while (k < p.length - 1 && p[k + 1][0] < P.t) k++;
      if (k >= p.length - 1) { this.plan = null; this.wait = this.pause * (0.7 + 0.6 * rnd()); }
      else {
        const a = p[k], b = p[k + 1], u = clamp((P.t - a[0]) / Math.max(1e-4, b[0] - a[0]), 0, 1);
        sx = a[1] + (b[1] - a[1]) * u; sy = a[2] + (b[2] - a[2]) * u;
      }
    } else if (this.defend) { sx = this.defend.x; sy = this.defend.y; }
    // unsteady thumb (wanders slowly)
    const n = this.noise; n.t -= dt;
    if (n.t <= 0) { n.x = (rnd() - 0.5) * this.shake; n.y = (rnd() - 0.5) * this.shake; n.t = 0.5 + rnd() * 0.6; }
    sx += n.x; sy += n.y;
    const r = Math.max(1, Math.hypot(sx, sy)); inp.sx = sx / r; inp.sy = sy / r;
  }

  _choosePlan(f, seen, dist, open, rel, right, only = null) {
    const rnd = this.rng, stabs = ['stabChest', 'stabHead', 'stabBelly'], cuts = ['slashR', 'slashL', 'chop', 'diagR', 'diagL', 'lowR', 'lowL'];
    const canCut = dist < SLASH_RANGE + 0.15, canStab = dist < STAB_RANGE;
    if (!canStab) return;                    // keep walking in
    const clever = rnd() < this.cunning, near = dist < 1.35;
    let kind;
    if (only) kind = only;
    else if (clever) {
      if (seen.fallen) kind = rnd() < 0.5 ? 'stabChest' : 'chop';
      else if (!canCut) kind = open && rnd() < 0.6 ? 'stabHead' : rnd() < 0.6 ? 'stabChest' : 'stabBelly';
      else if (open) kind = (near ? ['slashR', 'slashL', 'chop', 'chop', 'chop', 'stabHead', 'stabHead'] : ['stabHead', 'stabHead', 'stabHead', 'stabHead', 'stabChest', 'chop', 'chop'])[Math.floor(rnd() * 7)];
      else {
        // come from the side his blade isn't on
        const s = seen.tip.clone().sub(seen.pos).dot(right), free = s > 0.08 ? 'L' : s < -0.08 ? 'R' : rnd() < 0.5 ? 'R' : 'L';
        const pool = near ? ['slash' + free, 'chop', 'chop', 'chop', 'stabHead', 'stabHead'] : ['stabHead', 'stabHead', 'stabChest', 'chop'];
        kind = pool[Math.floor(rnd() * pool.length)];
      }
    } else {
      if (!canCut && rnd() < 0.8) return;
      const pool = rnd() < 0.25 ? stabs : cuts; kind = pool[Math.floor(rnd() * pool.length)];
    }
    const S = this.stroke, W = this.windup, H = this.linger, stab = kind.startsWith('stab');
    // stick paths in the half-dome map (see fighter.js): x = right, y = up, middle = at the opponent
    const path = (...wp) => { const pts = [[0, f.input.sx, f.input.sy]]; let t = 0; for (const [d, x, y] of wp) { t += d; pts.push([t, x, y]); } return pts; };
    const across = (dir, y, top = 0.15) => path([0.12, dir * 0.95, y + top], [W - 0.12, dir * 0.95, y + top], [S, -dir * 0.95, y], [H, -dir * 0.95, y], [0.12, 0, 0.72]);
    const thrust = (y) => path([0.08 + S * 0.4, 0, y], [0.55 + H, 0, y], [0.12, 0, 0.72]); // rest the thumb: he draws back, lines up, lunges
    const dir = kind.endsWith('R') ? 1 : -1;
    const pts = kind === 'stabChest' ? thrust(0.02) : kind === 'stabHead' ? thrust(0.22) : kind === 'stabBelly' ? thrust(-0.16)
      : kind === 'chop' ? path([0.12, 0.05, 0.98], [W - 0.12, 0.05, 0.98], [S, 0, -0.6], [H, 0, -0.6], [0.15, 0, 0.72])
        : kind.startsWith('diag') ? path([0.12, dir * 0.7, 0.68], [W - 0.12, dir * 0.7, 0.68], [S, -dir * 0.65, -0.6], [H, -dir * 0.65, -0.6], [0.15, 0, 0.72])
          : across(dir, kind.startsWith('low') ? -0.42 : clever ? 0.24 : rnd() < 0.5 ? 0.1 : -0.1); // who knows how goes for the neck
    this.plan = { kind, stab, pts, t: 0, commit: stab ? 0.2 : W * 0.75 };
  }
}
