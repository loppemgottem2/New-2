// =====================================================================
//  FIGHTER.JS — the 14-part physical stickman and his muscles.
//
//  Body parts (all real rigid bodies in the physics world):
//    torso, head,
//    upper arm / forearm / ball hand  (x2),
//    thigh / shin / rounded box foot  (x2)
//  plus the sword, held by both hands (two ball-joint "grips").
//
//  Nothing is animated: every pose comes from joint motors ("muscles")
//  pulling the limbs toward targets computed each frame by
//    * a stepping controller: feet are lifted and placed by IK, the
//      stance leg pushes the body over its feet, and new steps are
//      taken whenever the capture point (where the body is falling to)
//      leaves the area between the feet,
//    * stance-hip torque that holds the torso upright against the leg
//      that stands on the ground (so balance needs a foot on the floor),
//    * an arm controller that drives the sword toward a target pose
//      chosen with the right joystick. The force goes through the torso,
//      so hard swings really do push the swordsman around.
// =====================================================================
import { V3, Quat, clamp, lerp, smoothstep, wrapAngle, quatToRotVec } from './math.js';
import {
  Body, Joint, capsuleInertia, sphereInertia, boxInertia,
  DRIVE_OFF, DRIVE_REL, DRIVE_CHILD_WORLD, DRIVE_PARENT_WORLD,
  applyLinear, applyAngular, applyVelImpulse, applyAngVelImpulse, genInvMassPos, genInvMassRot,
} from './physics.js';
import { CONFIG } from './config.js';

const UP = new V3(0, 1, 0);

// ---------------------------------------------------------------------
//  Static description of the body
// ---------------------------------------------------------------------
// kind: used by combat for damage / bleeding rules
export const LIMB_INFO = {
  torso:  { kind: 'torso', mass: 32,  r: 0.15,  hpMul: 1.0,  bleed: 1.0 },
  head:   { kind: 'head',  mass: 5,   r: 0.12,  hpMul: 1.4,  bleed: 1.2, parent: 'torso', joint: 'neck' },
  uArmR:  { kind: 'arm',   mass: 2.2, r: 0.055, hpMul: 0.45, bleed: 0.8, parent: 'torso', joint: 'shoulderR' },
  fArmR:  { kind: 'arm',   mass: 1.5, r: 0.05,  hpMul: 0.4,  bleed: 0.7, parent: 'uArmR', joint: 'elbowR' },
  handR:  { kind: 'hand',  mass: 0.5, r: 0.055, hpMul: 0.3,  bleed: 0.5, parent: 'fArmR', joint: 'wristR' },
  uArmL:  { kind: 'arm',   mass: 2.2, r: 0.055, hpMul: 0.45, bleed: 0.8, parent: 'torso', joint: 'shoulderL' },
  fArmL:  { kind: 'arm',   mass: 1.5, r: 0.05,  hpMul: 0.4,  bleed: 0.7, parent: 'uArmL', joint: 'elbowL' },
  handL:  { kind: 'hand',  mass: 0.5, r: 0.055, hpMul: 0.3,  bleed: 0.5, parent: 'fArmL', joint: 'wristL' },
  thighR: { kind: 'leg',   mass: 8,   r: 0.064, hpMul: 0.55, bleed: 1.0, parent: 'torso', joint: 'hipR' },
  shinR:  { kind: 'leg',   mass: 3.8, r: 0.06,  hpMul: 0.45, bleed: 0.8, parent: 'thighR', joint: 'kneeR' },
  footR:  { kind: 'foot',  mass: 1.2, r: 0.05,  hpMul: 0.3,  bleed: 0.5, parent: 'shinR', joint: 'ankleR' },
  thighL: { kind: 'leg',   mass: 8,   r: 0.064, hpMul: 0.55, bleed: 1.0, parent: 'torso', joint: 'hipL' },
  shinL:  { kind: 'leg',   mass: 3.8, r: 0.06,  hpMul: 0.45, bleed: 0.8, parent: 'thighL', joint: 'kneeL' },
  footL:  { kind: 'foot',  mass: 1.2, r: 0.05,  hpMul: 0.3,  bleed: 0.5, parent: 'shinL', joint: 'ankleL' },
};
export const LIMB_NAMES = Object.keys(LIMB_INFO);
export const CHILDREN = {};
for (const n of LIMB_NAMES) CHILDREN[n] = [];
for (const n of LIMB_NAMES) if (LIMB_INFO[n].parent) CHILDREN[LIMB_INFO[n].parent].push(n);

// geometry (character local: forward +Z, up +Y, right = -X)
export const GEO = {
  torsoY: 1.215, torsoHalf: 0.16, torsoR: 0.15,
  headY: 1.685, headR: 0.12, neckY: 1.562,
  shoulderX: 0.185, shoulderY: 1.455, uArmLen: 0.28, fArmLen: 0.26, handR: 0.055, handOff: 0.05,
  hipX: 0.09, hipY: 0.96, thighLen: 0.43, shinLen: 0.43, thighR: 0.064,
  foot: { w: 0.10, h: 0.08, l: 0.25, fwd: 0.05 }, ankleY: 0.10,
};

// sword geometry (sword local: +Y blade axis toward tip, +Z edge direction, +X flat normal)
export const SWORD_GEO = {
  pommelY: -0.36, gripTop: -0.135, gripBottom: -0.33, guardY: -0.12, guardHalf: 0.105,
  bladeStart: -0.11, tipY: 0.80, bladeWidth: 0.046, bladeThick: 0.009,
  gripR: new V3(0, -0.175, 0), gripL: new V3(0, -0.29, 0), gripCenter: new V3(0, -0.232, 0),
  bladeR: 0.022,
};

// sword stick value for the upright guard (what "no thumb on the stick" means)
export const SWORD_GUARD = { x: 0, y: 0.72 };

// ---------------------------------------------------------------------
//  Small helpers
// ---------------------------------------------------------------------
const _a = new V3(), _b = new V3(), _c = new V3(), _d = new V3(), _e = new V3(), _f = new V3();
const _q = new Quat(), _q2 = new Quat();

// Two-bone IK. Writes unit directions of both bones; returns the clamped reach.
function ik2(root, target, l1, l2, pole, outD1, outD2) {
  const u = _a.subVectors(target, root);
  let D = u.len();
  if (D < 1e-6) { u.set(0, -1, 0); D = 1e-6; } else u.scale(1 / D);
  const Dc = clamp(D, Math.abs(l1 - l2) + 0.02, l1 + l2 - 0.002);
  const cosA = clamp((l1 * l1 + Dc * Dc - l2 * l2) / (2 * l1 * Dc), -1, 1);
  const sinA = Math.sqrt(1 - cosA * cosA);
  const pp = _b.copy(pole).addScaled(u, -pole.dot(u));
  if (pp.lenSq() < 1e-8) { pp.set(0, 0, 1).addScaled(u, -u.z); }
  pp.normalize();
  // joint position relative to root
  _c.copy(u).scale(l1 * cosA).addScaled(pp, l1 * sinA);
  outD1.copy(_c).scale(1 / l1);
  // end = u*Dc
  outD2.copy(u).scale(Dc).sub(_c).normalize();
  return Dc;
}

// Orientations of a two-bone limb (hinge between them about local X).
// bendSign +1: child bends toward +Z of parent (arms); -1: toward -Z (legs).
const _x1 = new V3(), _y1 = new V3(), _z1 = new V3(), _y2 = new V3(), _z2 = new V3();
function limbOrient(d1, d2, bendSign, fallbackZ, q1, q2) {
  _y1.copy(d1).scale(-1);
  _z1.copy(d2).addScaled(d1, -d2.dot(d1));
  if (_z1.lenSq() < 1e-6) _z1.copy(fallbackZ).addScaled(_y1, -fallbackZ.dot(_y1));
  _z1.normalize().scale(bendSign);
  _x1.crossVectors(_y1, _z1).normalize();
  _z1.crossVectors(_x1, _y1);
  q1.setFromBasis(_x1, _y1, _z1);
  _y2.copy(d2).scale(-1);
  _z2.crossVectors(_x1, _y2).normalize();
  q2.setFromBasis(_x1, _y2, _z2);
}

function setDrive(j, mode, k, damp, maxT) {
  j.driveMode = k > 0 ? mode : DRIVE_OFF; j.stiffness = k; j.damping = damp; j.maxTorque = maxT;
}

// ---------------------------------------------------------------------
//  Sword drive: soft 6-DOF link torso -> sword (the arms' strength)
// ---------------------------------------------------------------------
class SwordDrive {
  constructor(f) {
    this.f = f;
    this.localPos = new V3();  // target grip-center in torso local frame
    this.localQ = new Quat();  // target sword orientation in torso local frame
    this.vel = new V3();       // m/s the arms are carrying the hilt at, relative to the chest
    this.spin = new V3();      // rad/s they are turning the blade at, relative to the chest
    this.strength = 1;
    this.ease = 0;             // 0..1 a chop has run out: lift the blade again calmly, don't bounce it back up
    this.enabled = true;
    this._tw = new V3(); this._gw = new V3(); this._r1 = new V3(); this._r2 = new V3(); this._n = new V3();
    this._q = new Quat(); this._rv = new V3(); this._v1 = new V3(); this._v2 = new V3();
  }
  // Muscles set a speed, they are not springs. The hands and the blade are moved at the speed
  // the arms are swinging at (vel, spin) plus a small, limited correction toward where they
  // should be. A blade that was held back by something and then slips free therefore goes on
  // at the speed of the arms: nothing is stored up that could fling it forward.
  solveVel(h) {
    const s = this.strength; if (!this.enabled || s <= 0.01) return;
    const torso = this.f.parts.torso, sword = this.f.sword, C = CONFIG.SWORD;
    const tw = this._tw.copy(this.localPos).applyQuat(torso.q).add(torso.pos);
    const gw = this._gw.copy(SWORD_GEO.gripCenter).applyQuat(sword.q).add(sword.pos);
    const want = this._n.subVectors(tw, gw).scale(C.HOLD_RATE);
    let l = want.len(), top = C.CATCH_SPEED + 0.4 * this.vel.len(); if (l > top) want.scale(top / l);
    sword.pointVelocity(gw, this._v1); torso.pointVelocity(gw, this._v2);
    want.add(this.vel).sub(this._v1.sub(this._v2));
    l = want.len();
    if (l > 1e-6) {
      const n = want.scale(1 / l);
      this._r1.subVectors(gw, sword.pos); this._r2.subVectors(gw, torso.pos);
      const w = genInvMassPos(sword, this._r1, n) + genInvMassPos(torso, this._r2, n);
      n.scale(Math.min((l * C.GRIP) / w, C.MAX_FORCE * s * h));
      applyVelImpulse(sword, torso, this._r1, this._r2, n);
    }
    const q = this._q.copy(torso.q).multiply(this.localQ);
    _q2.copy(sword.q).conjugate(); q.multiply(_q2);
    const turn = quatToRotVec(q, this._rv).scale(C.HOLD_RATE);
    l = turn.len(); top = C.CATCH_SPIN + 0.4 * this.spin.len();
    if (this.ease > 0) { const d = this._v1.set(0, 1, 0).applyQuat(sword.q); if (turn.z * d.x - turn.x * d.z > 0) top *= 1 - 0.3 * this.ease; }
    if (l > top) turn.scale(top / l);
    turn.add(this.spin).sub(this._v1.subVectors(sword.angVel, torso.angVel));
    l = turn.len();
    if (l > 1e-6) {
      const n = turn.scale(1 / l);
      const w = genInvMassRot(sword, n) + genInvMassRot(torso, n);
      n.scale(Math.min((l * C.GRIP) / w, C.MAX_TORQUE * s * h));
      applyAngVelImpulse(sword, torso, n);
    }
  }
}

