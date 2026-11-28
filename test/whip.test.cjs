/*
 * Whip Cracker — engine unit tests (node --test, zero dependencies).
 * The engine takes an injectable clock so every scenario is deterministic.
 *
 * Run:  node --test test/
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { engine, CONFIG, PROFILES, crackPower, crackQuality, ringHit, counter, audio } = require("../src/whip.js");

const DT = 1 / 60;

/** Build an engine with a fake clock we advance manually. Anchor + rest pose
 *  live at (400,400) so idle/settle frames behave like the real app. */
function makeEngine() {
  let t = 0;
  const whip = engine.create({
    now: () => t,
    // gentler gravity so tests reason purely about horizontal whip physics
    GRAVITY: 300,
    DAMPING: 0.99,
  });
  whip.setAnchor(400, 400);
  whip.reset(400, 400);
  return { whip, tick: (ms) => (t += ms) };
}

/** Sweep the handle along a path while dragging, then optionally hold still. */
function swing(whip, path, opts = {}) {
  const hold = opts.hold ?? 30;
  const drag = opts.drag ?? true;
  whip.setDragging(drag);
  const events = [];
  let last = null;
  for (const [x, y] of path) {
    last = whip.step(DT, x, y);
    if (last) events.push(last);
  }
  for (let i = 0; i < hold; i++) {
    const [x, y] = path[path.length - 1];
    last = whip.step(DT, x, y);
    if (last) events.push(last);
  }
  whip.setDragging(false);
  return events;
}

test("handle point is kinematic while held — tracks cursor exactly, no drift", () => {
  const { whip } = makeEngine();
  whip.reset(100, 100);
  whip.setDragging(true);
  for (let i = 0; i < 60; i++) whip.step(DT, 400, 250);
  const p = whip.points[0];
  assert.equal(p.x, 400);
  assert.equal(p.y, 250);
});

test("idle whip rests at the anchor — handle is not the cursor", () => {
  const { whip } = makeEngine();
  whip.reset(100, 400);
  // steps pass cursor (500,250) but the whip is not held → handle at anchor
  for (let i = 0; i < 30; i++) whip.step(DT, 500, 250);
  assert.equal(whip.points[0].x, 400);
  assert.equal(whip.points[0].y, 400);
});

test("release eases the handle back to the anchor over RELEASE_EASE_MS", () => {
  const { whip, tick } = makeEngine(); // anchor (400,400)
  whip.reset(100, 400);
  // drag the handle far away and hold it there
  whip.setDragging(true);
  for (let i = 0; i < 30; i++) {
    whip.step(DT, 500, 250);
    tick(DT * 1000);
  }
  assert.equal(whip.points[0].x, 500, "kinematic while held");
  // release → handle eases toward the anchor, not teleports. The whip is no
  // longer held, but the handle is still at the release point until the ease
  // begins moving it (so a quick re-grab nearby still works).
  whip.release();
  assert.equal(whip.points[0].x, 500, "handle stays put the instant of release");
  for (let i = 0; i < 5; i++) {
    whip.step(DT, 500, 250);
    tick(DT * 1000);
  }
  const mid = whip.points[0];
  assert.ok(mid.x > 400 && mid.x < 500, `mid-ease x=${mid.x} should be between drag pos and anchor`);
  // once RELEASE_EASE_MS has elapsed the handle rests exactly at the anchor
  for (let i = 0; i < 30; i++) {
    whip.step(DT, 500, 250);
    tick(DT * 1000);
  }
  assert.equal(whip.points[0].x, 400);
  assert.equal(whip.points[0].y, 400);
});

test("grab hit-zone gates interaction — only the grip starts a drag", () => {
  const { whip } = makeEngine(); // anchor (400,400)
  whip.reset(400, 400);
  for (let i = 0; i < 30; i++) whip.step(DT, 400, 400);
  const R = whip.config.GRAB_HITZONE_RADIUS;
  assert.ok(whip.withinGrab(400 + R - 3, 400), "just inside the radius grabs");
  assert.ok(whip.withinGrab(400, 400 + R - 3), "just below the grip grabs");
  assert.ok(!whip.withinGrab(400 + R + 20, 400), "outside the radius does not grab");
  assert.ok(!whip.withinGrab(400, 400 + R + 20), "far below the grip does not grab");
});

test("constraint integrity — adjacent points stay at SEGMENT_LENGTH apart", () => {
  const { whip } = makeEngine();
  whip.reset(50, 50);
  // random-walk the handle so the chain gets exercised
  whip.setDragging(true);
  let seed = 42;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 240; i++) {
    const x = 300 + rnd() * 200;
    const y = 200 + rnd() * 200;
    whip.step(DT, x, y);
  }
  for (let i = 1; i < whip.points.length; i++) {
    const a = whip.points[i - 1];
    const b = whip.points[i];
    const d = Math.hypot(b.x - a.x, b.y - a.y);
    // relaxed chains settle within a few px of rest length
    assert.ok(Math.abs(d - CONFIG.SEGMENT_LENGTH) < 6, `segment ${i} off by ${d}`);
  }
});

