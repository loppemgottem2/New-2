// =====================================================================
//  COMBAT.JS — cutting, stabbing, damage and bleeding.
//
//  A wound is a track the blade is caught in:
//    1. BITE   The edge (or the tip) hits a limb fast enough. Collision
//              between that sword and that limb is switched off, and the
//              blade is held in one fixed plane (slash) or on one fixed
//              line (stab), stored relative to the limb.
//    2. IN     The blade arrives with the kinetic energy of its real speed
//              at that spot (1/2 m v^2) and flesh uses it up: every
//              centimetre costs energy and slows the blade down. Twice the
//              speed = four times as deep. The thumb and the arms can't
//              push it any further. Damage and bleeding grow faster and
//              faster with depth.
//    3. OUT    When the energy is used up it slides back out along
//              the same plane / line. Nothing new gets hurt on the way.
//    4. FREE   Once the blade has left the limb, collision comes back.
//  Cut all the way through and the limb comes off (stump and limb both
//  bleed). A stab right through a limb disables it; a stab to the head
//  or heart kills.
// =====================================================================
import { V3, Quat, quatToRotVec, clamp, lerp, closestSegSeg } from './math.js';
import { World, applyLinear, applyAngular, applyVelImpulse, genInvMassPos } from './physics.js';
import { LIMB_INFO, SWORD_GEO } from './fighter.js';
import { CONFIG } from './config.js';

const _a = new V3(), _b = new V3(), _c = new V3(), _d = new V3(), _e = new V3(), _q = new Quat(), _q2 = new Quat();
const _c1 = new V3(), _c2 = new V3(), _v1 = new V3(), _v2 = new V3(), _r1 = new V3(), _r2 = new V3(), _n = new V3(), _pi = new V3();

// Per limb kind. hp / limb / bleed: total effect of a cut all the way through (bleed in hp/s).
// cut / stab: newtons of resistance against the edge / the tip (= joules per metre of depth).
const KIND = {
  torso: { hp: 85, limb: 125, bleed: 7.5, cut: 1000, stabHp: 60, stab: 250 },
  head:  { hp: 130, limb: 170, bleed: 7.0, cut: 640, stabHp: 260, stab: 330 },
  arm:   { hp: 20, limb: 120, bleed: 3.0, cut: 640, stabHp: 14, stab: 220 },
  hand:  { hp: 9, limb: 130, bleed: 1.8, cut: 420, stabHp: 8, stab: 200 },
  leg:   { hp: 24, limb: 120, bleed: 3.6, cut: 900, stabHp: 18, stab: 260 },
  foot:  { hp: 9, limb: 130, bleed: 1.8, cut: 640, stabHp: 7, stab: 200 },
};
const STUMP_BLEED = { head: 0, arm: 3.2, hand: 1.7, leg: 4.2, foot: 1.8 };
const HURT_CURVE = 1.4, BLEED_CURVE = 1.7; // damage ~ depth^1.4, bleeding ~ depth^1.7
// heart: torso local position (character's left = +x local), radius
const HEART = new V3(0.03, 0.08, 0.02), HEART_R = 0.06;
const VITAL_R = 0.17, VITAL_MORE = 2.5; // a stab this near the heart (lungs, big vessels) hurts up to 3.5x as much

// Push two bodies apart/together along dir so their relative speed there moves toward
// `want`, using at most `force` newtons.
function driveSpeed(S, B, at, dir, speed, want, force, h) {
  _r1.subVectors(at, S.pos); _r2.subVectors(at, B.pos);
  const w = genInvMassPos(S, _r1, dir) + genInvMassPos(B, _r2, dir);
  const J = clamp((want - speed) / w, -force * h, force * h);
  applyVelImpulse(S, B, _r1, _r2, _pi.copy(dir).scale(J));
}

