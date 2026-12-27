// npm test — headless checks of the physics, walking, cutting and full matches.
// Every group runs in its own process so they can all run at the same time.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

let failed = 0;
function check(name, ok, info) { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${JSON.stringify(info)}`); if (!ok) failed++; }

const groups = {
  async balance() {
    const { makeWorld, finite, Fighter } = await import('./harness.mjs');
    const { runSwing } = await import('./swing.mjs');
    const { runPedestal } = await import('./pedestal.mjs');
    const { pushMetric, walkMetric, swingMetric, flowMetric } = await import('./metrics.mjs');
    const w = makeWorld(), f = new Fighter(w, {});
    let maxTilt = 0; for (let i = 0; i < 600; i++) { f.update(1 / 60); w.step(1 / 60); maxTilt = Math.max(maxTilt, f.tilt); }
    const drift = Math.hypot(f.parts.torso.pos.x, f.parts.torso.pos.z);
    check('stands balanced', maxTilt < 0.1 && drift < 0.1 && finite(f), { maxTilt: +maxTilt.toFixed(3), drift: +drift.toFixed(3) });
    for (const seed of [1, 2]) { const r = runSwing({ seed, seconds: 20 }); check(`hard swings don't topple him (seed ${seed})`, r.falls === 0 && r.finite, r); }
    for (const [a, b] of [[[1, 0], [-1, 0]], [[0, 1], [0, -1]], [[0, 0.72], [1, 0]]]) {
      const r = swingMetric(a, b);
      check(`swing ${r.swing} is heavy but sure`, r.peak > 8 && r.peak < 28 && r.restErr < 0.05 && r.restSpeed < 0.8, r);
    }
    // a chop has to flow at least as well as a swing to the side: from straight, crooked and half gestures
    const chops = [[[0, 1], [0, -1], 21], [[0.3, 0.92], [-0.2, -0.95], 21], [[-0.3, 0.92], [0.2, -0.95], 21], [[0, 0.72], [0, -0.9], 13]];
    for (const T of [0.1, 0.2, 0.35]) {
      const c = chops.map(([a, b]) => flowMetric(a, b, T)), s = [[1, 0.1], [-1, 0.1], [1, 0.3], [-1, 0.3]].map(([k, y]) => flowMetric([0.95 * k, y], [-0.95 * k, y], T)), sum = (l) => l.reduce((n, r) => n + r.stalls, 0);
      check(`chops flow as smoothly as side swings (thumb ${T} s)`, sum(c) <= sum(s) && c.every((r, i) => r.stalls <= 1 && r.lowestTip > 0.02 && r.peak >= chops[i][2] * (T > 0.3 ? 0.7 : 1)),
        { chopStalls: sum(c), sideStalls: sum(s), chopPeaks: c.map((r) => r.peak), lowestTip: Math.min(...c.map((r) => r.lowestTip)) });
    }
    for (const d of [[0, 1], [0, -1], [1, 0], [-1, 0], [0.7, 0.7]]) { const r = walkMetric(d); check(`walks ${r.dir}`, r.falls === 0 && r.speed > 0.7 && r.drift < 0.25 && r.bob < 0.12 && r.ok, r); }
    const push = (J) => { let n = 0; for (let k = 0; k < 8; k++) n += pushMetric(J, k * Math.PI / 4).fell; return n; };
    const light = push(60), hard = push(200);
    check('catches a light shove with a step', light === 0, { fell: light, of: 8 });
    check('a hard shove really knocks him over', hard >= 6, { fell: hard, of: 8 });
    const r = runPedestal(1, 60); check('menu hero stays on the pedestal', r.falls === 0 && r.maxFootRadius < 0.6, r);
  },
  async chaos() {
    const { runChaos } = await import('./chaos.mjs');
    let falls = 0, down = 0, ok = true;
    for (const seed of [1, 2, 3, 4]) { const r = runChaos({ seed, seconds: 45 }); falls += r.falls; down += r.fallTime; ok = ok && r.finite; }
    check('stick mashing: mostly on his feet, always gets up again', ok && down < 0.15 * 180, { falls, secondsDown: +down.toFixed(1), of: 180 });
  },
  async cuts() {
    const { attack, sideSlash, thrust, deepest } = await import('./cuts.mjs');
    const open = { victim: [1, -0.5] };
    const slow = attack(sideSlash(1.2), open), mid = attack(sideSlash(0.6), open), fast = attack(sideSlash(0.05), { victim: [0, 0.72] });
    const bare = [1.2, 0.5, 0.05].map((T) => attack(sideSlash(T))), d = bare.map((r) => +deepest(r, /torso/).toFixed(2));
    check('faster slashes cut deeper', d[0] < 0.05 && d[1] < d[2] && d[2] > 0.2, { slow: d[0], mid: d[1], fast: d[2] });
    check('a fast slash goes all the way through and the limb comes off', fast.detached.some((n) => /Arm/.test(n)), { off: fast.detached });
    const stuck = [...mid.cuts, ...bare[1].cuts].filter((c) => c.out && c.why === 'out');
    check('a weak slash slides back out the way it came', stuck.length > 0 && stuck.every((c) => !c.deeperAfterOut && c.trackErr < 0.01) && !mid.detached.length, stuck.map((c) => ({ limb: c.limb, depth: c.depth })));
    const st = attack(thrust, { dist: 1.45, victim: [1, 0] }), s = st.cuts.find((c) => c.type === 'stab');
    check('a stab goes in and comes back out on one line', !!s && s.out && !s.deeperAfterOut && s.trackErr < 0.01 && Math.max(...s.depth) > 3, s && { limb: s.limb, depth: s.depth, why: s.why });
    for (const [n, r] of Object.entries({ slow, mid, fast, stab: st })) check(`no collision while the blade is in, back on after (${n}), nothing explodes`, r.cuts.every((c) => c.ignored) && r.clean && r.ok && r.maxSpeed < 14, { maxSpeed: +r.maxSpeed.toFixed(1), clean: r.clean });
    // more depth = more damage and more bleeding, faster than linear
    const { Combat } = await import('../js/combat.js');
    const { makeWorld, Fighter } = await import('./harness.mjs');
    const hurt = (to) => { const w = makeWorld(), a = new Fighter(w, {}), b = new Fighter(w, { z: 3 }), cm = new Combat(w, [a, b]); const body = b.parts.thighL; cm.hurt({ victim: b, limb: 'thighL', kind: 'leg', type: 'slash', body, entryL: body.pos.clone(), entryWorld: body.pos.clone() }, 0, to); return [100 - b.hp, b.wounds[0].rate0]; };
    const [h3, b3] = hurt(0.3), [h6, b6] = hurt(0.6);
    check('twice as deep hurts and bleeds more than twice as much', h6 > 2 * h3 && b6 > 2 * b3, { hp: [h3, h6].map((v) => +v.toFixed(1)), bleed: [b3, b6].map((v) => +v.toFixed(2)) });
  },
  // damage must follow the real speed of the blade, not how busy the thumb is
  async styles() {
    const { trial, STYLES } = await import('./power.mjs');
    const poses = [[1, -0.5], [0, 0.72]], lost = (n) => Math.max(...poses.map((victim) => trial(STYLES[n], { victim }).hpLost));
    const small = {}, big = {};
    for (const n of ['small circles', 'tiny circles', 'small wiggle']) small[n] = lost(n);
    for (const n of ['medium strokes', 'full strokes', 'chops', 'thrusts']) big[n] = lost(n);
    check('6 s of small circles or wiggling barely scratches', Object.values(small).every((v) => v <= 25), small);
    check('6 s of real swings or thrusts does real damage', Object.values(big).every((v) => v >= 60), big);
  },
  // drawing circles non-stop must not be a way to win: every size, speed and place on the stick
  async circlesSmall() { await circles([0.05, 0.1, 0.2, 0.3], 4, 30); },
  async circlesBig() { await circles([0.45, 0.65, 0.8, 1], 25, 100); },
  async spam() {
    const { rounds } = await import('./ladder.mjs');
    for (const [who, foe, most] of [['c0.3', '3', 0.2], ['c0.7', '4', 0.25], ['strokes', '6', 0.4], ['chops', '6', 0.4]]) { const r = rounds(who, foe, 14); check(`spamming (${who}) loses to a level ${foe} bot`, r.share <= most, { won: r.a, lost: r.b, draws: r.draw }); }
  },
  async ladderLow() { await ladder([['4', '1'], ['average', '1']]); },
  async ladderMid() { await ladder([['7', '4'], ['7', 'novice']]); },
  async ladderTop() { await ladder([['10', '7'], ['10', 'average'], ['10', '4']]); },
  async stabs() {
    const { makeWorld, Fighter } = await import('./harness.mjs');
    const { Combat } = await import('../js/combat.js');
    const stab = (y, dist) => {
      const w = makeWorld(), A = new Fighter(w, { z: -dist / 2 }), B = new Fighter(w, { z: dist / 2, yaw: Math.PI }), c = new Combat(w, [A, B]), hit = {};
      A.opponent = B; B.opponent = A; [B.input.sx, B.input.sy] = [-1, 0];
      for (let i = 0; i < 110; i++) {
        [A.input.sx, A.input.sy] = i < 42 ? [0, 0.72] : [0, y];
        A.update(1 / 60); B.update(1 / 60); w.step(1 / 60); c.update(1 / 60);
        for (const q of c.cuts) if (q.type === 'stab' && q.attacker === A) hit[q.limb] = Math.max(hit[q.limb] || 0, q.depth);
      }
      return { hit, lost: 100 - Math.max(0, B.hp), killed: !B.alive };
    };
    const dists = [1.25, 1.35, 1.45, 1.55, 1.65, 1.75], runs = (y) => dists.map((d) => stab(y, d));
    const landed = (r) => r.filter((x) => Math.max(0, ...Object.values(x.hit)) > 0.04).length, sum = (r) => Math.round(r.reduce((s, x) => s + x.lost, 0) / r.length);
    const head = runs(0.22), chest = runs(0.02), belly = runs(-0.16);
    check('stabs land with the point from every fighting distance', [head, chest, belly].every((r) => landed(r) >= 4), { head: landed(head), chest: landed(chest), belly: landed(belly), of: dists.length });
    check('head and chest stabs hurt more than belly stabs, deep ones kill', sum(head) > sum(belly) && sum(chest) > sum(belly) && head.some((r) => r.killed), { head: sum(head), chest: sum(chest), belly: sum(belly) });
    const { Combat: C2 } = await import('../js/combat.js');
    const hurt = (to) => { const w = makeWorld(), a = new Fighter(w, {}), b = new Fighter(w, { z: 3 }), cm = new C2(w, [a, b]), body = b.parts.thighL; cm.hurt({ victim: b, limb: 'thighL', kind: 'leg', type: 'stab', body, entryL: body.pos.clone(), entryWorld: body.pos.clone() }, 0, to); return 100 - b.hp; };
    const d3 = hurt(0.3), d6 = hurt(0.6);
    check('a deeper stab does more damage', d6 > 1.8 * d3, { shallow: +d3.toFixed(1), deep: +d6.toFixed(1) });
  },
  async matchA() { await match(10, 1, 1); },
  async matchB() { await match(1, 10, 2); },
  async disarmed() {
    const { Match } = await import('../js/match.js');
    const m = new Match(); let t = 0;
    for (; t < 60 && m.scores[0] + m.scores[1] === 0 && m.state !== 'roundEnd'; t += 1 / 60) { m.step(1 / 60); if (m.state === 'fight' && m.fighters[0].swordHeld) { m.fighters[0].dropSword(); m.fighters[1].dropSword(); m.fighters[1].hp = 50; } }
    check('a round with no swords left still ends', m.scores[0] === 1 && t < 15, { scores: m.scores, secs: +t.toFixed(1) });
  },
};
async function circles(sizes, mean, worst) {
  const { row } = await import('./circles.mjs');
  for (const size of sizes) { const r = [1, 1.5, 2.2, 3.5].map((hz) => row(size, hz, false)), m = r.map((x) => Math.round(x.mean)); check(`6 s of circles of size ${size} do little`, Math.max(...m) <= mean && Math.max(...r.map((x) => x.worst.hp)) <= worst, { meanHpLost: m, worst: Math.max(...r.map((x) => x.worst.hp)) }); }
}
async function ladder(pairs) {
  const { rounds } = await import('./ladder.mjs');
  for (const [a, b] of pairs) { const r = rounds(a, b, 20); check(`level ${a} is clearly better than ${b}`, r.share >= 0.6, { won: r.a, lost: r.b, draws: r.draw, secsPerRound: Math.round(r.secs) }); }
}
async function match(a, b, seed) {
  const { botMatch } = await import('./botmatch.mjs');
  const r = botMatch(a, b, seed);
  check(`bot match ${a} v ${b} finishes and level 10 wins`, r.ok && r.winner === 'L10', { scores: r.scores, secs: r.secs, falls: r.falls, msPerFrame: r.msPerFrame });
}

if (process.argv[2]) {
  await groups[process.argv[2]]();
  process.exit(failed ? 1 : 0);
} else {
  const todo = Object.keys(groups), self = fileURLToPath(import.meta.url);
  const run = (g) => new Promise((done) => {
    let out = ''; const p = spawn(process.execPath, [self, g]);
    p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => { process.stdout.write(`-- ${g}\n${out}`); if (code) failed++; done(); });
  });
  await Promise.all(Array.from({ length: Math.min(todo.length, Math.max(1, os.cpus().length)) }, async () => { while (todo.length) await run(todo.shift()); }));
  console.log(failed ? `\n${failed} group(s) failed` : '\nall checks passed');
  process.exit(failed ? 1 : 0);
}
