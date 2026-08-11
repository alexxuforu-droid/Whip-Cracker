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
   desktop) and **Quit**. **Esc** quits from either window.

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
- **Crack = wavefront reversal + amplification** — the tip must flip ~75°+
  against its own motion history AND outrun the handle by 1.6×. A steady
  high-speed drag moves tip ≈ handle and can never trip it.
- **Wind-up gate** — the handle must travel `MIN_WINDUP` px before a crack is
  allowed (no twitchy jerks). **Cooldown** 380ms prevents double-fire.
- The whip starts in a straight hang (never the collapsed-dot accordion state).

## The voice

Angry drill sergeant, three escalation tiers by streak, pitch and rate climb
with the rage (0.6 → 1.05). TTS is hardened for WebView2: voice preload,
gesture kickstart, keepalive, resume-before-speak, and every line also flashes
as a subtitle so the abuse always lands.

## Rendering

7-pass model: outline → body taper → cylinder shading → twisted braid → grip
hardware (pommel, stitched banding, steel ferrule) → cracker tuft → white-hot
glow. Impact VFX: snap-line streak, white-hot flash, stretched shockwave, dust
puff, embers + a kick-back recoil and a screen-edge vignette pulse.

## Tests

```bash
npm test   # 13 deterministic engine tests (node --test):
           # kinematic handle, idle rest, release ease, grab hit-zone,
           # constraint integrity, 3-zone bend (stock-vs-tail contrast),
           # reversal crack, wind-up gate, rising edge, cooldown,
           # steady-drag never cracks, stock tunables crack, trail pruning
```

## Code structure

```
whip_widget/
  index.html            two modes via ?mode=overlay | ?mode=pill
  src/whip.js           self-contained physics + render + audio (UMD)
  src/app.js            input, RAF loop, streak/voice wiring, pill UI
  test/whip.test.cjs    deterministic engine tests (node --test)
  src-tauri/            Tauri 2 overlay shell + NSIS hook (hooks.nsh)
```

The engine is pure math with an injectable clock — tests drive it
deterministically with no DOM. **Whip Cracker is fully independent**: own git
repo, own identifier (`com.whipcracker.app`), own exe, own installer, own
registry keys, own app-data dir. It shares nothing with any other product.