// ---------------------------------------------------------------------
//  Common part of both kinds of wound
// ---------------------------------------------------------------------
class Cut {
  constructor(cm, type, sword, body, entry) {
    this.cm = cm; this.type = type; this.sword = sword; this.body = body;
    this.attacker = sword.owner; this.victim = body.owner; this.limb = body.limb;
    this.kind = LIMB_INFO[this.limb].kind;
    this.r = body.capsules[0].r;
    this.entryL = body.worldToLocal(entry, new V3());
    this.entryWorld = entry.clone();
    this.phase = 'in';     // 'in' -> 'out'
    this.depth = 0;        // m, now
    this.progress = 0;     // m, deepest so far
    this.frac = 0;         // deepest so far as a fraction of the limb thickness
    this.speed = 0;        // how fast it is going deeper
    this.power = null;     // {E}: joules left in this swing, shared by everything it is cutting
    this.share = 1;        // speed at this spot of the blade compared to where the swing first bit
    this.bite = 0;         // m/s the blade really had when it hit
    this.err = 0;          // how far the blade has been wrenched off its track
    this.age = 0; this.slow = 0; this.done = false; this.wound = null;
  }
  // One physics substep of the blade going deeper. It moves as fast as the energy that is
  // left is good for, and the flesh takes `newtons` of it over the distance it really moved.
  _plough(B, at, dir, speed, newtons, mass, h) {
    const v = this.share * Math.sqrt((2 * this.power.E) / mass);
    driveSpeed(this.sword, B, at, dir, speed, v, v < speed ? CONFIG.COMBAT.HOLD_FORCE * 4 : CONFIG.COMBAT.CARRY_FORCE, h);
    if (speed > 0) this.power.E = Math.max(0, this.power.E - newtons * Math.min(v, speed) * h);
  }
  pullOut() { if (this.phase === 'in') this.phase = 'out'; }
  finish(why) { this.done = true; this.why = why; }
  // shared bookkeeping once depth and speed are known
  _advance(dt, frac) {
    const CC = CONFIG.COMBAT;
    this.age += dt;
    this.body.localToWorld(this.entryL, this.entryWorld);
    if (this.phase === 'in') {
      if (frac > this.frac) { const from = this.frac; this.frac = Math.min(1, frac); this.cm.hurt(this, from, this.frac); }
      this.progress = Math.max(this.progress, this.depth);
      if (this.speed < CC.STUCK_SPEED) this.slow += dt; else this.slow = 0;
      if (this.slow > CC.STUCK_TIME || this.power.E <= 0) this.pullOut();
    }
    if (this.victim.detached[this.limb] || !this.attacker.swordHeld) return this.finish('gone');
    if (this.depth < (this.phase === 'out' ? -0.005 : -0.03)) return this.finish('out');
    if (this.err > 0.09) return this.finish('torn');
  }
}

