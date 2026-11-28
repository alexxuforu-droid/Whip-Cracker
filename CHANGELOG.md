# Changelog — Whip Cracker

## 5.0.0 — THE PHYSICS OVERHAUL (2026-09-02)

The huge physics update: the whip now plays identically on every monitor,
carries real mass, fights real air, and cracks from measured wave energy.

### Rate invariance (the headline)
- **Exponential-in-time constants** — damping, bend stiffness and the
  solver budget scale with real dt (`damp = DAMPING^(60·dt)`), replacing
  per-frame constants. Measured before: the identical lash cracked at 60Hz,
  cracked weaker at 120Hz, FAILED at 144Hz (energy leak 2.4× faster at
  144). After: cracks at all rates, power band 0.845–0.856, droop parity
  within 0.8°. Rate-parity tests lock it in.
- The old v2 substep failure ("steel rod") is now impossible by
  construction — no substeps, the SAME single-pass architecture, only the
  constants learned calculus.

### Real physics
- **Mass distribution** — per-point mass falls stock 1.0 → cracker 0.2
  (a real bullwhip's ~10× density drop), driving the drag profile and the
  cracker ballistics.
- **Aerodynamics** — quadratic air drag by area/mass: the cracker drags
  hard at lash speed only (gated above 2.5× the crack threshold); settles,
  coils and wind-ups keep their energy untouched.
- **Virtual floor** — toggleable; a low lash lands with restitution 0.25 +
  friction 0.7 and kicks up dust. The VFX ground-dust now has a physical
  cause.

### Detection v5
- **Lash-phase guard** — a crack fires only when the hand is slow or
  reversing (the end of a lash); kills the mid-sweep emergent-curl cracks
  that high refresh rates exposed.
- **Wave-energy power** — power blends the classic formula with the
  arriving kink (tail-zone fold angle × tip speed): a hard loop slammed
  shut cracks harder than a grazing flick.
- **Adaptive cooldown (loop readiness)** — after a crack the stock must
  re-flatten below 14° before the next fire: the whip physically reloads.
  Rising-edge latch fixed so a crack arriving mid-reload doesn't consume
  the next one.

### Content
- **Signal Whip profile** — stock-less, all-limber, thinnest cracker
  (MASS_TIP 0.16): possible for the first time with v5 mass + drag.
- Canonical spec table v5 (this repo's canonical; diverges from the
  sibling Whip Whipper per-frame table).
- 34 tests (from 27): rate-parity suite, floor physics, wave-energy
  measurement, loop readiness, four-profile family, canonical v5.

## 4.0.0 — THE REALISM OVERHAUL (2026-09-02)

The de-cartoonify pass: realistic rendering, impact frames with slow-mo,
crack grading, hardened detection, target practice, leather themes, and a
voice rewrite.

### Realism
- **Comic stamps removed** (WHAP!/KA-POW! gone) — a crack is a miniature
  sonic boom: 2-frame air-tear glint, thin refraction ring, dust whisper,
  dark cracker-fibre motes. Embers and glow removed.
- **Model v3 rendering** — filled tapered silhouette (true volume) with
  mitered edges, unified upper-left key light, fold-strain shading, seeded
  worn patina, spiral-wrapped grip + steel ferrule + keeper loop, frayed
  5-strand cracker, iron wall hook. Air trail: invisible below 1200 px/s.
- **Audio realism** — pressure-clap transient layer, 380ms outdoor reverb
  tail (generated impulse, zero assets), velocity-matched swish (no streak
  screaming), body thump gated to power ≥ 0.8.
- **Themes** — Black Saddle / Oiled Tan / Oxblood / Steel & Smoke (leather
  finishes; Midnight/Ember/Frost/Toxic retired).

### Game feel
- **Impact frames v2** — 100ms hit-stop holds, and a PERFECT crack adds
  250ms of 40% slow-motion with an ease back to real time.
- **Crack quality** — WEAK / CLEAN / PERFECT tags at the crack point, best
  crack % in the pill.
- **Target practice** — floating ring, lash through it to score; accuracy %
  tracked; HITs shatter the ring.
- **Detection hardening** — windowed peak tip speed (identical swings score
  identically), jitter-smoothed reversal direction, wind-up energy bonus
  (up to +12%).

### Voice v2
- Drill sergeant rewritten workmanlike: escalation is shorter/colder, pitch
  DROPS with tier. Retired phrases are content-regression-tested to never
  return.

## 3.5.0 — CLEAR COUNTER (2026-08-12)

- **F11 clear counter** — two-state confirm (Reset? → Confirm) with a 4-second timeout; Esc cancels. Mirrors across both windows via the event bus.
- Shared physics parity with Whip Whipper 3.5.0 (vault chain tunables + cracker feel pass).

# Changelog — Whip Cracker

## 3.0.0 — THE FINAL RELEASE (2026-08-12)

The last update. Everything below ships complete; no roadmap follows.

### Physics & model (shared canonical spec, both projects)
- **Feel pass (§0.1)** — grip torque (`BEND_LAG_K`/`BEND_LAG_MS`) keeps the whip
  coiled through handle reversals; tail droop (`SETTLE_MIN`/`TAIL_DROOP_K`) makes
  the cracker hang like leather at rest; crack power is monotonic in reversal
  sharpness + tip speed (`crackPower`); the emergent momentum wave is locked in
  by a regression test. Retune pass made the whip a touch stiffer (tail droop
  19.4°→14.2°) while cracks/wave stay intact.
- **Model overhaul (§0.2)** — 7-strand braid volume (1 core + 6 helices, lit/dim
  per-point shading), procedural leather weave, fold creases, speed-splaying
  cracker, speed rings, power-scaled impact VFX + audio.

### Setup & release
- Version 3.0.0 (package.json, Cargo.toml, Cargo.lock, tauri.conf.json);
  window titles "Whip Cracker 3.0 — Final Crack" / "Whip Cracker 3.0 — Controls".
- README + docs refreshed; canonical consistency tooling green.

## 2.0.0 — the HUGE update (2026-08-12)

- Physics: classic per-frame recipe restored after the v2 fixed-timestep
  experiment was reverted in playtest; crack power kept.
- Model v2: motion-scrolled strand braid, bend-aware shading, velocity-stretched
  trail, theme-driven material palettes.
- Four themes (Midnight / Ember / Frost / Toxic), profile picker
  (Classic Bullwhip / Snakewhip / Stockwhip), all-time stats, drill-sergeant
  voice escalation tiers.

## 1.0.0 — baseline

- A menacing desktop whip overlay: grab the handle, swing, CRACK.
- Full-screen transparent always-on-top window, control pill (counter, streak,
  pass-through toggle, quit), Esc to quit, crack counter + streak multiplier.