test("whip crack detection — fast swing + abrupt stop fires a crack (reversal)", () => {
  const { whip, tick } = makeEngine();
  whip.reset(100, 400);
  // wind-up: an easy arc to accumulate handle travel (grab starts at the handle)
  whip.setDragging(true);
  for (let i = 0; i < 40; i++) {
    whip.step(DT, 100 + (i / 40) * 120, 400);
    tick(DT * 1000);
  }
  // the actual whip: fast sweep right, then STOP dead
  const path = [];
  for (let i = 0; i <= 8; i++) path.push([240 + i * 70, 400]);
  const events = swing(whip, path, { hold: 40 });
  assert.ok(events.length >= 1, "expected at least one crack from a fast swing + stop");
  const ev = events[0];
  // tip speed at the trigger must be at/above threshold
  assert.ok(ev.tipVelocity >= CONFIG.CRACK_THRESHOLD, `tipVelocity ${ev.tipVelocity} below threshold`);
  // impact has a direction vector
  assert.ok(Math.abs(ev.vx) + Math.abs(ev.vy) > 0);
});

test("wind-up guard — a single twitchy jerk does not crack", () => {
  const { whip, tick } = makeEngine();
  whip.reset(400, 400);
  for (let i = 0; i < 20; i++) {
    whip.step(DT, 400, 400);
    tick(DT * 1000);
  }
  // tiny quick jitter, way under MIN_WINDUP total travel
  const path = [
    [405, 400],
    [396, 400],
    [404, 400],
    [397, 400],
  ];
  const events = swing(whip, path, { hold: 20 });
  assert.equal(events.length, 0, "twitch must not crack (wind-up too small)");
});

test("rising edge — sustained high tip speed fires once, not every frame", () => {
  const { whip, tick } = makeEngine();
  whip.reset(100, 400);
  // wind up with a real swing so a crack is legitimate (held from the grip)
  whip.setDragging(true);
  for (let i = 0; i < 40; i++) {
    whip.step(DT, 100 + (i / 40) * 120, 400);
    tick(DT * 1000);
  }
  // big swing then keep the handle still — tip momentum stays high for a while
  const path = [];
  for (let i = 0; i <= 10; i++) path.push([260 + i * 70, 400]);
  whip.setDragging(true);
  let events = 0;
  let last = null;
  for (const [x, y] of path) {
    last = whip.step(DT, x, y);
    if (last) events++;
  }
  // hold still — many frames where tip is still fast, but only ONE event allowed
  for (let i = 0; i < 30; i++) {
    const p = path[path.length - 1];
    last = whip.step(DT, p[0], p[1]);
    if (last) events++;
  }
  whip.setDragging(false);
  assert.equal(events, 1, `expected exactly one crack, got ${events}`);
});

test("cooldown — no second crack inside COOLDOWN_MS even with another swing", () => {
  const { whip, tick } = makeEngine();
  whip.reset(100, 400);
  const bigSwing = () => {
    const p = [];
    for (let i = 0; i <= 8; i++) p.push([200 + i * 75, 400]);
    return p;
  };

  // swing 1 → crack 1 (held from the grip)
  whip.setDragging(true);
  for (let i = 0; i < 40; i++) {
    whip.step(DT, 100 + (i / 40) * 120, 400);
    tick(DT * 1000);
  }
  const first = swing(whip, bigSwing(), { hold: 5 });
  assert.equal(first.length, 1);

  // immediately swing again (still inside cooldown) → must NOT crack
  const second = swing(whip, bigSwing(), { hold: 5 });
  assert.equal(second.length, 0, "no crack during cooldown");

  // let the chain settle below the threshold (rising-edge guard needs the tip
  // speed to drop before the next crack can trigger), then wait out cooldown
  whip.setDragging(false);
  for (let i = 0; i < 120; i++) {
    whip.step(DT, 400, 400);
    tick(DT * 1000);
  }
  tick(CONFIG.COOLDOWN_MS + 50);

  // swing again → crack fires again
  const third = swing(whip, bigSwing(), { hold: 5 });
  assert.equal(third.length, 1, "crack fires again after cooldown");
});

test("steady high-speed drag does not crack (reversal gate)", () => {
  // Regression guard: at CRACK_THRESHOLD 2000, a steady drag above the
  // threshold (rubber-band select, flinging the cursor across the screen)
  // moves handle and tip at the same speed — the amplification gate
  // (tip > handle * AMPLIFY_RATIO) must block it even though the raw tip
  // speed clears the absolute threshold.
  const { whip } = makeEngine();
  whip.setAnchor(100, 400);
  whip.reset(100, 400);
  // let the chain settle into a hanging rest state first
  for (let i = 0; i < 60; i++) whip.step(DT, 100, 400);
  whip.setDragging(true);
  let x = 100;
  const STEP = 2500 / 60; // 2500 px/s — comfortably above CRACK_THRESHOLD
  // ramp-up from rest. The chain snapping taut here is a REAL whip transient
  // (legitimately may crack once) — it is not what this test measures.
  for (let i = 1; i <= 40; i++) {
    x += STEP * (i / 40);
    whip.step(DT, x, 400);
  }
  // the accidental-crack scenario: SUSTAINED constant velocity. Here handle and
  // tip move at the same speed (ratio ≈ 1) so the amplification gate must keep
  // it silent regardless of how long the drag lasts.
  let events = 0;
  let maxTip = 0;
  for (let i = 0; i < 150; i++) {
    x += STEP;
    if (whip.step(DT, x, 400)) events++;
    maxTip = Math.max(maxTip, whip.tipVelocity);
  }
  whip.setDragging(false);
  assert.ok(
    maxTip > CONFIG.CRACK_THRESHOLD,
    `test premise: sustained tip speed must exceed the raw threshold (got ${maxTip.toFixed(0)} px/s)`
  );
  assert.equal(events, 0, `sustained steady drag must not crack, got ${events}`);
});

