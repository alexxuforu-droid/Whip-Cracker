/* Probe: pick the sweet-spot "less flimsy" retune. Requirements:
 * - droop test: stock < 2.5deg, tail > 12deg at shipped tunables (comfortable margin)
 * - crack recipe still fires (1+ crack)
 * - wave still reaches the tail zone
 */
const { engine } = require("./src/whip.js");
const DT = 1 / 60;

function foldDeg(pts, i) {
  const a = pts[i - 1], b = pts[i], d = pts[i + 1];
  const v1x = b.x - a.x, v1y = b.y - a.y, v2x = d.x - b.x, v2y = d.y - b.y;
  const l1 = Math.hypot(v1x, v1y) || 1, l2 = Math.hypot(v2x, v2y) || 1;
  const dot = (v1x * v2x + v1y * v2y) / (l1 * l2);
  const cross = Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2);
  return Math.atan2(cross, dot) * 180 / Math.PI;
}

function run(tag, overrides) {
  // crack recipe
  let t = 0;
  const w = engine.create(Object.assign({ now: () => t }, overrides));
  w.reset(400, 400);
  w.setDragging(true);
  let cracks = 0;
  for (let i = 0; i <= 8; i++) { t += DT; w.step(DT, 240 + i * 70, 400); }
  for (let i = 0; i < 40; i++) { t += DT; if (w.step(DT, 800, 400)) cracks++; }

  // droop: flick + hold
  let t2 = 0;
  const w2 = engine.create(Object.assign({ now: () => t2 }, overrides));
  w2.setAnchor(400, 300);
  w2.reset(400, 300);
  w2.setDragging(true);
  for (let i = 0; i < 15; i++) { t2 += DT; w2.step(DT, 400 + i * 20, 300); }
  for (let i = 0; i < 300; i++) { t2 += DT; w2.step(DT, 700, 300); }
  const stock = foldDeg(w2.points, 1);
  const tail = foldDeg(w2.points, w2.points.length - 2);

  // wave
  let t3 = 0;
  const w3 = engine.create(Object.assign({ now: () => t3 }, overrides));
  w3.setAnchor(400, 300);
  w3.reset(400, 300);
  w3.setDragging(true);
  for (let f = 1; f <= 14; f++) w3.step(DT, 400 + 40 * f, 300);
  let furthest = 0;
  for (let f = 1; f <= 30; f++) {
    w3.step(DT, 960, 300);
    const pts = w3.points;
    let peak = 1, peakFold = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], d = pts[i + 1];
      const v1x = b.x - a.x, v1y = b.y - a.y, v2x = d.x - b.x, v2y = d.y - b.y;
      const l1 = Math.hypot(v1x, v1y) || 1, l2 = Math.hypot(v2x, v2y) || 1;
      const fold = Math.atan2(Math.abs(v1x * v2y - v1y * v2x) / (l1 * l2), (v1x * v2x + v1y * v2y) / (l1 * l2)) * 180 / Math.PI;
      if (fold > peakFold) { peakFold = fold; peak = i; }
    }
    furthest = Math.max(furthest, peak);
    if (furthest >= pts.length - 3) break;
  }

  console.log(tag, "| cracks:", cracks, "| droop stock", stock.toFixed(1), "tail", tail.toFixed(1), "| wave i=", furthest);
}

const b = { profile: "bullwhip" };
run("shipped            ", b);
run("0.10/0.10/0.04      ", Object.assign({}, b, { BEND_MID_BOTTOM: 0.10, BEND_TAIL_TOP: 0.10, BEND_TAIL_BOTTOM: 0.04 }));
run("0.11/0.10/0.04      ", Object.assign({}, b, { BEND_MID_BOTTOM: 0.11, BEND_TAIL_TOP: 0.10, BEND_TAIL_BOTTOM: 0.04 }));
run("0.11/0.11/0.05      ", Object.assign({}, b, { BEND_MID_BOTTOM: 0.11, BEND_TAIL_TOP: 0.11, BEND_TAIL_BOTTOM: 0.05 }));
