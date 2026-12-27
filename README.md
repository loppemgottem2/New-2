# RAGDOLL DUELISTS

A 3D physics sword-fighting game for **phones**. Two wobbly stickmen duel with shiny swords on a round beige platform high above the clouds. Everything is physics: they walk by actually stepping with their feet, balance on their legs, swing real heavy swords, and can lose their footing and fall.

- 📱 **Mobile only**: two thumbs, landscape. Desktop browsers get a "made for phones" screen.
- 🧍 **14-part physical stickmen**: head, torso, upper arm / forearm / ball hand ×2, thigh / shin / rounded foot ×2, plus the sword in both hands.
- 🗡️ **Real cutting**: what counts is how fast the blade is really moving when it hits. A full swing from the hips goes deep, small circles and wiggles barely scratch, however fast. The blade goes into a limb along one straight line. If it runs out of energy it slides back out the same way; if it gets all the way through, the limb comes off. Deeper cuts hurt and bleed more. Thrusts **stab** the same way: right through a limb disables it, wounds near the heart do much more damage, and a deep stab to the heart or head kills.
- 💪 **Whole-body swings**: hips and shoulders turn first and pull the arms after them, the knees sink, the weight shifts, and he steps into full swings and lunges into thrusts. For a chop the hands go up over the head, he leans back and bends into it, and the blade runs out low in front of him. Two or three full swings in a row are free; without a pause his arms tire and the swings get slower and weaker (ring around the sword knob).
- 🩸 **Bleeding**: wounds and stumps bleed and slowly clot. The health bar shows how much health you are still going to lose (the striped light-red part).
- 🏆 **Rounds**: first to 3. If your opponent dies, the round keeps going while you are still bleeding. Survive your own bleeding to score; if you both die, it's a draw.
- 🤖 **Bots, level 1–10**: they play with the same two joysticks as you, and each level really is harder than the one below (`node tests/ladder.mjs 10:7 average:5` measures it).
- 🌐 **Online**: Quick Match (random public opponent) or Private Match (5-letter code), peer-to-peer.
- No build step, no server to pay for: static files only.

---

## ▶️ Put it online (free) — GitHub Pages

1. Make this repository **public** (Settings → General → Danger Zone → Change visibility), or use a paid plan.
2. Go to **Settings → Pages**.
3. **Build and deployment**: Source = **Deploy from a branch**, Branch = the branch with this code (normally `main`), folder = **/ (root)** → **Save**.
4. After about a minute the game is live at `https://<your-username>.github.io/<repo-name>/`.
   Open it on your phone and turn it sideways.

**Full screen:** browsers only allow full screen after a tap, so the game opens on a **Tap to play** screen: that first tap puts the whole game (menu included) in full screen, and any later tap brings it back if you swipe out. iPhones don't let web pages go full screen at all, so on an iPhone tap **Share → Add to Home Screen** and start the game from that icon — it then opens without any browser bars.

Any static host works too (Netlify, Cloudflare Pages, itch.io as an HTML game…).

### Run it on your computer
ES modules don't load from `file://`, so start any static server in this folder:
```
python3 -m http.server 8000
```
then open `http://localhost:8000/?desktop=1` (the `?desktop=1` switch allows mouse + WASD for testing).

---

## 🎮 Controls

| | |
|---|---|
| **Bottom-left stick** | Walk (fixed in place). Movement is relative to the camera. |
| **Bottom-right stick** | Sword (fixed in place). Its knob rests at the upright guard near the top of the circle; drag it to aim the tip anywhere in the half-dome in front of you: up = high, down = low in front, left/right = out to the sides (never behind you). To **slash**, wind up to one side and swipe all the way across: the longer the stroke, the faster the blade. To **stab**, rest your thumb in the centre: he draws the hilt back, lines the point up on the chest and lunges (a little above the centre aims at the head, a little below at the belly). Let go to return to guard. |
| **⚙** | Settings during a match (pauses bot fights). |
| **✕** | In a match: tap once, then tap again to leave to the main menu. On the main menu: leaves the game. |
| **Main menu** | Tap anywhere outside the buttons and your duelist on the pedestal swings in a random direction. |

---

## 🌐 How online play works