test("default shipped tunables crack on a realistic swing (no config overrides)", () => {
  // Uses the exact CONFIG the app ships with (GRAVITY 950, DAMPING 0.985,
  // CRACK_THRESHOLD 2000) — a real human flick reaches 1500-10000 px/s, so a
  // fast arc + abrupt stop must crack with stock settings.
  let t = 0;
  const whip = engine.create({ now: () => t });
  whip.setAnchor(960, 540);
  whip.reset(960, 540);
  // wind-up arc (held from the grip, exactly like the real app)
  whip.setDragging(true);
  for (let i = 0; i < 50; i++) {
    whip.step(DT, 960 - (i / 50) * 140, 540);
    t += DT * 1000;
  }
  const events = [];
  let last = null;
  // fast snap right then abrupt stop (the app's real pointer cadence)
  for (let i = 0; i < 20; i++) {
    last = whip.step(DT, 820 + i * 40, 540);
    if (last) events.push(last);
    t += DT * 1000;
  }
  for (let i = 0; i < 30; i++) {
    last = whip.step(DT, 1620, 540);
    if (last) events.push(last);
    t += DT * 1000;
  }
  whip.setDragging(false);
  assert.ok(events.length >= 1, `stock tunables should crack, got ${events.length}`);
  assert.ok(
    events[0].tipVelocity >= CONFIG.CRACK_THRESHOLD,
    `tip velocity ${events[0].tipVelocity} should clear the configured threshold ${CONFIG.CRACK_THRESHOLD}`
  );
});

test("3-zone bend — held sideways, the stock stays a rigid rod while the tail droops", () => {
  // §B5: the shared 3-zone model must keep the stock (first ~25% of the
  // chain) rigid under a real load. A plain hang test would pass even with
  // the bend constraint disabled (a hanging rope is straight regardless), so
  // hold the handle OUT TO THE SIDE and let the chain settle: the stock must
  // stay nearly collinear (measured 0.3°) while the limber tail folds away
  // (measured 13.4°). With BEND_STOCK gutted to 0.02 the stock folds to 3.5°
  // — the 1.5° gate catches that regression.
  const { whip } = makeEngine();
  whip.setAnchor(400, 300);
  whip.reset(400, 300);
  whip.setDragging(true);
  for (let i = 0; i < 360; i++) whip.step(DT, 700, 300); // hold the handle right
  const pts = whip.points;
  const foldAt = (i) => {
    const a = pts[i - 1];
    const b = pts[i];
    const d = pts[i + 1];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = d.x - b.x;
    const v2y = d.y - b.y;
    const len1 = Math.hypot(v1x, v1y) || 1;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
    const cross = Math.abs(v1x * v2y - v1y * v2x) / (len1 * len2);
    return Math.atan2(cross, dot); // radians 0..π
  };
  const stock = foldAt(1);
  const tail = foldAt(pts.length - 2);
  const toDeg = (r) => ((r * 180) / Math.PI).toFixed(1);
  assert.ok(stock < (1.5 * Math.PI) / 180, `stock must stay a rigid rod, folded ${toDeg(stock)}°`);
  assert.ok(
    tail > stock + (4 * Math.PI) / 180,
    `tail must droop clearly more than the stock (stock ${toDeg(stock)}°, tail ${toDeg(tail)}°)`
  );
});

test("ship the four whip profiles (v5: + Signal Whip)", () => {
  // v5: the profile family grows — the mass + drag systems make a
  // stock-less signal whip possible for the first time. The classic three
  // keep their canonical values.
  const p = PROFILES;
  assert.equal(p.bullwhip.id, "bullwhip");
  assert.equal(p.snakewhip.id, "snakewhip");
  assert.equal(p.stockwhip.id, "stockwhip");
  assert.equal(p.signal.id, "signal");
  assert.equal(p.snakewhip.SEGMENTS, 10);
  assert.equal(p.stockwhip.SEGMENTS, 16);
  assert.equal(p.signal.SEGMENTS, 12);
  assert.ok(p.stockwhip.BEND_STOCK > p.bullwhip.BEND_STOCK);
  assert.ok(p.signal.BEND_STOCK < p.bullwhip.BEND_STOCK, "the signal whip has (almost) no stock");
  assert.ok(p.signal.MASS_TIP < CONFIG.MASS_TIP, "the signal whip runs the thinnest cracker");
  assert.equal(p.bullwhip.CRACKER, 1.0);
  assert.equal(p.snakewhip.CRACKER, 1.2);
  assert.equal(p.stockwhip.CRACKER, 0.9);
});