// ---------------------------------------------------------------------
class SlashCut extends Cut {
  constructor(cm, sword, body, contactBlade, contactLimb, edgeSign) {
    super(cm, 'slash', sword, body, contactBlade);
    // the cutting plane = the plane of the blade when it bit, remembered in the limb frame
    this.nL = _a.set(1, 0, 0).applyQuat(sword.q).clone().applyQuatInv(body.q);
    this.swordPt = sword.worldToLocal(contactBlade, new V3());
    this.edgeSign = edgeSign;
    this.mass = CONFIG.COMBAT.SLASH_MASS; // kg of blade, arms and body behind this swing
    // cutting direction: across the limb, in that plane, the way the edge is moving
    const axis = new V3().subVectors(body.capsules[0].wb, body.capsules[0].wa);
    const n = _a.set(1, 0, 0).applyQuat(sword.q);
    const u = new V3(0, 0, edgeSign).applyQuat(sword.q);
    if (axis.lenSq() > 1e-8) {
      axis.normalize();
      u.addScaled(axis, -u.dot(axis));
      if (u.lenSq() < 0.05) { u.subVectors(contactLimb, contactBlade); u.addScaled(axis, -u.dot(axis)); }
    }
    if (u.lenSq() < 1e-8) u.copy(n);
    this.startRaw = _d.subVectors(contactBlade, contactLimb).dot(u.normalize()) + this.r;
    // the top of the skull is much harder than the neck and the face
    this.hard = this.kind === 'head' ? 1 + CONFIG.COMBAT.SKULL * Math.max(0, -u.y) : 1;
    this.uL = u.applyQuatInv(body.q).clone();
  }
  solvePos(h) {
    const S = this.sword, Bd = this.body, CC = CONFIG.COMBAT;
    const p = _c1.copy(this.swordPt).applyQuat(S.q).add(S.pos);
    const n = _n.copy(this.nL).applyQuat(Bd.q);
    const q = _c2.copy(this.entryL).applyQuat(Bd.q).add(Bd.pos);
    const C = _d.subVectors(p, q).dot(n);
    this.err = Math.abs(C);
    _r1.subVectors(p, Bd.pos); _r2.subVectors(p, S.pos);
    applyLinear(Bd, S, _r1, _r2, n, C, 1e-6, h, CC.HOLD_FORCE * h * h);
    // keep the flat of the blade in the plane
    const x = _e.set(1, 0, 0).applyQuat(S.q);
    if (x.dot(n) < 0) x.scale(-1);
    const rv = _d.crossVectors(x, n);
    applyAngular(S, Bd, rv.x, rv.y, rv.z, 1e-5, h, CC.HOLD_TORQUE * h * h);
  }
  solveVel(h) {
    const S = this.sword, Bd = this.body, CC = CONFIG.COMBAT;
    const blade = S.capsules[0], lc = Bd.capsules[0];
    closestSegSeg(blade.wa, blade.wb, lc.wa, lc.wb, _c1, _c2);
    const u = _e.copy(this.uL).applyQuat(Bd.q);
    S.pointVelocity(_c1, _v1); Bd.pointVelocity(_c1, _v2); _v1.sub(_v2);
    const into = _v1.dot(u); this.speedNow = into;
    if (this.phase === 'out') driveSpeed(S, Bd, _c1, u, into, Math.min(into, -CC.OUT_SPEED), CC.OUT_FORCE, h);
    else this._plough(Bd, _c1, u, into, KIND[this.kind].cut * this.hard * (0.3 + 0.7 * (this.cover ?? 1)), this.mass, h);
    // drawing the blade lengthwise through the wound rubs a little
    const y = _d.set(0, 1, 0).applyQuat(S.q);
    driveSpeed(S, Bd, _c1, y, _v1.dot(y), 0, 40, h);
  }
  update(dt) {
    const S = this.sword, Bd = this.body, CC = CONFIG.COMBAT;
    const blade = S.capsules[0], lc = Bd.capsules[0];
    closestSegSeg(blade.wa, blade.wb, lc.wa, lc.wb, _c1, _c2);
    const u = _e.copy(this.uL).applyQuat(Bd.q);
    const off = _d.subVectors(_c1, _c2);
    // counted from where the edge really went in, not from the skin line it may already be behind
    const raw = off.dot(u) + this.r;
    if (this.raw0 === undefined) this.raw0 = clamp(this.startRaw, 0, 2 * this.r);
    this.depth = raw - this.raw0;
    S.pointVelocity(_c1, _v1); Bd.pointVelocity(_c1, _v2);
    this.speed = _v1.sub(_v2).dot(u);
    // how much of the limb's width the blade covers (a cut with just the tip is a gash, not a chop)
    const y = _a.set(0, 1, 0).applyQuat(S.q);
    this.cover = clamp((_b.subVectors(blade.wb, _c2).dot(y) + this.r) / (2 * this.r), 0, 1);
    this._advance(dt, (this.depth / (2 * this.r)) * this.cover);
    if (this.done) return;
    if (this.kind === 'torso') { if (this.frac >= CC.TORSO_FATAL) this.cm.fatalTorso(this); }
    else if (this.frac >= CC.SEVER_DEPTH) { this.cm.sever(this.victim, this.limb); return this.finish('sever'); }
    // the edge has come out of the far side or slipped off the end of the limb
    if (raw > 2 * this.r + SWORD_GEO.bladeR || _c1.distTo(_c2) > this.r + SWORD_GEO.bladeR + 0.03) this.finish('past');
  }
}

