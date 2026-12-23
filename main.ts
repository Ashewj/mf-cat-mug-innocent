// The Cat Clearly Did Not Knock Over That Mug
// Deterministic 1024x1024 procedural illustration. Node built-ins only.
const fs = process.getBuiltinModule("node:fs");
const path = process.getBuiltinModule("node:path");
const zlib = process.getBuiltinModule("node:zlib");

const W = 1024, H = 1024;
const fb = new Float32Array(W * H * 3);

type RGB = [number, number, number];
type Pt = [number, number];

const clamp = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0));
  return t * t * (3 - 2 * t);
};
function hex(s: string): RGB {
  const n = parseInt(s.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}
function mix(a: RGB, b: RGB, t: number): RGB {
  const k = clamp(t);
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
}
function mul(a: RGB, k: number): RGB { return [a[0] * k, a[1] * k, a[2] * k]; }

// ---------- signed distance primitives (pixel units) ----------
function sdCircle(x: number, y: number, cx: number, cy: number, r: number) {
  return Math.hypot(x - cx, y - cy) - r;
}
function sdEllipse(x: number, y: number, cx: number, cy: number, rx: number, ry: number, ang = 0) {
  const dx = x - cx, dy = y - cy;
  const c = Math.cos(ang), s = Math.sin(ang);
  const u = dx * c + dy * s, v = -dx * s + dy * c;
  const k0 = Math.hypot(u / rx, v / ry);
  const k1 = Math.hypot(u / (rx * rx), v / (ry * ry));
  if (k1 < 1e-9) return -Math.min(rx, ry);
  return (k0 * (k0 - 1)) / k1;
}
function sdBox(x: number, y: number, cx: number, cy: number, hx: number, hy: number, r = 0, ang = 0) {
  const dx = x - cx, dy = y - cy;
  const c = Math.cos(ang), s = Math.sin(ang);
  const u = Math.abs(dx * c + dy * s) - hx + r;
  const v = Math.abs(-dx * s + dy * c) - hy + r;
  return Math.hypot(Math.max(u, 0), Math.max(v, 0)) + Math.min(Math.max(u, v), 0) - r;
}
function sdSeg(x: number, y: number, ax: number, ay: number, bx: number, by: number, ra: number, rb = ra) {
  const pax = x - ax, pay = y - ay, bax = bx - ax, bay = by - ay;
  const h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay || 1));
  return Math.hypot(pax - bax * h, pay - bay * h) - lerp(ra, rb, h);
}
function smin(a: number, b: number, k: number) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
// convex rounded polygon; vertices in clockwise screen order
function sdConvex(x: number, y: number, pts: Pt[], r: number) {
  let m = -1e9;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const ex = b[0] - a[0], ey = b[1] - a[1], l = Math.hypot(ex, ey);
    m = Math.max(m, ((x - a[0]) * ey - (y - a[1]) * ex) / l);
  }
  return m - r;
}

// ---------- rasterizer ----------
function blend(ix: number, iy: number, col: RGB, a: number, mode = 0) {
  if (ix < 0 || ix >= W || iy < 0 || iy >= H || a <= 0.0005) return;
  const i = (iy * W + ix) * 3;
  a = Math.min(1, a);
  if (mode === 1) { // screen
    fb[i] = 1 - (1 - fb[i]) * (1 - col[0] * a);
    fb[i + 1] = 1 - (1 - fb[i + 1]) * (1 - col[1] * a);
    fb[i + 2] = 1 - (1 - fb[i + 2]) * (1 - col[2] * a);
  } else if (mode === 2) { // multiply
    fb[i] = fb[i] * (1 - a + col[0] * a);
    fb[i + 1] = fb[i + 1] * (1 - a + col[1] * a);
    fb[i + 2] = fb[i + 2] * (1 - a + col[2] * a);
  } else {
    fb[i] += (col[0] - fb[i]) * a;
    fb[i + 1] += (col[1] - fb[i + 1]) * a;
    fb[i + 2] += (col[2] - fb[i + 2]) * a;
  }
}
type SDF = (x: number, y: number) => number;
type ColFn = (x: number, y: number, d: number) => RGB;
function paint(sdf: SDF, x0: number, y0: number, x1: number, y1: number, col: RGB | ColFn, alpha = 1, mode = 0) {
  const ix0 = Math.max(0, Math.floor(x0)), ix1 = Math.min(W - 1, Math.ceil(x1));
  const iy0 = Math.max(0, Math.floor(y0)), iy1 = Math.min(H - 1, Math.ceil(y1));
  const fn = typeof col === "function" ? col : null;
  const cc = fn ? null : (col as RGB);
  for (let py = iy0; py <= iy1; py++) {
    const y = py + 0.5;
    for (let px = ix0; px <= ix1; px++) {
      const x = px + 0.5;
      const d = sdf(x, y);
      const cov = clamp(0.5 - d);
      if (cov <= 0) continue;
      blend(px, py, fn ? fn(x, y, d) : cc!, cov * alpha, mode);
    }
  }
}
function radial(cx: number, cy: number, rx: number, ry: number, rot: number, col: RGB, alpha: number, mode = 0, power = 2) {
  const R = Math.max(rx, ry) * 1.05;
  const ix0 = Math.max(0, Math.floor(cx - R - 2)), ix1 = Math.min(W - 1, Math.ceil(cx + R + 2));
  const iy0 = Math.max(0, Math.floor(cy - R - 2)), iy1 = Math.min(H - 1, Math.ceil(cy + R + 2));
  const c = Math.cos(rot), s = Math.sin(rot);
  for (let py = iy0; py <= iy1; py++) {
    const y = py + 0.5;
    for (let px = ix0; px <= ix1; px++) {
      const x = px + 0.5, dx = x - cx, dy = y - cy;
      const u = (dx * c + dy * s) / rx, v = (-dx * s + dy * c) / ry;
      const q = Math.hypot(u, v);
      if (q >= 1) continue;
      blend(px, py, col, alpha * Math.pow(1 - q, power) * (1 + 0.6 * (1 - q)), mode);
    }
  }
}
function softShadow(cx: number, cy: number, rx: number, ry: number, rot: number, alpha: number, col = hex("#4A2A17")) {
  radial(cx, cy, rx, ry, rot, col, alpha, 0, 1.4);
}
function softBox(cx: number, cy: number, hx: number, hy: number, r: number, blur: number, alpha: number, col = hex("#4A2A17")) {
  const sdf = (x: number, y: number) => sdBox(x, y, cx, cy, hx, hy, r);
  const ix0 = Math.max(0, Math.floor(cx - hx - blur)), ix1 = Math.min(W - 1, Math.ceil(cx + hx + blur));
  const iy0 = Math.max(0, Math.floor(cy - hy - blur)), iy1 = Math.min(H - 1, Math.ceil(cy + hy + blur));
  for (let py = iy0; py <= iy1; py++) for (let px = ix0; px <= ix1; px++) {
    const d = sdf(px + 0.5, py + 0.5);
    const a = alpha * (1 - smooth(0, blur, d));
    if (a > 0.002) blend(px, py, col, a, 0);
  }
}

// ---------- smooth tubes / curves ----------
interface Tube { xs: number[]; ys: number[]; rs: number[]; ts: number[]; x0: number; y0: number; x1: number; y1: number; }
function makeTube(pts: [number, number, number][]): Tube {
  const xs: number[] = [], ys: number[] = [], rs: number[] = [], ts: number[] = [];
  let len = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    xs.push(pts[i][0]); ys.push(pts[i][1]); rs.push(pts[i][2]); ts.push(len);
  }
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (let i = 0; i < pts.length; i++) {
    x0 = Math.min(x0, xs[i] - rs[i]); x1 = Math.max(x1, xs[i] + rs[i]);
    y0 = Math.min(y0, ys[i] - rs[i]); y1 = Math.max(y1, ys[i] + rs[i]);
  }
  return { xs, ys, rs, ts, x0, y0, x1, y1 };
}
function tubeEval(t: Tube, x: number, y: number): [number, number] {
  let best = 1e9, bt = 0;
  for (let i = 0; i < t.xs.length - 1; i++) {
    const ax = t.xs[i], ay = t.ys[i], bx = t.xs[i + 1], by = t.ys[i + 1];
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
    const h = clamp(((x - ax) * dx + (y - ay) * dy) / l2);
    const d = Math.hypot(x - ax - dx * h, y - ay - dy * h) - lerp(t.rs[i], t.rs[i + 1], h);
    if (d < best) { best = d; bt = lerp(t.ts[i], t.ts[i + 1], h); }
  }
  return [best, t.ts.length > 1 ? bt / (t.ts[t.ts.length - 1] || 1) : 0];
}
function sdTube(t: Tube): SDF { return (x, y) => tubeEval(t, x, y)[0]; }
function quadPts(ax: number, ay: number, cx: number, cy: number, bx: number, by: number, ra: number, rb: number, n = 10): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, m = 1 - t;
    out.push([m * m * ax + 2 * m * t * cx + t * t * bx, m * m * ay + 2 * m * t * cy + t * t * by, lerp(ra, rb, t)]);
  }
  return out;
}
function cubicPts(ax: number, ay: number, b1x: number, b1y: number, b2x: number, b2y: number, cx: number, cy: number, ra: number, rb: number, n = 14): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, m = 1 - t;
    out.push([
      m * m * m * ax + 3 * m * m * t * b1x + 3 * m * t * t * b2x + t * t * t * cx,
      m * m * m * ay + 3 * m * m * t * b1y + 3 * m * t * t * b2y + t * t * t * cy,
      lerp(ra, rb, t),
    ]);
  }
  return out;
}
function paintTube(t: Tube, col: RGB | ColFn, alpha = 1, mode = 0, grow = 2) {
  paint(sdTube(t), t.x0 - grow, t.y0 - grow, t.x1 + grow, t.y1 + grow, col, alpha, mode);
}