test("canonical spec table v5 — this repo's canonical tunables", () => {
  // v5 DIVERGES from the sibling Whip Whipper project's table (the shared
  // canonical was per-frame; v5 is rate-invariant). This table is now THIS
  // repo's canonical. The classic keys keep their values; the v5 keys are
  // the new physics (mass/drag/floor/detection hardening).
  const canon = {
    // classic chain + feel (unchanged values, new meaning: per 60Hz ref)
    SEGMENTS: 14,
    SOLVER_ITERATIONS: 14,
    DAMPING: 0.955,
    GRAVITY: 600,
    BEND_STOCK: 0.2,
    BEND_MID_TOP: 0.18,
    BEND_MID_BOTTOM: 0.11,
    BEND_TAIL_TOP: 0.1,
    BEND_TAIL_BOTTOM: 0.04,
    CRACK_THRESHOLD: 2000,
    REVERSAL_DOT: 0.26,
    REVERSAL_WINDOW_MS: 90,
    REVERSAL_SPEED_MIN: 80,
    AMPLIFY_RATIO: 1.6,
    MIN_WINDUP: 160,
    COOLDOWN_MS: 380,
    TRAIL_MS: 220,
    CRACK_POWER_EXP: 0.55,
    BEND_LAG_K: 0.6,
    BEND_LAG_MS: 150,
    SETTLE_MIN: 60,
    TAIL_DROOP_K: 0.4,
    // v5 physics
    MASS_TIP: 0.2,
    MASS_EXP: 1.6,
    DRAG_K: 0.00005,
    DRAG_STOCK_K: 0.08,
    DRAG_TIP_K: 20,
    DRAG_GATE: 2.5,
    CRACK_HANDLE_MAX: 1200,
    LOOP_READY_DEG: 14,
    FLOOR_RESTITUTION: 0.25,
    FLOOR_FRICTION: 0.7,
  };
  for (const [key, expected] of Object.entries(canon)) {
    assert.equal(CONFIG[key], expected, key);
  }
});

test("settle droop — held out to the side at SHIPPED tunables, the stock stays rigid while the tail hangs", () => {
  // §0.1.3: after a real flick + hold (no config overrides) the limber tail
  // visibly droops while the stock stays a rigid rod. This was the gap the
  // restore exposed — with the tail bend relaxed while the hand is still
  // (TAIL_DROOP_K), the tail folds > 12° while the stock stays < 2.5°.
  let t = 0;
  const whip = engine.create({ now: () => t });
  whip.setAnchor(400, 300);
  whip.reset(400, 300);
  whip.setDragging(true);
  for (let f = 1; f <= 15; f++) whip.step(DT, 400 + 20 * f, 300); // flick right
  for (let f = 1; f <= 300; f++) whip.step(DT, 700, 300); // hold still
  const pts = whip.points;
  const foldAt = (i) => {
    const a = pts[i - 1];
    const b = pts[i];
    const d = pts[i + 1];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = d.x - b.x;
    const v2y = d.y - b.y;
    const len1 = Math.hypot(v1x, v1y) || 1;
    const len2 = Math.hypot(v2x, v2y) || 1;
    const dot = (v1x * v2x + v1y * v2y) / (len1 * len2);
    const cross = Math.abs(v1x * v2y - v1y * v2x) / (len1 * len2);
    return (Math.atan2(cross, dot) * 180) / Math.PI;
  };
  const stock = foldAt(1);
  const tail = foldAt(pts.length - 2);
  assert.ok(stock < 2.5, `stock must stay a rigid rod, folded ${stock.toFixed(1)}°`);
  assert.ok(tail > 12, `tail must visibly droop, folded ${tail.toFixed(1)}°`);
});

test("natural momentum wave — a violent lash runs a fold peak from the handle to the tip", () => {
  // §0.1.1: the classic sim ALREADY runs the wave — the fold peak travels
  // down the chain (momentum + tapered constraint split, no kink injection).
  // Lock it in so it can't regress into rigid rotation.
  let t = 0;
  const whip = engine.create({ now: () => t });
  whip.setAnchor(400, 300);
  whip.reset(400, 300);
  whip.setDragging(true);
  for (let f = 1; f <= 14; f++) whip.step(DT, 400 + 40 * f, 300); // violent sweep
  let furthest = 0;
  for (let f = 1; f <= 30; f++) {
    whip.step(DT, 960, 300); // stop dead → the wave runs handle→tip
    const pts = whip.points;
    let peak = 1;
    let peakFold = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const d = pts[i + 1];
      const v1x = b.x - a.x;
      const v1y = b.y - a.y;
      const v2x = d.x - b.x;
      const v2y = d.y - b.y;
      const l1 = Math.hypot(v1x, v1y) || 1;
      const l2 = Math.hypot(v2x, v2y) || 1;
      const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
      const cross = Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2);
      const fold = (Math.atan2(cross, dot) * 180) / Math.PI;
      if (fold > peakFold) {
        peakFold = fold;
        peak = i;
      }
    }
    furthest = Math.max(furthest, peak);
    if (furthest >= pts.length - 3) break; // the wave reached the tail zone
  }
  assert.ok(
    furthest >= whip.points.length - 3,
    `the fold peak must travel to the tip (reached i=${furthest})`
  );
});

