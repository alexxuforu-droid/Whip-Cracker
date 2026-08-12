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
