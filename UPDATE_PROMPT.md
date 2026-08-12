# Whip Cracker — update plan

> **SUPERSEDED.** The final spec for both projects is
> `Z:\Roblox HACKER\FINAL_RELEASE_PLAN.md` (v3.0.0 — THE LAST EVER UPDATE).
> PART 0 (§0.1 physics feel pass + §0.2 model overhaul) is shipped for the
> widget (7-strand braid, leather weave, fold creases, speed-splaying
> cracker, speed rings, power-scaled impact/audio); PART C/D (setups, docs,
> release builds) are in progress. See this repo's CHANGELOG.md.
>
> **v2.0 shipped 2026-08-12** — NOTE: the physics v2 experiment (fixed
> timestep, tip drag, tip mass, snap wave) was reverted after playtest — the
> classic per-frame Verlet recipe was restored so the whip feels like the 1.0
> original; crack power is kept. Shipped: model v2 (motion-scrolled braid,
> bend-aware shading, velocity-stretched trail), whip profiles + theme
> pickers and all-time stats in the pill. Canonical table + profiles verified
> against Whip Whipper by `scripts/check-whip-consistency.mjs`. Version
> 2.0.0; `scripts/gen-icons.mjs` now generates the icons (parity with the
> game).

The master two-project update prompt lives here:

**`Z:\Roblox HACKER\WHIP WHIPPER\UPDATE_PROMPT.md`**

It contains:
- **PART 0** — the SHARED WHIP REMODEL spec (3-zone sectioned physics, direction-reversal crack detection, the 7-pass render model, impact/audio model, and the funny/satisfying streak model) that this widget and Whip Whipper both implement.
- **PART B** — this widget's remodel plan: physics upgrade to the shared model, a real drawn handle (pommel, stitched grip, idle sway, grounding shadow), crack recoil, streak escalation with the menacing drill-sergeant voice tiers, achievement toasts, and VFX/audio polish.
- **PART C** — shared verification, consistency checks, and implementation order.

No shared code crosses projects by design — PART 0 is a spec, not a module.