// ---------------------------------------------------------------------
class StabCut extends Cut {
  constructor(cm, sword, body, tipWorld) {
    super(cm, 'stab', sword, body, tipWorld);
    this.qRel = body.q.clone().conjugate().multiply(sword.q);
    this.tipLocal = new V3(0, SWORD_GEO.tipY - 0.01, 0);
    this.through = false;
  }
  solvePos(h) {
    const S = this.sword, Bd = this.body, CC = CONFIG.COMBAT;
    // the blade keeps the angle it went in with
    _q.copy(Bd.q).multiply(this.qRel);
    _q2.copy(S.q).conjugate(); _q.multiply(_q2);
    const rv = quatToRotVec(_q, _d);
    applyAngular(S, Bd, rv.x, rv.y, rv.z, 2e-5, h, CC.HOLD_TORQUE * h * h);
    // and its line keeps running through the entry point
    const T = _c1.copy(this.tipLocal).applyQuat(S.q).add(S.pos);
    const a = _e.set(0, 1, 0).applyQuat(S.q);
    const E = _c2.copy(this.entryL).applyQuat(Bd.q).add(Bd.pos);
    const c = _a.copy(T).addScaled(a, _b.subVectors(E, T).dot(a));
    const err = _b.subVectors(E, c);
    const el = err.len(); this.err = el;
    if (el > 1e-7) {
      err.scale(1 / el);
      _r1.subVectors(c, S.pos); _r2.subVectors(E, Bd.pos);
      applyLinear(S, Bd, _r1, _r2, err, el, 1e-6, h, CC.HOLD_FORCE * h * h);
    }
  }
  solveVel(h) {
    const S = this.sword, Bd = this.body, CC = CONFIG.COMBAT;
    const T = _c1.copy(this.tipLocal).applyQuat(S.q).add(S.pos);
    const a = _e.set(0, 1, 0).applyQuat(S.q);
    S.pointVelocity(T, _v1); Bd.pointVelocity(T, _v2);
    const along = _v1.sub(_v2).dot(a);
    if (this.phase === 'out') driveSpeed(S, Bd, T, a, along, Math.min(along, -CC.OUT_SPEED_STAB), CC.OUT_FORCE, h);
    else this._plough(Bd, T, a, along, KIND[this.kind].stab - CC.STAB_PUSH * this.attacker.reachOut, CC.STAB_MASS, h);
  }
  update(dt) {
    const S = this.sword, Bd = this.body;
    const T = _c1.copy(this.tipLocal).applyQuat(S.q).add(S.pos);
    const a = _e.set(0, 1, 0).applyQuat(S.q);
    const E = _c2.copy(this.entryL).applyQuat(Bd.q).add(Bd.pos);
    this.depth = _d.subVectors(T, E).dot(a);
    S.pointVelocity(T, _v1); Bd.pointVelocity(T, _v2);
    this.speed = _v1.sub(_v2).dot(a);
    const tip = T.clone();
    // aiming somewhere else = pulling the sword back out
    if (this.age > 0.12 && this.attacker.reachOut < 0.2 && this.speed < 1) this.pullOut();
    this._advance(dt, this.depth / (2 * this.r));
    if (this.done || this.phase !== 'in') return;
    this.cm.vitals(this, tip);
    // out the other side of a limb?
    if (!this.through && this.kind !== 'torso' && this.kind !== 'head' && this.depth > this.r * 1.2) {
      const lc = Bd.capsules[0];
      closestSegSeg(tip, tip, lc.wa, lc.wb, _v1, _v2);
      if (_v1.distTo(_v2) > this.r) { this.through = true; this.cm.stabThrough(this); }
    }
    if (this.depth > 0.62) this.pullOut(); // up to the guard
  }
}