// The stick as a map: how far the blade is turned away from straight ahead (radians) with the
// thumb r from the middle; cu = 1 up, 0 sideways, -1 down. It goes through the middle at an even
// pace in every direction, so a swing across the stick never slows down or waits halfway.
const mapSlope = (cu) => (cu >= 0 ? lerp(1.9, 1.95, cu) : lerp(1.9, 1.7, -cu)), mapRim = (cu) => (cu >= 0 ? lerp(2.3, 2.5, cu) : lerp(2.3, 1.55, -cu));
const stickToAngle = (r, cu) => { const a = mapSlope(cu); return a * r + (mapRim(cu) - a) * r * r * r; };
const angleToStick = (th, cu) => { let lo = 0, hi = 1; for (let i = 0; i < 12; i++) { const m = (lo + hi) / 2; if (stickToAngle(m, cu) < th) lo = m; else hi = m; } return (lo + hi) / 2; };

// ---------------------------------------------------------------------
//  Fighter
// ---------------------------------------------------------------------
let FIGHTER_ID = 0;

export class Fighter {
  constructor(world, o = {}) {
    this.id = o.id ?? FIGHTER_ID++;
    this.world = world;
    this.name = o.name || 'Fighter';
    this.yaw = o.yaw ?? 0;
    this.origin = new V3(o.x ?? 0, 0, o.z ?? 0);
    this.parts = {};
    this.joints = {};
    this.bodies = [];
    this.input = { mx: 0, mz: 0, sx: SWORD_GUARD.x, sy: SWORD_GUARD.y }; // world move dir (x,z) & sword stick
    this.opponent = null;
    this.alive = true;
    this.deathTime = 0;
    this.hp = CONFIG.FIGHTER.HP;
    this.limbHp = {}; this.disabled = {}; this.detached = {};
    for (const n of LIMB_NAMES) { this.limbHp[n] = CONFIG.FIGHTER.LIMB_HP; this.disabled[n] = false; this.detached[n] = false; }
    this.wounds = [];        // {body, local:V3, normal:V3, rate, t0, severed}
    this.bleedRate = 0;      // hp per second currently draining
    this.swordHeld = true;
    this.gripActive = { R: true, L: true };
    this.fallen = false; this.fallenTime = 0; this.gettingUp = 0;
    this.time = 0;
    this.lastHitTime = -10;
    this.bind = 1;           // <1 while the blade is caught in flesh (set by combat)
    this.pedestal = !!o.pedestal; // menu mode: never walk
    this._initControl();
    this._build();
  }

  // ------------------------------------------------------------- build
  _local(x, y, z, out) {
    // local character coords -> world
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    return out.set(this.origin.x + x * c + z * s, y, this.origin.z - x * s + z * c);
  }
  _part(name, mass, inertia, pos, opts = {}) {
    const b = new Body({ mass, inertia, friction: opts.friction ?? 0.8, angDamping: 0.6, linDamping: 0.03 });
    b.name = name; b.owner = this; b.tag = 'limb'; b.limb = name;
    b.pos.copy(pos); b.q.setFromYaw(this.yaw);
    this.parts[name] = b; this.bodies.push(b);
    this.world.add(b);
    return b;
  }

  _build() {
    const G = GEO, w = this.world;
    const p = new V3();
    // torso
    const torso = this._part('torso', 32, capsuleInertia(32, G.torsoR, G.torsoHalf), this._local(0, G.torsoY, 0, p));
    torso.addCapsule(0, -G.torsoHalf, 0, 0, G.torsoHalf, 0, G.torsoR)
      .addGroundPoint(0, -G.torsoHalf, 0, G.torsoR).addGroundPoint(0, G.torsoHalf, 0, G.torsoR);
    // head
    const head = this._part('head', 5, sphereInertia(5, G.headR), this._local(0, G.headY, 0, p));
    head.addCapsule(0, 0, 0, 0, 0, 0, G.headR).addGroundPoint(0, 0, 0, G.headR);
    for (const side of ['R', 'L']) {
      const sx = side === 'R' ? -1 : 1;
      const ua = G.uArmLen / 2, fa = G.fArmLen / 2;
      const uArm = this._part('uArm' + side, 2.2, capsuleInertia(2.2, 0.055, ua), this._local(sx * G.shoulderX, G.shoulderY - ua, 0, p));
      uArm.addCapsule(0, -ua, 0, 0, ua, 0, 0.055).addGroundPoint(0, -ua, 0, 0.055).addGroundPoint(0, ua, 0, 0.055);
      const fArm = this._part('fArm' + side, 1.5, capsuleInertia(1.5, 0.05, fa), this._local(sx * G.shoulderX, G.shoulderY - G.uArmLen - fa, 0, p));
      fArm.addCapsule(0, -fa, 0, 0, fa, 0, 0.05).addGroundPoint(0, -fa, 0, 0.05).addGroundPoint(0, fa, 0, 0.05);
      const hand = this._part('hand' + side, 0.5, sphereInertia(0.5, G.handR), this._local(sx * G.shoulderX, G.shoulderY - G.uArmLen - G.fArmLen - G.handOff, 0, p));
      hand.addCapsule(0, 0, 0, 0, 0, 0, G.handR).addGroundPoint(0, 0, 0, G.handR);
      const th = G.thighLen / 2, sh = G.shinLen / 2;
      const thigh = this._part('thigh' + side, 8, capsuleInertia(8, G.thighR, th), this._local(sx * G.hipX, G.hipY - th, 0, p));
      thigh.addCapsule(0, -th, 0, 0, th, 0, G.thighR).addGroundPoint(0, -th, 0, G.thighR).addGroundPoint(0, th, 0, G.thighR);
      const shin = this._part('shin' + side, 3.8, capsuleInertia(3.8, 0.06, sh), this._local(sx * G.hipX, G.hipY - G.thighLen - sh, 0, p));
      shin.addCapsule(0, -sh, 0, 0, sh, 0, 0.06).addGroundPoint(0, -sh, 0, 0.06).addGroundPoint(0, sh, 0, 0.06);
      const F = G.foot;
      const foot = this._part('foot' + side, 1.2, boxInertia(1.2, F.w, F.h, F.l), this._local(sx * G.hipX, F.h / 2, F.fwd, p), { friction: 2.2 });
      foot.addCapsule(0, 0, -F.l / 2 + 0.04, 0, 0, F.l / 2 - 0.04, 0.045);
      const cr = 0.012;
      for (const ix of [-1, 1]) for (const iy of [-1, 1]) for (const iz of [-1, 1]) {
        foot.addGroundPoint(ix * (F.w / 2 - cr), iy * (F.h / 2 - cr), iz * (F.l / 2 - cr), cr);
      }
    }

    // joints (built in the rest pose: everything has the same orientation)
    const J = (name, a, b, anchorLocal, o = {}) => {
      const anchor = this._local(anchorLocal[0], anchorLocal[1], anchorLocal[2], new V3());
      const yawQ = new Quat().setFromYaw(this.yaw);
      const rot = (v) => v && v.clone().applyQuat(yawQ);
      const j = new Joint(this.parts[a], this.parts[b], anchor, {
        name,
        hingeAxis: rot(o.hingeAxis), hingeRef: rot(o.hingeRef), hingeMin: o.hingeMin, hingeMax: o.hingeMax,
        coneAxis: rot(o.coneAxis), coneAxisChild: rot(o.coneAxisChild), coneMax: o.coneMax,
        twistAxis: rot(o.twistAxis), twistRef: rot(o.twistRef), twistMax: o.twistMax,
      });
      j.limb = b;
      this.joints[name] = j; w.addJoint(j);
      return j;
    };
    const down = new V3(0, -1, 0), up = new V3(0, 1, 0), fwd = new V3(0, 0, 1), xAxis = new V3(1, 0, 0);
    J('neck', 'torso', 'head', [0, G.neckY, 0], { coneAxis: up, coneMax: 0.75, twistAxis: up, twistRef: fwd, twistMax: 1.1 });
    for (const side of ['R', 'L']) {
      const sx = side === 'R' ? -1 : 1;
      const out = new V3(sx, 0, 0);
      const shoulderCone = new V3(0, -1, 0).addScaled(fwd, 1.1).addScaled(out, 0.25).normalize();
      J('shoulder' + side, 'torso', 'uArm' + side, [sx * G.shoulderX, G.shoulderY, 0], { coneAxis: shoulderCone, coneAxisChild: down, coneMax: 1.95 });
      J('elbow' + side, 'uArm' + side, 'fArm' + side, [sx * G.shoulderX, G.shoulderY - G.uArmLen, 0], { hingeAxis: xAxis, hingeRef: fwd, hingeMin: -2.6, hingeMax: 0.05 });
      J('wrist' + side, 'fArm' + side, 'hand' + side, [sx * G.shoulderX, G.shoulderY - G.uArmLen - G.fArmLen, 0], { coneAxis: down, coneMax: 1.2 });
      const hipCone = new V3(0, -1, 0).addScaled(fwd, 0.55).addScaled(out, 0.15).normalize();
      J('hip' + side, 'torso', 'thigh' + side, [sx * G.hipX, G.hipY, 0], { coneAxis: hipCone, coneAxisChild: down, coneMax: 1.45, twistAxis: down, twistRef: fwd, twistMax: 0.7 });
      J('knee' + side, 'thigh' + side, 'shin' + side, [sx * G.hipX, G.hipY - G.thighLen, 0], { hingeAxis: xAxis, hingeRef: fwd, hingeMin: -0.05, hingeMax: 2.6 });
      J('ankle' + side, 'shin' + side, 'foot' + side, [sx * G.hipX, G.ankleY, 0], { coneAxis: up, coneMax: 0.75, twistAxis: up, twistRef: fwd, twistMax: 0.45 });
    }

    this._poseLegs();

    // sword
    const sw = new Body({ mass: CONFIG.SWORD.MASS, inertia: [0.13, 0.018, 0.13], friction: 0.45, restitution: 0.15, angDamping: 0.4, linDamping: 0.02 });
    sw.name = 'sword'; sw.owner = this; sw.tag = 'sword';
    const S = SWORD_GEO;
    sw.addCapsule(0, S.bladeStart + 0.02, 0, 0, S.tipY - S.bladeR, 0, S.bladeR);    // 0: blade
    sw.addCapsule(0, S.guardY, -S.guardHalf, 0, S.guardY, S.guardHalf, 0.016);      // 1: guard
    sw.addCapsule(0, S.pommelY + 0.02, 0, 0, S.gripTop, 0, 0.02);                    // 2: handle
    sw.addGroundPoint(0, S.tipY - 0.01, 0, 0.01).addGroundPoint(0, S.pommelY + 0.02, 0, 0.025)
      .addGroundPoint(0, S.guardY, S.guardHalf, 0.016).addGroundPoint(0, S.guardY, -S.guardHalf, 0.016);
    this.sword = sw; this.bodies.push(sw);
    w.add(sw);
    this.swordDrive = new SwordDrive(this);
    w.addConstraint(this.swordDrive);

    this._poseArmsAndSword(true);
    for (const b of this.bodies) b.updateWorldShapes();
  }