// ============================================================================
// BACKGROUND
// ============================================================================
function drawBackground() {
  // wall
  for (let py = 0; py < 666; py++) for (let px = 0; px < W; px++) {
    const x = px + 0.5, y = py + 0.5, i = (py * W + px) * 3;
    const t = clamp(y / 650);
    let c = mix(hex("#FAEAC9"), hex("#F1D09A"), smooth(0, 1, t));
    const q = Math.hypot((x - 772) / 570, (y - 232) / 450);
    c = mix(c, hex("#FFEEC6"), clamp(1 - q) * 0.55);
    const q2 = Math.hypot((x - 120) / 480, (y - 500) / 330);
    c = mix(c, hex("#E7BD82"), clamp(1 - q2) * 0.22);
    fb[i] = c[0]; fb[i + 1] = c[1]; fb[i + 2] = c[2];
  }
  // warm glow spilling from the window
  radial(772, 240, 470, 420, 0, hex("#FFF1C8"), 0.3, 1, 1.8);

  // cabinet shadow
  softBox(124, 196, 134, 148, 16, 34, 0.24);

  // ---- upper cabinet (left) ----
  paint((x, y) => sdBox(x, y, 112, 180, 137, 143, 13), -30, 25, 260, 335,
    (x, y) => mix(hex("#DDA363"), hex("#B77B43"), clamp((y - 40) / 290)), 1);
  // crown molding & lower rail
  paint((x, y) => sdBox(x, y, 112, 29, 145, 14, 7), -40, 10, 265, 48,
    (x, y) => mix(hex("#F0C386"), hex("#C98A4E"), clamp((y - 14) / 30)), 1);
  paint((x, y) => sdBox(x, y, 112, 311, 137, 9, 5), -30, 298, 254, 326,
    (x, y) => mix(hex("#C48950"), hex("#A76C39"), clamp((y - 300) / 22)), 1);
  // doors
  for (const cx of [52, 172]) {
    paint((x, y) => sdBox(x, y, cx, 177, 57, 122, 9), cx - 62, 50, cx + 62, 304,
      (x, y) => mix(hex("#FBF0D8"), hex("#ECD6AF"), clamp((y - 55) / 245)), 1);
    // raised panel
    paint((x, y) => sdBox(x, y, cx, 176, 44, 96, 7), cx - 48, 76, cx + 48, 276,
      (x, y) => mix(hex("#F0DCB8"), hex("#E4CBA0"), clamp((y - 80) / 195)), 1);
    paint((x, y) => sdBox(x, y, cx, 175, 37, 88, 5), cx - 41, 83, cx + 41, 267,
      (x, y) => mix(hex("#FDF3DF"), hex("#F2E1C2"), clamp((y - 85) / 185)), 1);
    // panel highlight / shadow lines
    paint((x, y) => Math.abs(sdBox(x, y, cx, 176, 44, 96, 7)) - 1.4, cx - 50, 74, cx + 50, 278,
      hex("#B98A55"), 0.5);
    paint((x, y) => sdBox(x, y, cx, 121, 35, 3, 3), cx - 40, 115, cx + 40, 127, hex("#C69D6B"), 0.35);
    // knob shadow, knob
    radial(cx + 2, 278, 14, 14, 0, hex("#6B4426"), 0.35, 0, 1.5);
    paint((x, y) => sdCircle(x, y, cx, 275, 8.2), cx - 12, 263, cx + 12, 287,
      (x, y) => { const d = Math.hypot(x - cx, y - 275); return mix(hex("#7CC2B8"), hex("#2C7779"), clamp((x - cx + 2) / 10 + (y - 279) / 12)); }, 1);
    paint((x, y) => sdCircle(x, y, cx - 2.4, 272.6, 2.1), cx - 7, 268, cx + 3, 278, hex("#E3FAF2"), 0.75);
  }

  // ---- backsplash tiles ----
  const tileTop = 452;
  for (let py = tileTop; py < 664; py++) for (let px = 0; px < W; px++) {
    const x = px + 0.5, y = py + 0.5;
    const row = Math.floor((y - tileTop) / 43);
    const off = (row % 2) * 47;
    const tx = (x + off) / 94, ty = (y - tileTop) / 43;
    const col = Math.floor(tx), lx = (tx - col) * 94, ly = (ty - row) * 43;
    const edge = Math.min(lx, 94 - lx, ly, 43 - ly);
    const pal = ["#F2E1BF", "#F6E7C9", "#EDD8B4", "#F0DFBD", "#D6E2D2", "#F4E4C5", "#EAD5AF", "#DDE5D6"];
    let c = hex(pal[Math.abs(col * 3 + row * 5 + col * row) % pal.length]);
    const sh = clamp((y - tileTop) / 210);
    c = mix(c, hex("#E3C595"), sh * 0.35);
    c = mix(c, hex("#FFEAC0"), clamp(1 - Math.hypot((x - 790) / 500, (y - 500) / 180)) * 0.35);
    // tile bevel
    if (lx < 5 && ly > 3 && ly < 39) c = mix(c, hex("#FFF6E2"), 0.28);
    if (ly < 4 && lx > 4) c = mix(c, hex("#FFF6E2"), 0.3);
    if (lx > 88 && ly > 3 && ly < 40) c = mix(c, hex("#B89463"), 0.18);
    if (ly > 38 && lx > 4 && lx < 90) c = mix(c, hex("#B89463"), 0.2);
    const grout = 1 - smooth(1.4, 2.6, edge);
    c = mix(c, hex("#F7EBD2"), grout * 0.92);
    // top edge antialias against wall
    const topA = smooth(0, 1.4, y - tileTop);
    const i = (py * W + px) * 3;
    fb[i] = lerp(fb[i], c[0], topA); fb[i + 1] = lerp(fb[i + 1], c[1], topA); fb[i + 2] = lerp(fb[i + 2], c[2], topA);
  }
  // teal trim line at top of backsplash
  paint((x, y) => sdBox(x, y, 512, tileTop - 4, 530, 6, 3), 0, tileTop - 14, W, tileTop + 6,
    (x, y) => mix(hex("#8FC3B9"), hex("#4D8F8D"), clamp((y - tileTop + 10) / 12)), 1);
  paint((x, y) => sdBox(x, y, 512, tileTop - 8, 530, 1.4, 1), 0, tileTop - 12, W, tileTop - 4, hex("#D8F0E6"), 0.55);

  // ---- window ----
  softBox(774, 248, 170, 180, 32, 30, 0.24);
  paint((x, y) => sdBox(x, y, 774, 234, 170, 180, 30), 596, 48, 954, 420,
    (x, y) => mix(hex("#FFF4DC"), hex("#E9D0A6"), clamp((y - 54) / 350 + (x - 610) / 900)), 1);
  paint((x, y) => sdBox(x, y, 774, 234, 153, 163, 23), 612, 63, 936, 405,
    (x, y) => mix(hex("#62A6A0"), hex("#2E757B"), clamp((y - 70) / 330 + (x - 630) / 800)), 1);
  // frame top bevel
  paint((x, y) => sdBox(x, y, 774, 78, 140, 3.2, 3), 630, 72, 920, 84, hex("#A8D8CF"), 0.5);

  // glass
  const glassSdf: SDF = (x, y) => sdBox(x, y, 774, 234, 135, 147, 11);
  paint(glassSdf, 634, 84, 914, 386, (x, y) => {
    const t = clamp((y - 88) / 294);
    let c = mix(hex("#9FD9DC"), hex("#D5EEE4"), smooth(0, 0.58, t));
    c = mix(c, hex("#FBE8BE"), smooth(0.55, 1, t));
    const g = Math.hypot(x - 854, y - 148);
    c = mix(c, hex("#FFF4CE"), clamp(1 - g / 105) * 0.6);
    // hills
    const h1 = 315 - 15 * Math.sin((x - 610) / 48) - 7 * Math.sin((x - 650) / 21);
    if (y > h1) c = mix(c, hex("#A8CEC0"), smooth(0, 2.5, y - h1) * 0.85);
    const h2 = 334 - 9 * Math.sin((x - 670) / 37) - 4 * Math.sin((x - 620) / 17);
    if (y > h2) c = mix(c, hex("#7DB0A8"), smooth(0, 2.5, y - h2) * 0.9);
    return c;
  }, 1);
  // clouds clipped to glass
  const clipGlass = (s: SDF): SDF => (x, y) => Math.max(s(x, y), glassSdf(x, y) + 1.2);
  paint(clipGlass((x, y) => smin(smin(sdCircle(x, y, 700, 133, 18), sdCircle(x, y, 722, 124, 23), 8), sdCircle(x, y, 744, 136, 16), 8)), 660, 96, 770, 160, hex("#FFFDF4"), 0.72);
  paint(clipGlass((x, y) => smin(sdCircle(x, y, 812, 194, 11), sdCircle(x, y, 826, 189, 14), 6)), 790, 170, 845, 208, hex("#FFFDF4"), 0.48);
  // sun disc
  paint(clipGlass((x, y) => sdCircle(x, y, 854, 148, 27)), 818, 112, 890, 184,
    (x, y) => mix(hex("#FFF8D8"), hex("#FFE7A4"), clamp((y - 122) / 54)), 0.96);
  radial(854, 148, 78, 78, 0, hex("#FFF1B8"), 0.36, 1, 1.6);
  // diagonal glass reflections
  paint(clipGlass((x, y) => sdBox(x, y, 678, 218, 15, 143, 14, -0.55)), 640, 90, 770, 380, hex("#FFFFFF"), 0.13, 1);
  paint(clipGlass((x, y) => sdBox(x, y, 711, 218, 5, 143, 5, -0.55)), 640, 90, 770, 380, hex("#FFFFFF"), 0.11, 1);
  paint(clipGlass((x, y) => sdBox(x, y, 890, 250, 6, 100, 6, -0.55)), 840, 180, 920, 360, hex("#FFFFFF"), 0.1, 1);
  // inner glass shadow
  paint(clipGlass((x, y) => Math.abs(glassSdf(x, y) + 6) - 4), 634, 84, 914, 386, hex("#1E535C"), 0.25);
  // muntins
  paint((x, y) => sdBox(x, y, 774, 234, 7.5, 147, 3.5), 762, 84, 786, 386,
    (x, y) => mix(hex("#5DA29D"), hex("#327A7E"), clamp((x - 765) / 16)), 1);
  paint((x, y) => sdBox(x, y, 774, 234, 135, 7.5, 3.5), 634, 222, 914, 246,
    (x, y) => mix(hex("#5DA29D"), hex("#2D7379"), clamp((y - 224) / 16)), 1);
  paint((x, y) => sdBox(x, y, 774, 228, 132, 1.4, 1), 640, 224, 908, 232, hex("#B6E1D9"), 0.45);

  // window sill
  softBox(774, 425, 178, 13, 9, 20, 0.22);
  paint((x, y) => sdBox(x, y, 774, 397, 181, 13, 8), 588, 378, 960, 414,
    (x, y) => mix(hex("#FFF2D8"), hex("#DFC194"), clamp((y - 382) / 30)), 1);
  paint((x, y) => sdBox(x, y, 774, 386, 175, 1.8, 1.5), 594, 382, 954, 390, hex("#FFFBF0"), 0.7);

  // ---- potted herb on the sill ----
  drawHerb(676, 397);

  // small tea towel hanging at far right
  softShadow(986, 290, 40, 115, 0.03, 0.2);
  paint((x, y) => sdBox(x, y, 976, 282, 31, 102, 12, 0.035), 936, 168, 1016, 394,
    (x, y) => mix(hex("#69AEA7"), hex("#3C8384"), clamp((x - 944) / 64 + (y - 190) / 520)), 1);
  paint((x, y) => sdBox(x, y, 976, 268, 31, 7, 2, 0.035), 938, 252, 1014, 284, hex("#FFF1D4"), 0.92);
  paint((x, y) => sdBox(x, y, 976, 285, 31, 3, 1, 0.035), 938, 278, 1014, 292, hex("#F6D9A5"), 0.8);
  paint((x, y) => sdBox(x, y, 976, 352, 31, 5, 2, 0.035), 938, 338, 1014, 366, hex("#F7DFB4"), 0.85);
  paint((x, y) => sdBox(x, y, 976, 195, 38, 7, 6, 0.0), 934, 184, 1018, 206,
    (x, y) => mix(hex("#E0AE6E"), hex("#B97A43"), clamp((y - 188) / 14)), 1);
  paint((x, y) => sdCircle(x, y, 938, 195, 9), 925, 183, 951, 207, hex("#C88B50"), 1);
  paint((x, y) => sdCircle(x, y, 1014, 195, 9), 1001, 183, 1024, 207, hex("#C88B50"), 1);
  // soft hanging folds
  paintTube(makeTube(quadPts(955, 210, 949, 280, 953, 380, 2.8, 2.2, 10)), hex("#2D6E73"), 0.28);
  paintTube(makeTube(quadPts(994, 210, 1000, 280, 997, 380, 2.8, 2.2, 10)), hex("#8AC9C0"), 0.28);
}

