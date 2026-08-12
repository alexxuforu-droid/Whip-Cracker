// Generates Whip Cracker's app icons with zero dependencies (parity with
// WHIP WHIPPER/scripts/gen-icons.js):
//   node scripts/gen-icons.js
// Draws the design on an RGBA buffer (no canvas), then encodes PNG (zlib from
// stdlib) and multi-size ICO (PNG-compressed, supported since Vista).
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = join(here, "..", "src-tauri", "icons");
mkdirSync(outDir, { recursive: true });

// ---------- mini rasterizer ----------
function canvas(size) {
  const buf = new Uint8ClampedArray(size * size * 4);
  return { size, buf };
}

function blend(c, x, y, r, g, b, a) {
  const { size, buf } = c;
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const i = (y * size + x) * 4;
  const sa = a / 255;
  const da = buf[i + 3] / 255;
  const oa = sa + da * (1 - sa);
  if (oa <= 0) return;
  buf[i] = Math.round((r * sa + buf[i] * da * (1 - sa)) / oa);
  buf[i + 1] = Math.round((g * sa + buf[i + 1] * da * (1 - sa)) / oa);
  buf[i + 2] = Math.round((b * sa + buf[i + 2] * da * (1 - sa)) / oa);
  buf[i + 3] = Math.round(oa * 255);
}

function circle(c, cx, cy, r, color) {
  const { size } = c;
  const x0 = Math.max(0, Math.floor(cx - r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const x1 = Math.min(size - 1, Math.ceil(cx + r));
  const y1 = Math.min(size - 1, Math.ceil(cy + r));
  const r2 = r * r;
  for (let y = y0; y <= y1; y++)
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) blend(c, x, y, ...color);
    }
}

/** Thick polyline with round caps (drawn as a chain of circles). */
function path(c, pts, width, color) {
  const r = width / 2;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(2, Math.ceil(dist / (r * 0.6)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      circle(c, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, color);
    }
  }
}

/** Quadratic bezier sample. */
function quad(p0, p1, p2, n) {
  const pts = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const mt = 1 - t;
    pts.push([
      mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
      mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
    ]);
  }
  return pts;
}

// ---------- design (normalized -1..1 coords, y down) ----------
function draw(size) {
  const c = canvas(size);
  const S = size / 2; // scale factor
  const P = (x, y) => [S + x * S, S + y * S];

  // background: transparent at the corners (overlay app) with a dark ember
  // vignette so the black whip reads on any desktop
  const mid = [30, 18, 10];
  const bot = [12, 8, 5];
  for (let y = 0; y < size; y++) {
    const t = y / size;
    const r = Math.round(mid[0] + (bot[0] - mid[0]) * t);
    const g = Math.round(mid[1] + (bot[1] - mid[1]) * t);
    const b = Math.round(mid[2] + (bot[2] - mid[2]) * t);
    for (let x = 0; x < size; x++) {
      // circular mask: fade toward transparent outside the inner circle so
      // the pill icon floats instead of sitting on a hard square
      const dx = (x - S) / S;
      const dy = (y - S) / S;
      const d = Math.hypot(dx, dy);
      const a = Math.max(0, Math.min(1, (1.12 - d) / 0.25));
      if (a <= 0) continue;
      blend(c, x, y, r, g, b, Math.round(a * 255));
    }
  }

  // faint target ring behind the whip
  circle(c, P(0.05, 0)[0], P(0.05, 0)[1], 0.34 * S, [255, 214, 140, 16]);

  // the whip: sweeping curve, dark grip → amber body → pale tip
  const p0 = P(-0.5, 0.62);
  const p1 = P(-0.72, -0.32);
  const p2 = P(0.46, -0.46);
  const pts = quad(p0, p1, p2, 140);
  const n = pts.length;
  for (let i = 1; i < n; i++) {
    const t = i / n;
    const w = 0.11 - 0.06 * t; // taper toward the tip
    const col =
      t < 0.2 ? [26, 20, 16, 255] : t > 0.85 ? [240, 217, 168, 255] : [122, 74, 40, 255];
    path(c, [pts[i - 1], pts[i]], w * S, col);
  }

  // crack starburst at the tip — the widget's whole point
  const tip = pts[n - 1];
  circle(c, tip[0], tip[1], 0.1 * S, [255, 235, 190, 255]);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2 - Math.PI / 2;
    path(c, [tip, [tip[0] + Math.cos(a) * 0.24 * S, tip[1] + Math.sin(a) * 0.24 * S]], 0.032 * S, [255, 214, 140, 230]);
  }
  return c;
}

// ---------- PNG / ICO encoders ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

function encodePNG(size, buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = size * 4 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y++) {
    raw[y * stride] = 0; // filter: none
    Buffer.from(buf.buffer, y * size * 4, size * 4).copy(raw, y * stride + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

function encodeICO(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  const chunks = [header];
  let offset = 6 + 16 * entries.length;
  for (const e of entries) {
    const dir = Buffer.alloc(16);
    dir[0] = e.size >= 256 ? 0 : e.size;
    dir[1] = e.size >= 256 ? 0 : e.size;
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(e.png.length, 8);
    dir.writeUInt32LE(offset, 12);
    chunks.push(dir);
    offset += e.png.length;
  }
  for (const e of entries) chunks.push(e.png);
  return Buffer.concat(chunks);
}

// ---------- write files ----------
const ICON_SIZES = [16, 32, 48, 64, 128, 256];
const pngs = new Map();
for (const s of ICON_SIZES) pngs.set(s, encodePNG(s, draw(s).buf));
const big = draw(512);

writeFileSync(join(outDir, "icon.png"), encodePNG(512, big.buf));
writeFileSync(join(outDir, "icon.ico"), encodeICO(ICON_SIZES.map((s) => ({ size: s, png: pngs.get(s) }))));
writeFileSync(join(outDir, "32x32.png"), pngs.get(32));
writeFileSync(join(outDir, "128x128.png"), pngs.get(128));
writeFileSync(join(outDir, "128x128@2x.png"), pngs.get(256));

console.log("icons written to", outDir);
