// =====================================================================
//  CONFIG.JS — every tunable number of Ragdoll Duelists in one place.
// =====================================================================
export const CONFIG = {
  VERSION: '2.3.0',

  PHYSICS: {
    STEP: 1 / 60,          // fixed simulation step (seconds)
    SUBSTEPS: 10,          // XPBD substeps per step (stability of joints/contacts)
    ARENA_RADIUS: 7.2,     // circular platform radius (invisible wall just inside it)
    WALL_RADIUS: 6.9,
    MENU_PEDESTAL_RADIUS: 0.75,
  },

  MATCH: {
    ROUNDS_TO_WIN: 3,
    ROUND_START_DELAY: 2.2, // "ROUND n" … "FIGHT!"
    ROUND_END_DELAY: 3.5,   // time to look at the result before the next round
    MAX_POST_DEATH_WAIT: 12, // longest wait for the survivor to bleed out / stop bleeding
    DISARMED_WAIT: 5,        // both without a sword for this long: the healthier one wins the round
    START_DISTANCE: 2.6,
  },

  FIGHTER: {
    HP: 100,
    LIMB_HP: 100,
    WALK_SPEED: 1.4,      // m/s at full stick, going forward
    SIDE_SPEED: 0.85,       // ... fraction of that when circling
    BACK_SPEED: 0.8,       // ... and when backing off
    WALK_ACCEL: 2.6,       // m/s^2 — how quickly the wanted walking velocity changes
    HIP_TURN: 0.65,         // how far the hips turn into sideways movement (0..1)
    STEP_TIME: 0.30,       // seconds per step while walking
    STEP_AHEAD: 0.15,      // how much of a step the foot lands ahead (0.5 = coasting, less = pushes on)
    STEP_FEEDBACK: 0.2,    // s — how much farther a foot reaches per m/s of unwanted speed
    STAND_HEIGHT: 0.90,    // hip joint height while standing (knees slightly bent)
    TURN_RATE: 4.0,        // rad/s facing turn speed
    STEP_LIFT: 0.06,       // m — how high the swinging foot is lifted
    WALK_GRIP: 7,          // 1/s — how firmly the standing leg corrects the walking speed
    FOOT_SUPPORT: 0.09,    // m — how far from the middle of a foot the ankle can shift the weight
    BALANCE_HELP: 0.08,    // m — the only balance "cheat": a slightly bigger footprint than real
    HIP_STIFF: 800,        // N m/rad and N m: hip muscles holding the torso up over the standing leg
    HIP_DAMP: 45,
    HIP_TORQUE: 260,
    UPRIGHT_ASSIST: 90,    // N m of small balancing help on the torso (fades when badly tilted)
    LOST_FROM: 0.62,       // m the falling body may be ahead of the feet before the muscles start to give up
    LOST_AT: 0.92,         // ... and where they have given up: he goes down like a ragdoll
    FALL_TILT: 1.05,       // radians of torso tilt that count as fallen over
    GETUP_DELAY: 1.3,      // seconds on the ground before trying to get up
  },

  SWORD: {
    MASS: 1.4,
    AIM_RATE: 15,          // 1/s — how eagerly the arms follow the thumb
    AIM_ACCEL: 40,         // stick units/s^2 — a swing has to build up its speed: long strokes hit hard, short ones don't
    TIRE: 0.05,            // strength used per metre the tip travels (a full swing is 3-4 m)
    HEAVE: 2,              // ... and this much more for heaving it upward
    RECOVER: 1.1,          // strength won back per second with the blade at rest
    REST_SPEED: 2.5,       // m/s — slower than this counts as resting
    TIRED: 0.4,            // speed and weight left in arms that are worn out
    AIM_SPEED: 8,          // stick units/s — top swing speed (2 units = edge to edge)
    HIP_LEAD: 13,          // 1/s — how quickly hips and shoulders follow the thumb (they lead, the arms follow)
    CHOP: 1.25,            // how much harder the arms pull up and down than sideways
    BODY_BEND: 0.24,       // rad per stick unit the body bends into a chop
    BODY_TURN: 0.95,        // rad the body turns into a full swing, each way
    THRUST_RATE: 9,        // 1/s — how fast the arms shoot forward
    LUNGE_SPEED: 1.7,      // m/s — step the whole body throws into a thrust
    LUNGE_TIME: 0.5,       // s
    SWING_STEP: 0.5,       // m/s — ... and into a full swing
    HOLD_RATE: 22,         // 1/s — how quickly the arms correct a blade that is off its path
    CATCH_SPEED: 0.8,      // m/s and rad/s — but never faster than this (on top of the swing itself)
    CATCH_SPIN: 2.5,
    GRIP: 0.5,             // 0..1 how directly the muscles react (per physics step)
    MAX_FORCE: 420,
    MAX_TORQUE: 60,
  },

  COMBAT: {
    SLASH_SPEED: 3.5,      // m/s edge speed needed to bite into a limb (slower = just bumps)
    SKULL: 2.7,            // the skull resists a cut from straight above this much more
    SLASH_MASS: 1.25,      // kg behind the edge in a full swing (blade, arms and body): energy = 1/2 m v^2
    STAB_MASS: 3.0,        // kg behind the point of a real thrust: arms and body follow it
    FLICK_MASS: 0.25,      // kg behind a flick of the wrists or a small circle: just the end of the blade
    SKIN: 6,               // J an edge uses up to break the skin; with less it only bumps
    SKIN_STAB: 2,          // J ... and a point
    STAB_PUSH: 50,         // N the arms can still lean on a thrust
    PRESS_ENERGY: 6,       // J a point that is already touching can be pushed in with
    STAB_SPEED: 2.2,       // m/s tip speed along the blade needed to start a stab
    STUCK_SPEED: 0.3,      // m/s — slower than this and the blade has run out of force
    STUCK_TIME: 0.06,      // s — ... for this long, then it starts sliding back out
    OUT_SPEED: 0.8,        // m/s — how fast a slash slides back out of the wound
    OUT_SPEED_STAB: 1.5,   // m/s — and a stab, back along its line
    OUT_FORCE: 420,        // N available to slide it out
    CARRY_FORCE: 500,      // N with which the moving blade shoves limbs that try to stop it
    HOLD_FORCE: 2600,      // N with which the wound keeps the blade in its plane / on its line
    HOLD_TORQUE: 150,      // N m ... and at its angle
    STUCK_ARMS: 0.22,      // arm strength left while the blade is sliding out
    REBITE_TIME: 0.35,     // s after sliding out before the same limb can be cut again
    SEVER_DEPTH: 0.93,     // fraction of the limb thickness that has to be cut to chop it off
    TORSO_FATAL: 0.55,     // a slash this deep into the torso is fatal
    BLEED_DECAY: 7.0,      // seconds time-constant for wounds to clot
    HEAD_STAB_KILL: 0.6,   // fraction of head radius a stab must reach to kill
  },

  BOT: {
    // skill at level 1, 4, 7 and 10 (the levels between are blended); see bot.js, measured by tests/ladder.mjs
    REACTION: [0.65, 0.42, 0.28, 0.1],    // s before he notices what you do
    SHAKE: [0.7, 0.45, 0.28, 0.04],      // how unsteady his thumb is
    PAUSE: [2.8, 1.6, 1.0, 0.1],        // s between two attacks
    STROKE: [0.55, 0.31, 0.21, 0.06],     // s his thumb takes for a stroke (slow thumb = slow blade = little damage)
    WINDUP: [0.8, 0.64, 0.54, 0.4],       // s he winds up before it (you see it coming)
    LINGER: [0.9, 0.62, 0.48, 0.25],      // s he stays stretched out after an attack (that's when to hit him)
    BLOCK: [0, 0.12, 0.25, 0.4],          // chance to answer an attack with the right guard
    STOPTHRUST: [0, 0.3, 0.6, 1],        // ... or, against a chop, to stab first
    COUNTER: [0, 0.12, 0.35, 1],         // strikes the moment you leave yourself open
    CUNNING: [0, 0.22, 0.5, 1],          // picks the attack your blade doesn't cover
    PACE: [0, 0.4, 0.6, 0.8],            // rests his arms until this much strength is back
    FOOTWORK: [0, 0.2, 0.3, 0.1],        // steps out of reach between attacks and moves sideways
  },

  NET: {
    PEER_PREFIX: 'ragdoll-duelists-v2-',
    PUBLIC_SLOTS: 10,
    INPUT_HZ: 30,
    CONNECT_TIMEOUT: 9000,
    HOST_TIMEOUT: 9000,
    ICE_SERVERS: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:global.stun.twilio.com:3478' },
    ],
  },
};