  // Spawn pose: knees slightly bent at standing height, right foot a little forward
  _poseLegs() {
    const drop = GEO.hipY - CONFIG.FIGHTER.STAND_HEIGHT;
    for (const n of ['torso', 'head', 'uArmR', 'fArmR', 'handR', 'uArmL', 'fArmL', 'handL']) this.parts[n].pos.y -= drop;
    const yawQ = new Quat().setFromYaw(this.yaw);
    const F = new V3(0, 0, 1).applyQuat(yawQ);
    for (const side of ['R', 'L']) {
      const sx = side === 'R' ? -1 : 1;
      const fwd = side === 'R' ? 0.07 : -0.06;
      const foot = this.parts['foot' + side];
      foot.pos.addScaled(F, fwd);
      const hip = this._local(sx * GEO.hipX, CONFIG.FIGHTER.STAND_HEIGHT, 0, new V3());
      const ankle = this._local(sx * GEO.hipX, GEO.ankleY, fwd, new V3());
      const d1 = new V3(), d2 = new V3(), q1 = new Quat(), q2 = new Quat();
      ik2(hip, ankle, GEO.thighLen, GEO.shinLen, F, d1, d2);
      limbOrient(d1, d2, -1, F, q1, q2);
      const th = this.parts['thigh' + side], sh = this.parts['shin' + side];
      th.q.copy(q1); th.pos.copy(hip).addScaled(d1, GEO.thighLen / 2);
      const knee = new V3().copy(hip).addScaled(d1, GEO.thighLen);
      sh.q.copy(q2); sh.pos.copy(knee).addScaled(d2, GEO.shinLen / 2);
      foot.lastGround = 0;
    }
  }

  // Place arms + sword in the guard pose instantly (used at spawn)
  _poseArmsAndSword(createGrips) {
    this._computeSwordTarget(SWORD_GUARD.x, SWORD_GUARD.y, true);
    const sw = this.sword;
    sw.pos.copy(this.swTargetPos).sub(_a.copy(SWORD_GEO.gripCenter).applyQuat(this.swTargetQ));
    sw.q.copy(this.swTargetQ);
    sw.vel.set(0, 0, 0); sw.angVel.set(0, 0, 0);
    for (const side of ['R', 'L']) {
      const r = this._armIK(side, true);
      if (!r) continue;
    }
    if (createGrips) {
      this.grips = {};
      for (const side of ['R', 'L']) {
        const hand = this.parts['hand' + side];
        const gp = side === 'R' ? SWORD_GEO.gripR : SWORD_GEO.gripL;
        const anchor = sw.localToWorld(gp, new V3());
        hand.pos.copy(anchor);
        const j = new Joint(hand, sw, anchor, { name: 'grip' + side });
        j.r1.set(0, 0, 0); j.r2.copy(gp);
        this.grips[side] = j; this.world.addJoint(j);
      }
    }
  }

  // ------------------------------------------------------------- control state
  _initControl() {
    this.facing = this.yaw;
    this.gait = {
      swing: null, phase: 0, start: new V3(), target: new V3(), dur: CONFIG.FIGHTER.STEP_TIME,
      cooldown: 0, lastSwing: 'L', stepCount: 0, hop: 0,
    };
    this.com = new V3(); this.comVel = new V3();
    this.swTargetPos = this.swTargetPos || new V3(); this.swTargetQ = this.swTargetQ || new Quat();
    this.tipDir = new V3(0, 1, 0); this.prevTipDir = new V3(0, 1, 0); this.edgeDir = new V3(0, 0, 1);
    this.aim = { x: SWORD_GUARD.x, y: SWORD_GUARD.y, vx: 0, vy: 0, tx: SWORD_GUARD.x, ty: SWORD_GUARD.y }; // where the arms are swinging to (has weight)
    this.lead = { x: SWORD_GUARD.x, y: SWORD_GUARD.y }; // hips and shoulders: they start a swing, the arms follow
    this.straight = 0;                 // 0..1 chopping straight down at the opponent
    this.raised = 0;                   // 0..1 sword and hands were taken up over the head for a chop
    this.effort = 0;                   // 0..1 how hard he is swinging right now
    this.lunge = 0; this.wasOut = false; // s left of the step that goes into a thrust
    this.fresh = 1; this.power = 1;    // arms: 1 = rested, 0 = worn out; and how much of their strength is left
    this.stroke = 0; this.strokeDir = new V3(0, 1, 0); this.weight = 0; // see _strokeUpdate
    this.poised = false; this.chamber = 0; this.pulling = false; this.rest = 0;
    this.reachOut = 0;                 // 0 = arms chambered, 1 = arms fully extended (thrust)
    this.moveVel = new V3();           // smoothed walking velocity
    this.bodyYaw = this.yaw; this.backing = false;
    this.stagger = 0;                  // m the body hangs outside its feet
    this.brace = 1;                    // 1 = in control, 0 = limp (falling or lying down)
  }

  get attachedBodies() { return this.bodies.filter((b) => b === this.sword ? this.swordHeld : !this.detached[b.limb]); }

  _computeCOM() {
    let m = 0; this.com.set(0, 0, 0); this.comVel.set(0, 0, 0);
    for (const b of this.bodies) {
      if (b === this.sword ? !this.swordHeld : this.detached[b.limb]) continue;
      m += b.mass; this.com.addScaled(b.pos, b.mass); this.comVel.addScaled(b.vel, b.mass);
    }
    this.com.scale(1 / m); this.comVel.scale(1 / m);
    this.attachedMass = m;
  }

  heading(out) { return out.set(Math.sin(this.bodyYaw), 0, Math.cos(this.bodyYaw)); } // where the hips point

  // The arms have weight: the aim point chases the thumb like a critically damped mass
  // with a top speed, so a flick becomes one committed swing instead of a teleport.
  _moveAim(dt) {
    const a = this.aim, C = CONFIG.SWORD;
    let tx = this.input.sx, ty = this.input.sy;
    const l = Math.hypot(tx, ty); if (l > 1) { tx /= l; ty /= l; }
    const w = C.AIM_RATE, u = C.AIM_RATE * C.CHOP;
    let ax = (tx - a.x) * w * w - a.vx * 2 * w, ay = (ty - a.y) * u * u - a.vy * 2 * u;
    const tired = this.power, most = C.AIM_ACCEL * tired, top = C.AIM_SPEED * tired; // tired arms swing slower
    // up and down the stick covers a smaller angle and the hips can't turn into it: the arms pull harder
    const am = Math.hypot(ax, ay / C.CHOP); if (am > most) { ax *= most / am; ay *= most / am; }
    a.vx += ax * dt; a.vy += ay * dt;
    const vm = Math.hypot(a.vx, a.vy / C.CHOP); if (vm > top) { a.vx *= top / vm; a.vy *= top / vm; }
    a.x += a.vx * dt; a.y += a.vy * dt;
    const r = Math.hypot(a.x, a.y);
    if (r > 1) { // stay on the rim and lose the outward speed
      a.x /= r; a.y /= r;
      const out = a.vx * a.x + a.vy * a.y; if (out > 0) { a.vx -= out * a.x; a.vy -= out * a.y; }
    }
    // the arms can't run ahead of a blade that something is holding back
    if (this.swordHeld && this.chamber < 0.3) {
      const s = this._bladeStick(_c), ex = a.x - s.x, ey = a.y - s.y, e = Math.hypot(ex, ey), most = 0.22 + 0.05 * Math.hypot(a.vx, a.vy);
      if (e > most && s.z < 2.6) {
        a.x = s.x + (ex * most) / e; a.y = s.y + (ey * most) / e;
        const out = (a.vx * ex + a.vy * ey) / e; if (out > 0) { a.vx -= (0.5 * out * ex) / e; a.vy -= (0.5 * out * ey) / e; }
      }
    }
    // hips and shoulders go first and pull the arms after them
    const b = this.lead, q = Math.min(1, C.HIP_LEAD * dt);
    b.x += (tx - b.x) * q; b.y += (ty - b.y) * q;
    this.effort += (Math.min(1, Math.hypot(a.vx, a.vy) / (C.AIM_SPEED * 0.75)) - this.effort) * Math.min(1, dt * 14);
    // thumb resting in the middle (not just passing through) = a thrust
    // (resting = staying at one spot: a.tx, a.ty; drawing tiny circles isn't resting)
    const away = Math.hypot(tx - a.tx, ty - a.ty) > 0.065; if (away) { a.tx = tx; a.ty = ty; }
    this.poisedT = Math.hypot(tx, ty) < 0.36 && !away ? (this.poisedT || 0) + dt : 0;
    this.poised = this.poisedT > 0.09;
    // aim settled on it = push the point forward
    const still = 1 - smoothstep((Math.hypot(a.vx, a.vy) - 0.6) / 1.6);
    // ... but only once the point has really come round to it
    const axis = _a.set(0, 1, 0).applyQuat(this.sword.q), off = Math.acos(clamp(axis.dot(this.tipDir), -1, 1));
    const lined = this.reachOut > 0.1 ? 1 : this.chamber < 0.82 || (this.lunge > 0 && this.foeGap > 1.5) ? 0 : (1 - smoothstep((off - (this.poisedT > 0.5 ? 0.14 : 0.06)) / 0.08)) * (1 - smoothstep((Math.hypot(tx - a.x, ty - a.y) - 0.09) / 0.05));
    // after a hit the arms pull the sword back out, and draw back before thrusting again
    if (this.pulling) this.rest = 0.7; else this.rest -= dt;
    if (!this.poised) this.rest = Math.min(this.rest, 0.1);
    const want = this.rest > 0 ? 0 : smoothstep((0.4 - Math.min(1, r)) / 0.12) * still * lined;
    this.reachOut += clamp(want - this.reachOut, -3.2 * dt, C.THRUST_RATE * dt);
  }

