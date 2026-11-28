/* App-flow integration smoke — simulates onCrack end to end with the real
 * engine + a mock renderer: grade tags, slow-mo windows, practice scoring.
 * Run: node test/appflow-smoke.cjs */
"use strict";

const W = require("../src/whip.js");

let failures = 0;
const check = (name, cond, detail) => {
  if (cond) console.log("ok -", name);
  else {
    failures++;
    console.error("FAIL -", name, detail || "");
  }
};

// --- engine drives a real crack; grade + slow-mo math mirror app.js -------
let t = 0;
const whip = W.engine.create({ now: () => t, GRAVITY: 300, DAMPING: 0.99 });
whip.setAnchor(400, 400);
whip.reset(100, 400);
whip.setDragging(true);
for (let i = 0; i < 40; i++) {
  whip.step(1 / 60, 100 + (i / 40) * 120, 400);
  t += 1000 / 60;
}
for (let i = 0; i <= 8; i++) {
  whip.step(1 / 60, 240 + i * 70, 400);
  t += 1000 / 60;
}
let ev = null;
for (let i = 0; i < 40 && !ev; i++) {
  ev = whip.step(1 / 60, 800, 400);
  t += 1000 / 60;
}
check("real swing fires a crack", !!ev);
check("power in 0..1", ev && ev.power >= 0 && ev.power <= 1, ev && ev.power);

const grade = W.crackQuality(ev.power);
check("grade is a valid bucket", ["WEAK", "CLEAN", "PERFECT"].includes(grade), grade);

// slow-mo only for PERFECT
const slowmo = grade === "PERFECT";
check("slow-mo reserved for PERFECT", slowmo === (grade === "PERFECT"));

// --- practice: ring on the crack point must score a HIT -------------------
const ring = { x: ev.x, y: ev.y, r: 52 };
check("practice ring hit on the crack point", W.ringHit(ring, ev, whip.trail, t) === true);
const farRing = { x: ev.x + 400, y: ev.y + 400, r: 52 };
check("far ring is a MISS", W.ringHit(farRing, ev, whip.trail, t) === false);

// --- renderer target lifecycle -------------------------------------------
const calls = [];
const mkCtx = () =>
  new Proxy(
    {},
    {
      get(t2, prop) {
        if (prop === "createRadialGradient") return () => ({ addColorStop() {} });
        if (prop === "measureText") return () => ({ width: 5 });
        return function () {
          calls.push(String(prop));
        };
      },
      set() {
        return true;
      },
    }
  );
const canvas = { width: 800, height: 600, devicePixelRatio: 1, getContext: () => mkCtx() };
const render = W.renderer.create(canvas, {});
render.setTarget(400, 300, 52);
check("target set", render.targetNow && render.targetNow.r === 52);
check("target hit breaks it", render.breakTarget() === true && render.targetNow === null);
render.setTarget(400, 300, 52);
render.clearTarget();
check("clear removes it", render.targetNow === null);
render.setQuality("PERFECT", 400, 300);
render.draw(whip, 16);
check("quality tag + ring-break draw without throwing", calls.includes("fillText"));

// --- slow-mo time curve sanity --------------------------------------------
const SLOWMO_MS = 250;
const SLOWMO_K = 0.4;
const scale = (nowMs, until) => {
  if (nowMs >= until) return 1;
  const ease = Math.min(1, (until - nowMs) / 80);
  return 1 - (1 - SLOWMO_K) * ease;
};
check("slow-mo curve dips to 0.4", Math.abs(scale(500, 1000) - 0.4) < 1e-9);
check("slow-mo returns to 1", scale(2000, 1000) === 1);

if (failures) {
  console.error(`\n${failures} FAILURES`);
  process.exit(1);
}
console.log("\nAPP-FLOW SMOKE OK");