// ---------------------------------------------------------------------
export class Combat {
  constructor(world, fighters) {
    this.world = world;
    this.fighters = fighters;
    this.cuts = [];
    this.separating = []; // {sword, body, key}: blade still overlapping, no collision yet
    this.events = [];
    this.time = 0;
    this.clashCool = 0;
    this.healed = new Map(); // sword+limb -> time until which a blade that just slid out only bumps
    this.enabled = true;
    world.contactHook = (a, b, ia, ib, c, pa, pb) => this._onContact(a, b, ia, ib, c, pa, pb);
    world.onBodyImpact = (a, b, speed, c) => this._onImpact(a, b, speed, c);
  }

  _onContact(a, b, ia, ib, c, pa, pb) {
    if (!this.enabled) return true;
    const sa = a.tag === 'sword', sb = b.tag === 'sword';
    if (sa && sb) {
      if (this.clashCool <= 0) {
        a.pointVelocity(pa, _v1); b.pointVelocity(pb, _v2);
        const sp = _v1.sub(_v2).len();
        if (sp > 1.4) { this.events.push({ type: 'clash', x: pa.x, y: pa.y, z: pa.z, power: Math.min(1, sp / 8) }); this.clashCool = 0.09; }
      }
      return true;
    }
    if (sa === sb) return true;
    const sword = sa ? a : b, body = sa ? b : a;
    const swordPt = sa ? pa : pb, limbPt = sa ? pb : pa;
    const sIdx = sa ? ia : ib;
    if (sIdx !== 0 || body.tag !== 'limb') return true;
    const att = sword.owner, vic = body.owner;
    if (!att || !vic || att === vic || !att.alive || !att.swordHeld) return true;
    if (vic.detached[body.limb]) return true;
    // one stab at a time per sword, max two cuts
    let going = null;
    for (const ct of this.cuts) if (ct.sword === sword) { if (ct.body === body) return true; if (!ct.done) going = !going || ct.phase === 'in' ? ct : going; }
    // the blade is already inside this fighter: nothing else of him stops it. It either cuts
    // this limb too, with what is left of the same swing, or slides past without touching.
    if (going) {
      if (going.victim !== vic) return true;
      if (going.type === 'stab') { // out of the back of one limb and into the next
        const bl = sword.capsules[0], tip = new V3(0, SWORD_GEO.tipY - 0.01, 0).applyQuat(sword.q).add(sword.pos);
        if (going.phase === 'in' && going.power.E > 0.5 && swordPt.distTo(bl.wb) < 0.05) this._start(new StabCut(this, sword, body, tip), going.speed, 0, going);
        else this._letPass(sword, body);
        return false;
      }
      const cut = new SlashCut(this, sword, body, swordPt.clone(), limbPt.clone(), going.edgeSign);
      sword.pointVelocity(swordPt, _v1); body.pointVelocity(swordPt, _v2);
      const across = _v1.sub(_v2).dot(_e.copy(cut.uL).applyQuat(body.q));
      cut.mass = going.mass;
      if (going.phase === 'in' && across > 1) this._start(cut, across, 0, going);
      else this._letPass(sword, body);
      return false;
    }
    if ((this.healed.get(World.pairKey(sword, body)) ?? -1) > this.time) return true;
    // relative velocity of the blade at the contact
    sword.pointVelocity(swordPt, _v1); body.pointVelocity(swordPt, _v2);
    const v = _v1.sub(_v2);
    const Y = _a.set(0, 1, 0).applyQuat(sword.q), Z = _b.set(0, 0, 1).applyQuat(sword.q), X = _c.set(1, 0, 0).applyQuat(sword.q);
    // into-limb direction (from blade toward limb axis)
    const into = _d.subVectors(limbPt, swordPt); const il = into.len();
    if (il > 1e-6) into.scale(1 / il); else into.copy(c.n).scale(sa ? -1 : 1);
    // position along the blade (0 guard .. 1 tip)
    const bl = sword.capsules[0];
    const segL = bl.wb.distTo(bl.wa);
    const t = segL > 1e-6 ? _e.subVectors(swordPt, bl.wa).dot(Y) / segL : 0;
    const CC = CONFIG.COMBAT;
    const va = v.dot(Y), ve = v.dot(Z), vf = v.dot(X);
    const fastStab = va > CC.STAB_SPEED && Y.dot(into) > 0.45 && va > 0.7 * v.len();
    const pointing = Y.dot(into) > 0.6 && att.poised, press = pointing && att.reachOut > 0.3 && va > 0; // point already on the skin: arms alone push it in a little
    if (t > 0.86 && (fastStab || press)) {
      const tip = new V3(0, SWORD_GEO.tipY - 0.01, 0).applyQuat(sword.q).add(sword.pos);
      const E = Math.max(press ? CC.PRESS_ENERGY : 0, 0.5 * lerp(CC.FLICK_MASS, CC.STAB_MASS, Math.max(att.reachOut, att.weight)) * va * va - CC.SKIN_STAB);
      if (E <= 0) return true;
      this._start(new StabCut(this, sword, body, tip), va, E);
      return false;
    }
    const edgeSign = Math.sign(ve) || 1;
    if (!(pointing && t > 0.86) && Math.abs(ve) > CC.SLASH_SPEED && Math.abs(ve) > Math.abs(vf) * 1.1 && Z.dot(into) * edgeSign > 0.15) {
      const cut = new SlashCut(this, sword, body, swordPt.clone(), limbPt.clone(), edgeSign);
      const across = v.dot(_e.copy(cut.uL).applyQuat(body.q)); // only the speed across the limb cuts
      cut.mass = lerp(CC.FLICK_MASS, CC.SLASH_MASS, att.weight);
      const E = 0.5 * cut.mass * Math.max(0, across) ** 2 - CC.SKIN;
      if (E > 0) { this._start(cut, across, E); return false; }
    }
    // blunt hit with the flat or a slow edge
    const vn = Math.abs(v.dot(into));
    if (vn > 3.5 && this.clashCool <= 0) {
      this.events.push({ type: 'thud', x: swordPt.x, y: swordPt.y, z: swordPt.z, power: Math.min(1, vn / 9) });
      this.clashCool = 0.06;
    }
    return true;
  }