  // How much body is behind the blade: the length (m) of the stroke the tip is on right now.
  // Going one way it keeps growing, turning round uses it up: a full swing gets to 1 m and
  // more, small circles never get past their own radius however fast they go.
  _strokeUpdate(dt) {
    const S = this.sword, t = this.parts.torso, tip = _a.set(0, SWORD_GEO.tipY, 0).applyQuat(S.q).add(S.pos), v = S.pointVelocity(tip, _b).sub(t.vel);
    const sp = v.len(), up = v.y, was = this.strokeDir;
    if (sp < 1) this.stroke *= Math.max(0, 1 - 12 * dt);
    else {
      v.scale(1 / sp);
      this.stroke = this.stroke * Math.exp(-Math.acos(clamp(v.dot(was), -1, 1))) + sp * dt;
      was.copy(v);
    }
    // Swinging costs strength, holding still for a moment brings it back. Two or three full
    // swings in a row are free; whoever never stops gets slower and hits weaker.
    const C = CONFIG.SWORD;
    this.fresh = clamp(this.fresh + (sp > C.REST_SPEED ? -C.TIRE * (sp + C.HEAVE * Math.max(0, up)) : C.RECOVER * (1 - sp / C.REST_SPEED)) * dt, 0, 1);
    this.power = lerp(C.TIRED, 1, smoothstep(this.fresh / 0.5));
    this.weight = this.swordHeld ? smoothstep((this.stroke - 0.4) / 0.6) * this.power : 0;
  }

  // the reverse of the map below: which stick position is the real blade at now? (z = angle from straight ahead)
  _bladeStick(out) {
    const d = _a.set(0, 1, 0).applyQuat(this.sword.q), fx = Math.sin(this.facing), fz = Math.cos(this.facing);
    const dF = d.x * fx + d.z * fz, dR = -d.x * fz + d.z * fx, th = Math.acos(clamp(dF, -1, 1)), phi = Math.atan2(dR, d.y), cu = Math.cos(phi);
    const r = angleToStick(th, cu);
    return out.set(r * Math.sin(phi), r * cu, th);
  }

  // world-space sword target from the aim point
  _computeSwordTarget(sx, sy, instant = false, dt = 1 / 60) {
    const torso = this.parts.torso;
    // directions are relative to where the fighter looks, not to the wobbling torso
    const F = _e.set(Math.sin(this.facing), 0, Math.cos(this.facing));
    if (this.fallen) { const tf = _d.set(0, 0, 1).applyQuat(torso.q); tf.y = 0; if (tf.lenSq() > 0.04) F.copy(tf.normalize()); }
    const R = _f.set(-F.z, 0, F.x); // right = F x Up
    // The sword stick is a map of the space in front of the fighter, seen from behind:
    // the middle = straight at the opponent, up = tip up and (at the rim) back over the
    // shoulder, left/right = out to the sides and a little behind, down = point low.
    const r = Math.min(1, Math.hypot(sx, sy));
    const phi = Math.atan2(sx, sy); // 0 = up, +pi/2 = right
    const cu = Math.cos(phi);
    const theta = stickToAngle(r, cu);
    const st = Math.sin(theta), ct = Math.cos(theta);
    const d = new V3().copy(F).scale(ct)
      .addScaled(R, st * Math.sin(phi)).addScaled(UP, st * cu).normalize();
    // a mostly downward swipe is a chop at the opponent, even if the thumb goes a bit crooked
    if (!instant) {
      const vx = Math.abs(this.aim.vx), vy = -this.aim.vy, want = smoothstep((vy - 1.7 * vx - 1) / 2) * (1 - smoothstep((Math.abs(this.aim.x) - 0.35) / 0.2));
      this.straight += (want - this.straight) * Math.min(1, dt * (want > this.straight ? 18 : 2.5));
      if (this.straight > 0.01) d.addScaled(R, -0.85 * this.straight * d.dot(R)).normalize();
    }
    const dU = d.dot(UP), dR = d.dot(R), dF = d.dot(F);
    const thrust = instant ? 0 : this.reachOut;
    this.chamber += ((this.poised && !instant ? 1 : 0) - this.chamber) * Math.min(1, dt * 12); // hilt drawn back beside the hip
    const hip = this.chamber * (1 - thrust), near = this.near = this.opponent && !instant ? smoothstep((1.5 - Math.hypot(this.opponent.parts.torso.pos.x - torso.pos.x, this.opponent.parts.torso.pos.z - torso.pos.z)) / 0.3) : 0;
    const back = Math.max(0, -dF);                       // wound up behind the shoulder
    // sword raised overhead: the hands go up with it and come down through the whole chop, not before it
    const over = Math.min(1, (back * Math.max(0, dU)) / 0.49), slow = Math.hypot(this.aim.vx, this.aim.vy) < 1.5;
    if (!instant) this.raised = Math.max(over, this.raised - dt * (theta < 0.25 ? 10 : slow ? 4 : 0));
    const high = instant ? over : Math.max(over * 0.5, this.raised * smoothstep((theta - 0.15) / 2.1) * Math.max(0, cu));
    // thumb in the middle: draw the hands back, ready to thrust. Slashing across: arms thrown out
    const ahead = smoothstep((dF - 0.5) / 0.4) * lerp(lerp(-0.04, 0.27, this.effort), -0.27 - 0.12 * near, hip), out = smoothstep((dF - 0.1) / 0.6) * this.effort * (1 - this.chamber); // out = arms stretched through the strike
    // grip centre: in front of the belly, travelling with the blade
    const base = torso.pos;
    const P = this.swTargetPos.copy(base)
      .addScaled(UP, -0.10 + 0.14 * out + 0.05 * Math.max(0, dU) + 0.70 * high + 0.30 * Math.abs(dR) * (dU > -0.2 ? 1 : 0.4) * (1 - 0.6 * this.effort) - 0.02 * Math.max(0, -dU) + 0.15 * Math.max(thrust, this.chamber))
      .addScaled(F, 0.31 + ahead * (1 - thrust) + 0.25 * thrust + 0.04 * Math.max(0, -dU) - 0.15 * Math.abs(dR) - 0.17 * back)
      .addScaled(R, 0.46 * dR + 0.30 * back * Math.sign(dR) * Math.min(1, Math.abs(dR) * 2) - 0.02 * (1 - thrust) + (0.05 + 0.15 * near) * hip);
    // keep within arm reach of both shoulders
    const sh = _a.copy(base).addScaled(UP, GEO.shoulderY - GEO.torsoY);
    const off = _b.subVectors(P, sh); const ol = off.len();
    if (ol > 0.62) P.copy(sh).addScaled(off, 0.62 / ol);
    // the middle of the stick is the opponent's chest: point there from where the hilt is now
    const foe = !instant && !this.fallen && !this.pedestal && this.opponent && this.opponent.parts.torso.pos;
    if (foe) {
      const to = _a.set(foe.x - P.x, foe.y + 0.06 - P.y, foe.z - P.z), gap = to.len();
      const w = (1 - smoothstep((r - 0.36) / 0.3)) * smoothstep((gap - 0.45) / 0.3) * smoothstep((3.2 - gap) / 0.8) * Math.max(this.chamber, thrust); // only once the thumb rests there: a chop goes straight through
      if (w > 0) {
        to.scale(1 / gap); if (to.dot(F) > 0.6) d.addScaled(to, w).addScaled(F, -w).normalize();
      }
      // a little above the middle = his head
      const head = this.opponent.parts.head, up = this.chamber * smoothstep((this.aim.y - 0.1) / 0.08) * (1 - smoothstep((this.aim.y - 0.32) / 0.08)) * (1 - smoothstep((Math.abs(this.aim.x) - 0.1) / 0.12));
      if (head && up > 0 && !this.opponent.detached.head) {
        to.set(head.pos.x - P.x, head.pos.y - P.y, head.pos.z - P.z).normalize();
        if (to.dot(F) > 0.5) d.lerp(to, up).normalize();
      }
    }
    // a chop runs out low in front of him, slowing down, instead of hitting the floor
    if (!this.fallen && !instant) {
      const end = lerp(P.y, Math.min(P.y, base.y - 0.4), this.straight), soft = lerp(0.12, 0.45, this.straight), low = Math.max(-0.95, -(end - 0.16) / (SWORD_GEO.tipY - SWORD_GEO.gripCenter.y)), x = (d.y - low) / soft;
      if (x < 4) {
        const y = low + soft * Math.log(1 + Math.exp(x)), flat = Math.hypot(d.x, d.z), k = Math.sqrt(1 - y * y);
        if (flat > 0.02) d.set((d.x * k) / flat, y, (d.z * k) / flat); else d.copy(F).scale(k).addScaled(UP, y);
      }
    }
    if (this.swordDrive) this.swordDrive.ease = instant ? 0 : this.straight * smoothstep(-3 * d.y);
    // edge direction follows the motion of the tip
    this.prevTipDir.copy(this.tipDir);
    this.tipDir.copy(d);
    if (instant) {
      this.edgeDir.copy(F).addScaled(d, -F.dot(d));
      if (this.edgeDir.lenSq() < 0.09) this.edgeDir.set(0, -1, 0).addScaled(d, d.y);
      this.edgeDir.normalize();
    } else {
      const mv = _c.subVectors(this.tipDir, this.prevTipDir);
      mv.addScaled(d, -mv.dot(d));
      const speed = mv.len() / dt;
      if (speed > 0.8) {
        mv.normalize();
        // the blade has two edges: lead with whichever is closer instead of spinning it round
        if (mv.dot(this.edgeDir) < 0) mv.scale(-1);
        this.edgeDir.lerp(mv, Math.min(1, dt * 22 * Math.min(1, speed / 3) * (1 - this.straight * smoothstep(-2 * d.y)))); // (keeps its edge while a chop runs out)
      }
      // default edge: toward the front (or downward when the tip already points forward)
      _c.copy(F).addScaled(d, -F.dot(d));
      if (_c.lenSq() < 0.09) _c.set(0, -1, 0).addScaled(d, d.y);
      if (_c.lenSq() > 1e-4) { _c.normalize(); if (_c.dot(this.edgeDir) < 0) _c.scale(-1); this.edgeDir.lerp(_c, Math.min(1, dt * 1.5)); }
      this.edgeDir.addScaled(d, -this.edgeDir.dot(d));
      if (this.edgeDir.lenSq() < 1e-6) this.edgeDir.copy(UP).addScaled(d, -d.y);
      this.edgeDir.normalize();
    }
    const X = _c.crossVectors(d, this.edgeDir).normalize();
    const Z = _a.crossVectors(X, d).normalize();
    this.swTargetQ.setFromBasis(X, d, Z);
    // each hand must be able to reach its grip from where its shoulder has turned to
    const across = new V3(-1, 0, 0).applyQuat(torso.q); across.y = 0;
    if (across.lenSq() > 0.1) across.normalize(); else across.copy(R);
    const reach = GEO.uArmLen + GEO.fArmLen + GEO.handOff - 0.035;
    for (let it = 0; it < 3; it++) {
      for (const side of ['R', 'L']) {
        const shoulder = _a.copy(base).addScaled(UP, GEO.shoulderY - GEO.torsoY).addScaled(across, (side === 'R' ? 1 : -1) * GEO.shoulderX);
        const gp = side === 'R' ? SWORD_GEO.gripR : SWORD_GEO.gripL;
        const grip = _b.copy(gp).sub(SWORD_GEO.gripCenter).applyQuat(this.swTargetQ).add(P);
        const dv = grip.sub(shoulder); const dl = dv.len();
        if (dl > reach) P.addScaled(dv, -(dl - reach) / dl);
      }
    }
  }

