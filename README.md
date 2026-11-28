# Whip Cracker

A realistic desktop whip overlay: **grab the handle, swing it like a whip, and
CRACK.** Full-screen, transparent, always-on-top. Every crack fires real VFX
and SFX — graded WEAK/CLEAN/PERFECT, with slow-motion on a perfect snap — and
a drill sergeant holds you to the standard.

Built from a real Verlet whip chain with the **shared 3-zone physics model**
(rigid stock → tapered mid → limber cracker) and **direction-reversal crack
detection**: a crack is the tip snapping back against its own wavefront, not a
speed threshold. The physics does the work — the whip cracks when you crack it
for real, and a slow drag can *never* fire it.

---

**5.0.0 — the physics overhaul.** Rate-invariant core (identical play at
60/120/144Hz), real mass distribution, aerodynamic drag, wave-energy crack
power, adaptive cooldown, a virtual floor, and the new stock-less Signal
Whip profile.

---

## Install (for friends — no tools needed)

Grab `Whip-Cracker-Setup.exe` and run it. The installer:

- Installs to your user folder (no admin needed)
- **Creates the desktop shortcut for you** (guaranteed, even if the wizard
  checkbox is skipped)
- Removes the shortcut cleanly on uninstall

Double-click **Whip Cracker** on the desktop to launch.

## How to play

1. The whip hangs from an iron wall hook (top-left). A subtle glow marks the
   grip.
2. **Click and hold the grip**, then flick — swing fast and stop (or reverse)
   abruptly. That's a crack.
3. Every crack grades **WEAK / CLEAN / PERFECT** at the crack point; a
   PERFECT snap runs 250ms of slow-motion after the freeze frame.
4. The counter pill (top-right) shows your crack count, **streak**
   (consecutive cracks within 1.2s chain a streak multiplier) and your best
   crack power.
5. **The longer your streak, the colder the voice gets** — three escalation
   tiers from sharp barks to ice-cold clipped commands.
6. The pill has the **pass-through toggle** (let mouse events pass to your
   desktop), **Sound**, **Practice** (spawns a target ring — lash the tip
   through it for accuracy practice), **Floor** (low lashes land and kick up
   dust), **Reset?** (clears the session counter — press again to confirm,
   or hit **F11**; Esc/4s disarms, and it mirrors to both windows) and
   **Quit**. **Esc** quits from either window. **Space** cracks from the
   keyboard (hold to sweep).

## Quick start (dev)

```bash
npm install
npm run dev              # browser dev on http://localhost:1420
npm run tauri dev        # native overlay dev
bash build-release.sh    # production exe + desktop shortcut
bash build-release.sh --installer   # + NSIS installer (shortcut via hooks.nsh)
```

## Physics (v5 — rate-invariant + real mass + aerodynamics)

- **Rate-invariant core** — damping, bend stiffness and the solver budget
  are exponential in real dt (`damp = DAMPING^(60·dt)`), so the whip plays
  identically at 60/120/144Hz. Pre-v5, the identical physical lash cracked
  at 60Hz, cracked weaker at 120Hz, and FAILED at 144Hz (per-frame damping
  leaked energy 2.4× faster at 144). Locked in by rate-parity tests.
- **Real mass distribution** — per-point mass falls along the whip (stock
  1.0 → cracker 0.2), matching a real bullwhip's ~10× linear-density drop.
- **Aerodynamics** — quadratic air drag scaled by area/mass: the thin
  cracker drags hard at lash speed (shapes the loop, kills runaway spikes)
  while the dense stock barely notices; below true lash speed the whip
  moves through still air freely.
- **Crack detection v5** — the proven reversal+amplification gates, plus:
  - **Lash-phase guard** — a crack only fires when the hand is slow or
    reversing (the END of a lash), never mid-swing.
  - **Wave-energy power** — power derives from the arriving kink (tail-zone
    fold) × tip speed; a hard loop slammed shut cracks harder.
  - **Adaptive cooldown** — beyond the flat 380ms, the stock must re-flatten
    (loop readiness) before the next crack: the whip physically reloads.
- **Virtual floor** — toggleable: a low lash lands with soft restitution +
  friction and kicks up dust at 92% screen height.
- **Four whip profiles** — Classic Bullwhip / Snakewhip / Stockwhip /
  **Signal Whip (new)**: stock-less, all-limber, thinnest cracker — possible
  for the first time with the v5 mass + drag systems.

## v4.0 what's new (THE REALISM OVERHAUL)

- **Realistic rendering (model v3)** — the whip is now a filled tapered
  silhouette (true volume, not stacked strokes): one unified key light
  (upper-left), polished sheen on the rigid stock falling to matte on the
  limber tail, seeded worn patina, a spiral-wrapped leather grip with steel
  ferrule and keeper loop, a frayed 5-strand cracker, and an iron wall-hook
  mount. The trail is air now: near-invisible below 1200 px/s, a thin tear
  only near crack speed. The always-on glow is gone.
- **Impact frames v2** — the comic stamps (WHAP! KA-POW!) are gone. A crack
  is a miniature sonic boom: a 2-frame air-tear glint, a thin refraction
  ring, a whisper of dust and dark cracker-fibre motes, a kick-back recoil
  and a subtle vignette. **PERFECT cracks run 250ms of slow-motion** after
  the 100ms hit-stop.