  _onImpact(a, b, speed, c) {
    // body-body thumps (limbs hitting each other) -> sound only
    if (speed > 3 && this.clashCool <= 0 && a.tag === 'limb' && b.tag === 'limb' && a.owner !== b.owner) {
      const p = _a.addVectors(a.pos, c.r1);
      this.events.push({ type: 'thud', x: p.x, y: p.y, z: p.z, power: Math.min(1, speed / 8) * 0.6 });
      this.clashCool = 0.06;
    }
  }

  _letPass(sword, body) {
    const key = World.pairKey(sword, body);
    if (this.world.ignore.has(key)) return;
    this.world.ignore.add(key); this.separating.push({ sword, body, key });
  }

  // `same`: a cut of the same swing that is still going in; they share what is left of its energy
  _start(cut, speed, joules, same) {
    cut.power = same ? same.power : { E: joules }; cut.bite = speed;
    if (same && cut.type === 'slash') cut.share = clamp((same.share * speed) / Math.max(0.5, same.speedNow ?? same.bite), 0.3, 1.6);
    this.cuts.push(cut);
    this.world.addConstraint(cut);
    cut.key = World.pairKey(cut.sword, cut.body);
    this.world.ignore.add(cut.key);
    const p = cut.entryWorld;
    this.events.push({ type: cut.type === 'stab' ? 'stab' : 'slash', x: p.x, y: p.y, z: p.z, victim: cut.victim.id, limb: cut.limb, power: Math.min(1, speed / 16) });
  }

