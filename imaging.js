/* Lipi v2 pure image maths. No DOM: used by the worker and by tests.
   Conventions: normalised points are [y, x] in 0-1000 (Gemini's convention);
   pixel points are [x, y]. Quads are ordered TL, TR, BR, BL of the upright page. */

/* ---------- rotation (clockwise degrees) ---------- */
export const normDeg = d => ((Math.round(d / 90) * 90) % 360 + 360) % 360;
export function rotPoint([y, x], deg){
  deg = normDeg(deg);
  if (deg === 90) return [x, 1000 - y];
  if (deg === 180) return [1000 - y, 1000 - x];
  if (deg === 270) return [1000 - x, y];
  return [y, x];
}
export function rotBox(b, deg){
  deg = normDeg(deg); const [y0, x0, y1, x1] = b;
  if (deg === 90) return [x0, 1000 - y1, x1, 1000 - y0];
  if (deg === 180) return [1000 - y1, 1000 - x1, 1000 - y0, 1000 - x0];
  if (deg === 270) return [1000 - x1, y0, 1000 - x0, y1];
  return [y0, x0, y1, x1];
}
export const rotQuad = (q, deg) => q.map(p => rotPoint(p, deg));

/* Put 4 [y,x] points in TL, TR, BR, BL order (upright page). */
export function orderQuad(q){
  const pts = q.map(p => [+p[0], +p[1]]);
  const by = f => pts.reduce((a, b) => f(b) > f(a) ? b : a);
  const tl = by(p => -(p[0] + p[1])), br = by(p => p[0] + p[1]);
  const rest = pts.filter(p => p !== tl && p !== br);
  if (rest.length !== 2) return pts;
  const [a, b] = rest; // TR has the larger x - y
  return (a[1] - a[0]) > (b[1] - b[0]) ? [tl, a, br, b] : [tl, b, br, a];
}
export const FULL_QUAD = [[0, 0], [0, 1000], [1000, 1000], [1000, 0]];
export function quadArea(q){ // shoelace, in normalised units
  let s = 0; for (let i = 0; i < 4; i++) { const [y1, x1] = q[i], [y2, x2] = q[(i + 1) % 4]; s += x1 * y2 - x2 * y1; }
  return Math.abs(s) / 2;
}

/* ---------- homography ---------- */
/* H (9 numbers, h8 = 1) mapping from[i] -> to[i]; points are [x, y]. */
export function solveH(from, to){
  const A = [], bv = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]); bv.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]); bv.push(v);
  }
  const n = 8; // Gaussian elimination with partial pivoting
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) throw new Error('degenerate quad');
    [A[c], A[p]] = [A[p], A[c]]; [bv[c], bv[p]] = [bv[p], bv[c]];
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; if (!f) continue; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; bv[r] -= f * bv[c]; }
  }
  const h = new Array(8);
  for (let r = n - 1; r >= 0; r--) { let s = bv[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * h[k]; h[r] = s / A[r][r]; }
  return [...h, 1];
}
export function applyH(H, x, y){ const w = H[6] * x + H[7] * y + H[8]; return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w]; }

/* Output size of a pixel quad ([x,y] TL TR BR BL): mean opposite edges, capped. */
export function quadSize(qp, cap = 3200){
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let w = (d(qp[0], qp[1]) + d(qp[3], qp[2])) / 2, h = (d(qp[0], qp[3]) + d(qp[1], qp[2])) / 2;
  const s = Math.min(1, cap / Math.max(w, h));
  return [Math.max(8, Math.round(w * s)), Math.max(8, Math.round(h * s))];
}
export const quadToPx = (q, W, H) => q.map(([y, x]) => [x / 1000 * W, y / 1000 * H]);

/* Perspective-correct: src ImageData, pixel quad -> new ImageData W x H (bilinear). */
export function warp(src, qp, W, H){
  const Hm = solveH([[0, 0], [W, 0], [W, H], [0, H]], qp);
  const out = new ImageData(W, H), o = out.data, s = src.data, sw = src.width, sh = src.height;
  const [h0, h1, h2, h3, h4, h5, h6, h7, h8] = Hm;
  for (let y = 0; y < H; y++) {
    const yc = y + 0.5;
    for (let x = 0; x < W; x++) {
      const xc = x + 0.5, w = h6 * xc + h7 * yc + h8;
      let u = (h0 * xc + h1 * yc + h2) / w - 0.5, v = (h3 * xc + h4 * yc + h5) / w - 0.5;
      if (u < 0) u = 0; else if (u > sw - 1) u = sw - 1;
      if (v < 0) v = 0; else if (v > sh - 1) v = sh - 1;
      const x0 = u | 0, y0 = v | 0, x1 = x0 < sw - 1 ? x0 + 1 : x0, y1 = y0 < sh - 1 ? y0 + 1 : y0;
      const fx = u - x0, fy = v - y0;
      const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4, oi = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = s[i00 + c] + (s[i10 + c] - s[i00 + c]) * fx, bot = s[i01 + c] + (s[i11 + c] - s[i01 + c]) * fx;
        o[oi + c] = top + (bot - top) * fy;
      }
      o[oi + 3] = 255;
    }
  }
  return out;
}

