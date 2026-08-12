# Whip Cracker — Design Decisions (written, per Standard A §4)

This file records the deliberate design choices that the governing standards
require to be **stated, not assumed**:

- **Standard A** — `STANDARDS (1).md` (development standards, workspace root)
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
  material themes (Midnight / Ember / Frost / Toxic) are user-chosen and
  persisted in localStorage.
- Reduced motion (OS setting) drops the pill transitions and the glow pulse
  (see the `prefers-reduced-motion` block in `styles.css`).

## Errors

The Tauri backend returns typed `AppError`s (`src-tauri/src/error.rs`); UI
errors surface as a pill status line, never a silent console error.

## Assets

**No third-party assets.** The whip model, VFX and audio are all procedural or
synthesized (canvas + Web Audio + speechSynthesis). Nothing leaves the machine.

## Persistence

Preferences (profile, theme, mute, all-time stats) live in localStorage;
nothing leaves the machine.