  update(dt) {
    this.time += dt;
    this.clashCool -= dt;
    for (const cut of this.cuts) if (!cut.done) cut.update(dt);
    for (let i = this.cuts.length - 1; i >= 0; i--) {
      const cut = this.cuts[i];
      if (!cut.done) continue;
      this.world.removeConstraint(cut);
      this.cuts.splice(i, 1);
      this.separating.push({ sword: cut.sword, body: cut.body, key: cut.key });
    }
    // collision only comes back once the blade is really clear of the limb: switching it on
    // while they still overlap would make the solver fling them apart
    for (let i = this.separating.length - 1; i >= 0; i--) {
      const s = this.separating[i];
      let clear = true;
      for (const blade of s.sword.capsules) for (const lc of s.body.capsules) {
        closestSegSeg(blade.wa, blade.wb, lc.wa, lc.wb, _c1, _c2);
        if (_c1.distTo(_c2) < blade.r + lc.r + 0.004) clear = false;
      }
      if (clear) { this.healed.set(s.key, this.time + CONFIG.COMBAT.REBITE_TIME); this.world.ignore.delete(s.key); this.separating.splice(i, 1); }
    }
    // the arms go soft while the blade is in someone (only its speed counts), and take a moment to get going again
    for (const f of this.fighters) {
      const stuck = this.cuts.some((c) => c.attacker === f);
      f.pulling = this.cuts.some((c) => c.attacker === f && c.type === 'stab' && c.phase === 'out');
      f.bind = stuck ? CONFIG.COMBAT.STUCK_ARMS : Math.min(1, f.bind + dt * 3.5);
    }
    // bleeding
    for (const f of this.fighters) this._bleed(f, dt);
  }

