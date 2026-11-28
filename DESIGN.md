# Whip Cracker — Design Decisions (written, per Standard A §4)

This file records the deliberate design choices that the governing standards
require to be **stated, not assumed**:

- **Standard A** — `docs/standards/STANDARDS.md` (development standards, workspace root)
- **Standard B** — `reforge/no-slop-standard.md` (Windows 11 / Fluent detail spec)

## Palette

The overlay's amber/ember material theme is **content-stage art direction**
(Standard A §4 exception): the whip, the impact VFX and the amber-tinted pill
read as a physical leather-and-fire show laid over the user's desktop — not as
app chrome. The pill is the only chrome, and it stays on one warm neutral ramp
with a single restrained amber accent.

No gradients in chrome. The transparent window itself is deliberately bare —
the desktop behind it is the background.

## Theme behavior

- The overlay follows no OS theme (it is content over the desktop); the four
  leather material themes (Black Saddle / Oiled Tan / Oxblood / Steel & Smoke)
  are user-chosen and persisted in localStorage.
- Reduced motion (OS setting) drops the pill transitions and the glow pulse
  (see the `prefers-reduced-motion` block in `styles.css`).

## Errors

The Tauri backend returns typed `AppError`s (`src-tauri/src/error.rs`); UI
errors surface as a pill status line, never a silent console error.

## Assets

**No third-party assets.** The whip model, VFX and audio are all procedural or
synthesized (canvas + Web Audio + speechSynthesis). Nothing leaves the machine.

## Physics

- v5 physics is rate-invariant by construction: damping/bend/solver are
  exponential in real dt. The canonical tunables are expressed per 60Hz
  reference frame (the shipped values ARE the 60Hz feel), and the rate-parity
  tests lock identical behavior at 60/120/144Hz.

## Persistence

Preferences (profile, theme, mute, all-time stats) live in localStorage;
nothing leaves the machine.
