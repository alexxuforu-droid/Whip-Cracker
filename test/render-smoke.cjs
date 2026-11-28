/* Render smoke test — exercises the full v3 draw path with a mock canvas
 * context. Not part of npm test (mocks), kept as a manual dev check.
 * Run: node test/render-smoke.cjs */
"use strict";

const W = require("../src/whip.js");

const calls = [];
const mkCtx = () =>
  new Proxy(
    {},
    {
      get(t, prop) {
        if (prop === "canvas") return { width: 800, height: 600 };
        if (prop === "createRadialGradient" || prop === "createLinearGradient")
          return () => ({ addColorStop() {} });
        if (prop === "measureText") return () => ({ width: 5 });
        if (prop === "getImageData") return () => ({ data: [] });
        return function () {
          calls.push([String(prop)]);
        };
      },
      set() {
        return true;
      },
    }
  );

const ctx = mkCtx();
const canvas = { width: 800, height: 600, devicePixelRatio: 1, getContext: () => ctx };

const render = W.renderer.create(canvas, { theme: "black" });
const whip = W.engine.create({});
whip.setAnchor(170, 120);
whip.reset(170, 120);
whip.setDragging(true);
for (let f = 1; f <= 8; f++) whip.step(1 / 60, 170 + 30 * f, 120);

render.resize(800, 600, 1);
render.setGrip("hover");
render.draw(whip, 16);
render.impact(400, 300, 800, -200, 2600, 0.9);
render.draw(whip, 16);
render.sayLine("Again. Faster.");
render.toast("50 cracks");
render.draw(whip, 16);
render.setTheme("tan");
render.draw(whip, 16);

const names = new Set(calls.map((c) => c[0]));
const must = ["fill", "stroke", "clip", "arc", "moveTo", "lineTo", "bezierCurveTo", "quadraticCurveTo", "fillText"];
for (const m of must) {
  if (!names.has(m)) {
    console.error("MISSING draw call:", m);
    process.exit(1);
  }
}
console.log("draw calls exercised:", calls.length);
console.log("RENDER SMOKE OK");