  // ------------------------------------------------------------ damage
  _hit(f, limb, hpDmg, limbDmg) {
    if (!f.alive) { f.limbHp[limb] = Math.max(0, f.limbHp[limb] - limbDmg); return; }
    f.hp -= hpDmg;
    f.limbHp[limb] = Math.max(0, f.limbHp[limb] - limbDmg);
    f.lastHitTime = f.time;
    if (f.limbHp[limb] <= 0) {
      if (limb === 'head' || limb === 'torso') this.kill(f, limb === 'head' ? 'head' : 'torso');
      else if (!f.disabled[limb]) { f.disable(limb); this.events.push({ type: 'disable', victim: f.id, limb }); }
    }
    if (f.hp <= 0) this.kill(f, 'damage');
  }
  _addWound(f, body, local, rate, opts = {}) {
    const w = { body, limb: body.limb, local: local.clone(), rate0: rate, rate, t0: this.time, stump: !!opts.stump, detachedPart: !!opts.detachedPart, size: opts.size ?? 0.4 };
    f.wounds.push(w);
    return w;
  }
  _deepen(w, rate, size) {
    w.rate0 = w.rate0 * Math.exp(-(this.time - w.t0) / CONFIG.COMBAT.BLEED_DECAY) + rate; w.t0 = this.time;
    w.size = Math.max(w.size, size);
  }
  // the blade went from depth fraction `from` to `to`: each bit deeper hurts more than the last
  hurt(cut, from, to) {
    const K = KIND[cut.kind], f = cut.victim, stab = cut.type === 'stab';
    const d = Math.pow(to, HURT_CURVE) - Math.pow(from, HURT_CURVE), b = Math.pow(to, BLEED_CURVE) - Math.pow(from, BLEED_CURVE);
    if (to > 0.04) {
      const size = clamp(0.3 + to * 0.7, 0.3, 1) * (stab ? 0.7 : 1), rate = K.bleed * b * (stab ? 0.8 : 1);
      if (cut.wound) this._deepen(cut.wound, rate, size);
      else cut.wound = this._addWound(f, cut.body, cut.entryL, Math.max(rate, 0.15), { size });
    }
    const e = cut.entryWorld;
    this.events.push({ type: 'cutting', x: e.x, y: e.y, z: e.z, amount: to - from, victim: f.id, limb: cut.limb });
    const vital = stab && cut.kind === 'torso' ? 1 + VITAL_MORE * clamp(1 - this.heartGap(cut) / VITAL_R, 0, 1) : 1;
    if (vital > 1.5 && cut.wound) cut.wound.rate0 += K.bleed * b * 0.6 * (vital - 1);
    this._hit(f, cut.limb, (stab ? K.stabHp : K.hp) * d * vital, K.limb * d * (stab ? 0.8 : 1));
  }
  // how close the part of the blade inside the torso gets to the heart
  heartGap(cut) {
    const tip = _a.copy(cut.tipLocal).applyQuat(cut.sword.q).add(cut.sword.pos);
    const a = _b.set(0, 1, 0).applyQuat(cut.sword.q), h = cut.body.localToWorld(HEART, _c);
    const back = clamp(_d.subVectors(tip, h).dot(a), 0, Math.max(0, cut.depth));
    return tip.addScaled(a, -back).distTo(h);
  }
  vitals(cut, tip) {
    const f = cut.victim; if (!f.alive) return;
    const hit = cut.kind === 'head' ? cut.depth > CONFIG.COMBAT.HEAD_STAB_KILL * cut.r
      : cut.kind === 'torso' && this.heartGap(cut) < HEART_R;
    if (!hit) return;
    this.events.push({ type: 'vital', victim: f.id, x: tip.x, y: tip.y, z: tip.z });
    this.kill(f, cut.kind === 'head' ? 'head-stab' : 'heart');
  }
  stabThrough(cut) {
    const f = cut.victim;
    f.limbHp[cut.limb] = 0;
    this._hit(f, cut.limb, KIND[cut.kind].stabHp * 0.4, 0);
  }
  fatalTorso(cut) {
    if (!cut.victim.alive) return;
    this._deepen(cut.wound, 5, 1);
    this.kill(cut.victim, 'torso-cut');
  }
  // cut clean through: the limb (and everything below it) comes off at its joint
  sever(f, limb) {
    if (f.detached[limb]) return;
    const info = LIMB_INFO[limb];
    const j = f.joints[info.joint];
    const parent = f.parts[info.parent], child = f.parts[limb];
    const at = parent.localToWorld(j.r1, new V3());
    const removed = f.sever(limb);
    // give the flying part a little extra kick away from the body
    const away = new V3().subVectors(child.pos, parent.pos); away.y = Math.max(away.y, 0) + 0.3; away.normalize();
    child.vel.addScaled(away, 0.8);
    const kind = info.kind;
    this._addWound(f, parent, j.r1, STUMP_BLEED[kind], { stump: true, size: info.r * 10 }); // size = stump radius in dm
    this._addWound(f, child, j.r2, 4, { stump: true, detachedPart: true, size: info.r * 10 });
    this._hit(f, limb, KIND[kind].hp * 0.35, 0);
    if (limb === 'head') this.kill(f, 'decapitated');
    this.events.push({ type: 'sever', victim: f.id, limb, removed, x: at.x, y: at.y, z: at.z });
  }
  kill(f, why) {
    if (!f.alive) return;
    f.kill();
    this.events.push({ type: 'death', victim: f.id, why });
  }

  _bleed(f, dt) {
    const tau = CONFIG.COMBAT.BLEED_DECAY;
    let rate = 0, pending = 0;
    for (let i = f.wounds.length - 1; i >= 0; i--) {
      const w = f.wounds[i];
      const age = this.time - w.t0;
      w.rate = w.rate0 * Math.exp(-age / tau);
      if (w.detachedPart || f.detached[w.limb]) continue; // blood in a lost limb is already lost
      rate += w.rate; pending += w.rate * tau;
    }
    f.bleedRate = rate;
    f.bleedPending = pending; // hp this fighter is still going to lose if nothing else happens
    if (f.alive && rate > 0) {
      f.hp -= rate * dt;
      if (f.hp <= 0) this.kill(f, 'bled out');
    }
  }

  // remove all cut state (new round)
  reset() {
    for (const c of this.cuts) this.world.removeConstraint(c);
    this.cuts.length = 0;
    this.separating.length = 0;
    this.world.ignore.clear(); this.healed.clear();
    this.events.length = 0;
  }
}