  // IK for one arm toward the sword grip (target pose). Optionally snaps bodies (spawn).
  _armIK(side, snap) {
    const torso = this.parts.torso;
    const sx = side === 'R' ? -1 : 1;
    const shoulder = torso.localToWorld(_d.set(sx * GEO.shoulderX, GEO.shoulderY - GEO.torsoY, 0), new V3());
    const gp = side === 'R' ? SWORD_GEO.gripR : SWORD_GEO.gripL;
    const target = new V3().copy(gp).sub(SWORD_GEO.gripCenter).applyQuat(this.swTargetQ).add(this.swTargetPos);
    // elbow pole: down, outward, slightly back
    const right = _e.set(-1, 0, 0).applyQuat(torso.q);
    const pole = new V3(0, -1, 0).addScaled(right, -sx * 0.9).addScaled(_f.set(0, 0, 1).applyQuat(torso.q), -0.3);
    const d1 = new V3(), d2 = new V3();
    ik2(shoulder, target, GEO.uArmLen, GEO.fArmLen + GEO.handOff, pole, d1, d2);
    const q1 = new Quat(), q2 = new Quat();
    limbOrient(d1, d2, 1, _f.set(0, 0, 1).applyQuat(torso.q), q1, q2);
    if (snap) {
      const ua = this.parts['uArm' + side], fa = this.parts['fArm' + side], hd = this.parts['hand' + side];
      ua.q.copy(q1); ua.pos.copy(shoulder).addScaled(d1, GEO.uArmLen / 2);
      const elbow = _a.copy(shoulder).addScaled(d1, GEO.uArmLen);
      fa.q.copy(q2); fa.pos.copy(elbow).addScaled(d2, GEO.fArmLen / 2);
      hd.q.copy(q2); hd.pos.copy(elbow).addScaled(d2, GEO.fArmLen + GEO.handOff);
    }
    return { q1, q2 };
  }

  // ------------------------------------------------------------- per-frame control
  update(dt) {
    this.time += dt;
    for (const side of ['R', 'L']) {
      const ft = this.parts['foot' + side];
      if (ft.grounded) ft.lastGround = this.time;
      ft.planted = this.time - (ft.lastGround ?? -1) < 0.08;
      ft.groundTime = ft.grounded ? (ft.groundTime || 0) + dt : 0; // continuous contact time
    }
    this._computeCOM();
    const P = this.parts, J = this.joints, FC = CONFIG.FIGHTER;
    const torso = P.torso;
    if (!this.alive) { this._limp(); return; }

    // ---- fallen detection
    const tUp = _a.set(0, 1, 0).applyQuat(torso.q);
    const tilt = Math.acos(clamp(tUp.y, -1, 1));
    this.tilt = tilt;
    const lowHead = P.head.pos.y < 0.85 && !this.detached.head;
    const lowHips = torso.pos.y < 0.8;
    if (!this.fallen && (tilt > FC.FALL_TILT || lowHead || lowHips)) { this.fallen = true; this.fallenTime = 0; this.gettingUp = 0; }
    if (this.fallen) {
      this.fallenTime += dt;
      if (this.fallenTime > FC.GETUP_DELAY && this.canGetUp()) this.gettingUp = Math.min(1, this.gettingUp + dt / 1.2);
      if (tilt < 0.35 && torso.pos.y > 1.0) { this.fallen = false; this.gettingUp = 0; }
    }

    // ---- facing
    let wantYaw = this.facing;
    if (this.opponent && !this.pedestal) {
      const o = this.opponent.parts.torso.pos;
      const dx = o.x - torso.pos.x, dz = o.z - torso.pos.z;
      if (dx * dx + dz * dz > 0.04) wantYaw = Math.atan2(dx, dz);
    } else if (this.faceMove && this.input.mx * this.input.mx + this.input.mz * this.input.mz > 0.04 && !this.pedestal) {
      wantYaw = Math.atan2(this.input.mx, this.input.mz);
    }
    const dyaw = wrapAngle(wantYaw - this.facing);
    this.facing = wrapAngle(this.facing + clamp(dyaw, -FC.TURN_RATE * dt, FC.TURN_RATE * dt));

    this._moveIntent(dt);

    // ---- strength from limb state
    const legOK = { R: this._legStrength('R'), L: this._legStrength('L') };

    this._gaitUpdate(dt, legOK);
    // Feet left behind: the muscles give way instead of fighting a fall that can't be stopped
    const lost = this.pedestal ? 0 : smoothstep((this.stagger - FC.LOST_FROM) / (FC.LOST_AT - FC.LOST_FROM));
    this.brace = this.fallen ? this.gettingUp : Math.min(1 - lost, this.brace + dt * 5);
    this._legsControl(dt, legOK);
    this._legPush(dt, legOK);
    this._torsoAssist(dt, tilt);
    this._armsControl(dt);
    // neck
    const neckK = this.disabled.head ? 0 : 6 + 49 * this.brace;
    _q.setFromYaw(this.facing);
    _q2.setFromAxisAngle(1, 0, 0, 0.12); _q.multiply(_q2);
    J.neck.driveTarget.copy(_q);
    setDrive(J.neck, DRIVE_CHILD_WORLD, neckK, 18, 60);
  }

  // Smooth walking velocity, and which way the hips point. Going sideways the body turns
  // part-way into the direction of travel (the blade keeps pointing at the opponent), so
  // the legs can take real strides instead of shuffling.
  _moveIntent(dt) {
    const FC = CONFIG.FIGHTER;
    const want = new V3(this.input.mx, 0, this.input.mz);
    if (this.pedestal || this.fallen) want.set(0, 0, 0);
    let l = want.len(); if (l > 1) { want.scale(1 / l); l = 1; }
    let turn = 0;
    if (l > 0.12) {
      const rel = wrapAngle(Math.atan2(want.x, want.z) - this.facing), a = Math.abs(rel);
      if (a > 2.1) this.backing = true; else if (a < 1.75) this.backing = false;
      turn = clamp(this.backing ? wrapAngle(rel + Math.PI) : rel, -1.5, 1.5) * FC.HIP_TURN;
      want.scale(FC.WALK_SPEED * lerp(1, this.backing ? FC.BACK_SPEED : FC.SIDE_SPEED, this.backing ? smoothstep((a - 1.2) / 1.2) : Math.sin(a)));
    } else want.set(0, 0, 0);
    const legs = Math.min(this._legStrength('R'), this._legStrength('L'));
    want.scale(lerp(0.45, 1, legs));
    // the legs drive a thrust (a lunge) and step into a full swing, unless he's already close
    const SC = CONFIG.SWORD, out = this.chamber > 0.6;
    if (out && !this.wasOut) this.lunge = SC.LUNGE_TIME;
    this.wasOut = out; this.lunge = this.pulling ? 0 : this.lunge - dt;
    let accel = FC.WALK_ACCEL; this.foeGap = 0;
    if (this.opponent && this.swordHeld && !this.pedestal && !this.fallen && legs > 0.9 && !this.backing) {
      const o = this.opponent.parts.torso.pos, t = this.parts.torso.pos, gap = this.foeGap = Math.hypot(o.x - t.x, o.z - t.z);
      const go = (this.lunge > 0 ? SC.LUNGE_SPEED : SC.SWING_STEP * smoothstep((this.effort - 0.6) / 0.3)) * smoothstep((gap - 0.75) / 0.3) * smoothstep((2.4 - gap) / 0.4);
      if (go > 0.05) { want.x += Math.sin(this.facing) * go; want.z += Math.cos(this.facing) * go; accel = this.lunge > 0 ? 14 : 6; }
    }
    const dv = want.sub(this.moveVel), m = dv.len(), maxD = accel * dt;
    if (m > maxD) dv.scale(maxD / m);
    this.moveVel.add(dv);
    const yawWant = this.facing + turn;
    this.bodyYaw = wrapAngle(this.bodyYaw + clamp(wrapAngle(yawWant - this.bodyYaw), -FC.TURN_RATE * dt, FC.TURN_RATE * dt));
  }

  canGetUp() {
    // needs at least one working leg and the head on
    return !this.detached.head && (this._legStrength('R') > 0.3 || this._legStrength('L') > 0.3);
  }

  _legStrength(side) {
    if (this.detached['thigh' + side] || this.detached['shin' + side]) return 0;
    if (this.disabled['thigh' + side] || this.disabled['shin' + side]) return 0.0;
    let s = 1;
    if (this.detached['foot' + side]) s *= 0.55;
    else if (this.disabled['foot' + side]) s *= 0.7;
    return s;
  }