/* Map a box on the rotated photo (normalised) into page coordinates (normalised)
   through the inverse homography; returns the clipped bounding box or null. */
export function boxToPage(box, qp, photoW, photoH, pageW, pageH){
  const Hinv = solveH(qp, [[0, 0], [pageW, 0], [pageW, pageH], [0, pageH]]);
  const [y0, x0, y1, x1] = box;
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => applyH(Hinv, x / 1000 * photoW, y / 1000 * photoH));
  const xs = pts.map(p => p[0] / pageW * 1000), ys = pts.map(p => p[1] / pageH * 1000);
  const b = [Math.max(0, Math.min(...ys)), Math.max(0, Math.min(...xs)), Math.min(1000, Math.max(...ys)), Math.min(1000, Math.max(...xs))];
  return (b[2] - b[0] > 30 && b[3] - b[1] > 30) ? b.map(Math.round) : null;
}

/* [E] zoom tiles: boxes (normalised, upright page) with labels; at most 6. */
export function tileBoxes(columns, dense){
  const cols = (columns || []).filter(Boolean);
  const out = [];
  if (cols.length >= 2) {
    const halves = cols.length * 2 <= 6;
    cols.slice(0, 6).forEach((c, i) => {
      const [y0, x0, y1, x1] = c;
      if (halves && y1 - y0 > 350) {
        const mid = (y0 + y1) / 2, ov = (y1 - y0) * 0.05;
        out.push({box: [y0, x0, Math.min(y1, mid + ov), x1], label: `column ${i + 1} (top half)`});
        out.push({box: [Math.max(y0, mid - ov), x0, y1, x1], label: `column ${i + 1} (bottom half)`});
      } else out.push({box: c, label: `column ${i + 1}`});
    });
  } else if (dense) {
    [[0, 400], [300, 700], [600, 1000]].forEach(([a, b], i) => out.push({box: [a, 0, b, 1000], label: `band ${i + 1} of 3 (top to bottom)`}));
  }
  return out.slice(0, 6);
}

/* ---------- [A] quality (greyscale, <=1000 px) ---------- */
export const QUALITY = {
  DARK_P95: 130,     // 95th-percentile luminance below this: "andheri" (bright text on a dark slide still passes)
  BLUR_LAPVAR: 150, // variance of the 3x3 Laplacian below this: "dhundhli"
};
export function quality(img){
  const {width: W, height: H, data: d} = img, n = W * H, g = new Float32Array(n), hist = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; g[i] = v; sum += v; hist[v | 0]++; }
  let acc = 0, p95 = 255; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.95) { p95 = v; break; } }
  let ls = 0, ls2 = 0, m = 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
    const i = y * W + x, l = g[i - W] + g[i + W] + g[i - 1] + g[i + 1] - 4 * g[i];
    ls += l; ls2 += l * l; m++;
  }
  const lapVar = m ? ls2 / m - (ls / m) ** 2 : 0;
  const mean = sum / n;
  return {mean: Math.round(mean), p95, lapVar: Math.round(lapVar), dark: p95 < QUALITY.DARK_P95, blurry: lapVar < QUALITY.BLUR_LAPVAR};
}

/* ---------- [D] enhancement ---------- */
/* Background (paper colour) per channel on a coarse grid: in each block take the mean
   of its brightest pixels, spread with a 3x3 max filter (so blocks full of ink still
   see paper), then smooth. Returns {grid, gw, gh, bs}. */