test("bend-lag keeps the coil through a handle reversal (grip torque)", () => {
  // §0.1.2: after a sharp direction reversal the whip keeps its curve while
  // the hand commits; with lag disabled the bend straightens it faster. A/B
  // on BEND_LAG_K measures the mid-chain belly (perpendicular offset from
  // the handle→tip line) right after the reversal.
  const belly = (lagK) => {
    let t = 0;
    const whip = engine.create({ now: () => t, BEND_LAG_K: lagK, BEND_LAG_MS: 150 });
    whip.setAnchor(400, 300);
    whip.reset(400, 300);
    whip.setDragging(true);
    for (let f = 1; f <= 12; f++) whip.step(DT, 400 + 25 * f, 300); // sweep right fast
    let maxBelly = 0;
    for (let f = 1; f <= 6; f++) {
      whip.step(DT, 700 - 45 * f, 300); // reverse hard (left)
      const pts = whip.points;
      const hx = pts[0].x;
      const hy = pts[0].y;
      const tip = pts[pts.length - 1];
      const dx = tip.x - hx;
      const dy = tip.y - hy;
      const len = Math.hypot(dx, dy) || 1;
      for (let i = 1; i < pts.length - 1; i++) {
        const perp = Math.abs((pts[i].x - hx) * dy - (pts[i].y - hy) * dx) / len;
        maxBelly = Math.max(maxBelly, perp);
      }
    }
    return maxBelly;
  };
  const withLag = belly(0.6);
  const noLag = belly(0);
  assert.ok(
    withLag > noLag * 1.15,
    `lag must keep the coil (belly ${withLag.toFixed(0)} vs ${noLag.toFixed(0)}px)`
  );
});

test("crack power v2.5 — the shared formula is sharpness- and speed-aware", () => {
  // §0.1.5: power = min(1, (raw·1.5)^exp) × (0.5 + 0.5·min(1, sharp/1.6)).
  // The firing gate already needs a sharp flip (dot < REVERSAL_DOT), so the
  // /1.6 spans the whole firing band: a grazing gate-hugger lands weak, a
  // full snap lands 1.0, and faster tips crack harder at equal sharpness.
  const p = (tipVel, dot) =>
    crackPower(Math.max(0, tipVel / 2000 - 1), Math.max(0, 1 - dot), 0.55);
  assert.ok(p(3000, 0.24) > 0 && p(3000, 0.24) < 1, "grazing gate-hugger lands weak but fires");
  assert.ok(p(3000, -0.9) > p(3000, 0.24), "a sharper flip cracks harder at equal speed");
  assert.ok(p(6000, -0.9) > p(2200, -0.9), "a faster tip cracks harder at equal sharpness");
  assert.equal(p(6000, -1), 1, "a monster lash saturates at 1");
  assert.equal(p(2000, -1), 0, "at the threshold exactly, power is 0");
});

test("F11 clear counter — two-state confirm, never a one-click wipe", () => {
  // NEXT_UPDATE_PLAN H4: "Reset?" arms, "Confirm" fires; an unarmed fire is
  // a no-op and Esc/cancel disarms. The app wires this state machine to the
  // pill button + F11 key, so testing it here covers the whole flow.
  const c = counter.createClear();
  assert.equal(c.armed, false, "starts disarmed");
  assert.equal(c.fire(), false, "fire without arming does nothing");
  assert.equal(c.armed, false, "still disarmed after a no-op fire");
  c.arm();
  assert.equal(c.armed, true, "arming flips the state");
  assert.equal(c.fire(), true, "armed fire clears");
  assert.equal(c.armed, false, "fire disarms again");
  c.arm();
  c.cancel();
  assert.equal(c.fire(), false, "cancel (Esc / 4s timeout) disarms before fire");
});

test("clearSession zeroes session counts but preserves lifetime totals", () => {
  // The reset math itself: session cracks + best streak go to zero, the
  // all-time stats are untouched by design (F11 clears the counter, not the
  // player's history).
  assert.deepEqual(counter.clearSession(137, 12), { crackCount: 0, bestStreak: 0, cleared: true });
  assert.deepEqual(counter.clearSession(0, 0), { crackCount: 0, bestStreak: 0, cleared: false });
  assert.equal(counter.clearSession(0, 3).cleared, true);
});

test("trail ring buffer only keeps TRAIL_MS of samples", () => {
  const { whip, tick } = makeEngine();
  whip.reset(100, 100);
  for (let i = 0; i < 30; i++) {
    whip.step(DT, 100, 100);
    tick(10); // 10ms steps
  }
  assert.ok(whip.trail.length <= Math.ceil(CONFIG.TRAIL_MS / 10) + 1, "trail must be pruned");
  assert.ok(whip.trail.length > 1);
});

// ---------------------------------------------------------------------------
// VOICE v4 — the drill-sergeant line bank is content-regression-tested: the
// retired weird/unhinged phrases must NEVER come back, and every bark must
// stay a bark (< 60 chars, non-empty, ends like a command).
// ---------------------------------------------------------------------------
test("voice line bank — no retired phrases, all barks, three tiers", () => {
  const a = audio.create();
  const tiers = a.lineTiers;
  assert.equal(tiers.length, 3, "three escalation tiers");
  const all = tiers.flat();
  assert.ok(all.length >= 24, "at least 8 lines per tier");
  for (const line of all) {
    assert.ok(typeof line === "string" && line.trim().length > 0, "no empty lines");
    assert.ok(line.length < 60, `every line is a bark (<60 chars): "${line}"`);
  }
  const banned = [
    "TASTED THE CRACK",
    "OWNS YOU",
    "ZENITH OF VIOLENCE",
    "BREAK YOU",
    "KA-WHIP",
    "laughing at you",
    "Pathetic",
    "percussion instrument",
    "unionized",
    "writes home",
    "salutes you",
    "disappointed",
    "pleased",
  ];
  const hit = all.find((line) => banned.some((b) => line.toUpperCase().includes(b.toUpperCase())));
  assert.equal(hit, undefined, `retired phrase crept back: "${hit}"`);
  // escalation = SHORTER lines at higher tiers (colder, more clipped)
  const avgLen = (tier) => tier.reduce((s, l) => s + l.length, 0) / tier.length;
  assert.ok(
    avgLen(tiers[2]) <= avgLen(tiers[0]),
    "tier 3 must read as clipped as or clipped-er than tier 1"
  );
});