- **Crack quality readout** — every crack grades **WEAK / CLEAN / PERFECT**
  (typographic tag at the crack point; best crack % in the pill footer).
- **Better crack detection** — windowed peak tip speed (identical swings
  now score identically), jitter-smoothed reversal direction, and a wind-up
  bonus (longer arc = more stored energy, up to +12%).
- **Audio realism** — a pressure-clap transient layer, a 380ms outdoor
  reverb tail (generated impulse, still zero assets), a velocity-matched
  swish, and a body thump gated to power ≥ 0.8.
- **The voice v2** — the drill sergeant stays, but the escalation is now
  workmanlike NCO authority: colder and shorter as the streak climbs, pitch
  DROPS with the tier (deep = authority), every line about the standard and
  the work. No unhinged screaming, no weird lines. Content-regression-tested
  so they never come back.
- **Target practice mode** — a floating ring spawns at a reachable point;
  lash the tip through it to score. HITs shatter the ring and re-spawn it;
  accuracy % is tracked in the pill.
- **Realistic leather themes** — Black Saddle / Oiled Tan / Oxblood / Steel
  & Smoke.

## v3.0 what's new (the previous release)

- **Model overhaul v2.2** — 7-strand braid volume (1 core + 6 helices, lit/dim
  per-point shading), procedural leather weave cross-hatch, fold creases at
  sharp kinks, speed-splaying cracker (fans +25% with tip speed), speed rings
  trailing the tip near crack speed, and power-scaled impact VFX + audio
  (crack pitch/thump depth follow how hard you cracked).
- **Physics retune** — a touch stiffer: tail droop 19.4°→14.2° at shipped
  tunables, cracks and the momentum wave intact (canonical keys synced in all
  5 locations).

## v2.0 what's new

- **Physics** — the classic per-frame recipe was restored after the v2
  fixed-timestep experiment (substeps, air drag, tip mass, traveling kink) was
  reverted in playtest; crack power is kept.
- **Model v2** — motion-scrolled strand braid (the rope visibly twists),
  bend-aware shading, velocity-stretched trail, theme-driven material
  palettes.
- **Four themes** — Midnight / Ember / Frost / Toxic, swapped live from the
  pill (persisted).
- **Profile picker** — Classic Bullwhip / Snakewhip / Stockwhip in the pill
  (persisted).
- **All-time stats** — lifetime cracks + best streak, persisted across
  sessions, shown in the pill footer.

## The voice

Drill sergeant, three escalation tiers by streak. The escalation is
INTENSITY, not volume: the lines get shorter and colder as the streak climbs
and the pitch DROPS with the tier (a deep voice reads as authority). TTS is
hardened for WebView2: voice preload, gesture kickstart, keepalive,
resume-before-speak, and every line also shows as a cinematic letterspaced
subtitle so it always lands.

## Rendering (model v3)

Filled tapered silhouette with mitered outline edges → unified key-light
shading (lit band + core shadow, fold-strain aware) → seeded worn patina →
helical braid strands clipped inside the body → spiral-wrapped grip, steel
ferrule with machined glint, keeper lace, braided wrist loop, pommel → frayed
5-strand cracker → realistic air trail. Impact VFX: faint tear-line glint,
2-frame air-tear flash, thin refraction ring, dust whisper, cracker-fibre
motes, kick-back recoil, edge vignette, and the impact-frame freeze.

## Design

Design decisions (the content-stage palette exception, theme behavior, error
model, no third-party assets) are stated in [DESIGN.md](DESIGN.md).

## Tests

```bash
npm test   # 34 deterministic engine tests (node --test):
            # kinematic handle, idle rest, release ease, grab hit-zone,
            # constraint integrity, 3-zone bend (stock rigid / tail droops),
            # reversal crack, wind-up gate, rising edge, cooldown,
            # steady-drag never cracks, stock tunables crack, trail pruning,
            # feel pass: shipped-tunables droop, traveling-wave regression,
            # grip-lag coil retention, power sharpness monotonicity,
            # profile parity, F11 clear-counter two-state confirm + reset math
            # v4: voice-bank content regression (banned phrases stay banned),
            #     crack-quality buckets, power stability across identical
#     swings, wind-up bonus monotonicity, ring-hit math, slow-mo
#     time curve
#     v5: rate invariance (lash cracks at 60/120/144Hz, power band,
#     droop parity, steady-drag silence at all rates), virtual
#     floor bounce/tunnel tests, wave-energy kink measurement,
#     loop-readiness reload, four-profile family, canonical v5 table
            #     swings, wind-up bonus monotonicity, ring-hit math, slow-mo
            #     time curve
```

## Code structure

```
whip_widget/
  index.html            two modes via ?mode=overlay | ?mode=pill
  src/whip.js           self-contained physics + render + audio (UMD);
                        PROFILES + THEMES + canonical CONFIG
  src/app.js            input, RAF loop, streak/voice wiring, pill UI,
                        profile/theme pickers, all-time stats
  test/whip.test.cjs    deterministic engine tests (node --test)
  scripts/gen-icons.mjs zero-dependency icon generator (parity with the game)
  src-tauri/            Tauri 2 overlay shell + NSIS hook (hooks.nsh)
```

The engine is pure math with an injectable clock — tests drive it
deterministically with no DOM. **Whip Cracker is fully independent**: own git
repo, own identifier (`com.whipcracker.app`), own exe, own installer, own
registry keys, own app-data dir. It shares nothing with any other product.