function background(img){
  const {width: W, height: H, data: d} = img;
  const bs = Math.max(8, Math.round(Math.max(W, H) / 48)), gw = Math.ceil(W / bs), gh = Math.ceil(H / bs);
  let grid = new Float32Array(gw * gh * 3);
  const lum = [];
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    lum.length = 0;
    const ys = by * bs, xs = bx * bs, ye = Math.min(H, ys + bs), xe = Math.min(W, xs + bs);
    for (let y = ys; y < ye; y += 2) for (let x = xs; x < xe; x += 2) { const i = (y * W + x) * 4; lum.push((d[i] * 3 + d[i + 1] * 6 + d[i + 2]) * 1e8 + i); }
    lum.sort((a, b) => a - b);
    const from = Math.floor(lum.length * 0.85); let r = 0, g = 0, b = 0, c = 0;
    for (let k = from; k < lum.length; k++) { const i = lum[k] % 1e8; r += d[i]; g += d[i + 1]; b += d[i + 2]; c++; }
    const o = (by * gw + bx) * 3; grid[o] = r / c; grid[o + 1] = g / c; grid[o + 2] = b / c;
  }
  const filt = (src, fn, rad) => { const out = new Float32Array(src.length);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < 3; c++) {
      let acc = fn === 'max' ? 0 : 0, k = 0;
      for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
        const yy = Math.min(gh - 1, Math.max(0, y + dy)), xx = Math.min(gw - 1, Math.max(0, x + dx)), v = src[(yy * gw + xx) * 3 + c];
        if (fn === 'max') { if (v > acc) acc = v; } else { acc += v; k++; }
      }
      out[(y * gw + x) * 3 + c] = fn === 'max' ? acc : acc / k;
    }
    return out; };
  grid = filt(grid, 'max', 1);
  /* Floor: a large dark area (black screen border, dark banner) is not "paper in shadow".
     Never let the background estimate fall below 45 % of normal paper brightness,
     otherwise dividing by it would turn that dark area white. */
  const cl = i => 0.299 * grid[i * 3] + 0.587 * grid[i * 3 + 1] + 0.114 * grid[i * 3 + 2];
  const ls = Array.from({length: gw * gh}, (_, i) => cl(i)).sort((a, b) => a - b), floor = 0.45 * ls[Math.floor(ls.length * 0.9)];
  for (let i = 0; i < gw * gh; i++) { const l = cl(i); if (l < floor) { if (l < 1) grid[i * 3] = grid[i * 3 + 1] = grid[i * 3 + 2] = floor; else for (let c = 0; c < 3; c++) grid[i * 3 + c] *= floor / l; } }
  grid = filt(grid, 'mean', 2); grid = filt(grid, 'mean', 2);
  return {grid, gw, gh, bs};
}

/* How uneven / dim the lighting is: used by "auto" to skip pages that are already fine. */
export function lightingStats(img){
  const {grid, gw, gh} = background(img), L = [];
  for (let i = 0; i < gw * gh; i++) L.push(0.299 * grid[i * 3] + 0.587 * grid[i * 3 + 1] + 0.114 * grid[i * 3 + 2]);
  L.sort((a, b) => a - b);
  const p10 = L[Math.floor(L.length * 0.1)], p90 = L[Math.floor(L.length * 0.9)];
  return {p10: Math.round(p10), p90: Math.round(p90), even: p90 > 175 && p10 / p90 > 0.8};
}

/* Flatten lighting per channel, then stretch each channel between its 0.5 and 99.5
   percentiles. Keeps ink colour (red, blue, purple pens) and darkens faint pencil.
   Modifies img in place and returns it. */
export function enhance(img){
  const {width: W, height: H, data: d} = img, {grid, gw, gh, bs} = background(img);
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  for (let y = 0; y < H; y++) {
    let gy = (y + 0.5) / bs - 0.5; gy = Math.max(0, Math.min(gh - 1, gy)); const y0 = gy | 0, y1 = Math.min(gh - 1, y0 + 1), fy = gy - y0;
    for (let x = 0; x < W; x++) {
      let gx = (x + 0.5) / bs - 0.5; gx = Math.max(0, Math.min(gw - 1, gx)); const x0 = gx | 0, x1 = Math.min(gw - 1, x0 + 1), fx = gx - x0;
      const i = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) {
        const a = grid[(y0 * gw + x0) * 3 + c], b = grid[(y0 * gw + x1) * 3 + c], e = grid[(y1 * gw + x0) * 3 + c], f = grid[(y1 * gw + x1) * 3 + c];
        const bg = (a + (b - a) * fx) * (1 - fy) + (e + (f - e) * fx) * fy;
        const v = Math.min(255, 255 * d[i + c] / Math.max(8, bg));
        d[i + c] = v; hist[c][d[i + c]]++;
      }
    }
  }
  const n = W * H, lo = [0, 0, 0], hi = [255, 255, 255];
  for (let c = 0; c < 3; c++) {
    let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[c][v]; if (acc >= n * 0.005) { lo[c] = v; break; } }
    acc = 0; for (let v = 255; v >= 0; v--) { acc += hist[c][v]; if (acc >= n * 0.005) { hi[c] = v; break; } }
    if (hi[c] - lo[c] < 40) { lo[c] = 0; hi[c] = 255; }
  }
  const lut = [0, 1, 2].map(c => { const t = new Uint8ClampedArray(256); for (let v = 0; v < 256; v++) t[v] = (v - lo[c]) * 255 / (hi[c] - lo[c]); return t; });
  for (let i = 0; i < n * 4; i += 4) { d[i] = lut[0][d[i]]; d[i + 1] = lut[1][d[i + 1]]; d[i + 2] = lut[2][d[i + 2]]; }
  return img;
}