function drawHerb(cx: number, sillY: number) {
  // soft shadow under pot
  softShadow(cx + 8, sillY, 40, 10, 0, 0.3);
  // stems
  const stems = [
    makeTube(quadPts(cx, sillY - 30, cx - 16, sillY - 58, cx - 22, sillY - 82, 2.8, 1.6, 8)),
    makeTube(quadPts(cx, sillY - 30, cx + 2, sillY - 65, cx + 3, sillY - 105, 2.8, 1.5, 8)),
    makeTube(quadPts(cx + 2, sillY - 32, cx + 20, sillY - 52, cx + 30, sillY - 78, 2.6, 1.5, 8)),
  ];
  for (const s of stems) paintTube(s, hex("#4C8554"), 1);
  // pot
  paint((x, y) => sdConvex(x, y, [[cx - 31, sillY - 36], [cx + 31, sillY - 36], [cx + 20, sillY + 2], [cx - 20, sillY + 2]], 5), cx - 45, sillY - 48, cx + 45, sillY + 12,
    (x, y) => mix(hex("#E99868"), hex("#B55C3D"), clamp((x - cx + 26) / 62 * 0.5 + (y - sillY + 40) / 52 * 0.6)), 1);
  paint((x, y) => sdBox(x, y, cx, sillY - 37, 37, 9, 5), cx - 48, sillY - 52, cx + 48, sillY - 22,
    (x, y) => mix(hex("#F2AA7C"), hex("#C66A45"), clamp((y - sillY + 46) / 20 + (x - cx + 28) / 110)), 1);
  paint((x, y) => sdBox(x, y, cx - 22, sillY - 41, 7, 2, 2), cx - 34, sillY - 46, cx - 8, sillY - 36, hex("#FFD6B4"), 0.55);
  paint((x, y) => sdEllipse(x, y, cx, sillY - 46, 26, 4.2), cx - 32, sillY - 54, cx + 32, sillY - 38, hex("#5B3A25"), 1);
  // leaves
  const leafCol = (x: number, y: number, d: number) => {
    const dark = clamp(0.15 + ((x - cx) * 0.3 + (y - sillY + 70) / 70) * 0.5);
    return mix(hex("#7CC281"), hex("#347A52"), dark);
  };
  const leaves: [number, number, number, number, number][] = [
    [cx - 25, sillY - 58, 9, 18, -0.5], [cx - 9, sillY - 82, 10, 19, -0.22],
    [cx + 3, sillY - 104, 9, 17, 0.04], [cx + 23, sillY - 72, 9.5, 18, 0.55],
    [cx + 36, sillY - 58, 8, 15, 0.95], [cx - 36, sillY - 42, 8, 14, -0.95],
    [cx + 16, sillY - 102, 7.5, 15, 0.35],
  ];
  for (const l of leaves) {
    paint((x, y) => sdEllipse(x, y, l[0], l[1], l[2], l[3], l[4]), l[0] - 20, l[1] - 22, l[0] + 20, l[1] + 22, leafCol, 1);
    paintTube(makeTube([ [l[0] - Math.sin(l[4]) * l[3] * 0.55, l[1] + Math.cos(l[4]) * l[3] * 0.55, 1.5], [l[0] + Math.sin(l[4]) * l[3] * 0.45, l[1] - Math.cos(l[4]) * l[3] * 0.45, 0.8] ]), hex("#C4E3A8"), 0.42);
  }
}

// ============================================================================
// TABLE
// ============================================================================
const TABLE_Y = 646, EDGE_Y = 952, LIP_Y = 976;
function sdTableTop(x: number, y: number) { return sdBox(x, y, 512, 800, 530, 155, 0); }

function drawTable() {
  // tabletop
  paint(sdTableTop, 0, TABLE_Y - 4, W, EDGE_Y + 2, (x, y) => {
    const t = clamp((y - TABLE_Y) / (EDGE_Y - TABLE_Y));
    let c = mix(hex("#F2D9AF"), hex("#DDB27D"), smooth(0, 1, t));
    // window light pooling on the right side
    const sun = clamp(1 - Math.hypot((x - 700) / 520, (y - 740) / 250));
    c = mix(c, hex("#FFE7B8"), sun * 0.42);
    // gentle falloff toward left/bottom
    c = mix(c, hex("#C99A67"), clamp((y - 760) / 260) * clamp((520 - x) / 520) * 0.25);
    // plank tone variation
    const plank = y < 690 ? 0 : y < 744 ? 1 : y < 812 ? 2 : y < 892 ? 3 : 4;
    const tones = [0.04, -0.025, 0.035, -0.02, 0.02];
    c = mix(c, hex("#FFF0CF"), Math.max(0, tones[plank]));
    c = mix(c, hex("#B98A5B"), Math.max(0, -tones[plank]) * 0.9);
    return c;
  }, 1);

  // plank seams
  const seams = [690, 744, 812, 892];
  for (const sy of seams) {
    paintTube(makeTube(quadPts(-10, sy, 270, sy + 1.6, 530, sy, 1.5, 1.5, 8).concat(quadPts(530, sy, 780, sy - 1.8, 1034, sy + 0.8, 1.5, 1.5, 8).slice(1))), hex("#9F7042"), 0.38);
    paintTube(makeTube(quadPts(-10, sy + 2.2, 270, sy + 3.8, 530, sy + 2.2, 1.3, 1.3, 8).concat(quadPts(530, sy + 2.2, 780, sy + 0.4, 1034, sy + 3.0, 1.3, 1.3, 8).slice(1))), hex("#FFF3D8"), 0.38);
  }
  // table back edge
  paint((x, y) => sdBox(x, y, 512, TABLE_Y, 530, 3, 0), 0, TABLE_Y - 6, W, TABLE_Y + 6, hex("#8F633D"), 0.55);
  paint((x, y) => sdBox(x, y, 512, TABLE_Y + 4, 530, 1.6, 0), 0, TABLE_Y, W, TABLE_Y + 8, hex("#FFF1D6"), 0.5);

  // wood grain: calm, hand placed wavy strokes
  const grains: [number, number, number, number, number, number, number][] = [
    [40, 210, 668, 4, 38, 0.3, 0.2], [250, 520, 676, 3, 55, 1.2, 0.16], [620, 980, 666, 4, 42, 2.1, 0.17],
    [80, 390, 716, 5, 64, 0.7, 0.2], [470, 900, 722, 4, 48, 1.9, 0.16], [730, 1010, 710, 3, 33, 0.1, 0.18],
    [10, 280, 772, 5, 58, 1.4, 0.18], [330, 700, 780, 4, 72, 0.2, 0.15], [760, 1020, 766, 3, 40, 2.6, 0.2],
    [120, 500, 840, 5, 70, 2.3, 0.17], [560, 960, 846, 4, 52, 0.9, 0.16],
    [20, 330, 916, 5, 62, 0.4, 0.18], [420, 840, 912, 5, 80, 1.6, 0.16], [870, 1020, 922, 3, 35, 2.9, 0.2],
    [150, 400, 700, 2.2, 36, 2.7, 0.12], [620, 860, 866, 2.5, 44, 2.2, 0.12],
  ];
  for (const [xa, xb, y0, amp, per, ph, al] of grains) {
    const pts: [number, number, number][] = [];
    const n = 22;
    for (let i = 0; i <= n; i++) {
      const t = i / n, x = lerp(xa, xb, t);
      const taper = Math.sin(Math.PI * t);
      pts.push([x, y0 + Math.sin(x / per + ph) * amp * 0.5 + Math.sin(x / (per * 0.43) + ph * 2) * amp * 0.22, 0.6 + 1.0 * taper]);
    }
    paintTube(makeTube(pts), hex("#A97848"), al);
  }
  // two subtle knots
  for (const [kx, ky, kr] of [[176, 856, 1], [830, 772, 0.8]]) {
    paint((x, y) => Math.abs(sdEllipse(x, y, kx, ky, 34 * kr, 7 * kr, -0.05)) - 1.3, kx - 40, ky - 12, kx + 40, ky + 12, hex("#A97848"), 0.26);
    paint((x, y) => Math.abs(sdEllipse(x, y, kx + 2, ky, 18 * kr, 3.6 * kr, -0.05)) - 1, kx - 24, ky - 8, kx + 24, ky + 8, hex("#A97848"), 0.22);
  }

  // table front lip
  softBox(512, LIP_Y + 10, 540, 10, 4, 20, 0.34);
  paint((x, y) => sdBox(x, y, 512, 964, 540, 13, 10), 0, 948, W, 982,
    (x, y) => mix(hex("#E3B77F"), hex("#B17B49"), smooth(950, 978, y)), 1);
  paint((x, y) => sdBox(x, y, 512, 953.5, 540, 2.2, 0), 0, 948, W, 960, hex("#FFE9C2"), 0.7);
  paint((x, y) => sdBox(x, y, 512, 972, 540, 2.2, 0), 0, 966, W, 979, hex("#7D522F"), 0.55);

  // floor strip below
  for (let py = LIP_Y; py < H; py++) {
    const y = py + 0.5;
    const glow = 1 - smooth(976, 1024, y);
    for (let px = 0; px < W; px++) {
      const x = px + 0.5, i = (py * W + px) * 3;
      let c = mix(hex("#8A5C3A"), hex("#5B3B28"), smooth(976, 1024, y));
      c = mix(c, hex("#B98252"), clamp(1 - Math.abs(x - 690) / 360) * glow * 0.3);
      const board = Math.abs(((y - 978) % 19) - 9.5);
      c = mix(c, hex("#3F281B"), (1 - smooth(0.6, 1.5, board)) * 0.25);
      fb[i] = c[0]; fb[i + 1] = c[1]; fb[i + 2] = c[2];
    }
  }
}

