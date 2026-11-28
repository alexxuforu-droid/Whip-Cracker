/*
 * Whip Cracker — self-contained simulation + rendering + audio module.
 *
 * Portable: works in a plain browser tab AND inside the Tauri overlay. The
 * physics (Verlet chain + crack detection) is pure math with an injectable
 * clock, so node tests can drive it deterministically.
 *
 * Structure (per spec §7):
 *   - WhipCracker.engine.create(cfg)  → pure simulation
 *   - WhipCracker.renderer.create(canvas) → all canvas draw calls
 *   - WhipCracker.audio.create()      → Web Audio (whoosh / crack / voice)
 *   - app.js owns input + the RAF loop and wires the three together.
 *
 * Tunables live at the top of each section (§7): CRACK_THRESHOLD, COOLDOWN_MS,
 * segment count and damping are named constants.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.WhipCracker = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ===========================================================================
  // TUNABLES — the knobs you will actually turn after first playtest (§7)
  // ===========================================================================
  const CONFIG = {
    // ---- chain (Verlet) ----
    SEGMENTS: 14, // number of chain segments; points = SEGMENTS + 1 (12-16 per spec)
    SEGMENT_LENGTH: 42, // px per segment → whip ≈ 590px
    SOLVER_ITERATIONS: 14, // relaxation passes per frame — stiffer = less floppy
    DAMPING: 0.955, // energy kept per frame — lower = settles fast, no lingering wobble
    GRAVITY: 600, // px/s² downward — the idle whip hangs nearly straight
    TAPER: 0.8, // 0..1 — how much the constraint split favors the tip (amplification)
    // ---- v5 real-mass chain + aerodynamics ----
    // Per-point mass falls along the whip (stock 1.0 → cracker 0.2): a real
    // bullwhip drops ~10× linear density handle→cracker, and THAT is what
    // lets the momentum wave accelerate to supersonic at the tip. The chain
    // constraint split now solves with INVERSE MASSES (physically correct
    // amplification) — TAPER is kept as a residual blend for feel-tuning.
    MASS_TIP: 0.2, // relative mass at the cracker (1.0 at the stock)
    MASS_EXP: 1.6, // mass falloff exponent (discretization compensation)
    // Quadratic air drag, scaled by area/mass ratio: the thin cracker drags
    // hard at lash speeds (shapes the loop, kills runaway) while the dense
    // stock barely notices. Normalized per second (rate-invariant like
    // everything else in v5).
    DRAG_K: 0.00005, // quad drag coefficient base (px/s → px/s²)
    DRAG_STOCK_K: 0.08, // drag at the stock (dense leather: barely bites)
    DRAG_TIP_K: 20, // drag multiplier at the cracker (light + big area/mass)
    DRAG_GATE: 2.5, // drag bites only above DRAG_GATE × CRACK_THRESHOLD (true lash speeds — settles/wind-ups keep their energy)
    // ---- 3-zone bend (shared canonical model: rigid stock → tapered mid →
    // limber cracker). Stiffness is per-zone so the handle end stays a rigid
    // rod while the tip stays free to lash — the anti-flop. Capped so the
    // bend perturbation never breaks segment rest-length integrity. ----
    BEND_STOCK: 0.2, // rigid stock zone stiffness (w < 0.25)
    BEND_MID_TOP: 0.18, // tapered mid start stiffness (w = 0.25)
    BEND_MID_BOTTOM: 0.11, // tapered mid end stiffness (w = 0.70) — retuned 0.09→0.11 (less flimsy)
    BEND_TAIL_TOP: 0.1, // limber tail start stiffness (w = 0.70) — retuned 0.08→0.10
    BEND_TAIL_BOTTOM: 0.04, // cracker end stiffness (w = 1.0) — retuned 0.02→0.04
    MAX_DT: 1 / 30, // clamp simulation dt (tab-switch / frame hitch guard)

    // ---- v5 virtual floor ----
    // A low lash lands: the tip hits a virtual floor near the bottom of the
    // screen and bounces with soft restitution + tangential friction (a real
    // cracker slapping the ground kicks up dust). The app can move/disable it
    // via engine.setFloor(y) — y = null disables. Restitution/friction are
    // rate-invariant (applied per substep-normalized dt like everything else).
    FLOOR_RESTITUTION: 0.25, // bounce energy kept on floor contact
    FLOOR_FRICTION: 0.7, // tangential velocity kept on floor contact

    // ---- classic canonical physics (restored) — the per-frame Verlet recipe
    // both projects shipped at 1.0. The v2 fixed-timestep experiment made the
    // whip feel like a steel rod with a noodle tail, so it's gone. Damping,
    // gravity and the 3-zone bend run once per frame at display rate. ----

    // ---- physics feel pass (FINAL_RELEASE_PLAN §0.1) — the final physics
    // upgrade keeps the classic core and changes what it PRODUCES. ----
    // Grip torque: on a handle direction reversal, the whole whip keeps its
    // curve for a few ms so the coil survives the turn (bend-lag relief).
    // NOTE: per-frame timing like the classic core — display-rate dependent
    // on purpose (the v2 fixed-timestep "fix" is what got reverted).
    BEND_LAG_K: 0.6, // bend strength reduction while lagging
    BEND_LAG_MS: 150, // how long a reversal keeps the whip coiled
    // Tail droop: while the hand is still, the limber tail's bend relaxes so
    // the cracker falls into a natural hang (the stock stays a rigid rod).
    SETTLE_MIN: 60, // handle px/s below which the whip counts as settling
    TAIL_DROOP_K: 0.4, // tail-zone bend strength reduction while settling
    // NOTE (§0.1.1): the natural momentum wave needs no mechanism — probing
    // showed the classic sim already runs a wave handle→tip (the fold peak
    // travels down the chain during a lash; it is momentum + the tapered
    // constraint split, not the bend). Bend-relaxation or taper knobs are a
    // no-op (measured), and injecting a kink is exactly the v2 mistake. The
    // wave is LOCKED IN by a regression test instead.

    // ---- crack detection (wavefront reversal + amplification) ----
    // A real whip crack is the tip SNAPPING BACK against its own wavefront:
    // the tip's velocity direction flips sharply (the sim's genuine crack
    // flip is ~85-90°, so the gate is set at ~75° for margin) as the momentum
    // wave reflects. The amplification ratio then guards the steady-drag
    // case — the tip must ALSO outrun the handle, which a constant drag
    // (tip ≈ handle) can never do, while a genuine lash (handle stopped, tip
    // flying) trivially clears it.
    // Tuned from 3000 → 2000 px/s: a real human swing lands 1500-4000 px/s,
    // so 3000 required a violent flick every time. 2000 means a solid,
    // satisfying swing cracks reliably without the whip going off from idle
    // jiggle (wind-up still gates the twitchy case).
    CRACK_THRESHOLD: 2000, // px/s tip speed at the reversal to count
    REVERSAL_DOT: 0.26, // dot(wavefront, curDir) < 0.26 → flipped >~75°
    REVERSAL_WINDOW_MS: 90, // the wavefront = tip direction this far back
    REVERSAL_SPEED_MIN: 80, // ignore direction noise while the tip crawls
    AMPLIFY_RATIO: 1.6, // tip must outrun the handle by this ratio to crack
    CRACK_HANDLE_MAX: 1200, // v5: handle px/s ceiling at fire time (lash phase: the hand must be slow/reversing)
    MIN_WINDUP: 160, // px of handle travel required since last crack/reset
    CRACK_POWER_EXP: 0.55, // velocity-excess → crack power curve (VFX only, not physics)
    COOLDOWN_MS: 380, // no new crack within this window (spec: 350-400ms)
    LOOP_READY_DEG: 14, // v5: stock-zone fold (°) must be below this for a new crack (loop readiness; the whip reloads)
    GRAB_HITZONE_RADIUS: 26, // px around the grip that starts a drag
    RELEASE_EASE_MS: 250, // handle eases back to the anchor after release

    // ---- trail + look (black, detailed) ----
    TRAIL_MS: 220, // tip glow-trail lifetime
    HANDLE_WIDTH: 11, // stroke width at the handle end
    TIP_WIDTH: 1.6, // stroke width at the tip end
    HANDLE_COLOR: "#17171b", // black grip
    BODY_COLOR: "#0c0c0f", // near-black body
    TIP_COLOR: "#e8e8ee", // pale tip (the part that cracks)
    HIGHLIGHT_COLOR: "rgba(122,122,132,0.5)", // edge highlight for roundness
    BRAID_COLOR: "rgba(96,96,104,0.55)", // rope-braid texture dashes
    GRIP_WRAP_COLOR: "#2c2c31", // wrapped-leather grip band
    FERRULE_COLOR: "#9a9aa2", // steel ferrule ring at the grip end
  };

  // ===========================================================================
  // WHIP PROFILES (physics v2) — a whip is now a family of objects. The base
  // profile (Classic Bullwhip) IS the canonical spec; the others override
  // segments/length/stiffness/taper so the FEEL differs. Both projects ship
  // these exact three profiles (verified by check-whip-consistency.mjs).
  // ===========================================================================
  const PROFILES = {
    bullwhip: {
      id: "bullwhip",
      name: "Classic Bullwhip",
      desc: "The canonical feel — rigid stock, limber tail, one clean crack.",
      SEGMENTS: 14,
      SEGMENT_LENGTH: 42,
      TAPER: 0.8,
      BEND_STOCK: 0.2,
      BEND_MID_TOP: 0.18,
      BEND_MID_BOTTOM: 0.11,
      BEND_TAIL_TOP: 0.1,
      BEND_TAIL_BOTTOM: 0.04,
      CRACKER: 1.0, // cracker-tuft size multiplier (renderer)
      GRAB_HITZONE_RADIUS: 26,
    },
    snakewhip: {
      id: "snakewhip",
      name: "Snakewhip",
      desc: "Short, light and limber everywhere — fast snaps, less power.",
      SEGMENTS: 10,
      SEGMENT_LENGTH: 38,
      TAPER: 0.7,
      BEND_STOCK: 0.16,
      BEND_MID_TOP: 0.16,
      BEND_MID_BOTTOM: 0.1,
      BEND_TAIL_TOP: 0.09,
      BEND_TAIL_BOTTOM: 0.04,
      CRACKER: 1.2,
      GRAB_HITZONE_RADIUS: 24,
    },
    stockwhip: {
      id: "stockwhip",
      name: "Stockwhip",
      desc: "Longer rigid stock, heavier taper — a hard, deliberate crack.",
      SEGMENTS: 16,
      SEGMENT_LENGTH: 44,
      TAPER: 0.85,
      BEND_STOCK: 0.26,
      BEND_MID_TOP: 0.22,
      BEND_MID_BOTTOM: 0.1,
      BEND_TAIL_TOP: 0.09,
      BEND_TAIL_BOTTOM: 0.02,
      CRACKER: 0.9,
      GRAB_HITZONE_RADIUS: 28,
    },
    signal: {
      // v5 profile — possible for the first time: the mass + drag systems
      // let a virtually stock-less whip behave instead of flopping. A signal
      // whip is all limber: no rigid handle section, uniform thin braid, the
      // fastest cracks of the family.
      id: "signal",
      name: "Signal Whip",
      desc: "No stock, all limber — the fastest snaps in the family.",
      SEGMENTS: 12,
      SEGMENT_LENGTH: 40,
      TAPER: 0.75,
      BEND_STOCK: 0.1, // barely any stock stiffness — it's all one braid
      BEND_MID_TOP: 0.1,
      BEND_MID_BOTTOM: 0.08,
      BEND_TAIL_TOP: 0.07,
      BEND_TAIL_BOTTOM: 0.03,
      MASS_TIP: 0.16, // the thinnest cracker — most amplification
      DRAG_TIP_K: 26, // and the most air per gram
      CRACKER: 1.35,
      GRAB_HITZONE_RADIUS: 24,
    },
  };

  // ===========================================================================
  // THEMES (v4) — real leather finishes. The palettes read as tanned hide
  // under one consistent key light: black saddle, oiled tan, oxblood, and a
  // steel-and-smoke work whip. The renderer merges these over CONFIG's
  // colors so every pass is theme-driven.
  // ===========================================================================
  const THEMES = {
    black: {
      id: "black",
      name: "Black Saddle",
      HANDLE_COLOR: "#17171b",
      BODY_COLOR: "#0c0c0f",
      TIP_COLOR: "#e8e8ee",
      HIGHLIGHT_COLOR: "rgba(122,122,132,0.5)",
      BRAID_COLOR: "rgba(96,96,104,0.55)",
      GRIP_WRAP_COLOR: "#2c2c31",
      FERRULE_COLOR: "#9a9aa2",
      POM_COLOR: "#0b0b0e",
      POM_HI: "rgba(170,170,180,0.35)",
      CRACKER_COLOR: "rgba(238,238,244,0.95)",
    },
    tan: {
      id: "tan",
      name: "Oiled Tan",
      HANDLE_COLOR: "#3d2a17",
      BODY_COLOR: "#7a5a33",
      TIP_COLOR: "#f2e3c8",
      HIGHLIGHT_COLOR: "rgba(255,220,160,0.55)",
      BRAID_COLOR: "rgba(120,92,58,0.6)",
      GRIP_WRAP_COLOR: "#4a3620",
      FERRULE_COLOR: "#c9b183",
      POM_COLOR: "#2a1d10",
      POM_HI: "rgba(255,228,170,0.45)",
      CRACKER_COLOR: "rgba(246,232,206,0.95)",
    },
    oxblood: {
      id: "oxblood",
      name: "Oxblood",
      HANDLE_COLOR: "#2c1214",
      BODY_COLOR: "#5c1f22",
      TIP_COLOR: "#efd9c8",
      HIGHLIGHT_COLOR: "rgba(255,170,150,0.5)",
      BRAID_COLOR: "rgba(150,70,66,0.6)",
      GRIP_WRAP_COLOR: "#3a181a",
      FERRULE_COLOR: "#c89a92",
      POM_COLOR: "#200e10",
      POM_HI: "rgba(255,190,170,0.4)",
      CRACKER_COLOR: "rgba(240,220,205,0.95)",
    },
    steel: {
      id: "steel",
      name: "Steel & Smoke",
      HANDLE_COLOR: "#20232a",
      BODY_COLOR: "#3a3f4a",
      TIP_COLOR: "#dfe4ec",
      HIGHLIGHT_COLOR: "rgba(170,180,200,0.55)",
      BRAID_COLOR: "rgba(110,118,132,0.6)",
      GRIP_WRAP_COLOR: "#262a31",
      FERRULE_COLOR: "#b8bfc9",
      POM_COLOR: "#171a20",
      POM_HI: "rgba(200,210,228,0.4)",
      CRACKER_COLOR: "rgba(232,236,244,0.95)",
    },
  };

  /** Crack power v2.5 (§0.1.5) — the shared canonical formula, exported so
   *  both projects unit-test the SAME math: how far the tip clears the
   *  threshold at the reversal (raw) × how sharply the direction flipped
   *  (sharp = 1 − dot(wavefront, current), 0..2). The firing gate already
   *  requires a sharp flip (dot < REVERSAL_DOT), so the /1.6 spans the whole
   *  firing band: a grazing gate-hugger lands weak, a full snap lands 1.0. */
  function crackPower(raw, sharp, exp) {
    return (
      Math.min(1, Math.pow(Math.max(0, raw) * 1.5, exp)) *
      (0.5 + 0.5 * Math.min(1, Math.max(0, sharp) / 1.6))
    );
  }

  /** Crack quality (v4) — bucket a crack's power into the quality readout.
   *  Pure + shared so the app, the renderer and the tests agree on the
   *  boundaries. WEAK: the gate was grazed. CLEAN: a solid crack. PERFECT:
   *  the tip fully tore the air — earns the slow-mo impact frame. */
  function crackQuality(power) {
    if (power < 0.55) return "WEAK";
    if (power < 0.85) return "CLEAN";
    return "PERFECT";
  }

  /** Target-ring hit math (v4 practice mode) — pure, testable. A crack
   *  "passes through" a ring when the crack point (or any tip trail sample
   *  within the trail window) lands within the ring radius. trail is the
   *  engine's ring buffer [{x, y, at}]; the crack event carries {x, y}.
   *  Returns true on a hit. */
  function ringHit(ring, crack, trail, nowMs) {
    const R = (ring && ring.r) || 0;
    const pts2 = [];
    if (crack) pts2.push({ x: crack.x, y: crack.y });
    if (trail) for (const s of trail) pts2.push(s);
    for (const s of pts2) {
      const d = Math.hypot(s.x - ring.x, s.y - ring.y);
      if (d <= R) return true;
    }
    // guard the unused param shape (nowMs reserved for windowing later)
    void nowMs;
    return false;
  }

  // ===========================================================================
  // ENGINE — pure Verlet simulation (no DOM, injectable clock)
  // ===========================================================================
  const engine = {
    create(cfg) {
      const profId = cfg && cfg.profile ? cfg.profile : "bullwhip";
      const prof = PROFILES[profId] || PROFILES.bullwhip;
      const c = Object.assign({}, CONFIG, prof, cfg || {});
      c.profileId = prof.id;
      const N = c.SEGMENTS + 1;
      const now = c.now || (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));

      /** 3-zone bend stiffness: rigid stock (0–25%), tapered mid (25–70%),
       *  limber tail + cracker (70–100%). */
      function bendK(w) {
        if (w < 0.25) return c.BEND_STOCK;
        if (w < 0.7) {
          const t = (w - 0.25) / 0.45;
          return c.BEND_MID_TOP + (c.BEND_MID_BOTTOM - c.BEND_MID_TOP) * t;
        }
        const t = Math.min(1, (w - 0.7) / 0.3);
        return c.BEND_TAIL_TOP + (c.BEND_TAIL_BOTTOM - c.BEND_TAIL_TOP) * t;
      }

      // ---- v5 mass distribution: stock 1.0 → cracker MASS_TIP, falloff ----
      // A real bullwhip's linear density drops ~10× handle→cracker; the
      // constraint solver uses INVERSE masses so the momentum wave genuinely
      // accelerates into the light tail (the physical crack amplification),
      // blended with the classic TAPER heuristic for feel continuity.
      const massAt = new Float32Array(N);
      const invMass = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const w = i / (N - 1);
        const m = 1 + (c.MASS_TIP - 1) * Math.pow(w, c.MASS_EXP); // 1 → 0.2
        massAt[i] = m;
        invMass[i] = i === 0 ? 0 : 1 / m; // handle is kinematic (infinite mass)
      }
      // precompute the per-pair constraint shares: share(b) = invMass(b) /
      // (invMass(a)+invMass(b)) — blended with the classic TAPER split. The
      // classic TAPER share IS the tuned amplification feel (it reaches ~0.9
      // at the cracker); the pure inverse-mass split gives the light tail
      // LESS share than TAPER does (both neighbors are light at the tip), so
      // MASS_BLEND stays small — mass mainly drives the DRAG profile and the
      // cracker ballistics, not the constraint split.
      const MASS_BLEND = 0; // (measured: even 0.15 straightens the canonical droop hang)
      const shareB = new Float32Array(N);
      for (let i = 1; i < N; i++) {
        const w = i / (N - 1);
        const classic = 0.5 + c.TAPER * w * 0.5;
        const byMass = invMass[i] / (invMass[i - 1] + invMass[i] || 1);
        shareB[i] = classic * (1 - MASS_BLEND) + byMass * MASS_BLEND;
      }

      /** Distance-constraint relaxation passes (Jakobsen, mass-weighted v5).
       *  The split per pair uses inverse masses (blended with the classic
       *  TAPER share): the light tip-side absorbs more of each correction →
       *  momentum piles up at the tip for free — the PHYSICAL whip-crack
       *  amplification. Re-pins the kinematic handle after every pass. */
      function relax(iterations, hx0, hy0) {
        for (let iter = 0; iter < iterations; iter++) {
          for (let i = 1; i < N; i++) {
            const a = points[i - 1];
            const b = points[i];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            let dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < 1e-6) {
              dx = 1;
              dy = 0;
              dist = 1;
            }
            const diff = (dist - c.SEGMENT_LENGTH) / dist;
            const tailShare = shareB[i];
            a.x += dx * diff * (1 - tailShare);
            a.y += dy * diff * (1 - tailShare);
            b.x -= dx * diff * tailShare;
            b.y -= dy * diff * tailShare;
          }
          // The handle is KINEMATIC while held (§1) — the solver must never
          // move it. Re-pin after every relaxation pass so it behaves as an
          // infinite-mass anchor and the cursor position is exact.
          points[0].x = hx0;
          points[0].y = hy0;
          points[0].px = hx0;
          points[0].py = hy0;
        }
      }
      let points = [];
      let tipPrev = { x: 0, y: 0 };
      let dirHistory = []; // recent tip directions (the wavefront history)
      let wasFired = false; // rising edge of the crack condition
      let lastCrackAt = -Infinity;
      let windup = 0;
      let lastHandle = { x: 0, y: 0 };
      let dragging = false;
      let trail = [];
      let tipVelocity = 0;
      let velPeak = 0; // v4: windowed peak tip speed (measurement hardening)
      let smoothDirX = 0; // v4: jitter-smoothed tip direction
      let smoothDirY = 0;
      let floorY = null; // v5: virtual floor y (null = disabled)
      // Idle rest pose (§2a): the whip hangs from a fixed anchor when not held.
      // While idle the handle rests at the anchor; on release it eases back.
      let anchor = { x: 0, y: 0 };
      let easing = false;
      let easeFrom = { x: 0, y: 0 };
      let easeAt = 0;
      // physics feel pass (§0.1): handle-velocity history for the grip-lag
      // reversal gate and the bend-lag timer.
      let lastHVx = 0;
      let lastHVy = 0;
      let lagUntil = -Infinity;

      function reset(hx, hy) {
        points = [];
        // Lay the whip into a natural straight hang instead of a collapsed
        // dot. A collapsed start is a degenerate local minimum the bend +
        // relax passes cannot escape — the chain locks into an accordion
        // fold (measured 180° at every segment, test AND shipped configs;
        // only the widget's idle sway happened to perturb it out). Starting
        // straight, gravity keeps it straight forever.
        for (let i = 0; i < N; i++) {
          points.push({ x: hx, y: hy + i * c.SEGMENT_LENGTH, px: hx, py: hy + i * c.SEGMENT_LENGTH });
        }
        tipPrev = { x: hx, y: hy + (N - 1) * c.SEGMENT_LENGTH };
        windup = 0;
        lastHandle = { x: hx, y: hy };
        trail = [];
        tipVelocity = 0;
        velPeak = 0;
        smoothDirX = 0;
        smoothDirY = 0;
        dirHistory = [];
        wasFired = false;
        lastCrackAt = -Infinity;
        easing = false;
        lastHVx = 0;
        lastHVy = 0;
        lagUntil = -Infinity;
      }

      function setDragging(d) {
        dragging = d;
        windup = 0;
        if (d) easing = false; // a fresh grab cancels the return-home ease
      }

      function setAnchor(x, y) {
        anchor = { x, y };
      }

      /** v5 virtual floor — y coordinate (px from top) or null to disable.
       *  A floor contact reports back through the step event? No — the
       *  bounce is silent physics; the app reads tip.y/floor for VFX. */
      function setFloor(y) {
        floorY = typeof y === "number" ? y : null;
      }

      /** Begin the release ease-back (§2a): handle interpolates to the anchor. */
      function release() {
        if (!dragging) return;
        dragging = false;
        windup = 0;
        const h = points.length ? points[0] : anchor;
        easeFrom = { x: h.x, y: h.y };
        easeAt = now();
        easing = true;
      }

      /** True when (x, y) is inside the grip hit-zone (spec §2a). */
      function withinGrab(x, y) {
        const h = points.length ? points[0] : anchor;
        return Math.hypot(x - h.x, y - h.y) <= c.GRAB_HITZONE_RADIUS;
      }

      /**
       * One simulation step — PHYSICS v5: rate-invariant normalization.
       *
       * The classic recipe ran damping/gravity/bend once per display frame
       * with per-frame constants, so the whip physically changed with the
       * monitor: the P0 probe measured the same lash cracking at 60Hz,
       * cracking weaker at 120Hz, and FAILING at 144Hz (per-frame damping
       * leaks energy 2.4× faster at 144Hz; droop swung 4.3°–11.8°).
       *
       * The earlier v2 substep experiment failed because it re-used the
       * per-frame damping constant per substep (0.955⁴ ≈ 0.83/frame = steel
       * rod). v5 takes the surgical route instead — SAME single-pass
       * architecture (every canonical feel test keeps its meaning), but the
       * three rate-coupled constants become exponential in real dt:
       *
       *   - damping:   damp(dt) = DAMPING^(60·dt)   — same energy loss per
       *     second at every rate; at 60Hz this is exactly DAMPING
       *   - bend:      k(dt) = 1-(1-k)^(60·dt)     — same straightening per
       *     second; at 60Hz exactly k
       *   - solver:    iterations scale with 60·dt  — same convergence per
       *     second
       *
       * Gravity already scales correctly (g·dt²). The detection windows
       * (wavefront history, cooldown, reversal window) already read the
       * injected clock in ms — real time — so they are already invariant.
       * Public API unchanged: step(dt, hx, hy) → crack event | null.
       */
      const REF_HZ = 60; // the feel reference: all canonical constants are per 60Hz frame
      const REF = 1 / REF_HZ;

      function step(dt, hx, hy) {
        if (!points.length) reset(hx, hy);
        const t = Math.min(dt, c.MAX_DT);
        const nowMs = now();
        // rate ratio r = how many 60Hz reference frames this step equals.
        // At 60Hz r=1 → every constant is EXACTLY the canonical value.
        const r = t / REF;
        const damp = Math.pow(c.DAMPING, r); // exponential-in-time damping
        const grav = c.GRAVITY * t * t; // physically correct, always was

        // Resolve where the handle goes this frame (§2a): dragging → the live
        // cursor; releasing → ease back to the anchor; idle → rest at the
        // anchor. Only a HELD whip is kinematic.
        let hx0, hy0;
        if (dragging) {
          hx0 = hx;
          hy0 = hy;
        } else if (easing) {
          const k = Math.min(1, (nowMs - easeAt) / c.RELEASE_EASE_MS);
          const e = 1 - Math.pow(1 - k, 3); // easeOutCubic
          hx0 = easeFrom.x + (anchor.x - easeFrom.x) * e;
          hy0 = easeFrom.y + (anchor.y - easeFrom.y) * e;
          if (k >= 1) easing = false;
        } else {
          hx0 = anchor.x;
          hy0 = anchor.y;
        }
        points[0].x = hx0;
        points[0].y = hy0;
        points[0].px = hx0;
        points[0].py = hy0;

        // handle velocity per SECOND (frame-rate independent) — from the
        // PREVIOUS call's handle; wind-up accumulates handle path length.
        const handleVx = (hx0 - lastHandle.x) / t;
        const handleVy = (hy0 - lastHandle.y) / t;
        const handleVel = Math.sqrt(handleVx * handleVx + handleVy * handleVy);
        if (dragging) {
          windup += Math.sqrt((hx0 - lastHandle.x) ** 2 + (hy0 - lastHandle.y) ** 2);
        }
        // grip torque (§0.1.2): a handle direction reversal keeps the whip
        // coiled for BEND_LAG_MS — the coil survives the turn instead of
        // being straightened mid-swing.
        if (dragging && handleVel > 40 && lastHVx * handleVx + lastHVy * handleVy < 0) {
          lagUntil = nowMs + c.BEND_LAG_MS;
        }
        lastHVx = handleVx;
        lastHVy = handleVy;
        lastHandle = { x: hx0, y: hy0 };

        let event = null;

        // Verlet integrate the dynamic points — damping normalized per real
        // dt (identical energy loss per second at every refresh rate). v5
        // adds QUADRATIC AIR DRAG per point, scaled by the area/mass ratio
        // (the thin cracker drags hard at lash speed; the dense stock barely
        // notices). Drag is integrated as an implicit velocity clamp (stable
        // at any dt): v' = v / (1 + k·|v|·dt·rate), applied to the previous
        // displacement before the damping multiply.
        for (let i = 1; i < N; i++) {
          const p = points[i];
          let vx = (p.x - p.px) * damp;
          let vy = (p.y - p.py) * damp;
          // aerodynamic drag — stronger toward the cracker (area/mass).
          // Below crack speed the drag is negligible (a real whip at rest
          // moves through still air freely); it only bites at lash speeds,
          // so the canonical low-speed hangs/coils are untouched.
          const w = i / (N - 1);
          const spd = Math.hypot(vx, vy) / t; // px/s
          // drag only bites at TRUE LASH speed (≥ DRAG_GATE × threshold) —
          // below it a real whip moves through still air essentially freely,
          // and the canonical settles/coils/wind-ups must keep their energy
          if (spd > c.CRACK_THRESHOLD * c.DRAG_GATE) {
            // area/mass falls toward the stock: dense leather barely bites,
            // the thin cracker drags hard (the aerodynamic cracker ballistics)
            const dragK =
              c.DRAG_K *
              (c.DRAG_STOCK_K + (c.DRAG_TIP_K - c.DRAG_STOCK_K) * Math.pow(w, c.MASS_EXP));
            const dragLoss = dragK * spd * spd; // px/s² deceleration
            const scale = Math.max(0, 1 - (dragLoss * t) / spd);
            vx *= scale;
            vy *= scale;
          }
          p.px = p.x;
          p.py = p.y;
          p.x += vx;
          p.y += vy + grav;
        }

        // distance constraints (tapered, classic) — iteration budget scales
        // with the step size so convergence per second is rate-invariant
        relax(Math.max(6, Math.round(c.SOLVER_ITERATIONS * r)), hx0, hy0);

        // 3-zone angular (bend) constraint — the shared canonical anti-flop.
        // Bend strength is normalized per real dt: k(dt) = 1-(1-k)^r, so a
        // 144Hz frame applies the 60Hz canonical k twice per two frames —
        // identical straightening per second everywhere. Applied with pos +
        // prev moved together (implied Verlet velocity preserved).
        const lagging = nowMs < lagUntil;
        const settling = handleVel < c.SETTLE_MIN;
        for (let i = 1; i < N - 1; i++) {
          const a = points[i - 1];
          const b = points[i];
          const d = points[i + 1];
          const w = i / (N - 1);
          let k = bendK(w);
          if (lagging) k *= 1 - c.BEND_LAG_K;
          if (settling && w > 0.7) k *= 1 - c.TAIL_DROOP_K;
          k = 1 - Math.pow(1 - Math.min(0.99, k), r);
          const dx = ((a.x + d.x) * 0.5 - b.x) * k;
          const dy = ((a.y + d.y) * 0.5 - b.y) * k;
          b.x += dx;
          b.y += dy;
          b.px += dx;
          b.py += dy;
        }
        // The handle stays pinned after the bend pass too (it is kinematic).
        points[0].x = hx0;
        points[0].y = hy0;
        points[0].px = hx0;
        points[0].py = hy0;
        // Two short relaxation passes after the bend keep every segment at
        // rest length — the stiff stock zone otherwise compresses segments.
        relax(2, hx0, hy0);

        // ---- v5 virtual floor: a low lash LANDS ----
        // Points below the floor are projected back onto it with reflected
        // vertical velocity (restitution) and damped horizontal velocity
        // (friction) — a cracker slapping the ground skids and kicks.
        // Moving pos AND prev by the projection preserves implied Verlet
        // velocity; the prev-side reflection is what makes it bounce.
        if (floorY !== null) {
          for (let i = 1; i < N; i++) {
            const p = points[i];
            if (p.y >= floorY) {
              const vyPrev = p.y - p.py; // implied velocity (px per step)
              const vxPrev = p.x - p.px;
              const pen = p.y - floorY;
              p.y = floorY;
              p.py = floorY + vyPrev * c.FLOOR_RESTITUTION; // reflected + damped
              p.px = p.x - vxPrev * c.FLOOR_FRICTION;
              void pen; // penetration depth folded into the reflection above
            }
          }
        }

        // ---- crack detection (per spec §2: wavefront reversal) ----
        // v5: the peak-decay constant is also normalized per real dt so the
        // peak window spans the same real time at every rate.
        const tip = points[N - 1];
        const vx = (tip.x - tipPrev.x) / t;
        const vy = (tip.y - tipPrev.y) / t;
        tipVelocity = Math.sqrt(vx * vx + vy * vy);
        // v4 measurement hardening: peak-track the tip speed across the
        // reversal window (a single sample can alias the true peak).
        velPeak = Math.max(velPeak * Math.pow(0.94, r), tipVelocity);
        const tipPeak = Math.max(tipVelocity, velPeak);
        tipPrev = { x: tip.x, y: tip.y };

        // Record the tip's motion direction while it is actually moving; a
        // stopped tip has no wavefront. The history IS the wavefront — the
        // direction the tip was travelling REVERSAL_WINDOW_MS ago (real
        // time). v4: the direction is SMOOTHED with the previous sample so a
        // one-frame jitter spike can't fake a reversal dot. The smoothing is
        // per real time too: the lerp weight shrinks at high rates.
        const spd = Math.hypot(vx, vy) || 1;
        let curDirX = vx / spd;
        let curDirY = vy / spd;
        if (smoothDirX !== 0 || smoothDirY !== 0) {
          const keep = Math.min(0.9, 0.2 * r); // old contribution per frame
          curDirX = curDirX * (1 - keep) + smoothDirX * keep;
          curDirY = curDirY * (1 - keep) + smoothDirY * keep;
          const sl = Math.hypot(curDirX, curDirY) || 1;
          curDirX /= sl;
          curDirY /= sl;
        }
        smoothDirX = curDirX;
        smoothDirY = curDirY;
        if (tipVelocity > c.REVERSAL_SPEED_MIN) {
          dirHistory.push({ x: curDirX, y: curDirY, at: nowMs });
          while (dirHistory.length > 1 && nowMs - dirHistory[0].at > 400) dirHistory.shift();
        } else {
          dirHistory.length = 0; // motion stopped — the wavefront is gone
        }
        // wavefront = the direction ~REVERSAL_WINDOW_MS ago (falling back to
        // the oldest recorded when the whip has only just started moving fast)
        let wfX = 0;
        let wfY = 0;
        for (let i = dirHistory.length - 1; i >= 0; i--) {
          if (nowMs - dirHistory[i].at >= c.REVERSAL_WINDOW_MS) {
            wfX = dirHistory[i].x;
            wfY = dirHistory[i].y;
            break;
          }
        }
        if (wfX === 0 && dirHistory.length) {
          const e = dirHistory[0];
          wfX = e.x;
          wfY = e.y;
        }
        // reversal = the tip flipped past REVERSAL_DOT against its wavefront.
        // A steady drag keeps the direction constant and can never trip this —
        // only the lash (tip rotating fast while the handle is still or
        // reversing) flips it.
        const reversal = wfX !== 0 && curDirX * wfX + curDirY * wfY < c.REVERSAL_DOT;

        // rising edge only — tracked at CRACK-CAPABLE speed, so a slow
        // wavefront flip can't poison the edge, and a sustained reversed
        // state fires once, not every frame. The amplification ratio is the
        // steady-drag guard: a constant drag moves tip ≈ handle (ratio ~1)
        // and can never clear it, while a genuine lash (handle stopped, tip
        // flying) trivially does. v5 adds the LASH-PHASE guard: the handle
        // must be slow or reversing at fire time — a crack happens at the
        // END of a lash (handle stopped), never while the hand is still
        // dragging the whip forward. This kills the emergent mid-sweep tip
        // curl that fired spurious cracks at high refresh rates (measured:
        // 144Hz pre-v5 cracked during acceleration, consuming the wind-up
        // before the real reversal arrived).
        const handleReversing =
          handleVel < c.CRACK_HANDLE_MAX * 2 &&
          lastHVx * handleVx + lastHVy * handleVy < 0;
        const lashPhase = handleVel < c.CRACK_HANDLE_MAX || handleReversing;
        const canCrack =
          reversal &&
          lashPhase &&
          tipPeak > c.CRACK_THRESHOLD &&
          tipVelocity > handleVel * c.AMPLIFY_RATIO &&
          dragging &&
          windup >= c.MIN_WINDUP;
        // v5 ADAPTIVE COOLDOWN — loop readiness. The flat 380ms floor stays
        // (a real whip tops out at ~4-5 cracks/s), but a crack ALSO requires
        // the stock to have re-flattened since the last one: after a crack
        // the wave sloshes back up the chain and the whip must physically
        // reload (form a fresh loop) before the next fire. Measured as the
        // stock-zone curvature (avg fold over points 1..3) dropping below
        // LOOP_READY_DEG — a real whip cracks from a STRAIGHT-ish stock.
        let stockFoldDeg = 0;
        if (N > 5) {
          let sum = 0;
          let cnt = 0;
          for (let i = 1; i <= 3 && i < N - 1; i++) {
            const a = points[i - 1];
            const b = points[i];
            const d = points[i + 1];
            const v1x = b.x - a.x;
            const v1y = b.y - a.y;
            const v2x = d.x - b.x;
            const v2y = d.y - b.y;
            const l1 = Math.hypot(v1x, v1y) || 1;
            const l2 = Math.hypot(v2x, v2y) || 1;
            const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
            sum += Math.acos(dot) * (180 / Math.PI);
            cnt++;
          }
          stockFoldDeg = cnt ? sum / cnt : 0;
        }
        const loopReady =
          nowMs - lastCrackAt > c.COOLDOWN_MS &&
          (lastCrackAt === -Infinity || stockFoldDeg < c.LOOP_READY_DEG);
        const fired = canCrack && !wasFired && loopReady;
        // Rising-edge latch: wasFired holds while the crack condition stays
        // true and clears the moment it drops — but a condition that arrives
        // while the loop is NOT ready (cooldown/reload) must NOT consume the
        // edge: the latch only engages when the crack actually FIRES or the
        // gate falls. So a sustained canCrack across the readiness window
        // still fires exactly once, at the first ready moment.
        wasFired = fired || (wasFired && canCrack);
        if (fired) {
          lastCrackAt = nowMs;
          // v4: windup length feeds the event (longer wind-up = more stored
          // energy) so power can reward a real swing arc, not just tip speed
          const windupPx = windup;
          windup = 0;
          // crack power v5 — WAVE-ENERGY derived. The physical story of a
          // crack: the momentum wave arrives at the cracker; its energy is
          // (kink amplitude at the tail) × (tip speed). We measure the
          // arriving kink as the mean fold angle over the tail zone (last
          // interior third) at fire time and blend it with the classic
          // sharpness term — so a hard loop slammed shut (big fold) cracks
          // harder than a grazing flick at the same speed.
          let tailFoldDeg = 0;
          {
            let sum = 0;
            let cnt = 0;
            const lo = Math.max(1, Math.floor((N - 1) * 0.66));
            for (let i = lo; i < N - 1; i++) {
              const a = points[i - 1];
              const b = points[i];
              const d = points[i + 1];
              const v1x = b.x - a.x;
              const v1y = b.y - a.y;
              const v2x = d.x - b.x;
              const v2y = d.y - b.y;
              const l1 = Math.hypot(v1x, v1y) || 1;
              const l2 = Math.hypot(v2x, v2y) || 1;
              const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
              sum += Math.acos(dot) * (180 / Math.PI);
              cnt++;
            }
            tailFoldDeg = cnt ? sum / cnt : 0;
          }
          const raw = Math.max(0, tipPeak / c.CRACK_THRESHOLD - 1);
          const sharp = Math.max(0, 1 - (curDirX * wfX + curDirY * wfY));
          const base = crackPower(raw, sharp, c.CRACK_POWER_EXP);
          // wave-energy blend: the arriving kink (clamped to 60°=full loop)
          // contributes half the power weight alongside the classic formula
          const kinkK = Math.min(1, tailFoldDeg / 60);
          const windupK = Math.min(1, windupPx / (c.MIN_WINDUP * 4)); // 0..1
          const power = Math.min(
            1,
            (base * (1 - 0.5 * kinkK) + kinkK * (0.35 + 0.5 * Math.min(1, raw))) * (1 + 0.12 * windupK)
          );
          event = { x: tip.x, y: tip.y, vx, vy, tipVelocity, power, kinkDeg: tailFoldDeg };
        }

        // trail ring buffer (spec §3) — timestamps so rendering can fade by age
        trail.push({ x: tip.x, y: tip.y, at: nowMs });
        while (trail.length && nowMs - trail[0].at > c.TRAIL_MS) trail.shift();
        return event;
      }

      return {
        config: c,
        step,
        reset,
        setDragging,
        setAnchor,
        setFloor,
        release,
        withinGrab,
        get anchor() {
          return anchor;
        },
        get floor() {
          return floorY;
        },
        get points() {
          return points;
        },
        get trail() {
          return trail;
        },
        get tipVelocity() {
          return tipVelocity;
        },
      };
    },

    /** Keyboard crack driver (§D6/F10): a held key sweeps the handle from the
     *  anchor OUT to the target side and back, eased (velocity 0 at both ends)
     *  so the tip reversal at the far end fires the crack gate. Starts exactly
     *  AT the anchor so a fresh press never teleports the handle (a spawn-frame
     *  jump reads as a fake wind-up and fires a spurious crack). Pure function
     *  of (anchor, target, time) — unit-testable. */
    sweepPos(ax, ay, tx, ty, tMs, cycleMs, sweepW) {
      const dx = tx - ax;
      const dy = ty - ay;
      const len = Math.hypot(dx, dy) || 1;
      const rx = dx / len;
      const ry = dy / len;
      const phase = (tMs % cycleMs) / cycleMs;
      const tri = phase < 0.5 ? phase * 2 : (1 - phase) * 2; // 0→1→0
      const e = tri < 0.5 ? 2 * tri * tri : 1 - Math.pow(-2 * tri + 2, 2) / 2; // easeInOutQuad
      const radial = e * sweepW; // 0 at the anchor → sweepW at the far end → 0
      return { x: ax + rx * radial, y: ay + ry * radial };
    },
  };

  // ===========================================================================
  // RENDERER — all canvas drawing (spec §3 + §4)
  // ===========================================================================
  const renderer = {
    /** model v2 — the renderer is theme/profile driven. opts: { theme, profile }.
     *  All colour passes read the merged palette `col` (CONFIG base + the active
     *  THEME), so setTheme() re-skins the entire whip in one call. */
    create(canvas, opts) {
      const ctx = canvas.getContext("2d");
      const c = CONFIG;
      let themeId = (opts && opts.theme) || "black";
      let col = Object.assign({}, CONFIG, THEMES[themeId] || THEMES.black);
      let braidT = 0; // motion-scroll phase for the strand braid (model v2)
      let vfx = []; // impact particles: streak / flash / shock / dust / mote
      let rings = []; // speed rings (§0.2.3): air-tear rings trailing the tip
      let lastRingAt = -Infinity; // ring throttle (3 per lash max)
      let shakeT = 0;
      let shakeAmp = 0;
      let gripState = "idle"; // idle | hover | grabbed (§2a discoverability cue)
      let subtitle = null; // { text, born } — the spoken line as on-screen text
      let recoil = null; // { x, y, born, dur } — crack kick-back (§B3)
      let vignette = 0; // 0..1 — edge-darkening pulse per crack (§B4)
      let toastMsg = null; // { text, born } — milestone banner (§B3)
      let freezeFrame = null; // { x, y, born, p } — impact-frame edge glint (v4)
      let quality = null; // { text, x, y, born, perfect } — crack quality tag (v4)
      let target = null; // { x, y, r, born } — practice ring (v4)
      let ringBreak = null; // { x, y, r, born } — ring-shatter anim (v4)

      /** Fire one crack's worth of impact VFX — REALISM PASS (v4). A real whip
       *  crack is a miniature sonic boom: the sound IS the show. Visually you
       *  get a fast, faint air-tear glint at the reversal point, a thin
       *  refraction ring (a vapor cone, not a cartoon shockwave), a whisper
       *  of dust kicked off the lash, and a few dark thread/debris motes —
       *  nothing glows, nothing shouts. POWER-SCALED (§0.2.4): every
       *  effect's size/count/amplitude is multiplied by (0.7 + 0.6·power)
       *  — a grazing crack barely whispers, a full snap tears the air. */
      function impact(x, y, vx, vy, tipVel, power = 1) {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const p = Math.max(0.3, Math.min(1, power ?? 1));
        const angle = Math.atan2(vy, vx);
        const spd = Math.hypot(vx, vy) || 1;
        // the tear-line: the tip's own last motion, drawn as a faint bright
        // streak — near-invisible under 40ms, gone by 90ms
        vfx.push({
          type: "streak",
          x,
          y,
          born: nowMs,
          dur: 90,
          vx: vx / spd,
          vy: vy / spd,
          len: Math.min(90, 20 + tipVel * 0.03) * (0.7 + 0.6 * p),
        });
        // air-tear glint — a 2-frame bright point where the reversal happened
        vfx.push({ type: "flash", x, y, born: nowMs, dur: 46, angle, p });
        // refraction ring — thin, fast, elongated along the travel direction
        // (reads as a vapor cone edge, not a cartoon bubble)
        vfx.push({ type: "shock", x, y, born: nowMs, dur: 110, angle, p });
        // a whisper of dust kicked off the lash (few, desaturated, quick)
        const dustN = Math.round(3 + 2 * p);
        for (let i = 0; i < dustN; i++) {
          const a = angle + Math.PI + (Math.random() - 0.5) * 1.6; // back-and-up
          const sp = 50 + Math.random() * 100;
          vfx.push({
            type: "dust",
            x,
            y,
            born: nowMs,
            dur: 340 + Math.random() * 200,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp - 30,
            r: 1.5 + Math.random() * 2,
          });
        }
        // a few dark thread motes — cracker fibres thrown off the popper,
        // gravity-bound, no additive glow
        const moteN = Math.round(2 + 2 * p);
        for (let i = 0; i < moteN; i++) {
          const a = angle + (Math.random() - 0.5) * 0.9;
          const sp = (350 + Math.min(900, tipVel * 0.25)) * (0.5 + Math.random() * 0.6);
          vfx.push({
            type: "mote",
            x,
            y,
            born: nowMs,
            dur: 200 + Math.random() * 140,
            vx: Math.cos(a) * sp,
            vy: Math.sin(a) * sp - 30,
            r: 0.7 + Math.random() * 0.9,
          });
        }
        // sharp decaying shake (spec §4) — random offset, amp * 0.85/frame
        shakeT = 120;
        shakeAmp = 11 * (0.7 + 0.6 * p);
        // recoil (§B3): the whip visibly kicks BACK against the crack
        const rspd = Math.hypot(vx, vy) || 1;
        recoil = { x: (-vx / rspd) * 8 * (0.7 + 0.6 * p), y: (-vy / rspd) * 8 * (0.7 + 0.6 * p), born: nowMs, dur: 130 };
        // vignette pulse (§B4): a brief darkening at the screen edges
        vignette = 0.22 + 0.16 * p;
        // ground dust (§B4): when the lash lands low, soft puffs settle
        // toward the bottom edge so the whip reads as cracking near a floor
        const vh = canvas.height / (canvas.devicePixelRatio || 1);
        if (y > vh * 0.55) {
          for (let i = 0; i < Math.round(1 + 2 * p); i++) {
            vfx.push({
              type: "dust",
              x: x + (Math.random() - 0.5) * 24,
              y,
              born: nowMs,
              dur: 420 + Math.random() * 260,
              vx: (Math.random() - 0.5) * 70,
              vy: -18 - Math.random() * 50,
              r: 2 + Math.random() * 3,
            });
          }
        }
        // impact frame (v4): the crack is the show — no comic word, no
        // starburst. The app freezes the whip ~100ms and the renderer holds
        // a single-frame edge-glint on the tip (drawFreezeFrame below).
        freezeFrame = { x, y, born: nowMs, p };
      }

      /** Floor contact dust (v5) — a soft sideways-skidding puff where the
       *  cracker slaps the virtual floor. Reuses the dust VFX pass. */
      function floorDust(x, y) {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        for (let i = 0; i < 5; i++) {
          const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.4; // up, spread
          const sp = 40 + Math.random() * 90;
          vfx.push({
            type: "dust",
            x: x + (Math.random() - 0.5) * 10,
            y,
            born: nowMs,
            dur: 380 + Math.random() * 220,
            vx: Math.cos(a) * sp * 0.7 + (Math.random() - 0.5) * 120, // skid sideways
            vy: Math.sin(a) * sp,
            r: 2 + Math.random() * 2.5,
          });
        }
      }

      function resize(w, h, dpr) {
        canvas.width = Math.max(1, Math.round(w * dpr));
        canvas.height = Math.max(1, Math.round(h * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      /** model v2 — swap the material palette in one call. The app wires this
       *  to the theme picker; the physics config is untouched. */
      function setTheme(id) {
        themeId = THEMES[id] ? id : "black";
        col = Object.assign({}, CONFIG, THEMES[themeId]);
      }

      function draw(engine, dtMs) {
        const W = canvas.width / (canvas.devicePixelRatio || 1);
        const H = canvas.height / (canvas.devicePixelRatio || 1);
        ctx.clearRect(0, 0, W, H);
        braidT += dtMs; // the braid twists continuously, faster with speed

        // shake + crack recoil share one transform so the whip kicks back
        // against the impact while the VFX stay pinned at the crack point
        let kicked = false;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (shakeT > 0 || (recoil && nowMs - recoil.born < recoil.dur)) {
          kicked = true;
          ctx.save();
          if (shakeT > 0) {
            ctx.translate((Math.random() - 0.5) * shakeAmp, (Math.random() - 0.5) * shakeAmp);
            shakeAmp *= 0.85;
            shakeT -= dtMs;
          }
          if (recoil && nowMs - recoil.born < recoil.dur) {
            const k = 1 - (nowMs - recoil.born) / recoil.dur;
            ctx.translate(recoil.x * k, recoil.y * k);
          }
        }

        drawTrail(engine, W, H);
        drawWhip(engine, W, H);
        drawGrip(engine);
        if (kicked) ctx.restore();
        updateRings(engine, nowMs);
        drawRings(nowMs);
        drawVfx();
        drawFreezeFrame(W, H);
        drawTarget(W, H);
        drawQualityTag(W, H);
        drawVignette(W, H);
        drawSubtitle(W, H);
        drawToast(W, H);
      }

      /** Crack quality tag (v4) — a small typographic PERFECT / CLEAN / WEAK
       *  at the crack point. Letterspaced small caps, thin, weight by grade:
       *  PERFECT in white with a hairline underline, CLEAN in soft white,
       *  WEAK in grey. No burst, no color explosion — typography does it. */
      function setQuality(text, x, y) {
        quality = {
          text,
          x,
          y,
          born: typeof performance !== "undefined" ? performance.now() : Date.now(),
          perfect: text === "PERFECT",
        };
      }
      function drawQualityTag(W, H) {
        if (!quality) return;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const DUR = quality.perfect ? 750 : 520;
        const age = nowMs - quality.born;
        if (age > DUR) {
          quality = null;
          return;
        }
        const a = age < 90 ? age / 90 : Math.max(0, 1 - (age - DUR + 240) / 240);
        const rise = Math.min(1, age / 240) * 14; // drifts up as it reads
        const x = Math.max(60, Math.min(W - 60, quality.x));
        const y = Math.max(60, Math.min(H - 60, quality.y)) - 26 - rise;
        ctx.save();
        ctx.font = "700 15px 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.globalAlpha = Math.max(0, Math.min(1, a));
        ctx.shadowColor = "rgba(0,0,0,0.9)";
        ctx.shadowBlur = 5;
        ctx.fillStyle = quality.perfect
          ? "rgba(255, 255, 255, 0.98)"
          : quality.text === "CLEAN"
            ? "rgba(226, 228, 234, 0.92)"
            : "rgba(150, 150, 158, 0.9)";
        const spacing = 3;
        const chars = [...quality.text];
        const widths = chars.map((ch) => ctx.measureText(ch).width);
        const total = widths.reduce((s, w) => s + w + spacing, 0) - spacing;
        let cx = x - total / 2;
        for (let i = 0; i < chars.length; i++) {
          ctx.fillText(chars[i], cx, y);
          cx += widths[i] + spacing;
        }
        if (quality.perfect) {
          // a thin underline hairline — the only flourish, and it's type
          ctx.strokeStyle = "rgba(255,255,255,0.75)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(x - total / 2 - 4, y + 6);
          ctx.lineTo(x + total / 2 + 4, y + 6);
          ctx.stroke();
        }
        ctx.restore();
      }

      /** Target practice ring (v4) — one floating ring at a reachable
       *  point. Drawn as a thin double circle with a soft inner glow band;
       *  a hit shatters it into an expanding arc set (ringBreak). */
      function setTarget(x, y, r) {
        target = { x, y, r };
      }
      function clearTarget() {
        target = null;
      }
      function breakTarget() {
        if (!target) return false;
        ringBreak = {
          x: target.x,
          y: target.y,
          r: target.r,
          born: typeof performance !== "undefined" ? performance.now() : Date.now(),
        };
        target = null;
        return true;
      }
      function drawTarget(W, H) {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        if (target) {
          const { x, y, r } = target;
          ctx.save();
          // outer ring — thin steel-dim
          ctx.strokeStyle = "rgba(214, 218, 226, 0.85)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.stroke();
          // inner ring — faint
          ctx.strokeStyle = "rgba(214, 218, 226, 0.35)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
          ctx.stroke();
          // center dot
          ctx.fillStyle = "rgba(214, 218, 226, 0.5)";
          ctx.beginPath();
          ctx.arc(x, y, 1.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.restore();
        }
        if (ringBreak) {
          const DUR = 420;
          const t = (nowMs - ringBreak.born) / DUR;
          if (t >= 1) {
            ringBreak = null;
            return;
          }
          const a = 1 - t;
          ctx.save();
          ctx.strokeStyle = `rgba(226, 230, 238, ${0.85 * a})`;
          ctx.lineWidth = 2.4 * a + 0.4;
          // the ring breaks into 5 arcs flying outward
          for (let k = 0; k < 5; k++) {
            const a0 = (k / 5) * Math.PI * 2 + t * 0.8;
            const a1 = a0 + Math.PI * 0.3;
            const rr = ringBreak.r * (1 + t * 1.8);
            ctx.beginPath();
            ctx.arc(ringBreak.x, ringBreak.y, rr, a0, a1);
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      /** Impact frame (v4): during the ~100ms app-level freeze the crack
       *  point holds a single hard edge-glint — a thin bright wedge along the
       *  last tip motion, plus a fine white edge on the refraction ring. It
       *  reads like a photograph of the instant the air tore, not a cartoon.
       *  Fades completely within 130ms of the freeze ending. */
      function drawFreezeFrame(W, H) {
        if (!freezeFrame) return;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const DUR = 130;
        const age = nowMs - freezeFrame.born;
        if (age > DUR) {
          freezeFrame = null;
          return;
        }
        const a = 1 - age / DUR;
        const p = freezeFrame.p;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        // the edge glint — two short crossed strokes at the crack point,
        // sharp and thin (a lens-catch, not a starburst)
        ctx.strokeStyle = `rgba(255, 253, 246, ${0.8 * a})`;
        ctx.lineWidth = 1.4;
        for (const rot of [0.35, -0.35]) {
          const dx = Math.cos(rot) * 12 * (0.8 + 0.4 * p);
          const dy = Math.sin(rot) * 12 * (0.8 + 0.4 * p);
          ctx.beginPath();
          ctx.moveTo(freezeFrame.x - dx, freezeFrame.y - dy);
          ctx.lineTo(freezeFrame.x + dx, freezeFrame.y + dy);
          ctx.stroke();
        }
        // the bright core — small, tight, gone fast
        ctx.fillStyle = `rgba(255, 255, 255, ${0.55 * a})`;
        ctx.beginPath();
        ctx.arc(freezeFrame.x, freezeFrame.y, 2.2 + 1.6 * p, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      /** Edge-darkening pulse (§B4) — decays each frame after a crack. */
      function drawVignette(W, H) {
        if (vignette <= 0.01) return;
        // scene lighting — screen-edge darkening, not a decorative UI fill
        // (no-slop §1: gradients stay in the canvas art, never in chrome)
        const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.72);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(1, `rgba(0,0,0,${Math.min(0.5, vignette)})`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
        vignette *= 0.92;
      }

      /** Milestone banner (§B3) — a gold toast at the top of the screen. */
      function toast(text) {
        toastMsg = {
          text,
          born: typeof performance !== "undefined" ? performance.now() : Date.now(),
        };
      }
      function drawToast(W, H) {
        if (!toastMsg) return;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const DUR = 3200;
        const age = nowMs - toastMsg.born;
        if (age > DUR) {
          toastMsg = null;
          return;
        }
        const a = age < 150 ? age / 150 : Math.max(0, 1 - (age - DUR + 600) / 600);
        ctx.save();
        ctx.font = "800 16px 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "center";
        ctx.globalAlpha = Math.max(0, Math.min(1, a));
        ctx.strokeStyle = "rgba(0,0,0,0.85)";
        ctx.lineWidth = 4;
        ctx.strokeText(toastMsg.text, W / 2, 46);
        ctx.fillStyle = "#ffd27a";
        ctx.fillText(toastMsg.text, W / 2, 46);
        ctx.restore();
      }

      function drawTrail(engine, W, H) {
        const tr = engine.trail;
        if (tr.length < 2) return;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        // model v3 — the trail is AIR, not a glow: near-invisible below
        // 1200 px/s, then a thin bright streak that only near crack speed
        // reads as the air itself tearing. The always-on glow is gone — a
        // realistic whip at rest is just leather.
        const speedK = Math.max(0, (engine.tipVelocity - 1200) / 1600); // 0..~1
        if (speedK <= 0.02) return;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.lineCap = "round";
        for (let i = 1; i < tr.length; i++) {
          const s = tr[i - 1];
          const e = tr[i];
          const age = (nowMs - e.at) / CONFIG.TRAIL_MS; // 0 fresh → 1 gone
          const a = Math.max(0, 1 - age);
          ctx.strokeStyle = `rgba(255, 253, 247, ${0.42 * a * a * speedK})`;
          ctx.lineWidth = Math.max(0.4, CONFIG.TIP_WIDTH * 3.2 * a * speedK);
          ctx.beginPath();
          ctx.moveTo(s.x, s.y);
          ctx.lineTo(e.x, e.y);
          ctx.stroke();
        }
        // a bright leading head at the tip so the hot wire reads as motion
        const tip = engine.points[engine.points.length - 1];
        if (tip && speedK > 0.8) {
          ctx.fillStyle = `rgba(255, 253, 248, ${0.5 * Math.min(1, speedK - 0.4)})`;
          ctx.beginPath();
          ctx.arc(tip.x, tip.y, 2.2 * speedK, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // model v3 taper — the stock holds near-full thickness to ~18% of the
      // length, then falls smoothstep to the cracker: a real bullwhip
      // silhouette (thick rigid handle, rapid graceful fall to the popper).
      const widthAt = (w) => {
        const t = Math.min(1, Math.max(0, (w - 0.18) / 0.82));
        const e = t * t * (3 - 2 * t);
        return Math.max(CONFIG.TIP_WIDTH, CONFIG.HANDLE_WIDTH + (CONFIG.TIP_WIDTH - CONFIG.HANDLE_WIDTH) * e);
      };

      /** Deterministic per-index hash (0..1) — seeded wear/strand variance
       *  that does NOT flicker frame to frame. */
      const hash = (i) => {
        const s = Math.sin((i + 1) * 12.9898) * 43758.5453;
        return s - Math.floor(s);
      };

      function drawWhip(engine, W, H) {
        const pts = engine.points;
        const N = pts.length;
        if (N < 2) return;
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";

        // ---- wall hook grounding (model v3) — a dark iron hook with a
        // leather keeper loop, drawn with real volume. A soft contact shadow
        // grounds it on the transparent overlay.
        const peg = engine.anchor;
        const halo = ctx.createRadialGradient(peg.x, peg.y + 6, 2, peg.x, peg.y + 6, 34);
        halo.addColorStop(0, "rgba(0,0,0,0.26)");
        halo.addColorStop(1, "rgba(0,0,0,0)");
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(peg.x, peg.y + 6, 34, 0, Math.PI * 2);
        ctx.fill();
        // the mounting plate — a small dark bracket behind the hook
        ctx.fillStyle = "rgba(30, 28, 26, 0.92)";
        ctx.fillRect(peg.x - 9, peg.y - 12, 18, 10);
        ctx.strokeStyle = "rgba(0,0,0,0.5)";
        ctx.lineWidth = 1;
        ctx.strokeRect(peg.x - 9, peg.y - 12, 18, 10);
        // the hook arm — a curved iron J, lit on the upper side
        ctx.strokeStyle = "#3c3a38";
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(peg.x, peg.y - 3);
        ctx.quadraticCurveTo(peg.x + 13, peg.y - 1, peg.x + 9, peg.y + 9);
        ctx.stroke();
        ctx.strokeStyle = "rgba(200, 200, 205, 0.55)"; // steel key-light edge
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(peg.x + 0.5, peg.y - 2);
        ctx.quadraticCurveTo(peg.x + 11.5, peg.y - 0.5, peg.x + 7.5, peg.y + 8);
        ctx.stroke();

        // ---- chain geometry: per-point tangents + curvature ----
        // model v3 computes left/right outline points at the taper width so
        // the filled silhouette has mitered, continuous edges.
        const curv = new Float32Array(N);
        for (let i = 1; i < N - 1; i++) {
          const p0 = pts[i - 1];
          const p1 = pts[i];
          const p2 = pts[i + 1];
          const v1x = p1.x - p0.x;
          const v1y = p1.y - p0.y;
          const v2x = p2.x - p1.x;
          const v2y = p2.y - p1.y;
          const l1 = Math.hypot(v1x, v1y) || 1;
          const l2 = Math.hypot(v2x, v2y) || 1;
          const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
          curv[i] = Math.min(1, (1 - dot) / 0.4); // 0 straight → 1 sharp fold
        }
        // outline polygon: walk one side handle→tip, back the other
        const left = [];
        const right = [];
        for (let i = 0; i < N; i++) {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(N - 1, i + 1)];
          let tx = b.x - a.x;
          let ty = b.y - a.y;
          const tl = Math.hypot(tx, ty) || 1;
          tx /= tl;
          ty /= tl;
          const nx = -ty;
          const ny = tx;
          const w = widthAt(i / (N - 1)) * 0.5;
          left.push({ x: pts[i].x + nx * w, y: pts[i].y + ny * w, nx, ny, w, i });
          right.push({ x: pts[i].x - nx * w, y: pts[i].y - ny * w, nx, ny, w, i });
        }

        // ---- pass 0 — contact shadow of the whole whip (thin, subtle) ----
        ctx.save();
        ctx.translate(2.5, 3.5);
        ctx.fillStyle = "rgba(0,0,0,0.16)";
        ctx.beginPath();
        ctx.moveTo(left[0].x, left[0].y);
        for (let i = 1; i < N; i++) ctx.lineTo(left[i].x, left[i].y);
        ctx.lineTo(right[N - 1].x, right[N - 1].y);
        for (let i = N - 2; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // ---- pass 1 — filled tapered silhouette (the real body) ----
        // built as a path helper (used for fill + stroke + clip below)
        const bodyPath = () => {
          ctx.beginPath();
          ctx.moveTo(left[0].x, left[0].y);
          for (let i = 1; i < N; i++) ctx.lineTo(left[i].x, left[i].y);
          ctx.lineTo(right[N - 1].x, right[N - 1].y);
          for (let i = N - 2; i >= 0; i--) ctx.lineTo(right[i].x, right[i].y);
          ctx.closePath();
        };
        bodyPath();
        ctx.fillStyle = col.BODY_COLOR;
        ctx.fill();
        // dark edge outline so it reads on bright screens (thin, not bold)
        ctx.strokeStyle = "rgba(0,0,0,0.55)";
        ctx.lineWidth = 1.1;
        ctx.stroke();

        // ---- pass 2 — unified key-light shading (upper-left) ----
        // One light source: a lit band along the upper-left outline of the
        // stock (polished leather sheen, strong), falling to matte on the
        // limber tail. Shading is painted INSIDE the silhouette with clip.
        ctx.save();
        bodyPath();
        ctx.clip();
        for (let i = 0; i < N; i++) {
          const w = i / (N - 1);
          if (w > 0.92) continue;
          const L = left[i];
          // light comes from up-left: lit where the left-normal points up
          const lit = Math.max(0, -L.ny) * (1 - w * 0.55); // stock sheen → matte
          if (lit < 0.03) continue;
          const k = 1 + 1.4 * curv[Math.max(1, Math.min(N - 2, i))]; // folds strain
          ctx.strokeStyle = col.HIGHLIGHT_COLOR;
          ctx.globalAlpha = Math.min(0.85, 0.28 + 0.5 * lit) * Math.min(1.4, k * 0.8);
          ctx.lineWidth = Math.max(0.5, L.w * 1.05);
          ctx.beginPath();
          const px = pts[i].x - L.nx * L.w * 0.45;
          const py = pts[i].y - L.ny * L.w * 0.45;
          ctx.moveTo(px, py);
          if (i < N - 1) {
            const L2 = left[i + 1];
            ctx.lineTo(pts[i + 1].x - L2.nx * L2.w * 0.45, pts[i + 1].y - L2.ny * L2.w * 0.45);
          } else {
            ctx.lineTo(pts[i].x, pts[i].y);
          }
          ctx.stroke();
          // core shadow on the opposite (lower-right) side — roundness
          ctx.globalAlpha = Math.min(0.5, 0.16 + 0.22 * (1 - lit)) * Math.min(1.4, k * 0.8);
          ctx.strokeStyle = "rgba(0,0,0,0.8)";
          ctx.lineWidth = Math.max(0.5, L.w * 0.8);
          ctx.beginPath();
          ctx.moveTo(pts[i].x + L.nx * L.w * 0.5, pts[i].y + L.ny * L.w * 0.5);
          if (i < N - 1) {
            const L2 = left[i + 1];
            ctx.lineTo(pts[i + 1].x + L2.nx * L2.w * 0.5, pts[i + 1].y + L2.ny * L2.w * 0.5);
          } else {
            ctx.lineTo(pts[i].x, pts[i].y);
          }
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        // core darkening at the handle for depth (thick leather read)
        {
          const w0 = widthAt(0) * 0.5;
          ctx.fillStyle = "rgba(0,0,0,0.22)";
          ctx.beginPath();
          ctx.arc(pts[0].x, pts[0].y, w0, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();

        // ---- pass 2b — worn realism: deterministic patina patches ----
        // subtle darker/lighter wear along the length (seeded, no flicker)
        ctx.save();
        bodyPath();
        ctx.clip();
        for (let i = 2; i < N - 2; i++) {
          const h1 = hash(i);
          const h2 = hash(i + 57.3);
          if (h1 > 0.6) {
            // a worn pale patch on the outer curve of the braid
            const w = widthAt(i / (N - 1)) * 0.5;
            ctx.globalAlpha = 0.05 + 0.07 * h2;
            ctx.fillStyle = "#d8c9a8";
            ctx.beginPath();
            ctx.arc(pts[i].x + left[i].nx * w * (0.4 * h2 - 0.1), pts[i].y + left[i].ny * w * (0.4 * h2 - 0.1), w * (0.5 + h2), 0, Math.PI * 2);
            ctx.fill();
          } else if (h1 < 0.25) {
            // a darkened scuff near the shadow side
            const w = widthAt(i / (N - 1)) * 0.5;
            ctx.globalAlpha = 0.05 + 0.06 * h2;
            ctx.fillStyle = "#000";
            ctx.beginPath();
            ctx.arc(pts[i].x - left[i].nx * w * 0.4, pts[i].y - left[i].ny * w * 0.4, w * (0.4 + h2 * 0.6), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.globalAlpha = 1;
        ctx.restore();

        // ---- pass 3 — braid strands (v3): helical ridge shading inside the
        // silhouette. Strands read as twisted rope via per-point lit/dim
        // crossing; the phases scroll with motion so the rope twists.
        const speedK = Math.min(2.2, 0.4 + engine.tipVelocity / 1400);
        const scrollPh = braidT * 0.0022 * (0.35 + speedK) + (engine.tipVelocity || 0) * 0.00004;
        const STRANDS = 6;
        ctx.save();
        bodyPath();
        ctx.clip();
        for (let k = 0; k < STRANDS; k++) {
          const phase = scrollPh + (k / STRANDS) * Math.PI * 2;
          for (let i = 1; i < N - 1; i++) {
            const w = i / (N - 1);
            if (w > 0.9) continue; // cracker zone is bare
            const L = left[i];
            const R = right[i];
            const s = Math.sin(phase + (i / (N - 1)) * Math.PI * 1.5);
            // strand runs across the width: left edge → right edge as s goes
            // -1 → 1; lit when crossing the light (upper-left) side
            const ex = L.x + (R.x - L.x) * (0.5 + 0.5 * s);
            const ey = L.y + (R.y - L.y) * (0.5 + 0.5 * s);
            ctx.globalAlpha = 0.16 + 0.4 * Math.max(0, s);
            ctx.strokeStyle = col.BRAID_COLOR;
            ctx.lineWidth = Math.max(0.4, L.w * 0.4);
            ctx.beginPath();
            // short tick along the chain direction at the crossing point
            const a = pts[i - 1];
            const b2 = pts[i + 1];
            ctx.moveTo(ex - (b2.x - a.x) * 0.18, ey - (b2.y - a.y) * 0.18);
            ctx.lineTo(ex + (b2.x - a.x) * 0.18, ey + (b2.y - a.y) * 0.18);
            ctx.stroke();
          }
        }
        ctx.globalAlpha = 1;
        // the spine — the solid core the helices wrap
        ctx.strokeStyle = col.BRAID_COLOR;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = Math.max(0.5, CONFIG.HANDLE_WIDTH * 0.14);
        ctx.beginPath();
        for (let i = 0; i < N; i++) {
          if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
          else ctx.lineTo(pts[i].x, pts[i].y);
        }
        ctx.stroke();
        ctx.globalAlpha = 1;
        ctx.restore();

        // pass 5 — the grip (v3): a wrapped-leather handle drawn as an
        // overlay band with spiral wrap shading, a steel ferrule at its end
        // with a machined highlight, and keeper lace rings.
        ctx.save();
        // grip band — thicker than the body under it (leather wraps add girth)
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        const mid = Math.min(N - 1, 3); // grip covers the first ~3 segments
        for (let i = 1; i <= mid; i++) {
          const mx = (pts[i].x + (pts[i + 1] ? pts[i + 1].x : pts[i].x)) / 2;
          const my = (pts[i].y + (pts[i + 1] ? pts[i + 1].y : pts[i].y)) / 2;
          ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
        }
        ctx.strokeStyle = col.GRIP_WRAP_COLOR;
        ctx.lineWidth = CONFIG.HANDLE_WIDTH * 0.92;
        ctx.lineCap = "round";
        ctx.stroke();
        // spiral wrap shading — diagonal ticks crossing the grip band
        ctx.strokeStyle = "rgba(0,0,0,0.4)";
        ctx.lineWidth = 1.1;
        for (let i = 0; i <= mid && i < N; i++) {
          const a = pts[Math.max(0, i - 1)];
          const b = pts[Math.min(N - 1, i + 1)];
          const tl = Math.hypot(b.x - a.x, b.y - a.y) || 1;
          const tx = (b.x - a.x) / tl;
          const ty = (b.y - a.y) / tl;
          const w2 = widthAt(i / (N - 1)) * 0.62;
          const k = (i * 1.7) % (Math.PI * 2);
          const sway = Math.sin(k) * w2;
          ctx.beginPath();
          // a short diagonal across the band — reads as wrapped leather
          ctx.moveTo(pts[i].x - tx * w2 * 0.8 - ty * sway * 0.2, pts[i].y - ty * w2 * 0.8 + tx * sway * 0.2);
          ctx.lineTo(pts[i].x + tx * w2 * 0.8 + ty * sway * 0.2, pts[i].y + ty * w2 * 0.8 - tx * sway * 0.2);
          ctx.stroke();
        }
        ctx.restore();

        // steel ferrule (v3) — the grip/body boundary fitting: a bright
        // metal collar with a turned groove, lit top-left
        if (N > 4) {
          const fx = (pts[3].x + pts[4].x) / 2;
          const fy = (pts[3].y + pts[4].y) / 2;
          const tl = Math.hypot(pts[4].x - pts[3].x, pts[4].y - pts[3].y) || 1;
          const tx = (pts[4].x - pts[3].x) / tl;
          const ty = (pts[4].y - pts[3].y) / tl;
          const nx = -ty;
          const ny = tx;
          const fw = widthAt(0.24) * 0.62;
          ctx.beginPath();
          ctx.moveTo(pts[3].x + nx * fw, pts[3].y + ny * fw);
          ctx.lineTo(pts[4].x + nx * fw, pts[4].y + ny * fw);
          ctx.lineTo(pts[4].x - nx * fw, pts[4].y - ny * fw);
          ctx.lineTo(pts[3].x - nx * fw, pts[3].y - ny * fw);
          ctx.closePath();
          ctx.fillStyle = col.FERRULE_COLOR;
          ctx.fill();
          ctx.strokeStyle = "rgba(0,0,0,0.6)";
          ctx.lineWidth = 1;
          ctx.stroke();
          // key-light glint along the upper edge of the collar
          ctx.strokeStyle = "rgba(255, 255, 255, 0.75)";
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(pts[3].x + nx * fw * 0.6, pts[3].y + ny * fw * 0.6);
          ctx.lineTo(pts[4].x + nx * fw * 0.6, pts[4].y + ny * fw * 0.6);
          ctx.stroke();
          // turned groove — a dark line across the collar middle
          ctx.strokeStyle = "rgba(0,0,0,0.45)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(fx + nx * fw, fy + ny * fw);
          ctx.lineTo(fx - nx * fw, fy - ny * fw);
          ctx.stroke();
        }

        // keeper lace rings — thin leather cords laced around the stock
        ctx.strokeStyle = "rgba(0,0,0,0.5)";
        ctx.lineWidth = 1;
        for (const ring of [1, 2]) {
          if (ring + 1 >= N) break;
          const b = pts[ring];
          const nb = pts[ring + 1];
          const tl = Math.hypot(nb.x - b.x, nb.y - b.y) || 1;
          const nx = -(nb.y - b.y) / tl;
          const ny = (nb.x - b.x) / tl;
          const hw = widthAt(ring / N) * 0.58;
          ctx.beginPath();
          ctx.moveTo(b.x + nx * hw, b.y + ny * hw);
          ctx.lineTo(b.x - nx * hw, b.y - ny * hw);
          ctx.stroke();
        }

        // pommel knob (v3) — the rounded grip end with a wrist-keeper loop
        // of braided leather hanging from it
        const pom = pts[0];
        const pomR = CONFIG.HANDLE_WIDTH * 0.72;
        // the keeper loop — a hanging lanyard arc below the pommel
        ctx.strokeStyle = col.GRIP_WRAP_COLOR;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        const lp0 = { x: pom.x - 3, y: pom.y + pomR * 0.6 };
        const lp1 = { x: pom.x + 3, y: pom.y + pomR * 0.6 };
        ctx.moveTo(lp0.x, lp0.y);
        ctx.bezierCurveTo(lp0.x - 7, pom.y + pomR + 10, lp1.x + 7, pom.y + pomR + 10, lp1.x, lp1.y);
        ctx.stroke();
        // braid ticks on the loop — three small crossings
        ctx.lineWidth = 0.8;
        for (const t of [0.3, 0.55, 0.8]) {
          const bx = lp0.x + (lp1.x - lp0.x) * t;
          const by = pom.y + pomR * 0.6 + Math.sin(t * Math.PI) * 9;
          ctx.beginPath();
          ctx.moveTo(bx - 1.4, by - 2);
          ctx.lineTo(bx + 1.4, by + 2);
          ctx.stroke();
        }
        ctx.fillStyle = col.POM_COLOR;
        ctx.beginPath();
        ctx.arc(pom.x, pom.y, pomR, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "rgba(0,0,0,0.6)";
        ctx.lineWidth = 1.2;
        ctx.stroke();
        // pommel key-light — an off-center specular dot (up-left)
        ctx.fillStyle = col.POM_HI;
        ctx.beginPath();
        ctx.arc(pom.x - pomR * 0.25, pom.y - pomR * 0.3, pomR * 0.34, 0, Math.PI * 2);
        ctx.fill();

        // pass 5b — the cracker v3: a frayed nylon popper with 4–6
        // individual strands of UNEVEN length and seeded jitter. The strands
        // splay with tip speed (real crackers flare from the airflow) and
        // hang slightly uneven at rest. Profile-aware (CRACKER multiplier).
        const tip = pts[N - 1];
        const tip2 = pts[N - 2];
        const tl2 = Math.hypot(tip.x - tip2.x, tip.y - tip2.y) || 1;
        const tdx = (tip.x - tip2.x) / tl2;
        const tdy = (tip.y - tip2.y) / tl2;
        const crackerScale = (engine.config && engine.config.CRACKER) || 1;
        const ck = Math.min(1, Math.max(0, (engine.tipVelocity / CONFIG.CRACK_THRESHOLD) * 1.1));
        const splay = 1 + 0.4 * ck; // strands fan out with speed
        const lengthen = 1 + 0.3 * ck; // and stretch
        const baseAng = Math.atan2(tdy, tdx);
        const strandN = 5;
        for (let k = 0; k < strandN; k++) {
          // seeded per-strand length jitter (stable across frames)
          const h = hash(k * 3.7);
          const off = (k / (strandN - 1) - 0.5) * 0.85 * splay;
          const ang = baseAng + off;
          const tu = (4.5 + h * 3.5) * crackerScale * lengthen;
          ctx.strokeStyle = col.CRACKER_COLOR;
          ctx.globalAlpha = 0.55 + 0.45 * h;
          ctx.lineWidth = (0.7 + h * 0.5) * crackerScale;
          ctx.beginPath();
          ctx.moveTo(tip.x, tip.y);
          // slight per-strand curve — frayed, not a fan of straight lines
          const ex = tip.x + Math.cos(ang) * tu;
          const ey = tip.y + Math.sin(ang) * tu;
          const cx = tip.x + Math.cos(ang + off * 0.5) * tu * 0.5 + Math.sin(ang) * (h - 0.5) * 2;
          const cy = tip.y + Math.sin(ang + off * 0.5) * tu * 0.5 - Math.cos(ang) * (h - 0.5) * 2;
          ctx.quadraticCurveTo(cx, cy, ex, ey);
          ctx.stroke();
        }
        ctx.globalAlpha = 1;
        ctx.restore();
      }

      /** Grip highlight (§2a): a soft glow ring on the handle so it reads as
       *  grab-able — subtle on hover, brighter + filled while held. */
      function drawGrip(engine) {
        if (gripState === "idle") return;
        const h = engine.points[0];
        const r = CONFIG.GRAB_HITZONE_RADIUS;
        const held = gripState === "grabbed";
        ctx.save();
        ctx.strokeStyle = held ? "rgba(255, 232, 150, 0.95)" : "rgba(255, 220, 160, 0.5)";
        ctx.fillStyle = held ? "rgba(255, 232, 150, 0.20)" : "rgba(255, 220, 160, 0.08)";
        ctx.lineWidth = held ? 3 : 2;
        ctx.beginPath();
        ctx.arc(h.x, h.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }

      /** Speed rings (§0.2.3): when the tip is near/over crack speed a faint
       *  expanding ring trails it — the air tearing before the crack lands.
       *  Throttled to 3 per lash; each ring lives 320ms. */
      function updateRings(engine, nowMs) {
        if (engine.tipVelocity < CONFIG.CRACK_THRESHOLD * 0.9) return;
        if (nowMs - lastRingAt < 110 || rings.length >= 3) return;
        const tip = engine.points[engine.points.length - 1];
        if (!tip) return;
        rings.push({ x: tip.x, y: tip.y, born: nowMs, dur: 320 });
        lastRingAt = nowMs;
      }
      function drawRings(nowMs) {
        if (!rings.length) return;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.lineCap = "round";
        for (let i = rings.length - 1; i >= 0; i--) {
          const r = rings[i];
          const t = (nowMs - r.born) / r.dur;
          if (t >= 1) {
            rings.splice(i, 1);
            continue;
          }
          const a = 1 - t;
          ctx.strokeStyle = `rgba(255, 252, 245, ${0.18 * a * a})`;
          ctx.lineWidth = 1.2 * a + 0.3;
          ctx.beginPath();
          ctx.arc(r.x, r.y, 6 + 26 * (1 - Math.pow(1 - t, 2)), 0, Math.PI * 2);
          ctx.stroke();
        }
        ctx.restore();
      }

      function drawVfx() {
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        ctx.save();
        for (let i = vfx.length - 1; i >= 0; i--) {
          const f = vfx[i];
          const t = (nowMs - f.born) / f.dur;
          if (t >= 1) {
            vfx.splice(i, 1);
            continue;
          }
          if (f.type === "streak") {
            // the whip tip's own motion as a faint bright tear-line
            const a = 1 - t;
            const len = f.len * (0.4 + 0.6 * (1 - t));
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.strokeStyle = `rgba(255, 253, 248, ${0.55 * a})`;
            ctx.lineWidth = (2.4 * (1 - t) + 0.5) * 0.8;
            ctx.beginPath();
            ctx.moveTo(f.x, f.y);
            ctx.lineTo(f.x - f.vx * len, f.y - f.vy * len);
            ctx.stroke();
            ctx.fillStyle = `rgba(255, 255, 255, ${a * 0.6})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, 1.8 * a + 0.3, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
          } else if (f.type === "flash") {
            // air-tear glint — a tight 2-frame bright point, no bloom
            const a = 1 - t;
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = `rgba(255, 255, 255, ${0.6 * a})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, (3 + 6 * t) * (0.7 + 0.6 * (f.p ?? 1)), 0, Math.PI * 2);
            ctx.fill();
          } else if (f.type === "shock") {
            // refraction ring — thin, faint, elongated along travel (vapor
            // cone edge); the white rim fades and the ring decelerates
            const a = 1 - t;
            const r = (6 + 54 * (1 - Math.pow(1 - t, 2))) * (0.7 + 0.6 * (f.p ?? 1));
            ctx.save();
            ctx.translate(f.x, f.y);
            ctx.rotate(f.angle);
            ctx.scale(1.75, 0.5);
            ctx.globalCompositeOperation = "lighter";
            ctx.strokeStyle = `rgba(235, 240, 250, ${0.42 * a})`;
            ctx.lineWidth = (1.9 * (1 - t) + 0.4) * 0.8;
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.stroke();
            ctx.restore();
          } else if (f.type === "dust") {
            // soft desaturated grey puff, decelerates, no additive glow
            f.x += f.vx * 0.016;
            f.y += f.vy * 0.016;
            f.vx *= 0.96;
            f.vy = f.vy * 0.96 + 30 * 0.016;
            const a = (1 - t) * 0.34;
            ctx.fillStyle = `rgba(148, 144, 138, ${a})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * (1 - t * 0.6), 0, Math.PI * 2);
            ctx.fill();
          } else if (f.type === "mote") {
            // cracker-fibre mote — dark, gravity-bound, reads as physical
            // debris the popper shed at the crack
            f.x += f.vx * 0.016;
            f.y += f.vy * 0.016;
            f.vy += 1500 * 0.016; // gravity on the fibres
            const a = 1 - t;
            ctx.fillStyle = `rgba(58, 50, 42, ${0.7 * a})`;
            ctx.beginPath();
            ctx.arc(f.x, f.y, f.r * (1 - t * 0.3), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }

      /** The spoken line, shown as a brief subtitle at the bottom of the
       *  screen so the hype lines always land even in TTS-less environments. */
      function sayLine(text) {
        subtitle = {
          text,          born: typeof performance !== "undefined" ? performance.now() : Date.now(),
        };
      }
      function drawSubtitle(W, H) {
        if (!subtitle) return;
        const nowMs = typeof performance !== "undefined" ? performance.now() : Date.now();
        const DUR = 2400;
        const age = nowMs - subtitle.born;
        if (age > DUR) {
          subtitle = null;
          return;
        }
        const a = age < 120 ? age / 120 : Math.max(0, 1 - (age - DUR + 420) / 420);
        ctx.save();
        ctx.font = "600 13px 'Segoe UI Variable', 'Segoe UI', system-ui, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "alphabetic";
        ctx.globalAlpha = Math.max(0, Math.min(1, a));
        // cinematic subtitle: letterspaced small-caps with a soft dark
        // backing shadow (film dialogue, not a HUD stroke)
        const text = subtitle.text.toUpperCase();
        ctx.shadowColor = "rgba(0,0,0,0.9)";
        ctx.shadowBlur = 6;
        ctx.fillStyle = "rgba(236, 236, 240, 0.95)";
        const spacing = 2.5;
        const chars = [...text];
        const widths = chars.map((ch) => ctx.measureText(ch).width);
        const total = widths.reduce((s, w) => s + w + spacing, 0) - spacing;
        let cx = W / 2 - total / 2;
        for (let i = 0; i < chars.length; i++) {
          ctx.fillText(chars[i], cx, H - 30);
          cx += widths[i] + spacing;
        }
        ctx.restore();
      }

      return {
        draw,
        impact,
        resize,
        setGrip: (s) => (gripState = s),
        setTheme,
        sayLine,
        toast,
        setQuality,
        setTarget,
        clearTarget,
        breakTarget,
        floorDust,
        // test hooks: the currently-shown line / toast (null when none)
        get subtitleText() {
          return subtitle ? subtitle.text : null;
        },
        get toastText() {
          return toastMsg ? toastMsg.text : null;
        },
        get freezeFrameAt() {
          return freezeFrame ? { x: freezeFrame.x, y: freezeFrame.y } : null;
        },
        get targetNow() {
          return target ? { x: target.x, y: target.y, r: target.r } : null;
        },
      };
    },
  };

  // ===========================================================================
  // AUDIO — Web Audio layers (spec §5). No external assets: swish + crack are
  // synthesized; the hype line uses SpeechSynthesis.
  // ===========================================================================
  const audio = {
    create() {
      // Drill-sergeant bark v2 (v4 realism pass) — workmanlike NCO authority.
      // Every line is about the WORK: the standard, the repetition, the
      // result. Escalation raises INTENSITY (shorter, harder, colder), never
      // volume-for-volume's-sake — no unhinged screaming, no innuendo, no
      // weird metaphors. Tier 3 is ice-cold and clipped: maximum authority.
      // Escalation tiers (§B3): barks → focused → ice-cold maximum intensity.
      const LINE_TIERS = [
        // streak 0–2 — sharp, controlled barks: set the standard
        [
          "Again. Faster.",
          "Good. Now do it better.",
          "Wrist, not arm. Again.",
          "Stop at the top. Let it snap.",
          "Weak. Crisp it up.",
          "The crack comes from the stop. Again.",
          "That was noise. Make it a crack.",
          "Hold your line. Again.",
          "Speed at the tip. Go.",
        ],
        // streak 3–5 — focused, demanding, technical
        [
          "Keep it sharp. Don't coast.",
          "Same standard. Every time.",
          "You set the pace. Keep it.",
          "Faster reversal. Cleaner snap.",
          "Do not slow down.",
          "Form's slipping. Tighten up.",
          "Again. The standard didn't change.",
          "Good. Prove it wasn't luck.",
          "Breathe. Then again.",
        ],
        // streak 6+ — ice-cold maximum intensity: short, hard, final
        [
          "Again.",
          "Don't stop.",
          "Keep it up.",
          "You're not done.",
          "Every one. Clean.",
          "Hold this pace.",
          "That's the standard.",
          "Now hold it.",
          "Prove it. Again.",
        ],
      ];
      let ctx = null;
      let master = null;
      let reverb = null; // ConvolverNode w/ generated impulse (zero assets)
      let lastSwishAt = 0;
      let lastSaid = -Infinity;
      let keepaliveId = null; // TTS keepalive interval — cleared by destroy()
      let voiceCache = null; // preferred voice — getVoices() is empty until
      // the voiceschanged event fires, so we preload and cache it

      function noiseBuffer(seconds) {
        const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
        const d = buf.getChannelData(0);
        for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
        return buf;
      }

      /** Must be called from a user gesture (mousedown) to satisfy autoplay rules. */
      function init() {
        if (ctx) {
          if (ctx.state === "suspended") ctx.resume();
          return;
        }
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ctx = new AC();
        // v4 outdoor reverb — a short generated impulse (decaying noise, no
        // assets) through a ConvolverNode in PARALLEL, mixed ~18% under the
        // dry signal. A crack outdoors has a fast bright reflection tail; a
        // bare dry synth reads as a tin can.
        reverb = ctx.createConvolver();
        {
          const len = Math.floor(ctx.sampleRate * 0.38); // 380ms tail
          const ir = ctx.createBuffer(2, len, ctx.sampleRate);
          for (let ch = 0; ch < 2; ch++) {
            const d = ir.getChannelData(ch);
            for (let i = 0; i < len; i++) {
              // fast-decaying noise with a couple of early reflections
              const env = Math.pow(1 - i / len, 2.6);
              d[i] = (Math.random() * 2 - 1) * env;
            }
            // early reflections — discrete taps at ~40ms and ~90ms
            for (const [tap, amp] of [[0.04, 0.5], [0.09, 0.28]]) {
              const at = Math.floor(ctx.sampleRate * tap);
              if (at < len) d[at] += amp * (ch ? -1 : 1);
            }
          }
          reverb.buffer = ir;
        }
        const wet = ctx.createGain();
        wet.gain.value = 0.18;
        reverb.connect(wet);
        wet.connect(ctx.destination);
        master = ctx.createGain();
        master.gain.value = 0.9;
        master.connect(ctx.destination);
        master.connect(reverb); // dry signal feeds the reverb too

        // ---- speech synthesis kickstart (Chromium/WebView2 TTS is flaky) ----
        // Inside the user gesture: prime the voice list (it stays empty until
        // voiceschanged fires) and fire a silent warmup utterance so later
        // lines actually speak instead of being silently dropped.
        if ("speechSynthesis" in window) {
          try {
            const ss = window.speechSynthesis;
            const loadVoices = () => {
              voiceCache = pickVoice();
            };
            loadVoices();
            if (ss.addEventListener) ss.addEventListener("voiceschanged", loadVoices);
            const warm = new SpeechSynthesisUtterance(" ");
            warm.volume = 0;
            warm.rate = 10; // burn through instantly
            ss.speak(warm);
            // Chromium silently stops speaking after ~10s of idle TTS, and the
            // overlay window is never focused — a periodic cancel+resume touch
            // keeps the engine warm so cracks keep getting lines. The guard
            // must also check pending: an utterance that was just spoken but
            // hasn't started playing yet is pending (not speaking) — cancel()
            // in that gap would eat the line entirely.
            keepaliveId = setInterval(() => {
              try {
                if (ss.speaking || ss.pending) return;
                ss.cancel();
                ss.resume();
              } catch (e) {
                /* ignore */
              }
            }, 10000);
            // let the warmup clear the queue once past Chromium's ~1s
            // utterance-drop throttle window (idle-only, never kills a line)
            setTimeout(() => {
              try {
                if (!ss.speaking && !ss.pending) ss.cancel();
              } catch (e) {
                /* ignore */
              }
            }, 1100);
          } catch (e) {
            /* speech is a nice-to-have; never crash the loop */
          }
        }
      }

      /** Air-swipe transient (v4) — a short filtered noise whoosh that fires
       *  on FAST handle motion. One shot per movement pulse, throttled, so it
       *  reads as air being CUT by the whip. Velocity-MATCHED: the sweep
       *  follows the handle's own speed (faster swing → brighter, slightly
       *  longer whoosh) but the streak no longer screams — the pitch-up
       *  ramp is gone; a hot streak just adds a touch of level. */
      function swish(velocity, streak = 0) {
        if (!ctx || !master) return;
        if (velocity < 380) return;
        const now = ctx.currentTime;
        if (now - lastSwishAt < 0.13) return;
        lastSwishAt = now;
        const boost = Math.min(1, streak / 8); // level only, no pitch climb
        const v = Math.min(1, velocity / 2200);
        const dur = 0.1 + v * 0.12;
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer(dur);
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.Q.value = 0.85;
        bp.frequency.setValueAtTime(360 + v * 180, now);
        bp.frequency.exponentialRampToValueAtTime(1100 + v * 1500, now + dur);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, now);
        g.gain.exponentialRampToValueAtTime((0.05 + v * 0.3) * (1 + boost * 0.22), now + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        src.connect(bp);
        bp.connect(g);
        g.connect(master);
        src.start(now);
        src.stop(now + dur + 0.02);
      }

      /** Sharp synthesized crack v4 — realistic layering so it reads like a
       *  miniature sonic boom recorded outdoors:
       *  (1) a pressure CLAP transient — the boom front, mid-band and hard
       *  (2) a double micro-snap (impulse + 12ms echo) — the brightest part
       *  (3) a high-fizz sizzle sweep — the air ripping after the front
       *  (4) an airy band-pass pop — the "thwack" body
       *  (5) a low body thump for weight — GATED to power ≥ 0.8 so only a
       *      full snap goes sub-deep; grazing cracks stay dry and tight.
       *  POWER-SCALED (§0.2.4): a hard crack (power→1) lands louder, brighter
       *  and with a deeper thump; a grazing one stays a dry pop. The whole
       *  crack also feeds the 380ms reverb tail for the outdoor read. */
      function crack(power = 1) {
        if (!ctx || !master) return;
        const t = ctx.currentTime;
        const p = Math.max(0.3, Math.min(1, power ?? 1));
        // One edge per call — a helper that ALSO connects dest to master would
        // self-connect master when called as connect(g2, master), and Chromium
        // throws InvalidAccessError on self-connection (which, inside the RAF
        // loop, would kill the whole widget on the first crack).
        const link = (a, b) => a.connect(b);
        try {
        // 1) The pressure clap — the boom front. A short burst of mid-band
        //    noise with a very fast attack; this is the layer a microphone
        //    clips on. New in v4: without it the old crack read thin.
        {
          const dur = 0.016;
          const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
          const d = buf.getChannelData(0);
          for (let i = 0; i < d.length; i++) {
            const env = Math.pow(1 - i / d.length, 3.4);
            d[i] = (Math.random() * 2 - 1) * env;
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const bp = ctx.createBiquadFilter();
          bp.type = "bandpass";
          bp.frequency.value = 900 + 400 * p;
          bp.Q.value = 1.1;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.85 * (0.55 + 0.55 * p), t);
          g.gain.exponentialRampToValueAtTime(0.001, t + dur + 0.03);
          src.connect(bp);
          link(bp, g);
          link(g, master);
          src.start(t);
          src.stop(t + dur + 0.04);
        }

        // 2) The snap — two stacked micro-bursts (impulse + 12ms echo) are
        //    the fastest, brightest transient a whip crack has.
        for (const [offset, gain] of [[0, 1.0], [0.012, 0.45]]) {
          const dur = 0.028;
          const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
          const d = buf.getChannelData(0);
          for (let i = 0; i < d.length; i++) {
            const env = Math.pow(1 - i / d.length, 2.8);
            d[i] = (Math.random() * 2 - 1) * env;
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const hp = ctx.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.value = 2400;
          const g = ctx.createGain();
          g.gain.setValueAtTime(gain * 0.8, t + offset);
          g.gain.exponentialRampToValueAtTime(0.001, t + offset + dur);
          src.connect(hp);
          link(hp, g);
          link(g, master);
          src.start(t + offset);
          src.stop(t + offset + dur + 0.01);
        }

        // 3) Sizzle — a high-passed noise sweep (crackle, not oscillator tone)
        const sdur = 0.05;
        const sbuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * sdur), ctx.sampleRate);
        const sd = sbuf.getChannelData(0);
        for (let i = 0; i < sd.length; i++) {
          sd[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / sd.length, 1.8);
        }
        const ssrc = ctx.createBufferSource();
        ssrc.buffer = sbuf;
        const shp = ctx.createBiquadFilter();
        shp.type = "bandpass";
        shp.Q.value = 0.7;
        shp.frequency.setValueAtTime(2800 + 900 * p, t);
        shp.frequency.exponentialRampToValueAtTime(6500 + 1200 * p, t + sdur);
        const sg = ctx.createGain();
        sg.gain.setValueAtTime(0.001, t);
        sg.gain.exponentialRampToValueAtTime(0.2 * (0.6 + 0.5 * p), t + 0.008);
        sg.gain.exponentialRampToValueAtTime(0.001, t + sdur);
        ssrc.connect(shp);
        link(shp, sg);
        link(sg, master);
        ssrc.start(t);
        ssrc.stop(t + sdur + 0.01);

        // 4) Airy pop — a band-pass noise puff, the "thwack" body.
        const pdur = 0.06;
        const pbuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * pdur), ctx.sampleRate);
        const pd = pbuf.getChannelData(0);
        for (let i = 0; i < pd.length; i++) {
          const env = Math.pow(1 - i / pd.length, 1.6);
          pd[i] = (Math.random() * 2 - 1) * env;
        }
        const psrc = ctx.createBufferSource();
        psrc.buffer = pbuf;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = 620;
        bp.Q.value = 0.85;
        const pg = ctx.createGain();
        pg.gain.setValueAtTime(0.5 * (0.6 + 0.5 * p), t);
        pg.gain.exponentialRampToValueAtTime(0.001, t + pdur);
        psrc.connect(bp);
        link(bp, pg);
        link(pg, master);
        psrc.start(t);
        psrc.stop(t + pdur);

        // 5) Body thump — gated to real power (v4): only a full snap (p ≥
        //    0.8) goes sub-deep; anything less stays a tight dry crack.
        if (p >= 0.8) {
          const osc2 = ctx.createOscillator();
          osc2.type = "sine";
          osc2.frequency.setValueAtTime(230 - 40 * p, t);
          osc2.frequency.exponentialRampToValueAtTime(42 - 14 * p, t + 0.13);
          const g2 = ctx.createGain();
          g2.gain.setValueAtTime(0.62 * (0.5 + 0.7 * p), t);
          g2.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
          osc2.connect(g2);
          link(g2, master);
          osc2.start(t);
          osc2.stop(t + 0.15);
        }
        } catch (e) {
          /* a synth hiccup must never kill the RAF loop — crack() runs hot */
        }
      }

      /** Best available English voice — cached early because getVoices() is
       *  empty until the voiceschanged event fires. */
      function pickVoice() {
        try {
          const voices = window.speechSynthesis.getVoices();
          if (!voices.length) return null;
          return (
            voices.find((v) => /(david|mark|james|daniel|ryan|guy|microsoft .* en-us|google uk english male)/i.test(v.name)) ||
            voices.find((v) => v.lang.toLowerCase().startsWith("en")) ||
            null
          );
        } catch (e) {
          return null;
        }
      }

      /** Drill-sergeant bark ~140ms after the crack, escalating with the
       *  streak (§B3): tier 0 barks → tier 1 focused → tier 2 ice-cold.
       *  DELIVERY v4: pitch DROPS with the tier (a deep voice is authority;
       *  a rising one reads shrill) and the rate stays clipped and constant
       *  — the sergeant gets colder and more certain, never louder. Returns
       *  the line text so the caller can show it as a subtitle — the line
       *  always lands even where TTS is unavailable. Robustness for flaky
       *  Chromium/WebView2 TTS:
       *   - resume() before speak un-sticks the engine after idle/unfocus
       *   - the voice is preloaded + cached (never picked from an empty list)
       *   - cancel() only when mid-speech (cancelling an idle engine can drop
       *     the very next utterance in some Chromium builds) */
      function sayLine(streak = 0) {
        if (!("speechSynthesis" in window)) return null;
        const nowMs = Date.now();
        if (nowMs - lastSaid < 900) return null; // don't stack lines
        lastSaid = nowMs;
        const tier = streak >= 6 ? 2 : streak >= 3 ? 1 : 0;
        const set = LINE_TIERS[tier];
        const line = set[Math.floor(Math.random() * set.length)];
        setTimeout(() => {
          try {
            const ss = window.speechSynthesis;
            // always resume — covers the Chromium "stuck but not flagged
            // paused" state, not just the explicitly-paused one
            ss.resume();
            if (voiceCache === null) voiceCache = pickVoice();
            const u = new SpeechSynthesisUtterance(line);
            const pick = voiceCache ?? pickVoice();
            if (pick) u.voice = pick;
            // pitch DROPS as the tier climbs (deep = authority), with a
            // small per-bark variance so it never reads as a monotone
            u.pitch = (1.0 - tier * 0.16) + (Math.random() - 0.5) * 0.2;
            u.rate = 1.08 + tier * 0.03; // clipped, certain, unhurried
            u.volume = 1;
            if (ss.speaking || ss.pending) ss.cancel();
            ss.speak(u);
          } catch (e) {
            /* speech is a nice-to-have; never crash the loop */
          }
        }, 140);
        return line;
      }

      /** Teardown (§B4): clear the TTS keepalive so a quit never leaks a
       *  timer. The warmup setTimeout is one-shot and harmless. */
      function destroy() {
        if (keepaliveId !== null) {
          clearInterval(keepaliveId);
          keepaliveId = null;
        }
        if ("speechSynthesis" in window) {
          try {
            window.speechSynthesis.cancel();
          } catch (e) {
            /* ignore */
          }
        }
      }

      return { init, swish, crack, sayLine, destroy, get lineTiers() { return LINE_TIERS; } };
    },
  };

  /** F11 clear counter (TWO_STANDARDS_MASTER_PLAN H1 / NEXT_UPDATE_PLAN
   *  H4): the session counts reset only through a two-state confirm — never
   *  a one-click wipe. Pure state machine + pure reset math so the widget
   *  tests drive them deterministically, exactly like the engine. */
  const counter = {
    createClear() {
      let armed = false;
      return {
        get armed() {
          return armed;
        },
        arm() {
          armed = true;
        },
        cancel() {
          armed = false;
        },
        // fire() only clears when armed; an unarmed call is a no-op
        fire() {
          if (!armed) return false;
          armed = false;
          return true;
        },
      };
    },
    // What a clear does: session cracks + session best streak go to zero;
    // the all-time totals are untouched (lifetime stats survive a reset).
    clearSession(crackCount, bestStreak) {
      return {
        crackCount: 0,
        bestStreak: 0,
        cleared: crackCount > 0 || bestStreak > 0,
      };
    },
  };

  return { CONFIG, PROFILES, THEMES, engine, renderer, audio, crackPower, crackQuality, ringHit, counter };
});