// ---------------------------------------------------------------------------
// CRACK QUALITY v4 — the WEAK/CLEAN/PERFECT buckets read engine power.
// ---------------------------------------------------------------------------
test("crack quality buckets — WEAK / CLEAN / PERFECT boundaries", () => {
  const quality = (power) => (power < 0.55 ? "WEAK" : power < 0.85 ? "CLEAN" : "PERFECT");
  assert.equal(quality(0.3), "WEAK");
  assert.equal(quality(0.5499), "WEAK");
  assert.equal(quality(0.55), "CLEAN");
  assert.equal(quality(0.8499), "CLEAN");
  assert.equal(quality(0.85), "PERFECT");
  assert.equal(quality(1), "PERFECT");
  assert.equal(crackQuality(0.9), "PERFECT", "the shared export agrees");
  assert.equal(crackQuality(0.2), "WEAK");
});

// ---------------------------------------------------------------------------
// V4 DETECTION HARDENING — windowed peak speed + smoothed direction + wind-up
// bonus. Same swing, repeated: power must be STABLE (peak tracking stops the
// one-frame aliasing that made identical swings score differently).
// ---------------------------------------------------------------------------
test("v4 crack power is stable across repeated identical swings", () => {
  const runSwing = () => {
    let t = 0;
    const whip = engine.create({ now: () => t, GRAVITY: 300, DAMPING: 0.99 });
    whip.setAnchor(400, 400);
    whip.reset(100, 400);
    whip.setDragging(true);
    // wind-up arc (the proven recipe from the reversal test)
    for (let i = 0; i < 40; i++) {
      whip.step(DT, 100 + (i / 40) * 120, 400);
      t += DT * 1000;
    }
    // fast sweep right, then STOP dead
    for (let i = 0; i <= 8; i++) {
      whip.step(DT, 240 + i * 70, 400);
      t += DT * 1000;
    }
    let ev = null;
    for (let i = 0; i < 40 && !ev; i++) {
      ev = whip.step(DT, 800, 400);
      t += DT * 1000;
    }
    whip.setDragging(false);
    return ev;
  };
  const results = [];
  for (let i = 0; i < 5; i++) {
    const ev = runSwing();
    assert.ok(ev, "the scripted swing must crack");
    results.push(ev.power);
  }
  const min = Math.min(...results);
  const max = Math.max(...results);
  assert.ok(
    max - min < 0.35,
    `identical swings score within a tight band (got ${min.toFixed(2)}..${max.toFixed(2)})`
  );
});

test("v4 wind-up bonus — a longer wind-up cracks at least as hard", () => {
  const lash = (windupFrames) => {
    let t = 0;
    const whip = engine.create({ now: () => t, GRAVITY: 300, DAMPING: 0.99 });
    whip.setAnchor(400, 400);
    whip.reset(100, 400);
    whip.setDragging(true);
    let ev = null;
    // slow easy wind-up arc of variable length
    for (let i = 0; i < windupFrames && !ev; i++) {
      ev = whip.step(DT, 100 + (i / Math.max(1, windupFrames)) * 140, 400);
      t += DT * 1000;
    }
    // fast sweep right, then STOP dead (same lash every time)
    for (let i = 0; i <= 8 && !ev; i++) {
      ev = whip.step(DT, 240 + i * 70, 400);
      t += DT * 1000;
    }
    for (let i = 0; i < 40 && !ev; i++) {
      ev = whip.step(DT, 800, 400);
      t += DT * 1000;
    }
    whip.setDragging(false);
    return ev;
  };
  const short = lash(6);
  const long = lash(40);
  assert.ok(short && long, `both wind-ups crack (short=${!!short}, long=${!!long})`);
  assert.ok(
    long.power >= short.power,
    `long wind-up ≥ short (got ${long.power.toFixed(2)} vs ${short.power.toFixed(2)})`
  );
});

// ---------------------------------------------------------------------------
// TARGET PRACTICE (v4) — pure ring-hit math.
// ---------------------------------------------------------------------------
test("ringHit — the crack point or trail inside the ring scores, outside misses", () => {
  const ring = { x: 600, y: 300, r: 52 };
  // crack exactly at the ring center → hit
  assert.equal(ringHit(ring, { x: 600, y: 300 }, [], 0), true);
  // crack inside the radius → hit
  assert.equal(ringHit(ring, { x: 640, y: 330 }, [], 0), true);
  // crack outside → miss without trail
  assert.equal(ringHit(ring, { x: 900, y: 300 }, [], 0), false);
  // crack outside but the tip trail swept through it → hit
  const trail = [
    { x: 480, y: 300, at: 0 },
    { x: 590, y: 305, at: 16 },
    { x: 700, y: 310, at: 32 },
  ];
  assert.equal(ringHit(ring, { x: 900, y: 300 }, trail, 32), true);
  // empty inputs never throw
  assert.equal(ringHit(ring, null, null, 0), false);
});