// ============================================================================
// CAT
// ============================================================================
const CX = 380;
const tailPts = [
  ...cubicPts(292, 790, 238, 792, 196, 826, 212, 860, 27, 29, 10),
  ...cubicPts(212, 860, 228, 896, 318, 902, 400, 884, 29, 27, 12).slice(1),
  ...cubicPts(400, 884, 442, 880, 486, 862, 506, 841, 27, 15, 12).slice(1),
];
const tailTube = makeTube(tailPts);

function headSDF(x: number, y: number) {
  let d = sdEllipse(x, y, 380, 340, 124, 108);
  d = smin(d, sdEllipse(x, y, 380, 300, 95, 82), 26);
  d = smin(d, sdEllipse(x, y, 292, 377, 62, 58), 26);
  d = smin(d, sdEllipse(x, y, 468, 377, 62, 58), 26);
  d = smin(d, sdEllipse(x, y, 380, 404, 80, 56), 26);
  return d;
}
function bodySDF(x: number, y: number) {
  let d = sdEllipse(x, y, 380, 548, 98, 122);
  d = smin(d, sdEllipse(x, y, 380, 666, 139, 172), 34);
  d = smin(d, sdEllipse(x, y, 380, 766, 158, 96), 34);
  return d;
}
const bibCircles: [number, number, number][] = [
  [322, 522, 22], [311, 566, 24], [313, 610, 23], [324, 648, 21], [343, 681, 18],
  [438, 522, 22], [449, 566, 24], [447, 610, 23], [436, 648, 21], [417, 681, 18],
];
function bibSDF(x: number, y: number) {
  let d = sdEllipse(x, y, 380, 562, 68, 114);
  d = smin(d, sdEllipse(x, y, 380, 492, 55, 60), 22);
  d = smin(d, sdEllipse(x, y, 380, 660, 44, 55), 20);
  for (const c of bibCircles) d = smin(d, sdCircle(x, y, c[0], c[1], c[2]), 14);
  return d;
}
const leftLegSDF: SDF = (x, y) => smin(sdSeg(x, y, 331, 604, 325, 820, 36, 33), sdEllipse(x, y, 323, 843, 46, 31), 10);
const rightLegSDF: SDF = (x, y) => smin(sdSeg(x, y, 430, 604, 436, 728, 36, 30), sdEllipse(x, y, 440, 764, 35, 41, 0.14), 10);