  _gaitUpdate(dt, legOK) {
    const g = this.gait, FC = CONFIG.FIGHTER, P = this.parts;
    const F = this.heading(new V3()), R = new V3(-F.z, 0, F.x);
    g.cooldown -= dt;
    const vd = this.moveVel; this.desiredVel = vd;
    const speed = vd.len(), walking = speed > 0.12;
    const footR = P.footR.pos, footL = P.footL.pos;
    // capture point: where the body is falling to
    const w0 = Math.sqrt(Math.max(0.5, this.com.y) / 9.81);
    const cp = new V3(this.com.x + this.comVel.x * w0, 0, this.com.z + this.comVel.z * w0);
    this.capturePoint = cp;
    const canStep = { R: legOK.R > 0.3 && !this.detached.footR, L: legOK.L > 0.3 && !this.detached.footL };
    // how far the falling body is outside the line between his (working) feet
    const fa = canStep.L ? footL : footR, fb = canStep.R ? footR : footL;
    const lx = fb.x - fa.x, lz = fb.z - fa.z, ll = lx * lx + lz * lz;
    const lt = ll > 1e-6 ? clamp(((cp.x - fa.x) * lx + (cp.z - fa.z) * lz) / ll, 0, 1) : 0;
    const outside = this.stagger = Math.hypot(cp.x - fa.x - lx * lt, cp.z - fa.z - lz * lt);

    if (canStep.R !== canStep.L) return this._hopUpdate(dt, canStep.R ? 'R' : 'L', cp, vd, F, R);

    if (g.swing) {
      const side = g.swing;
      // hurry when the body is getting away from the standing foot
      const st = P['foot' + (side === 'R' ? 'L' : 'R')].pos;
      const run = Math.hypot(cp.x - st.x, cp.z - st.z);
      g.phase += (dt / g.dur) * (1 + 0.8 * smoothstep((run - 0.42) / 0.25));
      if (g.phase < 0.8) this._stepTarget(side, vd, F, R, g.target);
      const landed = g.phase > 0.7 && P['foot' + side].grounded;
      if (landed || g.phase > 1.7 || this.fallen || legOK[side] <= 0.3) {
        g.lastSwing = side; g.swing = null; g.cooldown = walking ? 0 : 0.05; g.stepCount++;
      }
    }
    if (g.swing || g.cooldown > 0 || this.fallen) return;

    // decide whether to step
    let want = null;
    const reachR = this._footReach('R'), reachL = this._footReach('L');
    const other = g.lastSwing === 'R' ? 'L' : 'R';
    if (walking) {
      want = other;
      // starting to walk: lead with the foot that is behind (or on the side we're going to)
      if (!g.walking) {
        const along = (p) => p.x * vd.x + p.z * vd.z;
        const lat = vd.dot(R) / speed;
        want = Math.abs(lat) > 0.6 ? (lat > 0 ? 'R' : 'L') : (along(footR) < along(footL) ? 'R' : 'L');
      }
    } else if (outside > 0.085 || Math.max(reachR, reachL) > 0.34) {
      want = this._rescueFoot(vd, F, R, cp);
    } else if (this.comVel.len() < 0.35) {
      // settle back into a comfortable stance
      const a = this._idealFoot('R', F, R), b = this._idealFoot('L', F, R);
      const dR = Math.hypot(footR.x - a.x, footR.z - a.z) + 0.25 * Math.max(0, Math.abs(this._footYawErr('R')) - 0.3);
      const dL = Math.hypot(footL.x - b.x, footL.z - b.z) + 0.25 * Math.max(0, Math.abs(this._footYawErr('L')) - 0.3);
      if (Math.max(dR, dL) > 0.13) want = dR > dL ? 'R' : 'L';
    }
    if (walking && g.walking && outside > 0.42) want = this._rescueFoot(vd, F, R, cp); // stumbling
    g.walking = walking;
    if (want && !canStep[want]) want = want === 'R' ? 'L' : 'R';
    if (!want || !canStep[want]) return;
    // can only lift a foot if the other one is on the ground
    const st = want === 'R' ? 'L' : 'R';
    if (!(P['foot' + st].groundTime > 0.03) && !P['shin' + st].grounded) return;
    g.swing = want; g.phase = 0;
    g.start.copy(P['foot' + want].pos);
    g.dur = walking ? lerp(FC.STEP_TIME * 1.2, FC.STEP_TIME, Math.min(1, speed / FC.WALK_SPEED)) : FC.STEP_TIME * (outside > 0.12 ? 0.72 : 0.95);
    this._stepTarget(want, vd, F, R, g.target);
  }

  // Which foot can best be put under a falling body?
  _rescueFoot(vd, F, R, cp) {
    const g = this.gait, to = new V3(), score = {};
    g.phase = 0; g.dur = CONFIG.FIGHTER.STEP_TIME * 0.8;
    for (const sd of ['R', 'L']) {
      const st = this.parts['foot' + (sd === 'R' ? 'L' : 'R')].pos;
      this._stepTarget(sd, vd, F, R, to);
      score[sd] = Math.hypot(to.x - cp.x, to.z - cp.z) + 0.8 * Math.hypot(st.x - cp.x, st.z - cp.z);
    }
    return score.R < score.L ? 'R' : 'L';
  }

  // One good leg left: he can only get around by hopping on it.
  _hopUpdate(dt, side, cp, vd, F, R) {
    const g = this.gait, foot = this.parts['foot' + side];
    if (g.swing && g.swing !== side) g.swing = null;
    if (this.fallen) { g.swing = null; g.hop = 0; return; }
    const aim = () => {
      const v = this.comVel, left = Math.max(0, 1 - g.phase) * g.dur;
      g.target.set(this.com.x + v.x * left + (v.x - vd.x) * 0.3, 0, this.com.z + v.z * left + (v.z - vd.z) * 0.3);
    };
    if (g.hop > 0) { // crouched push-off
      g.hop -= dt;
      if (g.hop <= 0) { g.hop = 0; g.swing = side; g.phase = 0; g.dur = 0.26; g.start.copy(foot.pos); aim(); }
    } else if (g.swing) {
      g.phase += dt / g.dur;
      if (g.phase < 0.8) aim();
      if ((g.phase > 0.6 && foot.grounded) || g.phase > 1.8) { g.swing = null; g.cooldown = 0.12; g.stepCount++; }
    } else if (g.cooldown <= 0 && foot.groundTime > 0.05 && (vd.lenSq() > 0.02 || Math.hypot(cp.x - foot.pos.x, cp.z - foot.pos.z) > 0.09)) g.hop = 0.13;
  }

  // horizontal distance from a foot's ankle to its hip
  _footReach(side) {
    const P = this.parts;
    const ank = P['shin' + side].localToWorld(_b.set(0, -GEO.shinLen / 2, 0), _c);
    const hip = P.torso.localToWorld(_b.set((side === 'R' ? -1 : 1) * GEO.hipX, GEO.hipY - GEO.torsoY, 0), _d);
    return Math.hypot(hip.x - ank.x, hip.z - ank.z);
  }

  _footYawErr(side) {
    const f = _a.set(0, 0, 1).applyQuat(this.parts['foot' + side].q);
    return wrapAngle(Math.atan2(f.x, f.z) - this.bodyYaw);
  }

  _idealFoot(side, F, R) {
    const s = side === 'R' ? 1 : -1;
    return new V3(this.com.x, 0, this.com.z).addScaled(R, s * 0.14).addScaled(F, s * 0.07 + 0.02);
  }

  // Where to put the swinging foot (Raibert's rule): under where the hip will be when the
  // foot lands, half a stride ahead, plus a correction for going faster or slower than wanted.
  _stepTarget(side, vd, F, R, out) {
    const s = side === 'R' ? 1 : -1, g = this.gait, FC = CONFIG.FIGHTER;
    const stance = this.parts['foot' + (side === 'R' ? 'L' : 'R')].pos;
    const v = this.comVel, left = Math.max(0, 1 - g.phase) * g.dur;
    const walking = vd.lenSq() > 0.0144;
    const ahead = walking ? g.dur * FC.STEP_AHEAD : 0, fb = walking ? FC.STEP_FEEDBACK : 0.3;
    out.set(this.com.x + v.x * left + vd.x * ahead + (v.x - vd.x) * fb, 0, this.com.z + v.z * left + vd.z * ahead + (v.z - vd.z) * fb);
    out.addScaled(R, s * (walking ? 0.10 : 0.13)).addScaled(F, (walking ? 0.03 : 0.02 + s * 0.06));
    // no crossing, not too wide, not too far
    const rel = _a.subVectors(out, stance); rel.y = 0;
    const lat = rel.dot(R) * s;
    if (lat < 0.13) out.addScaled(R, s * (0.13 - lat)); else if (lat > 0.58) out.addScaled(R, -s * (lat - 0.58));
    rel.subVectors(out, stance); rel.y = 0;
    const L = rel.len(); if (L > 0.72) out.copy(stance).addScaled(rel, 0.72 / L);
    out.y = 0;
    const rr = Math.hypot(out.x, out.z), lim = this.world.arenaRadius - 0.15;
    if (rr > lim) { out.x *= lim / rr; out.z *= lim / rr; }
    return out;
  }

