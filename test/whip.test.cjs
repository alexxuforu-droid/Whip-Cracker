/*
 * Whip Cracker — engine unit tests (node --test, zero dependencies).
 * The engine takes an injectable clock so every scenario is deterministic.
 *
 * Run:  node --test test/
 */
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { engine, CONFIG } = require("../src/whip.js");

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