function drawCat() {
  // ---------------- tail ----------------
  paint(sdTube(tailTube), tailTube.x0 - 2, tailTube.y0 - 2, tailTube.x1 + 2, tailTube.y1 + 2, (x, y) => {
    const [d, t] = tubeEval(tailTube, x, y);
    const shade = clamp(0.15 + (y - 815) / 150 * 0.45 + (300 - x) / 420 * 0.35);
    let c = mix(hex("#FFBE68"), hex("#E48536"), shade);
    // dark tabby rings
    const f = (t * 6.6 + 0.18) % 1;
    const band = smooth(0.28, 0.37, f) * (1 - smooth(0.62, 0.71, f));
    c = mix(c, hex("#C95F21"), band * 0.86);
    // white tail tip
    const tip = smooth(0.835, 0.885, t);
    c = mix(c, mix(hex("#FFF9EC"), hex("#EAD4B6"), clamp((y - 835) / 95 + (x - 440) / 260)), tip);
    // soft upper-side highlight and underside shade
    const rim = clamp(1 + d / 7) * 0.16;
    c = mix(c, hex("#FFE0A8"), rim * (1 - tip * 0.5));
    return c;
  }, 1);

  // ---------------- body ----------------
  const bodyCol: ColFn = (x, y) => {
    const t = clamp((y - 450) / 405 * 0.62 + (505 - x) / 300 * 0.38);
    let c = mix(hex("#FFC673"), hex("#F29941"), smooth(0.05, 0.72, t));
    c = mix(c, hex("#D6762D"), smooth(0.62, 1, t) * 0.72);
    // soft belly/flank light from the table
    const bounce = clamp(1 - Math.hypot((x - 450) / 130, (y - 800) / 95)) * 0.18;
    c = mix(c, hex("#FFD08A"), bounce);
    return c;
  };
  paint(bodySDF, 220, 420, 545, 868, bodyCol, 1);

  // body tabby stripes
  const bodyStripes: [number, number, number, number, number, number, number, number][] = [
    [262, 566, 286, 572, 312, 576, 8.5, 3], [246, 624, 282, 634, 316, 634, 9.5, 3],
    [238, 686, 276, 698, 314, 696, 10.5, 3], [244, 746, 278, 756, 312, 753, 9.5, 3],
    [498, 566, 474, 572, 448, 576, 8.5, 3], [514, 624, 478, 634, 444, 634, 9.5, 3],
    [522, 686, 484, 698, 446, 696, 10.5, 3], [516, 746, 482, 756, 448, 753, 9.5, 3],
  ];
  for (const [ax, ay, cx, cy, bx, by, ra, rb] of bodyStripes) {
    const tube = makeTube(quadPts(ax, ay, cx, cy, bx, by, ra, rb, 10));
    paint((x, y) => Math.max(tubeEval(tube, x, y)[0], bodySDF(x, y) + 3), tube.x0 - 2, tube.y0 - 2, tube.x1 + 2, tube.y1 + 2, hex("#CC6423"), 0.78);
  }
  // ---------------- white bib ----------------
  paint(bibSDF, 300, 428, 462, 742, (x, y) => {
    const t = clamp((y - 440) / 275 * 0.6 + (460 - x) / 180 * 0.4);
    let c = mix(hex("#FFFDF6"), hex("#F5E4CC"), smooth(0.1, 1, t));
    const shade = clamp((x - 420) / 55) * 0.22 + clamp((y - 630) / 120) * 0.16;
    c = mix(c, hex("#E7CBA6"), shade);
    return c;
  }, 1);
  // fluffy chest strokes
  const fluff = [
    [[346, 548], [352, 562], [360, 568]], [[401, 535], [408, 550], [416, 558]], [[366, 612], [374, 626], [386, 632]],
    [[403, 594], [412, 606], [414, 618]], [[346, 636], [352, 648], [362, 654]], [[392, 664], [398, 674], [404, 678]],
    [[333, 590], [338, 602], [342, 608]], [[425, 574], [431, 584], [433, 594]],
  ];
  for (const [a, b, c] of fluff) paintTube(makeTube(quadPts(a[0], a[1], b[0], b[1], c[0], c[1], 2.2, 1.5, 6)), hex("#D8B88E"), 0.55);
  // shadow cast by the head onto the chest
  radial(380, 472, 86, 34, 0, hex("#9A5427"), 0.26, 0, 1.5);

  // ---------------- planted left foreleg ----------------
  paint(leftLegSDF, 270, 570, 382, 882, (x, y) => {
    const sockWave = 5 * Math.sin((x - 322) / 13);
    const sock = smooth(728 + sockWave, 756 + sockWave, y);
    let fur = mix(hex("#FFC06A"), hex("#E28535"), clamp((x - 296) / 74 * 0.35 + (y - 600) / 280 * 0.55));
    let white = mix(hex("#FFFCF4"), hex("#F0DEC4"), clamp((y - 765) / 110 * 0.6 + (x - 300) / 100 * 0.3));
    let c = mix(fur, white, sock);
    // gentle inner shading near leg edge
    const edge = clamp((Math.abs(x - 326) - 22) / 16);
    c = mix(c, mix(hex("#D17A35"), hex("#D9BFA0"), sock), edge * 0.28);
    return c;
  }, 1);
  radial(318, 833, 21, 8, -0.1, hex("#FFFFFF"), 0.42, 0, 1.5);
  // toe separations
  for (const tx of [310, 337]) {
    const tube = makeTube(quadPts(tx, 838, tx - (tx < 323 ? 1.5 : -1.5), 851, tx - (tx < 323 ? 0.5 : -0.5), 864, 2.2, 1.6, 6));
    paintTube(tube, hex("#8E6142"), 0.55);
  }
  // soft contact shadow under planted paw
  radial(324, 872, 46, 9, 0, hex("#6E4325"), 0.3, 0, 1.5);

  // ---------------- politely lifted right foreleg ----------------
  radial(440, 768, 48, 52, 0, hex("#9A5427"), 0.16, 0, 1.5);
  paint(rightLegSDF, 390, 570, 492, 814, (x, y) => {
    const sockWave = 5 * Math.sin((x - 436) / 12);
    const sock = smooth(680 + sockWave, 708 + sockWave, y);
    let fur = mix(hex("#FFC36D"), hex("#E58A38"), clamp((x - 400) / 76 * 0.4 + (y - 600) / 240 * 0.5));
    let white = mix(hex("#FFFDF5"), hex("#F1DFC6"), clamp((y - 710) / 100 * 0.55 + (x - 406) / 100 * 0.3));
    let c = mix(fur, white, sock);
    const edge = clamp((Math.abs(x - 437) - 24) / 14);
    c = mix(c, hex("#D9BFA0"), edge * sock * 0.3);
    return c;
  }, 1);
  // paw pad shadow, toe beans and heart pad
  const beans: [number, number, number, number, number][] = [
    [423, 744, 7.2, 8.8, -0.36], [435, 737, 7.8, 9.3, -0.12], [449, 738, 7.8, 9.3, 0.13], [461, 747, 7.1, 8.6, 0.38],
  ];
  paint((x, y) => sdEllipse(x, y, 441, 773, 16.5, 13, 0.12), 420, 756, 462, 790, hex("#D77B7B"), 0.75);
  for (const [bx, by, brx, bry, ba] of beans) {
    paint((x, y) => sdEllipse(x, y, bx, by + 1.5, brx, bry, ba), bx - 12, by - 13, bx + 12, by + 14, hex("#D77B7B"), 0.75);
  }
  for (const [bx, by, brx, bry, ba] of beans) {
    paint((x, y) => sdEllipse(x, y, bx, by, brx, bry, ba), bx - 11, by - 12, bx + 11, by + 12,
      (x, y) => mix(hex("#FFC0B8"), hex("#EE8E93"), clamp((x - bx + brx) / (2 * brx) * 0.45 + (y - by + bry) / (2 * bry) * 0.65)), 1);
    paint((x, y) => sdCircle(x, y, bx - brx * 0.25, by - bry * 0.35, brx * 0.28), bx - brx, by - bry, bx + brx, by + bry, hex("#FFF2EA"), 0.6);
  }
  paint((x, y) => sdEllipse(x, y, 441, 772, 15, 11.5, 0.12), 422, 757, 460, 787,
    (x, y) => mix(hex("#FFC0B8"), hex("#EC8B91"), clamp((x - 426) / 30 * 0.4 + (y - 760) / 24 * 0.66)), 1);
  paint((x, y) => sdEllipse(x, y, 436.5, 768, 5, 2.7, -0.2), 428, 762, 446, 774, hex("#FFF2EA"), 0.6);

  // ---------------- ears ----------------
  const earL: Pt[] = [[260, 290], [295, 172], [356, 236]];
  const earR: Pt[] = [[404, 236], [465, 172], [500, 290]];
  const earSDFs = [
    (x: number, y: number) => sdConvex(x, y, earL, 19),
    (x: number, y: number) => sdConvex(x, y, earR, 19),
  ];
  const earCol: ColFn = (x, y) => {
    const t = clamp((y - 148) / 155 * 0.35 + (380 - x) / 240 * 0.3 + 0.15);
    return mix(hex("#FFC470"), hex("#E28333"), t);
  };
  for (const s of earSDFs) paint(s, 230, 130, 540, 318, earCol, 1);
  const inL: Pt[] = [[284, 274], [299, 198], [339, 240]];
  const inR: Pt[] = [[421, 240], [461, 198], [476, 274]];
  const innerSDFs = [
    (x: number, y: number) => sdConvex(x, y, inL, 11),
    (x: number, y: number) => sdConvex(x, y, inR, 11),
  ];
  const innerCol: ColFn = (x, y) => mix(hex("#FBC1B4"), hex("#E88583"), clamp((y - 188) / 85 * 0.55 + (380 - x) / 260 * 0.22));
  for (const s of innerSDFs) paint(s, 265, 180, 495, 292, innerCol, 0.96);
  // inner ear shade + cream tufts
  radial(305, 252, 21, 19, 0, hex("#C9676C"), 0.3, 0, 1.5);
  radial(455, 252, 21, 19, 0, hex("#C9676C"), 0.3, 0, 1.5);
  const tufts: [number, number, number, number, number, number][] = [
    [300, 263, 304, 244, 309, 227], [315, 265, 320, 247, 322, 234], [330, 266, 333, 251, 334, 240],
    [460, 263, 456, 244, 451, 227], [445, 265, 440, 247, 438, 234], [430, 266, 427, 251, 426, 240],
  ];
  for (const [ax, ay, bx, by, cx2, cy2] of tufts) paintTube(makeTube(quadPts(ax, ay, bx, by, cx2, cy2, 4.2, 1.2, 7)), hex("#FFF0D6"), 0.92);

  // ---------------- head ----------------
  paint(headSDF, 218, 120, 545, 468, (x, y) => {
    const t = clamp((y - 230) / 255 * 0.62 + (505 - x) / 285 * 0.38);
    let c = mix(hex("#FFCE7B"), hex("#F39C44"), smooth(0.04, 0.7, t));
    c = mix(c, hex("#DD7D30"), smooth(0.6, 1, t) * 0.66);
    return c;
  }, 1);

  // tabby markings on forehead and cheeks (clipped to head)
  const headClip = (t: Tube): SDF => (x, y) => Math.max(tubeEval(t, x, y)[0], headSDF(x, y) + 2.2);
  const forehead: Tube[] = [
    makeTube([[380, 218, 9], [380, 242, 9], [380, 264, 7], [380, 285, 2.6]]),
    makeTube(quadPts(341, 222, 348, 248, 366, 272, 9.5, 2.6, 10)),
    makeTube(quadPts(419, 222, 412, 248, 394, 272, 9.5, 2.6, 10)),
    makeTube(quadPts(313, 233, 326, 248, 343, 266, 8.2, 2.2, 10)),
    makeTube(quadPts(447, 233, 434, 248, 417, 266, 8.2, 2.2, 10)),
  ];
  for (const t of forehead) paint(headClip(t), t.x0 - 2, t.y0 - 2, t.x1 + 2, t.y1 + 2, hex("#CF6722"), 0.86);
  const cheeks: Tube[] = [
    makeTube(quadPts(281, 351, 256, 346, 228, 341, 8.5, 2.2, 10)),
    makeTube(quadPts(277, 377, 248, 375, 217, 375, 9.5, 2.2, 10)),
    makeTube(quadPts(281, 403, 254, 410, 228, 415, 8.5, 2.2, 10)),
    makeTube(quadPts(479, 351, 504, 346, 532, 341, 8.5, 2.2, 10)),
    makeTube(quadPts(483, 377, 512, 375, 543, 375, 9.5, 2.2, 10)),
    makeTube(quadPts(479, 403, 506, 410, 532, 415, 8.5, 2.2, 10)),
  ];
  for (const t of cheeks) paint(headClip(t), t.x0 - 2, t.y0 - 2, t.x1 + 2, t.y1 + 2, hex("#CF6722"), 0.82);

  // rosy cheeks
  radial(286, 400, 29, 17, -0.12, hex("#FF786E"), 0.45, 0, 1.7);
  radial(474, 400, 29, 17, 0.12, hex("#FF786E"), 0.45, 0, 1.7);

  // ---------------- eyes ----------------
  for (const cx of [326, 434]) {
    const cy = 343;
    radial(cx, cy + 3, 51, 53, 0, hex("#A95322"), 0.22, 0, 1.6);
    paint((x, y) => sdEllipse(x, y, cx, cy, 45, 48), cx - 48, cy - 51, cx + 48, cy + 51,
      (x, y) => mix(hex("#4C2817"), hex("#2B160E"), clamp((y - cy + 48) / 96)), 1);
    paint((x, y) => sdEllipse(x, y, cx, cy + 0.5, 40.2, 43.2), cx - 44, cy - 45, cx + 44, cy + 46, (x, y) => {
      const t = clamp((y - (cy - 42)) / 86);
      let c = mix(hex("#EBD8BC"), hex("#FFFDF5"), smooth(0, 0.42, t));
      c = mix(c, hex("#F4E6D0"), smooth(0.8, 1, t) * 0.5);
      return c;
    }, 1);
    // iris
    const ix = cx + (cx < 380 ? 2 : -2), iy = cy + 1.5;
    paint((x, y) => sdCircle(x, y, ix, iy, 30), ix - 33, iy - 33, ix + 33, iy + 33, (x, y) => {
      const dx = x - ix, dy = y - iy, q = clamp(Math.hypot(dx, dy) / 30);
      const ang = Math.atan2(dy, dx);
      let c = mix(hex("#EDC35E"), hex("#6CC3A9"), smooth(0.05, 0.6, q));
      c = mix(c, hex("#2B7B78"), smooth(0.68, 1, q));
      // subtle radial iris fibres (deterministic, low contrast)
      const fibre = 0.5 + 0.5 * Math.cos(ang * 14 + 0.7);
      c = mix(c, hex("#B7E7CE"), smooth(0.25, 0.75, q) * (1 - smooth(0.75, 1, q)) * fibre * 0.22);
      // bright lower crescent
      const lower = smooth(0.15, 0.9, dy / 30) * (1 - smooth(0.55, 0.95, q));
      c = mix(c, hex("#F9E6A2"), lower * 0.3);
      return c;
    }, 1);
    // iris outer limbal ring
    paint((x, y) => Math.abs(sdCircle(x, y, ix, iy, 29.3)) - 1.5, ix - 33, iy - 33, ix + 33, iy + 33, hex("#1E5558"), 0.75);
    // pupil
    paint((x, y) => sdEllipse(x, y, ix, iy + 0.6, 14.6, 18.8), ix - 19, iy - 22, ix + 19, iy + 23,
      (x, y) => mix(hex("#2C1A15"), hex("#120C0B"), clamp((y - iy + 18) / 38)), 1);
    // glossy catchlights
    radial(ix - 8.5, iy - 10.5, 15, 15, 0, hex("#FFFFFF"), 0.28, 1, 1.6);
    paint((x, y) => sdCircle(x, y, ix - 8.5, iy - 10.5, 8.6), ix - 20, iy - 22, ix + 3, iy + 1, hex("#FFFFFF"), 0.98);
    paint((x, y) => sdCircle(x, y, ix + 10.2, iy + 10.6, 3.7), ix + 3, iy + 3, ix + 17, iy + 18, hex("#FFFFFF"), 0.86);
    paint((x, y) => sdCircle(x, y, ix + 2.5, iy - 15.2, 1.9), ix - 2, iy - 20, ix + 7, iy - 10, hex("#FFFFFF"), 0.72);
  }

  // raised innocent brows
  const brows = [
    cubicPts(298, 291, 307, 274, 329, 266, 349, 284, 4.6, 2.8, 12),
    cubicPts(462, 291, 453, 274, 431, 266, 411, 284, 4.6, 2.8, 12),
  ];
  for (const b of brows) paintTube(makeTube(b), hex("#BC6127"), 0.92);

  // ---------------- white muzzle ----------------
  const muzzleSDF: SDF = (x, y) => {
    let d = smin(sdEllipse(x, y, 353, 409, 46, 37), sdEllipse(x, y, 407, 409, 46, 37), 16);
    d = smin(d, sdEllipse(x, y, 380, 438, 41, 27), 16);
    return d;
  };
  paint(muzzleSDF, 300, 362, 460, 472, (x, y) => {
    const t = clamp((x - 312) / 140 * 0.35 + (y - 372) / 96 * 0.55);
    return mix(hex("#FFFEF8"), hex("#F2DFC6"), smooth(0.1, 1, t));
  }, 1);
  // soft muzzle side shading
  radial(346, 440, 26, 14, 0, hex("#D9BB96"), 0.26, 0, 1.6);
  radial(414, 440, 26, 14, 0, hex("#D9BB96"), 0.26, 0, 1.6);

  // freckles
  for (const [fx, fy] of [[337, 405], [346, 414], [339, 423], [423, 405], [414, 414], [421, 423]]) {
    paint((x, y) => sdCircle(x, y, fx, fy, 1.8), fx - 4, fy - 4, fx + 4, fy + 4, hex("#B47B57"), 0.48);
  }

  // nose
  radial(380, 410, 24, 8, 0, hex("#8F4B2A"), 0.3, 0, 1.5);
  paint((x, y) => sdConvex(x, y, [[364, 385], [396, 385], [380, 404]], 6), 354, 376, 406, 416, (x, y) => {
    return mix(hex("#FCA9A6"), hex("#E77A82"), clamp((y - 382) / 26 * 0.7 + (380 - x) / 60 * 0.3));
  }, 1);
  paint((x, y) => sdCircle(x, y, 373, 390, 3.2), 367, 384, 379, 396, hex("#FFE4DE"), 0.72);

  // closed, calm, faintly smug mouth
  const lip = hex("#562B1B");
  paintTube(makeTube([[380, 409, 2.7], [380, 417, 2.6], [380, 424, 2.5]]), lip, 0.96);
  paintTube(makeTube(cubicPts(380, 424, 374, 432, 361, 433, 352, 424, 2.7, 2.1, 12)), lip, 0.96);
  paintTube(makeTube(cubicPts(380, 424, 387, 432, 403, 433, 414, 421, 2.7, 2.1, 12)), lip, 0.96);
  paintTube(makeTube([[414, 421, 2.1], [418, 416, 1.5]]), lip, 0.95);
  paintTube(makeTube([[352, 424, 2.1], [350, 421, 1.5]]), lip, 0.95);
  // tiny shadow under lower lip
  radial(382, 437, 23, 7, 0, hex("#B49673"), 0.22, 0, 1.5);

  // ---------------- whiskers ----------------
  const whiskers: [number, number, number, number, number, number, number, number, number][] = [
    [302, 401, 258, 384, 204, 374, 156, 382, 2.0],
    [296, 412, 246, 408, 194, 408, 142, 417, 2.1],
    [302, 423, 258, 434, 212, 446, 164, 458, 2.0],
    [458, 401, 502, 384, 556, 374, 604, 382, 2.0],
    [464, 412, 514, 408, 566, 408, 618, 417, 2.1],
    [458, 423, 502, 434, 548, 446, 596, 458, 2.0],
  ];
  for (const [ax, ay, b1x, b1y, b2x, b2y, ex, ey, r] of whiskers) {
    const base = cubicPts(ax, ay, b1x, b1y, b2x, b2y, ex, ey, r, 0.7, 16);
    const shadow = base.map(([x, y, rr]) => [x, y + 1.6, rr + 1.5] as [number, number, number]);
    paintTube(makeTube(shadow), hex("#6B4126"), 0.2);
    paintTube(makeTube(base), hex("#FFFAEC"), 0.95);
  }
}