  _legsControl(dt, legOK) {
    const P = this.parts, J = this.joints, FC = CONFIG.FIGHTER, g = this.gait;
    const torso = P.torso;
    const F = this.heading(new V3()), R = new V3(-F.z, 0, F.x);
    const soft = 0.05 + 0.95 * this.brace; // limp while falling or lying down
    // desired torso orientation: upright, facing, leaning into acceleration and thrusts
    const vd = this.desiredVel || this.moveVel, b = this.lead, arm = this.swordHeld ? 1 : 0, C = CONFIG.SWORD;
    const velErr = new V3().subVectors(vd, this.comVel); velErr.y = 0;
    const leanF = clamp(velErr.dot(F) * 0.07, -0.08, 0.12) + 0.03 + 0.24 * this.reachOut + arm * (b.y > SWORD_GUARD.y ? -C.BODY_BEND * 1.3 * (b.y - SWORD_GUARD.y) : C.BODY_BEND * (0.3 + 0.7 * this.effort) * (SWORD_GUARD.y - b.y)), // back with the sword overhead, then down into the chop
      leanR = clamp(velErr.dot(R) * 0.05, -0.08, 0.08) + arm * 0.15 * b.x;
    // the whole body winds up and turns through the swing, ahead of the blade
    const twist = (-b.x * CONFIG.SWORD.BODY_TURN - 0.4 * this.chamber * (1 - this.reachOut) + 0.25 * this.reachOut) * arm;
    const torsoTarget = new Quat().setFromYaw(this.bodyYaw + twist);
    torsoTarget.premultiply(_q.setFromAxisAngle(R.x, R.y, R.z, -leanF)); // pitch forward about the right axis
    torsoTarget.premultiply(_q.setFromAxisAngle(F.x, F.y, F.z, leanR));
    this.torsoTarget = torsoTarget;

    const tuck = this.fallen && this.gettingUp < 0.5; // getting up: first pull the feet in under the body
    const stance = tuck ? [] : ['R', 'L'].filter((sd) => legOK[sd] > 0 && g.swing !== sd && P['foot' + sd].planted);
    this.stance = stance;
    const nStance = Math.max(1, stance.length);
    const d1 = new V3(), d2 = new V3(), qT = new Quat(), qS = new Quat();
    for (const side of ['R', 'L']) {
      const s = side === 'R' ? 1 : -1;
      const hipJ = J['hip' + side], kneeJ = J['knee' + side], ankJ = J['ankle' + side];
      const k = legOK[side] * soft;
      const shin = P['shin' + side], foot = P['foot' + side];
      hipJ.groundChild = kneeJ.groundChild = ankJ.groundChild = false;
      if (legOK[side] <= 0 || this.detached['thigh' + side]) { // dead leg: dangles
        hipJ.driveTarget.identity(); kneeJ.driveTarget.identity(); ankJ.driveTarget.identity();
        setDrive(hipJ, DRIVE_REL, this.detached['thigh' + side] ? 0 : 6, 4, 20);
        setDrive(kneeJ, DRIVE_REL, 3, 3, 10);
        setDrive(ankJ, DRIVE_REL, 2, 2, 5);
        continue;
      }
      const hipPos = torso.localToWorld(_b.set(-s * GEO.hipX, GEO.hipY - GEO.torsoY, 0), new V3());
      if (stance.includes(side)) {
        // ---- standing leg: only shapes itself between hip and foot. The weight is carried
        // by _legPush, and the hip muscle holds the torso up against this leg.
        const ank = shin.localToWorld(_b.set(0, -GEO.shinLen / 2, 0), new V3());
        ank.y = GEO.ankleY;
        const K = _e.copy(F).scale(Math.cos(twist * 0.45)).addScaled(R, -Math.sin(twist * 0.45)); // knees and hips turn into the swing
        ik2(hipPos, ank, GEO.thighLen, GEO.shinLen, K, d1, d2);
        limbOrient(d1, d2, -1, K, qT, qS);
        hipJ.driveTarget.copy(torsoTarget);
        hipJ.groundChild = true;
        setDrive(hipJ, DRIVE_PARENT_WORLD, (FC.HIP_STIFF * k) / nStance, FC.HIP_DAMP, (FC.HIP_TORQUE * k) / nStance);
        kneeJ.driveTarget.copy(qT).conjugate().multiply(qS);
        setDrive(kneeJ, DRIVE_REL, 260 * k, 20, 130 * k);
        ankJ.driveTarget.copy(qS);
        ankJ.groundChild = true;
        setDrive(ankJ, DRIVE_PARENT_WORLD, 140 * k, 14, 50 * k);
      } else {
        // ---- swinging leg (or reaching down for the floor)
        const fp = new V3();
        if (g.swing === side) {
          const t = g.phase;
          fp.copy(g.start).lerp(g.target, smoothstep(Math.min(1, t * 1.12)));
          if (legOK.R <= 0.3 || legOK.L <= 0.3) fp.y = GEO.foot.h / 2 + (t < 0.35 ? 0.03 : -0.08); // hopping: reach for the floor
          else fp.y = GEO.foot.h / 2 + (t < 1 ? FC.STEP_LIFT * Math.sin(Math.PI * Math.min(1, t)) : -0.12 * Math.min(1, t - 1) * 2);
        } else {
          fp.set(this.com.x, tuck ? 0.05 : 0, this.com.z).addScaled(R, s * 0.12);
        }
        const ankT = new V3().copy(fp).addScaled(UP, GEO.ankleY - GEO.foot.h / 2).addScaled(F, -GEO.foot.fwd);
        ik2(hipPos, ankT, GEO.thighLen, GEO.shinLen, F, d1, d2);
        limbOrient(d1, d2, -1, F, qT, qS);
        hipJ.driveTarget.copy(qT);
        setDrive(hipJ, DRIVE_CHILD_WORLD, 420 * k, 34, 200 * k);
        kneeJ.driveTarget.copy(qT).conjugate().multiply(qS);
        setDrive(kneeJ, DRIVE_REL, 340 * k, 30, 150 * k);
        ankJ.driveTarget.copy(_q.setFromYaw(this.bodyYaw));
        setDrive(ankJ, DRIVE_CHILD_WORLD, 60 * k, 16, 35);
        void foot;
      }
    }
  }

  // The push of the standing legs, always as an equal and opposite pair between the torso
  // and the feet on the floor, so the floor's grip is what really holds and moves him.
  //
  // This is where balance comes from, and it obeys the same rule as a real body: a leg can
  // only push along a line that starts under the feet. The wanted sideways push is turned
  // into a pressure point on the floor, and that point is clamped to the footprint plus a
  // little (BALANCE_HELP). Once the body hangs too far outside his feet no push can save
  // him: he has to get a foot under it in time, or he goes down.
  _legPush(dt, legOK) {
    const P = this.parts, FC = CONFIG.FIGHTER, torso = P.torso, G = 9.81;
    this.pushForce = this.pushForce || new V3(); this.pushForce.set(0, 0, 0);
    if (this.brace < 0.05 || (this.fallen && this.gettingUp < 0.5)) return;
    const m = this.attachedMass;
    const hipMid = torso.localToWorld(_b.set(0, GEO.hipY - GEO.torsoY, 0), new V3());
    const legs = [];
    let H = 0, power = 0;
    for (const sd of this.stance) {
      const foot = P['foot' + sd];
      if (legOK[sd] <= 0.3) continue;
      const hip = torso.localToWorld(_b.set((sd === 'R' ? -1 : 1) * GEO.hipX, GEO.hipY - GEO.torsoY, 0), new V3());
      const ank = P['shin' + sd].localToWorld(_b.set(0, -GEO.shinLen / 2, 0), new V3());
      const horiz = Math.hypot(hip.x - ank.x, hip.z - ank.z), L = hip.distTo(ank);
      const can = legOK[sd] * (1 - smoothstep((L - 0.835) / 0.03)) * (0.5 + 0.5 * smoothstep(foot.groundTime / 0.06)); // a straight leg can't push
      if (can <= 0.01) continue;
      legs.push({ foot, can });
      H = Math.max(H, GEO.ankleY + Math.sqrt(Math.max(0.09, 0.825 * 0.825 - horiz * horiz)));
      power = Math.max(power, can);
    }
    if (!legs.length) return;
    // the knees bend into a wind-up and sink with the blow
    H = Math.min(H, FC.STAND_HEIGHT - (this.swordHeld ? 0.04 * Math.min(1, Math.abs(this.lead.x)) + 0.08 * this.effort + 0.05 * this.reachOut : 0));
    if (this.fallen) { H = Math.min(H, hipMid.y + 0.16); power *= this.gettingUp; }
    let Fy = m * (0.84 * G + 150 * (H - hipMid.y) - 20 * torso.vel.y);
    if (this.gait.hop > 0) Fy = m * G * 1.75;
    Fy = clamp(Fy, 0, 1.9 * m * G) * power * (this.fallen ? 1 : 0.35 + 0.65 * this.brace);
    if (Fy < 1) return;

    // ---- support line between the feet that carry weight
    const a = legs[0].foot.pos, b = legs.length > 1 ? legs[1].foot.pos : a;
    const vd = this.moveVel, walking = vd.lenSq() > 0.0144, v = this.comVel;
    let ax, az; // wanted acceleration
    if (walking) { ax = (vd.x - v.x) * FC.WALK_GRIP; az = (vd.z - v.z) * FC.WALK_GRIP; }
    else {
      // weight on the back foot while winding up, onto the front foot with the blow
      const F = this.heading(_c), drive = this.swordHeld ? 0.10 * this.effort + 0.06 * this.reachOut - 0.06 * Math.min(1, Math.abs(this.lead.x)) - 0.015 : -0.015;
      const side = this.swordHeld ? 0.035 * this.lead.x : 0; // right = (-F.z, F.x)
      ax = ((a.x + b.x) / 2 + drive * F.x - side * F.z - this.com.x) * 24 - v.x * 8; az = ((a.z + b.z) / 2 + drive * F.z + side * F.x - this.com.z) * 24 - v.z * 8;
    }
    const h = Math.max(0.5, this.com.y), kk = h / G;
    let px = this.com.x - ax * kk, pz = this.com.z - az * kk; // where the floor pressure would have to be
    const sx = b.x - a.x, sz = b.z - a.z, s2 = sx * sx + sz * sz;
    const t = s2 > 1e-6 ? clamp(((px - a.x) * sx + (pz - a.z) * sz) / s2, 0, 1) : 0;
    const qx = a.x + sx * t, qz = a.z + sz * t;
    const ox = px - qx, oz = pz - qz, o = Math.hypot(ox, oz), lim = FC.FOOT_SUPPORT + FC.BALANCE_HELP;
    if (o > lim) { px = qx + (ox * lim) / o; pz = qz + (oz * lim) / o; }
    let Fx = Fy * (this.com.x - px) / h, Fz = Fy * (this.com.z - pz) / h;
    const fh = Math.hypot(Fx, Fz), maxF = 0.9 * Fy; if (fh > maxF) { Fx *= maxF / fh; Fz *= maxF / fh; }
    torso.force.x += Fx; torso.force.y += Fy; torso.force.z += Fz;
    legs.forEach((l, i) => { // each foot takes the share of the weight that is above it
      const w = legs.length === 1 ? 1 : i ? t : 1 - t;
      l.foot.force.x -= Fx * w; l.foot.force.y -= Fy * w; l.foot.force.z -= Fz * w;
    });
    this.pushForce.set(Fx, Fy, Fz);
  }