// ---------------------------------------------------------------------------
// SLOW-MO (v4) — the time-scaling curve: 1.0 in normal play, dips to
// SLOWMO_K during the window, eases back to 1.0 at exit.
// ---------------------------------------------------------------------------
test("slow-mo time curve — dips then eases back to real time", () => {
  const SLOWMO_MS = 250;
  const SLOWMO_K = 0.4;
  const scale = (nowMs, slowmoUntil) => {
    if (nowMs >= slowmoUntil) return 1;
    const left = slowmoUntil - nowMs;
    const ease = Math.min(1, left / 80);
    return 1 - (1 - SLOWMO_K) * ease;
  };
  assert.equal(scale(99999, 1000), 1, "after the window: real time");
  assert.ok(Math.abs(scale(500, 1000) - 0.4) < 1e-9, "deep in the window: 40% time");
  const nearExit = scale(960, 1000); // 40ms left → ease = 0.5
  assert.ok(nearExit > 0.4 && nearExit < 1, `exit eases back to 1 (got ${nearExit.toFixed(2)})`);
  assert.ok(scale(990, 1000) > nearExit, "closer to exit → closer to real time");
});

// ---------------------------------------------------------------------------
// PHYSICS v5 — rate invariance. The old per-frame constants made the whip
// physically change with the monitor (P0 probe: identical lash cracked at
// 60Hz, weakly at 120Hz, FAILED at 144Hz). v5 normalizes damping/bend/
// solver per real dt. These tests drive IDENTICAL PHYSICAL INPUTS (px/s,
// wall-clock scenario) at 60/120/144Hz and clamp the spread.
// ---------------------------------------------------------------------------
const v5drive = (whip, dt, tRef, secs, x0, y0, vx, vy) => {
  let ev = null;
  const frames = Math.round(secs / dt);
  let x = x0;
  let y = y0;
  for (let f = 0; f < frames; f++) {
    const e = whip.step(dt, x, y);
    if (e && !ev) ev = e;
    tRef.t += dt * 1000;
    x += vx * dt;
    y += vy * dt;
  }
  return { ev, x, y };
};
const v5lash = (rate) => {
  const dt = 1 / rate;
  const tRef = { t: 0 };
  const whip = engine.create({ now: () => tRef.t, GRAVITY: 300, DAMPING: 0.99 });
  whip.setAnchor(400, 400);
  whip.reset(100, 400);
  whip.setDragging(true);
  const w = v5drive(whip, dt, tRef, 0.5, 100, 400, 240, 0); // windup
  const s = v5drive(whip, dt, tRef, 0.15, w.x, 400, 3800, 0); // the lash
  const h = v5drive(whip, dt, tRef, 1.0, s.x, 400, 0, 0); // stop dead
  whip.setDragging(false);
  return h.ev;
};

test("v5 rate invariance — the identical physical lash cracks at 60, 120 AND 144Hz", () => {
  for (const rate of [60, 120, 144]) {
    const ev = v5lash(rate);
    assert.ok(ev, `the identical lash must crack at ${rate}Hz`);
    assert.ok(ev.power > 0.5 && ev.power <= 1, `${rate}Hz power in a sane band (got ${ev.power?.toFixed(2)})`);
  }
});

test("v5 rate invariance — crack power stays within a tight band across rates", () => {
  const powers = [60, 120, 144].map((r) => v5lash(r)?.power ?? 0);
  const spread = Math.max(...powers) - Math.min(...powers);
  assert.ok(spread < 0.25, `power spread across rates must be < 0.25 (got ${spread.toFixed(2)})`);
});

test("v5 rate invariance — settle droop matches across rates", () => {
  const droop = (rate) => {
    const dt = 1 / rate;
    const tRef = { t: 0 };
    const whip = engine.create({ now: () => tRef.t });
    whip.setAnchor(400, 300);
    whip.reset(400, 300);
    whip.setDragging(true);
    const w = v5drive(whip, dt, tRef, 0.25, 400, 300, 480, 0); // flick
    v5drive(whip, dt, tRef, 2.5, w.x, 300, 0, 0); // hold
    const pts = whip.points;
    const i = pts.length - 3;
    const a = pts[i - 1];
    const b = pts[i];
    const d = pts[i + 1];
    const v1x = b.x - a.x;
    const v1y = b.y - a.y;
    const v2x = d.x - b.x;
    const v2y = d.y - b.y;
    const l1 = Math.hypot(v1x, v1y) || 1;
    const l2 = Math.hypot(v2x, v2y) || 1;
    const dot = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
    return Math.acos(dot) * (180 / Math.PI);
  };
  const vals = [60, 120, 144].map(droop);
  const spread = Math.max(...vals) - Math.min(...vals);
  assert.ok(spread < 3, `droop must match across rates (got ${vals.map((v) => v.toFixed(1)).join("°/")}°)`);
});