// ============================================================================
// SPILL, MUG, DRIPS
// ============================================================================
const MX = 718, MY = 792, MA = 10 * Math.PI / 180;
const mc = Math.cos(MA), ms = Math.sin(MA);
function toMug(x: number, y: number): Pt {
  const dx = x - MX, dy = y - MY;
  return [dx * mc + dy * ms, -dx * ms + dy * mc];
}
function fromMug(u: number, v: number): Pt {
  return [MX + u * mc - v * ms, MY + u * ms + v * mc];
}
const bodySdf: SDF = (x, y) => { const [u, v] = toMug(x, y); return sdBox(u, v, 0, 0, 92, 66, 27); };
const handleLocal: [number, number, number][] = [
  [20, -46, 16], [8, -78, 16.5], [-3, -108, 16.5], [8, -132, 16.5], [31, -142, 16.5],
  [53, -126, 16.5], [68, -96, 16], [73, -52, 15],
];
const handleTube = makeTube(handleLocal.map(([u, v, r]) => { const p = fromMug(u, v); return [p[0], p[1], r] as [number, number, number]; }));
const handleHiPts = [[2, -115], [13, -133], [34, -136], [52, -120], [63, -99]].map(([u, v]) => { const p = fromMug(u, v + 4); return [p[0], p[1], 3.3] as [number, number, number]; });
const handleHi = makeTube(handleHiPts);

const puddleBlob: SDF = (x, y) => {
  let d = sdEllipse(x, y, 642, 846, 96, 40, 0.03);
  d = smin(d, sdEllipse(x, y, 716, 837, 62, 36, -0.08), 26);
  d = smin(d, sdEllipse(x, y, 576, 839, 54, 20, 0.04), 24);
  d = smin(d, sdEllipse(x, y, 668, 873, 56, 25, 0.02), 22);
  d = smin(d, sdEllipse(x, y, 748, 861, 34, 22, 0.2), 20);
  d = smin(d, sdEllipse(x, y, 606, 816, 32, 26, 0.0), 20);
  return d;
};
const streamTube = makeTube([[690, 874, 9], [695, 898, 9], [697, 924, 10], [700, 948, 11], [701, 962, 10]]);
const puddleSDF: SDF = (x, y) => smin(puddleBlob(x, y), tubeEval(streamTube, x, y)[0], 16);
const coffeePuddleCol: ColFn = (x, y, d) => {
  const inner = smooth(0, 9, -d);
  let c = mix(hex("#C27C43"), hex("#6C3319"), smooth(0, 0.35, inner));
  c = mix(c, hex("#3D1A0E"), smooth(0.28, 0.8, inner));
  c = mix(c, hex("#2B120B"), smooth(0.72, 1, inner) * 0.7);
  const r1 = Math.exp(-Math.pow((x - 652) / 48, 2) - Math.pow((y - 832) / 24, 2));
  c = mix(c, hex("#B66B35"), r1 * 0.36);
  const r2 = Math.exp(-Math.pow((x - 724) / 58, 2) - Math.pow((y - 840) / 20, 2));
  c = mix(c, hex("#8C4A24"), r2 * 0.24);
  return c;
};