  // weak "core" torque toward upright that fades out when badly tilted (so falls happen),
  // plus the get-up assist after a fall
  _torsoAssist(dt, tilt) {
    const P = this.parts, torso = P.torso, FC = CONFIG.FIGHTER;
    const anyFoot = P.footR.grounded || P.footL.grounded || P.shinR.grounded || P.shinL.grounded;
    let k = 0;
    if (this.fallen) k = this.gettingUp;
    else if (anyFoot) k = this.brace * (1 - smoothstep((tilt - 0.35) / (FC.FALL_TILT - 0.35)));
    const legs = Math.max(this._legStrength('R'), this._legStrength('L'));
    k *= Math.max(0.15, legs);
    if (k <= 0.001) return;
    const tq = this.torsoTarget || _q.setFromYaw(this.facing);
    const err = _q2.copy(tq).multiply(_q.copy(torso.q).conjugate());
    if (err.w < 0) { err.x = -err.x; err.y = -err.y; err.z = -err.z; err.w = -err.w; }
    const ex = err.x * 2, ez = err.z * 2; // ignore yaw (y)
    const maxT = FC.UPRIGHT_ASSIST * (this.fallen ? 4 : 1);
    let tx = (ex * 900 - torso.angVel.x * 80) * k, tz = (ez * 900 - torso.angVel.z * 80) * k;
    const m = Math.hypot(tx, tz);
    if (m > maxT * k) { tx *= (maxT * k) / m; tz *= (maxT * k) / m; }
    torso.torque.x += tx; torso.torque.z += tz;
    if (this.fallen && this.gettingUp > 0) {
      // a hand's help off the floor: enough to get the hips over the feet, the legs do the rest
      const help = smoothstep(this.gettingUp / 0.5) * (this.gettingUp < 0.5 ? 0.8 : 0.45);
      const top = this.gettingUp < 0.5 ? 0.72 : 1.2;
      const lift = clamp((top - torso.pos.y) * 2500 - torso.vel.y * 400, 0, this.attachedMass * 9.81 * help);
      torso.force.y += lift;
    }
  }

  _armsControl(dt) {
    const P = this.parts, J = this.joints;
    this._strokeUpdate(dt);
    this._moveAim(dt);
    this._computeSwordTarget(this.aim.x, this.aim.y, false, dt);
    // sword drive strength from the arms holding it
    let armStr = 0;
    for (const side of ['R', 'L']) armStr += this._armWorks(side) ? 0.5 : 0;
    if (!this.swordHeld) armStr = 0;
    armStr *= 0.12 + 0.88 * this.brace;
    armStr *= this.bind; // blade stuck in someone
    this.swordDrive.strength = armStr;
    const torso = P.torso;
    // where the hilt and blade should be, and how fast the arms are taking them there
    const D = this.swordDrive, was = this._wasP || (this._wasP = new V3()), wasQ = this._wasQ || (this._wasQ = new Quat());
    const known = this._wasSet; this._wasSet = true;
    was.copy(D.localPos); wasQ.copy(D.localQ);
    D.localPos.copy(this.swTargetPos).sub(torso.pos).applyQuatInv(torso.q);
    D.localQ.copy(torso.q).conjugate().multiply(this.swTargetQ);
    if (known) {
      D.vel.subVectors(D.localPos, was).scale(1 / dt).applyQuat(torso.q);
      quatToRotVec(_q.copy(D.localQ).multiply(wasQ.conjugate()), D.spin).scale(1 / dt).applyQuat(torso.q);
      const v = D.vel.len(), w = D.spin.len(); if (v > 6) D.vel.scale(6 / v); if (w > 26) D.spin.scale(26 / w);
    }
    for (const side of ['R', 'L']) {
      const sh = J['shoulder' + side], el = J['elbow' + side], wr = J['wrist' + side];
      if (this.detached['uArm' + side]) { setDrive(sh, DRIVE_OFF, 0, 0, 0); setDrive(el, DRIVE_REL, 2, 2, 5); setDrive(wr, DRIVE_REL, 1, 1, 2); continue; }
      const works = this._armWorks(side) && this.swordHeld;
      const ik = this._armIK(side, false);
      if (works) {
        const a = 0.1 + 0.9 * this.brace;
        sh.driveTarget.copy(ik.q1); setDrive(sh, DRIVE_CHILD_WORLD, 170 * a, 24 * a, 150 * a);
        el.driveTarget.copy(ik.q1).conjugate().multiply(ik.q2); setDrive(el, DRIVE_REL, 95 * a, 18 * a, 90 * a);
        wr.driveTarget.copy(this.swTargetQ); setDrive(wr, DRIVE_CHILD_WORLD, 4, 4, 6);
      } else {
        // free (no sword or disabled): hang loosely / guard pose if healthy
        const healthy = !this.disabled['uArm' + side] && !this.disabled['fArm' + side];
        if (healthy) {
          _q.copy(torso.q).multiply(_q2.setFromAxisAngle(1, 0, 0, -0.5));
          sh.driveTarget.copy(_q); setDrive(sh, DRIVE_CHILD_WORLD, 40, 10, 50);
          el.driveTarget.setFromAxisAngle(1, 0, 0, -1.2); setDrive(el, DRIVE_REL, 25, 8, 30);
        } else {
          setDrive(sh, DRIVE_REL, 2, 2, 4); el.driveTarget.identity(); setDrive(el, DRIVE_REL, 2, 2, 4);
        }
        setDrive(wr, DRIVE_REL, 1, 1, 2);
      }
    }
  }

  _armWorks(side) {
    if (!this.gripActive[side]) return false;
    for (const n of ['uArm', 'fArm', 'hand']) if (this.detached[n + side] || this.disabled[n + side]) return false;
    return true;
  }

  _limp() {
    for (const j of Object.values(this.joints)) {
      if (!j.enabled) continue;
      j.driveTarget.identity();
      setDrive(j, DRIVE_REL, 1.5, 3, 4);
    }
    this.swordDrive.strength = 0;
    if (this.swordHeld && this.time - this.deathTime > 0.25) this.dropSword();
  }

  // ------------------------------------------------------------- damage-related state changes
  dropSword() {
    for (const side of ['R', 'L']) this.releaseGrip(side);
    this.swordHeld = false;
    this.swordDrive.strength = 0;
  }
  releaseGrip(side) {
    if (!this.gripActive[side]) return;
    this.gripActive[side] = false;
    const g = this.grips[side];
    if (g) this.world.removeJoint(g);
    if (!this.gripActive.R && !this.gripActive.L) { this.swordHeld = false; this.swordDrive.strength = 0; }
  }
  // detach limb (and its sub-tree) at its joint to the parent
  sever(limb) {
    const info = LIMB_INFO[limb];
    if (!info.parent || this.detached[limb]) return [];
    const j = this.joints[info.joint];
    if (j) this.world.removeJoint(j);
    const removed = [];
    const mark = (n) => { this.detached[n] = true; removed.push(n); for (const c of CHILDREN[n]) mark(c); };
    mark(limb);
    for (const side of ['R', 'L']) if (removed.includes('hand' + side) || removed.includes('fArm' + side) || removed.includes('uArm' + side)) this.releaseGrip(side);
    // limp joints inside the severed part
    for (const n of removed) for (const c of CHILDREN[n]) {
      const cj = this.joints[LIMB_INFO[c].joint];
      if (cj) { cj.driveTarget.identity(); setDrive(cj, DRIVE_REL, 1, 2, 3); }
    }
    return removed;
  }
  disable(limb) {
    if (this.disabled[limb]) return;
    this.disabled[limb] = true;
    const side = limb.endsWith('R') ? 'R' : limb.endsWith('L') ? 'L' : null;
    if (side && (limb.startsWith('uArm') || limb.startsWith('fArm') || limb.startsWith('hand'))) this.releaseGrip(side);
  }
  kill() {
    if (!this.alive) return;
    this.alive = false; this.deathTime = this.time; this.hp = 0;
  }

  // Teleport the whole fighter to a fresh standing pose (new round)
  respawn(x, z, yaw) {
    // remove from world and rebuild bodies in place
    for (const b of this.bodies) { const i = this.world.bodies.indexOf(b); if (i >= 0) this.world.bodies.splice(i, 1); }
    for (const j of Object.values(this.joints)) this.world.removeJoint(j);
    if (this.grips) for (const j of Object.values(this.grips)) this.world.removeJoint(j);
    this.world.removeConstraint(this.swordDrive);
    this.parts = {}; this.joints = {}; this.bodies = [];
    this.origin.set(x, 0, z); this.yaw = yaw;
    this.alive = true; this.hp = CONFIG.FIGHTER.HP; this.wounds = []; this.bleedRate = 0;
    for (const n of LIMB_NAMES) { this.limbHp[n] = CONFIG.FIGHTER.LIMB_HP; this.disabled[n] = false; this.detached[n] = false; }
    this.swordHeld = true; this.gripActive = { R: true, L: true };
    this.fallen = false; this.fallenTime = 0; this.gettingUp = 0; this.bind = 1;
    this.input.mx = this.input.mz = 0; this.input.sx = SWORD_GUARD.x; this.input.sy = SWORD_GUARD.y;
    this._initControl();
    this._build();
    this.facing = yaw;
  }
}

// ---------------------------------------------------------------------
//  Which pairs of bodies may collide.
//  * different fighters: always
//  * own sword (while held): only with own legs and head
//  * severed parts: with everything except the part they're still jointed to
//  * own body: left leg parts vs right leg parts only
// ---------------------------------------------------------------------
const LEG_RE = /^(thigh|shin|foot)/;
const loose = (b) => { const f = b.owner; return !!f && (b === f.sword ? !f.swordHeld : f.detached[b.limb]); };
export function fighterPairFilter(a, b) {
  const f = a.owner;
  // walking legs brush past severed limbs and dropped swords instead of tripping over them
  if (loose(a) !== loose(b)) { const o = loose(a) ? b : a; if (o.owner && o.limb && LEG_RE.test(o.limb) && !o.owner.fallen) return false; }
  if (!f || f !== b.owner) return true;
  const sa = a === f.sword, sb = b === f.sword;
  if (sa || sb) {
    const other = sa ? b : a;
    if (!f.swordHeld) return true;
    const n = other.limb;
    if (f.detached[n]) return true;
    return LEG_RE.test(n) || n === 'head';
  }
  const na = a.limb, nb = b.limb;
  const da = f.detached[na], db = f.detached[nb];
  if (da || db) {
    if (da && db && (LIMB_INFO[na].parent === nb || LIMB_INFO[nb].parent === na)) return false;
    return true;
  }
  // his own legs only bump into each other when he is down (walking, they would trip him)
  return (f.fallen || !f.alive) && LEG_RE.test(na) && LEG_RE.test(nb) && na.slice(-1) !== nb.slice(-1);
}