There is no game server. The player who **creates** the match (or waits in a public slot) is the **host**. Their phone runs the physics for both fighters. The other phone sends its joysticks 30×/s and receives the positions of every body part 30×/s. Connections are made peer-to-peer (WebRTC) through the free public [PeerJS](https://peerjs.com) matchmaking service.

- **Quick Match** looks for someone waiting in public slots 1–10, otherwise waits in a free slot.
- **Private Match** → *Create a code* gives a 5-letter code; your friend types it under *Join*.
- If either player leaves, the other goes back to the menu.
- Some strict mobile or corporate networks block peer-to-peer. If a match won't connect on mobile data, try Wi-Fi. For 100 % reliability add a TURN server to `ICE_SERVERS` in `js/config.js`.
- **Test online play on one computer:** open `index.html?local=1&desktop=1` in two tabs of the same browser. A fake in-browser network connects them with no internet.

---

## 🧠 How the physics works (honest version)

The game uses its own small rigid-body engine (`js/physics.js`, XPBD with 10 substeps per frame). Nothing is animated: every pose comes from joint motors ("muscles") pulling limbs toward targets.

- **Walking** is a stepping controller. It watches where the body is falling to and swings a foot there by inverse kinematics. The standing leg pushes the body along through a force pair between the torso and the planted foot, so a foot in the air or a slipping foot can't push.
- **Balance** comes from the feet. A leg can only push as if it stood somewhere on the soles (`FOOT_SUPPORT`) plus a small helping hand of 8 cm (`BALANCE_HELP`). A bigger push has to be caught with a step. There is also a weak "core strength" torque that keeps the back straight while a foot is on the floor.
- **Falling**: when the body gets too far ahead of the feet (`LOST_FROM` to `LOST_AT`) the muscles let go and the fighter drops as a ragdoll. After about 1.3 s he pulls his feet in and stands up, if at least one leg still works. Standing up does get a lift from an invisible hand, at most 80 % of his weight. On one leg he hops.
- **The sword** follows the joystick with limited turning speed and acceleration, and the arms have limited force and torque. That is what makes it feel heavy, and why only long strokes get fast. The hips and shoulders follow your thumb first (`HIP_LEAD`, `BODY_TURN`) and the arms come after. The arms are speed-controlled, not springs, so a blade that was held back and slips free doesn't shoot forward. The white streak behind a blade shows its real speed. The reaction goes into the torso, so hard swings shove your own body around.
- **Cuts** switch off the collision between that blade and that limb and lock the blade into its cutting plane (slash) or along its own axis (stab). At the bite the blade gets an energy of ½·m·v² from its real speed; m is only the end of the blade for a flick or a small circle and grows to blade, arms and body over a stroke of about a metre (`_strokeUpdate`). Breaking the skin costs the first few joules, and every centimetre of flesh uses some of it up; the arms go soft during the cut, so pushing the stick can't drive it deeper. When the energy is gone the blade slides back out along the same line, and collision returns once it is clear. Damage and bleeding grow faster than the depth, and stabs hurt up to 3.5 times more close to the heart.
- **No swords left**: if both fighters have lost their sword for 5 s, the healthier one (after bleeding) wins the round.

Run the automated checks (standing, swinging, walking, shoves, falling, stick mashing, cutting, stabbing, spamming circles of every size, how hard each bot level is, full bot-vs-bot matches):
```
npm test
```

---

## 🛠️ Files

| File | What's in it |
|---|---|
| `js/config.js` | Tunable numbers: walk speed, sword strength, cut thresholds, bleeding, round timings, bot skill curves, network settings |
| `js/physics.js` | XPBD rigid-body engine: bodies, joints with limits and drives, contacts with anchored friction |
| `js/fighter.js` | The 14-part body, stepping/balance controller, sword control, severing, collision rules |
| `js/combat.js` | Slash/stab detection, cut constraints, damage, limb health, bleeding, severing, vital hits |
| `js/match.js` | Rounds, bleed-out rule, draws, first-to-3 |
| `js/bot.js` | Bot AI (levels 1–10) |
| `js/render.js` | three.js scene: sky, clouds, platform, lights and shadows, fighter meshes, swords, blood, camera |
| `js/main.js` | Screens, settings, menu pedestal, bot / host / guest sessions, game loop |
| `js/net.js`, `js/netsync.js` | PeerJS matchmaking, snapshots and the guest-side mirror |
| `js/input.js`, `js/hud.js`, `js/audio.js` | Touch joysticks, HUD, synthesized sounds |
| `tests/` | Headless Node tests (`npm test`) |

Third-party libraries (MIT licensed), bundled in `vendor/`: three.js r170 and PeerJS 1.5.4.

Tip: on a computer, open the console and type `RD.session.match` to inspect a running match.