function drawCoffeeRing() {
  // translucent stain and full ring
  paint((x, y) => sdEllipse(x, y, 872, 887, 42, 11.5, -0.1), 824, 870, 922, 904, hex("#9C5B2E"), 0.08);
  paint((x, y) => Math.abs(sdEllipse(x, y, 872, 886, 45, 13, -0.1)) - 2.4, 820, 865, 924, 908, hex("#7B421F"), 0.42);
  paint((x, y) => Math.abs(sdEllipse(x, y, 873, 887, 49, 15.5, -0.1)) - 1.1, 816, 863, 930, 910, hex("#8E5027"), 0.18);
  // tiny outside droplets
  for (const [dx, dy, rx, ry] of [[816, 873, 5.2, 3.1], [845, 870, 2.8, 2.0], [531, 853, 4.2, 2.5]] as [number, number, number, number][]) {
    paint((x, y) => sdEllipse(x, y, dx, dy, rx, ry, -0.15), dx - 8, dy - 6, dx + 8, dy + 6, (x, y) => mix(hex("#7A3D1D"), hex("#3A190E"), clamp((y - dy + ry) / (2 * ry))), 0.9);
    paint((x, y) => sdEllipse(x, y, dx - rx * 0.28, dy - ry * 0.3, rx * 0.34, ry * 0.25, -0.15), dx - 6, dy - 5, dx + 2, dy + 2, hex("#F3C28F"), 0.55);
  }
}

function drawCatShadows() {
  softShadow(352, 864, 218, 40, 0.015, 0.33);
  softShadow(330, 858, 236, 46, 0.03, 0.16);
  softShadow(350, 904, 160, 18, 0.02, 0.24);
  softShadow(276, 912, 60, 14, 0, 0.2);
}

function drawMugSpill() {
  // ground shadow for the mug
  softShadow(674, 844, 156, 34, 0.14, 0.25);
  softShadow(716, 842, 96, 19, 0.16, 0.34);
  drawCoffeeRing();

  // puddle (table part)
  softShadow(654, 854, 130, 45, 0.02, 0.22);
  const puddleTable: SDF = (x, y) => Math.max(puddleSDF(x, y), y - 947.5);
  paint(puddleTable, 505, 772, 800, 952, coffeePuddleCol, 1);
  // glossy highlights clipped inside the puddle
  const clipP = (s: SDF): SDF => (x, y) => Math.max(s(x, y), puddleSDF(x, y) + 5.5);
  paint(clipP((x, y) => sdEllipse(x, y, 636, 831, 38, 5.5, -0.06)), 590, 818, 684, 844, hex("#E9AA6C"), 0.36);
  paint(clipP((x, y) => sdEllipse(x, y, 628, 830, 20, 2.2, -0.06)), 602, 822, 654, 838, hex("#FFD9A3"), 0.5);
  paint(clipP((x, y) => sdEllipse(x, y, 729, 830, 21, 4, -0.16)), 702, 818, 756, 842, hex("#E2A165"), 0.34);
  paint(clipP((x, y) => sdEllipse(x, y, 668, 877, 28, 4, 0.04)), 634, 864, 702, 890, hex("#C8814A"), 0.28);
  paint(clipP((x, y) => Math.abs(sdEllipse(x, y, 654, 850, 17, 4.5, 0.05)) - 1.1), 632, 840, 676, 860, hex("#D99659"), 0.3);
  const shl = makeTube([[694, 898, 2.3], [696, 916, 2.2], [698, 934, 2.0]]);
  paint((x, y) => Math.max(tubeEval(shl, x, y)[0], puddleSDF(x, y) + 5.5), 686, 890, 706, 942, hex("#E3A66A"), 0.44);

  // ---------------- handle ----------------
  paint((x, y) => tubeEval(handleTube, x, y)[0] - 2.2, 672, 622, 812, 760, hex("#103F49"), 0.55);
  paint((x, y) => tubeEval(handleTube, x, y)[0], 676, 624, 808, 754, (x, y) => {
    const [u, v] = toMug(x, y);
    const t = clamp((v + 146) / 102);
    let c = mix(hex("#8FE0D4"), hex("#2F8D92"), smooth(0.0, 0.62, t));
    c = mix(c, hex("#1A636D"), smooth(0.55, 1, t) * 0.75);
    // a little side light
    c = mix(c, hex("#BFF3E9"), clamp(1 - Math.abs(u - 24) / 34) * 0.16);
    return c;
  }, 1);
  paint((x, y) => tubeEval(handleHi, x, y)[0], 690, 632, 806, 720, hex("#D9FAF2"), 0.58);

  // ---------------- mug body ----------------
  radial(710, 846, 116, 18, 0.16, hex("#28130D"), 0.36, 0, 1.7);
  paint((x, y) => bodySdf(x, y) - 2.4, 580, 690, 850, 878, hex("#0F3E48"), 0.5);
  paint(bodySdf, 584, 690, 860, 876, (x, y) => {
    const [u, v] = toMug(x, y);
    const tv = clamp((v + 66) / 132);
    let c = mix(hex("#8ADDD1"), hex("#329DA1"), smooth(0.0, 0.55, tv));
    c = mix(c, hex("#17636F"), smooth(0.5, 1, tv));
    // broad cylindrical sheen
    c = mix(c, hex("#BDF2E9"), Math.exp(-Math.pow((v + 41) / 15, 2)) * 0.44);
    // warm bounce from the table near the bottom
    c = mix(c, hex("#378F89"), smooth(0.84, 1, tv) * 0.5);
    // cream stripes
    const band = smooth(23.4, 24.7, u) * (1 - smooth(52.3, 53.6, u));
    const band2 = smooth(59.2, 60.3, u) * (1 - smooth(63.8, 64.9, u));
    const cream = mix(hex("#FFF7E3"), hex("#E7C795"), smooth(0.12, 0.94, tv));
    c = mix(c, cream, Math.max(band, band2 * 0.95));
    // fine warm edging around the wide stripe
    const edge = (Math.exp(-Math.pow((u - 23.1) / 0.9, 2)) + Math.exp(-Math.pow((u - 53.9) / 0.9, 2)));
    c = mix(c, hex("#D6A15E"), clamp(edge) * 0.38);
    // little cream paw-print decal
    const paw = Math.min(
      sdCircle(u, v, -27, 5, 10.2), sdCircle(u, v, -39, -6, 4.5), sdCircle(u, v, -31, -13.5, 4.8),
      sdCircle(u, v, -21, -13.5, 4.8), sdCircle(u, v, -14, -5.5, 4.4),
    );
    const decal = clamp(0.5 - paw) * 0.94;
    c = mix(c, mix(hex("#FFF5DF"), hex("#ECD0A1"), tv * 0.55), decal);
    // soft darkening toward the base end
    c = mix(c, hex("#155663"), smooth(72, 94, u) * 0.28);
    return c;
  }, 1);

  // crisp glossy highlights on the ceramic, clipped to the body
  const clipBody = (s: SDF): SDF => (x, y) => Math.max(s(x, y), bodySdf(x, y) + 2.6);
  paint(clipBody((x, y) => { const [u, v] = toMug(x, y); return sdSeg(u, v, -64, -43, 4, -43, 4.3, 2.7); }), 632, 716, 734, 772, hex("#F5FFFB"), 0.72);
  paint(clipBody((x, y) => { const [u, v] = toMug(x, y); return sdSeg(u, v, -74, -29, -60, -29, 2.4, 1.7); }), 636, 726, 672, 752, hex("#F5FFFB"), 0.46);
  paint(clipBody((x, y) => { const [u, v] = toMug(x, y); return sdSeg(u, v, -58, 57, -8, 57, 2.5, 1.8); }), 650, 824, 720, 860, hex("#B8ECE0"), 0.3);

  // ---------------- mouth & coffee ----------------
  const mouthOuter: SDF = (x, y) => { const [u, v] = toMug(x, y); return sdEllipse(u, v, -92, 0, 27, 63); };
  const mouthInner: SDF = (x, y) => { const [u, v] = toMug(x, y); return sdEllipse(u, v, -94, 0, 19.2, 54.5); };
  paint((x, y) => mouthOuter(x, y) - 2.2, 584, 698, 656, 858, hex("#0F3E48"), 0.6);
  paint(mouthOuter, 590, 702, 652, 854, (x, y) => {
    const [u, v] = toMug(x, y);
    const tv = clamp((v + 63) / 126);
    let c = mix(hex("#E9FBF3"), hex("#7FCEC4"), smooth(0.0, 0.5, tv));
    c = mix(c, hex("#267C83"), smooth(0.45, 1, tv));
    return c;
  }, 1);
  paint(mouthInner, 598, 712, 646, 846, (x, y) => {
    const [u, v] = toMug(x, y);
    const q = clamp(Math.hypot((u + 94) / 19.2, v / 54.5));
    let c = mix(hex("#7B3D1C"), hex("#2D130C"), smooth(0.1, 0.75, q));
    c = mix(c, hex("#1E0C09"), smooth(0.72, 1, q) * 0.65);
    return c;
  }, 1);
  // reflections on the coffee inside the mouth
  const clipMouth = (s: SDF): SDF => (x, y) => Math.max(s(x, y), mouthInner(x, y) + 1.8);
  paint(clipMouth((x, y) => { const [u, v] = toMug(x, y); return sdEllipse(u, v, -95, 23, 7.5, 19); }), 598, 770, 632, 842, hex("#B86F3A"), 0.55);
  paint(clipMouth((x, y) => { const [u, v] = toMug(x, y); return sdEllipse(u, v, -95.5, 35, 3.1, 9.5); }), 600, 796, 626, 842, hex("#F1BB82"), 0.65);
  // glossy rim arc
  const arcPts: [number, number, number][] = [];
  for (let i = 0; i <= 16; i++) {
    const a = lerp(Math.PI * 1.08, Math.PI * 1.9, i / 16);
    const p = fromMug(-92 + Math.cos(a) * 22.2, Math.sin(a) * 58);
    arcPts.push([p[0], p[1], lerp(1.4, 2.6, Math.sin(Math.PI * i / 16))]);
  }
  paintTube(makeTube(arcPts), hex("#F7FFFB"), 0.72);
  radial(604, 792, 18, 42, 0.2, hex("#D9FFF5"), 0.12, 1, 1.6);

  // coffee trickling from the mouth into the puddle
  const bridge = makeTube([[613, 827, 6.5], [607, 837, 8.5], [614, 847, 10.5], [634, 852, 12]]);
  paint((x, y) => Math.max(tubeEval(bridge, x, y)[0], 805 - y), 592, 816, 652, 870, coffeePuddleCol, 1);
  paintTube(makeTube([[608, 834, 2.2], [604, 838, 2.0], [613, 844, 1.6]]), hex("#D18C55"), 0.5);

  // ---------------- flow over the table edge + hanging drip ----------------
  const flowTube = makeTube([[699, 942, 10.5], [700, 955, 10], [702, 969, 8.6], [703, 983, 5.6], [703.5, 998, 4.6], [704, 1005, 5.2]]);
  const dripSdf: SDF = (x, y) => smin(tubeEval(flowTube, x, y)[0], sdCircle(x, y, 704, 1008, 10.6), 10);
  const dripCol: ColFn = (x, y, d) => {
    const inner = smooth(0, 6.5, -d);
    let c = mix(hex("#C9854E"), hex("#6A331A"), smooth(0, 0.35, inner));
    c = mix(c, hex("#38180E"), smooth(0.25, 0.85, inner));
    c = mix(c, hex("#24100B"), smooth(982, 1018, y) * 0.35);
    return c;
  };
  paint(dripSdf, 684, 930, 724, 1024, dripCol, 1);
  paint((x, y) => Math.max(tubeEval(makeTube([[698, 950, 2.2], [699, 972, 2.0], [701, 986, 1.6]]), x, y)[0], dripSdf(x, y) + 3), 690, 942, 710, 994, hex("#F0B77C"), 0.55);
  paint((x, y) => sdEllipse(x, y, 700.2, 1004.5, 2.5, 4.2, 0.1), 694, 996, 707, 1012, hex("#FFE1B8"), 0.68);
  // detached falling drop
  paint((x, y) => sdCircle(x, y, 705, 1020, 4.2), 698, 1013, 712, 1024, (x, y) => {
    const q = clamp(Math.hypot(x - 705, y - 1020) / 4.2);
    return mix(hex("#3A190E"), hex("#8B4722"), smooth(0.45, 1, q));
  }, 1);
  paint((x, y) => sdCircle(x, y, 703.5, 1018.4, 1.25), 701, 1016, 706, 1021, hex("#FFE3BE"), 0.7);

  // ---------------- flying droplets ----------------
  drawDroplet(592, 709, 7.6, 574, 681);
  drawDroplet(583, 803, 4.6, 574, 784);
  drawDroplet(838, 823, 4.2, 852, 810);
  drawDroplet(563, 774, 3.0, 556, 761);
}

