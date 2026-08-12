# Whip Cracker

A menacing desktop whip overlay: **grab the handle, swing it like a whip, and
CRACK.** Full-screen, transparent, always-on-top. Every crack fires real VFX
and SFX — and a drill sergeant yells at you to do better.

Built from a real Verlet whip chain with the **shared 3-zone physics model**
(rigid stock → tapered mid → limber cracker) and **direction-reversal crack
detection**: a crack is the tip snapping back against its own wavefront, not a
speed threshold. The physics does the work — the whip cracks when you crack it
for real, and a slow drag can *never* fire it.

---

**3.0.0 — the final release.** Everything below is finished; no more updates
are planned for this app.

---

## Install (for friends — no tools needed)

Grab `Whip-Cracker-Setup.exe` and run it. The installer:

- Installs to your user folder (no admin needed)
- **Creates the desktop shortcut for you** (guaranteed, even if the wizard
  checkbox is skipped)
- Removes the shortcut cleanly on uninstall

Double-click **Whip Cracker** on the desktop to launch.

## How to play

1. The whip hangs from a wooden peg (top-left). A subtle glow marks the grip.
2. **Click and hold the grip**, then flick — swing fast and stop (or reverse)
   abruptly. That's a crack.
3. The counter pill (top-right) shows your crack count and **streak**
   (consecutive cracks within 1.2s chain a streak multiplier).
4. **The longer your streak, the angrier the voice gets** — three escalation
   tiers from barks to full unhinged.
5. The pill has the **pass-through toggle** (let mouse events pass to your
   desktop), **Sound**, **Reset?** (clears the session counter — press again to
   confirm, or hit **F11**; Esc/4s disarms, and it mirrors to both windows)
   and **Quit**. **Esc** quits from either window. **Space** cracks from the
   keyboard (hold to sweep).

## Quick start (dev)

```bash
npm install
npm run dev              # browser dev on http://localhost:1420
npm run tauri dev        # native overlay dev
bash build-release.sh    # production exe + desktop shortcut
bash build-release.sh --installer   # + NSIS installer (shortcut via hooks.nsh)
```

## Physics (shared canonical model, §0)

- **Verlet chain** — 14 segments, 14 solver iterations, damped 0.955.
- **3-zone bend constraint** — stock (0–25%) is near-rigid so the handle end
  never flops; the limber tail (70–100%) is what lashes and cracks.
- **Classic per-frame core** — damping, gravity and the 3-zone bend run once
  per frame at the display rate: the recipe both projects shipped at 1.0 and
  kept after the v2 fixed-timestep experiment (substeps, tip-weighted air
  drag, tip mass, traveling kink) was reverted in playtest — it made the whip
  feel like a steel rod with a noodle tail. Cracks carry a **power** metric
  that scales VFX/audio.
- **Crack = wavefront reversal + amplification** — the tip must flip ~75°+
  against its own motion history AND outrun the handle by 1.6×. A steady
  high-speed drag moves tip ≈ handle and can never trip it.
- **Wind-up gate** — the handle must travel `MIN_WINDUP` px before a crack is
  allowed (no twitchy jerks). **Cooldown** 380ms prevents double-fire.
- The whip starts in a straight hang (never the collapsed-dot accordion state).
- **Three whip profiles** — Classic Bullwhip (the canonical spec), Snakewhip
  (short, limber, fast snaps) and Stockwhip (long rigid stock, hard cracks).
  Swap live from the pill.
- **Feel pass (v3, shared canonical §0.1)** — three measured upgrades on top of
  the classic core, all shipped as canonical keys in both projects:
  - **Grip torque** (`BEND_LAG_K`/`BEND_LAG_MS`) — on a handle direction
    reversal the whole whip keeps its curve for a few ms, so the coil
    survives the turn (+23% coil retention in probes) instead of folding
    flat. Frame-rate dependent like the classic core — by design.
  - **Tail droop** (`SETTLE_MIN`/`TAIL_DROOP_K`) — while the hand is still,
    the limber tail's bend relaxes so the cracker falls into a natural hang
    (19° at rest after a flick vs 0.1° before); the stock stays rigid (0.1°).
  - **Power sharpness** (`crackPower(raw, sharp, CRACK_POWER_EXP)`) — crack
    power is monotonic in both reversal sharpness (sharp = 1 − dot(wavefront,
    current)) and tip speed, so hard cracks hit harder VFX/audio.
  - A proposed traveling-wave overshoot knob was probed and dropped: the wave
    already emerges naturally from momentum + distance constraints, so
    shipping the knob would have been a no-op. Locked in by a regression test
    instead.

## v3.0 what's new (THE FINAL RELEASE)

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

Angry drill sergeant, three escalation tiers by streak, pitch and rate climb
with the rage (0.6 → 1.05). TTS is hardened for WebView2: voice preload,
gesture kickstart, keepalive, resume-before-speak, and every line also flashes
as a subtitle so the abuse always lands.

## Rendering (model v2)

9-pass model: outline → body taper → bend-aware cylinder shading → motion-
scrolled strand braid → grip hardware (pommel, stitched banding, steel
ferrule) → profile-scaled cracker tuft → white-hot glow → velocity-stretched
trail + leading head. Impact VFX: snap-line streak, white-hot flash, stretched
shockwave, dust puff, embers + a kick-back recoil and a screen-edge vignette
pulse — all power-scaled by how hard the crack was.

## Design

Design decisions (the content-stage palette exception, theme behavior, error
model, no third-party assets) are stated in [DESIGN.md](DESIGN.md).

## Tests

```bash
npm test   # 21 deterministic engine tests (node --test):
           # kinematic handle, idle rest, release ease, grab hit-zone,
           # constraint integrity, 3-zone bend (stock rigid / tail droops),
           # reversal crack, wind-up gate, rising edge, cooldown,
           # steady-drag never cracks, stock tunables crack, trail pruning,
           # feel pass: shipped-tunables droop, traveling-wave regression,
           # grip-lag coil retention, power sharpness monotonicity,
           # profile parity, F11 clear-counter two-state confirm + reset math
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