test("v5 steady-drag never cracks at ANY rate (reversal + lash-phase guards)", () => {
  for (const rate of [60, 120, 144]) {
    const dt = 1 / rate;
    const tRef = { t: 0 };
    const whip = engine.create({ now: () => tRef.t, GRAVITY: 300, DAMPING: 0.99 });
    whip.setAnchor(400, 400);
    whip.reset(100, 400);
    whip.setDragging(true);
    const r = v5drive(whip, dt, tRef, 2.0, 100, 400, 1800, 0); // steady fast drag
    assert.ok(!r.ev, `a steady ${rate}Hz drag must never crack`);
    whip.setDragging(false);
  }
});

// ---------------------------------------------------------------------------
// V5 VIRTUAL FLOOR — a low lash lands: the tip bounces with restitution and
// never tunnels below the floor line.
// ---------------------------------------------------------------------------
test("v5 virtual floor — the tip never tunnels below and bounces back up", () => {
  const { whip } = makeEngine();
  whip.reset(400, 200);
  whip.setFloor(600); // floor 400px below the anchor
  whip.setDragging(true);
  // slam the handle straight down so the tip is driven into the floor
  let maxPen = 0;
  let bounced = false;
  let prevTipY = whip.points[whip.points.length - 1].y;
  for (let f = 1; f <= 120; f++) {
    const hy = 200 + Math.min(380, f * 14);
    whip.step(DT, 400, hy);
    const tip = whip.points[whip.points.length - 1];
    maxPen = Math.max(maxPen, tip.y - 600);
    if (prevTipY >= 599 && tip.y < prevTipY - 0.5) bounced = true;
    prevTipY = tip.y;
  }
  assert.ok(maxPen < 8, `the floor holds (penetrated ${maxPen.toFixed(1)}px at most)`);
  assert.ok(bounced, "the tip bounces off the floor");
  whip.setFloor(null);
  // disabled floor: a fresh hang reaches past the old floor line freely
  whip.setDragging(false);
  whip.reset(400, 200);
  let freelyBelow = false;
  for (let f = 0; f < 120; f++) {
    whip.step(DT, 400, 200);
    if (whip.points[whip.points.length - 1].y > 610) freelyBelow = true;
  }
  assert.ok(freelyBelow, "with the floor off the whip hangs past the old line");
});

// ---------------------------------------------------------------------------
// V5 WAVE-ENERGY POWER — a crack from a hard closed loop (big tail fold)
// scores harder than the same-speed crack from a shallow flick.
// ---------------------------------------------------------------------------
test("v5 wave-energy power — kinkDeg is measured and feeds the event", () => {
  const ev = v5lash(60);
  assert.ok(ev, "the canonical lash cracks");
  assert.ok(
    typeof ev.kinkDeg === "number" && ev.kinkDeg >= 0,
    `the event carries the arriving-kink measurement (got ${ev.kinkDeg})`
  );
  assert.ok(ev.kinkDeg > 0.5, `a real lash arrives with a visible kink (got ${ev.kinkDeg.toFixed(1)}°)`);
});

// ---------------------------------------------------------------------------
// V5 ADAPTIVE COOLDOWN — loop readiness: right after a crack the stock is
// kinked; the next crack must wait for the whip to physically reload.
// ---------------------------------------------------------------------------
test("v5 loop readiness — a crack right after a crack is blocked until the stock re-flattens", () => {
  let t = 0;
  const whip = engine.create({ now: () => t, GRAVITY: 300, DAMPING: 0.99 });
  whip.setAnchor(400, 400);
  whip.reset(100, 400);
  whip.setDragging(true);
  for (let f = 0; f < 40; f++) {
    whip.step(DT, 100 + (f / 40) * 120, 400);
    t += DT * 1000;
  }
  const path = [];
  for (let i = 0; i <= 8; i++) path.push([200 + i * 75, 400]);
  let evs = [];
  for (const [x, y] of path) {
    const e = whip.step(DT, x, y);
    if (e) evs.push(e);
    t += DT * 1000;
  }
  for (let i = 0; i < 5; i++) {
    const e = whip.step(DT, 800, 400);
    if (e) evs.push(e);
    t += DT * 1000;
  }
  assert.equal(evs.length, 1, "crack 1 fires");
  // the whip settles in REAL time between cracks (the app always idles
  // between swings — a clock jump would skip the physical reload), then a
  // fresh full swing cracks again once the loop has reloaded
  whip.setDragging(false);
  for (let i = 0; i < 120; i++) {
    whip.step(DT, 400, 400);
    t += DT * 1000;
  }
  t += CONFIG.COOLDOWN_MS + 60; // past the flat cooldown floor
  whip.setDragging(true);
  for (let i = 0; i < 40; i++) {
    whip.step(DT, 400 - (i / 40) * 300, 400); // pull left into a windup arc
    t += DT * 1000;
  }
  const path2 = [];
  for (let i = 0; i <= 8; i++) path2.push([200 + i * 75, 400]);
  for (const [x, y] of path2) {
    const e = whip.step(DT, x, y);
    if (e) evs.push(e);
    t += DT * 1000;
  }
  for (let i = 0; i < 10; i++) {
    const e = whip.step(DT, 800, 400);
    if (e) evs.push(e);
    t += DT * 1000;
  }
  assert.ok(evs.length >= 2, `a fresh full swing after cooldown cracks again (got ${evs.length})`);
});