function drawDroplet(cx: number, cy: number, r: number, tx: number, ty: number) {
  const mx = lerp(cx, tx, 0.45), my = lerp(cy, ty, 0.45);
  const tip = makeTube([[cx, cy, r], [mx, my, r * 0.52], [tx, ty, r * 0.16]]);
  const sdf: SDF = (x, y) => smin(tubeEval(tip, x, y)[0], sdCircle(x, y, cx, cy, r), r * 0.75);
  paint(sdf, Math.min(cx, tx) - r - 3, Math.min(cy, ty) - r - 3, Math.max(cx, tx) + r + 3, Math.max(cy, ty) + r + 3, (x, y, d) => {
    const inner = smooth(0, r * 0.62, -d);
    let c = mix(hex("#9B5327"), hex("#482011"), smooth(0, 0.5, inner));
    c = mix(c, hex("#28110C"), smooth(0.45, 1, inner) * 0.7);
    return c;
  }, 1);
  paint((x, y) => sdEllipse(x, y, cx - r * 0.28, cy - r * 0.3, r * 0.3, r * 0.2, -0.6), cx - r, cy - r, cx + r, cy + r, hex("#FFE1B8"), 0.68);
}

// ============================================================================
// LIGHT, DUST, FINISH, PNG
// ============================================================================
function beam(x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, col: RGB, a0: number) {
  const dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy), ux = dx / L, uy = dy / L;
  const nx = -uy, ny = ux;
  const m = Math.max(w0, w1) + 4;
  const ix0 = Math.max(0, Math.floor(Math.min(x0, x1) - m)), ix1 = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + m));
  const iy0 = Math.max(0, Math.floor(Math.min(y0, y1) - m)), iy1 = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + m));
  for (let py = iy0; py <= iy1; py++) for (let px = ix0; px <= ix1; px++) {
    const x = px + 0.5 - x0, y = py + 0.5 - y0;
    const t = (x * ux + y * uy) / L;
    if (t < -0.02 || t > 1.02) continue;
    const s = x * nx + y * ny;
    const w = lerp(w0, w1, clamp(t));
    if (Math.abs(s) > w) continue;
    const edge = 1 - smooth(w * 0.42, w, Math.abs(s));
    const fade = smooth(0, 0.07, t) * (1 - smooth(0.5, 1, t));
    const a = a0 * edge * fade;
    if (a > 0.001) blend(px, py, col, a, 1);
  }
}
function drawLightAndFinish() {
  // gentle window bloom
  radial(800, 210, 370, 330, 0, hex("#FFF1C2"), 0.22, 1, 1.7);
  // diagonal morning sunbeams
  beam(764, 120, 130, 738, 34, 118, hex("#FFF0BE"), 0.115);
  beam(838, 176, 318, 990, 44, 152, hex("#FFF2C6"), 0.095);
  beam(704, 158, 56, 694, 28, 92, hex("#FFEEC0"), 0.085);
  beam(886, 238, 566, 1010, 26, 86, hex("#FFF6D6"), 0.1);
  beam(792, 138, 438, 922, 20, 64, hex("#FFF7DA"), 0.075);

  // dust motes drifting in the light
  const motes: [number, number, number, number][] = [
    [724, 300, 2.1, 0.5], [688, 360, 1.5, 0.42], [640, 284, 2.6, 0.34], [604, 430, 1.8, 0.46],
    [566, 326, 1.3, 0.4], [538, 478, 2.5, 0.32], [498, 262, 1.7, 0.38], [462, 538, 1.5, 0.42],
    [612, 532, 2.3, 0.36], [580, 588, 1.4, 0.46], [704, 478, 1.8, 0.36], [668, 556, 2.8, 0.25],
    [804, 446, 1.6, 0.38], [858, 394, 2.4, 0.28], [898, 280, 1.5, 0.34], [920, 528, 2.0, 0.3],
    [966, 610, 1.4, 0.34], [428, 680, 2.0, 0.34], [336, 694, 1.5, 0.4], [270, 626, 2.6, 0.26],
    [214, 552, 1.7, 0.34], [176, 472, 1.3, 0.34], [118, 588, 2.2, 0.26], [80, 670, 1.5, 0.3],
    [556, 732, 2.2, 0.26], [608, 674, 1.4, 0.34], [676, 612, 2.6, 0.22], [742, 604, 1.5, 0.3],
    [862, 648, 2.0, 0.24], [924, 724, 1.3, 0.28], [494, 420, 1.2, 0.36], [390, 596, 1.4, 0.28],
    [906, 344, 2.6, 0.24], [616, 214, 1.4, 0.32],
  ];
  for (const [mx, my, mr, ma] of motes) {
    radial(mx, my, mr * 4.8, mr * 4.8, 0, hex("#FFF2C2"), ma * 0.46, 1, 1.6);
    paint((x, y) => sdCircle(x, y, mx, my, mr * 0.72), mx - mr * 2.5, my - mr * 2.5, mx + mr * 2.5, my + mr * 2.5, hex("#FFF9E4"), Math.min(0.9, ma * 1.3), 1);
  }

  // soft warm vignette
  for (let py = 0; py < H; py++) for (let px = 0; px < W; px++) {
    const x = px + 0.5, y = py + 0.5;
    const q = Math.hypot((x - 512) / 570, (y - 492) / 570);
    const v = smooth(0.58, 1.12, q) * 0.34;
    if (v > 0.002) {
      const i = (py * W + px) * 3;
      const c = hex("#4A2C1B");
      fb[i] *= 1 - v + c[0] * v; fb[i + 1] *= 1 - v + c[1] * v; fb[i + 2] *= 1 - v + c[2] * v;
    }
  }
}

// ---------- PNG encoding ----------
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(buf: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array) {
  const b = Buffer.alloc(12 + data.length);
  b.writeUInt32BE(data.length, 0);
  b.write(type, 4, 4, "ascii");
  Buffer.from(data).copy(b, 8);
  const crc = crc32(b.subarray(4, 8 + data.length));
  b.writeUInt32BE(crc, 8 + data.length);
  return b;
}
function encodePNG() {
  const stride = W * 3 + 1;
  const raw = Buffer.alloc(stride * H);
  for (let y = 0; y < H; y++) {
    const ro = y * stride;
    raw[ro] = 1; // Sub filter
    let pr = 0, pg = 0, pb = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3;
      const r = Math.round(clamp(fb[i]) * 255), g = Math.round(clamp(fb[i + 1]) * 255), b = Math.round(clamp(fb[i + 2]) * 255);
      raw[ro + 1 + x * 3] = (r - pr) & 255;
      raw[ro + 2 + x * 3] = (g - pg) & 255;
      raw[ro + 3 + x * 3] = (b - pb) & 255;
      pr = r; pg = g; pb = b;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}

// ============================================================================
// COMPOSE & WRITE
// ============================================================================
drawBackground();
drawTable();
drawCatShadows();
drawCat();
drawMugSpill();
drawLightAndFinish();

const outPath = process.platform === "win32" ? "C:\\output\\entry.png" : "/output/entry.png";
fs.mkdirSync(path.dirname(outPath), { recursive: true });
const png = encodePNG();
fs.writeFileSync(outPath, png);
console.log(`wrote ${outPath} (${png.length} bytes)`);
