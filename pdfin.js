/* Lipi [M] PDF input: loading PDF.js (vendored, same-origin worker), reading a PDF in ranges
   (no size limit), deciding each page's mode, building Markdown from a good text layer,
   finding figure boxes in the operator list, and rendering pages or regions.
   Pure helpers (buildMarkdown, textChecks, clusterBoxes) are exported for tests. */
const VERSION = '6.5.438';
let lib = null, base = '';
export async function pdfLib(){
  if (lib) return lib;
  base = new URL(`vendor/pdfjs-${VERSION}/`, document.baseURI).href;
  lib = await import(base + 'pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  return lib;
}

export class PdfError extends Error { constructor(msg, code){ super(msg); this.code = code; } }

/* Open a PDF Blob/File without reading it whole: PDF.js asks for byte ranges and we answer
   from blob.slice(). askPassword(wrong) -> Promise<string|null> (null = cancel). */
export async function openPdf(blob, {password, askPassword} = {}){
  const L = await pdfLib();
  class SliceTransport extends L.PDFDataRangeTransport {
    requestDataRange(begin, end){
      blob.slice(begin, end).arrayBuffer().then(b => this.onDataRange(begin, new Uint8Array(b)), e => console.warn('PDF range read failed', e));
    }
  }
  const range = new SliceTransport(blob.size, null);
  const task = L.getDocument({range, length: blob.size, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 20,
    cMapUrl: base + 'cmaps/', cMapPacked: true, standardFontDataUrl: base + 'standard_fonts/', wasmUrl: base + 'wasm/', iccUrl: base + 'iccs/',
    password: password || undefined, isEvalSupported: false, enableXfa: false, enableScripting: false});
  let used = password || null, cancelled = false;
  task.onPassword = (update, reason) => {
    if (!askPassword) { cancelled = true; task.destroy(); return; }
    askPassword(reason === L.PasswordResponses.INCORRECT_PASSWORD).then(pw => {
      if (pw == null) { cancelled = true; task.destroy(); } else { used = pw; update(pw); }
    });
  };
  try { return {doc: await task.promise, password: used}; }
  catch (e) {
    if (cancelled || e?.name === 'PasswordException') throw new PdfError('Password ke bina yah PDF nahi khul sakti.', 'password');
    if (e?.name === 'InvalidPDFException') throw new PdfError('Yah PDF khul nahi rahi: file kharaab ya adhoori lagti hai. Dobara download karke jodiye.', 'invalid');
    throw new PdfError('Yah PDF khul nahi rahi (file kharaab hai, ya ismein DRM/suraksha lagi hai). ' + (e?.message || ''), 'other');
  }
}

/* ---------- canvases ---------- */
export function makeCanvas(w, h){
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}
export const freeCanvas = c => { if (c) { c.width = 0; c.height = 0; } };
export const canvasBlob = (c, type = 'image/jpeg', quality = 0.9) =>
  c.convertToBlob ? c.convertToBlob({type, quality}) : new Promise(r => c.toBlob(r, type, quality));

/* Render the page (or a region [x0,y0,x1,y1] in viewport px at `scale`) into a white canvas.
   The PDF's own /Rotate is applied by the viewport. */
export async function renderCanvas(page, scale, region, extraRot = 0){
  const vp = page.getViewport({scale, rotation: ((page.rotate || 0) + extraRot) % 360});
  const [x0, y0, x1, y1] = region || [0, 0, vp.width, vp.height];
  const W = Math.max(1, Math.round(x1 - x0)), H = Math.max(1, Math.round(y1 - y0));
  const c = makeCanvas(W, H), ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  await page.render({canvasContext: ctx, canvas: c, viewport: vp, transform: region ? [1, 0, 0, 1, -x0, -y0] : null, annotationMode: 0}).promise;
  return c;
}
/* paper brightness: 90th percentile of luma on a small copy (scans below ~225 look greyish) */
export function paperLevel(c){
  const s = Math.min(1, 240 / Math.max(c.width, c.height)), w = Math.max(1, Math.round(c.width * s)), h = Math.max(1, Math.round(c.height * s));
  const t = makeCanvas(w, h), x = t.getContext('2d'); x.drawImage(c, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++;
  freeCanvas(t);
  let n = 0; const want = 0.9 * w * h;
  for (let v = 0; v < 256; v++) { n += hist[v]; if (n >= want) return v; }
  return 255;
}
/* scale so that the long side is about `long` px */
export function scaleFor(page, long){ const v = page.getViewport({scale: 1}); return long / Math.max(v.width, v.height); }

/* ---------- text-layer checks ---------- */
const MATHFONT = /CMMI|CMSY|CMEX|CMBSY|MSBM|MSAM|Symbol|MT ?Extra|Math|STIX|Cambria ?Math|Euclid|rsfs|esint/i;
const LEGACYDEVA = /kruti|chanakya|devlys|walkman|shivaji|akruti|aps-?dv|krishna|kundli|sushma|agra|amar ?ujala|devanagari ?new|marathi-?saral/i;
const STRONG = /[∫∑∏√⇌∂∇∮]/g, WEAK = /[→⇒←↔⟶≤≥≠≈≡±∓×÷∞∝πθαβγδλμσφωΔΣΩ∈∉⊂⊆∪∩∀∃′″]/g;
const BULLETS = /^[•●▪◦‣∙·■□➢►✓]/;
const isBold = f => /bold|black|heavy|semibold|demi/i.test(f || '');

/* items: [{str, x, y, w, size, font}] in viewport units (y = baseline, top-down) */
export function textChecks(items, {checkFonts = true} = {}){
  const all = items.map(i => i.str).join(' ');
  const chars = all.replace(/\s/g, '').length;
  const pua = (all.match(/[\uE000-\uF8FF\uFFFD]/g) || []).length;
  const strong = (all.match(STRONG) || []).length, weak = (all.match(WEAK) || []).length;
  const mathFontChars = checkFonts ? items.filter(i => MATHFONT.test(i.font)).reduce((n, i) => n + i.str.replace(/[\s•·\uF0B7\uF0A7\uF06C\uF0D8\uF0FC]/g, '').length, 0) : 0;
  const legacy = checkFonts && items.some(i => LEGACYDEVA.test(i.font) && i.str.trim());
  const deva = (all.match(/[\u0900-\u097F]/g) || []).length;
  // visual order: a matra written before its consonant (e.g. "ि" + "क"), or a matra starting a word
  const visual = /(^|[\s(“"'‘])[\u093E-\u094C]/u.test(all) || /(^|[^\u0915-\u0939\u0958-\u095F\u093C\u094D])\u093F[\u0915-\u0939\u0958-\u095F]/u.test(all);
  // super/subscripts: small items whose baseline is off the line's baseline
  const sizes = items.map(i => i.size).filter(Boolean).sort((a, b) => a - b), med = sizes[sizes.length >> 1] || 10;
  let scripts = 0;
  for (const it of items) {
    if (!it.str.trim() || it.size >= 0.8 * med || it.str.trim().length > 4) continue;
    const near = items.find(o => o !== it && o.size >= 0.9 * med && Math.abs(o.y - it.y) < med && Math.abs(o.y - it.y) > 0.18 * med && (Math.abs(o.x + o.w - it.x) < med * 0.6 || Math.abs(it.x + it.w - o.x) < med * 0.6));
    if (near) scripts++;
  }
  const reasons = [];
  if (chars < 200) reasons.push(chars ? 'bahut kam text' : 'text layer nahi (scan)');
  if (pua > Math.max(3, 0.02 * chars)) reasons.push('toote akshar');
  if (mathFontChars >= 3 || strong >= 1 || weak >= 3 || scripts >= 3) reasons.push('ganit');
  if (legacy || (deva && visual)) reasons.push('Hindi text layer toota');
  return {chars, pua, strong, weak, scripts, mathFontChars, legacy, deva, visual, reasons, med};
}

/* ---------- boxes ---------- */
const area = b => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const overlap = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
const union = (a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
/* boxes [x0,y0,x1,y1] -> clusters {box, n, img} (boxes within `pad` of each other join) */
export function clusterBoxes(list, pad){
  let cl = list.map(b => ({box: b.box, n: b.n || 1, img: !!b.img}));
  for (let changed = true; changed;) {
    changed = false;
    outer: for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) {
      const a = cl[i].box, b = cl[j].box;
      if (overlap([a[0] - pad, a[1] - pad, a[2] + pad, a[3] + pad], b)) {
        cl[i] = {box: union(a, b), n: cl[i].n + cl[j].n, img: cl[i].img || cl[j].img}; cl.splice(j, 1); changed = true; break outer;
      }
    }
  }
  return cl;
}

/* ---------- page analysis ---------- */
/* 2-D affine matrices [a,b,c,d,e,f] as in PDF */
export const mul = (m1, m2) => [m1[0] * m2[0] + m1[2] * m2[1], m1[1] * m2[0] + m1[3] * m2[1], m1[0] * m2[2] + m1[2] * m2[3], m1[1] * m2[2] + m1[3] * m2[3], m1[0] * m2[4] + m1[2] * m2[5] + m1[4], m1[1] * m2[4] + m1[3] * m2[5] + m1[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
function bboxOf(m, r){
  const pts = [[r[0], r[1]], [r[2], r[1]], [r[2], r[3]], [r[0], r[3]]].map(([x, y]) => apply(m, x, y));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function textItems(L, tc, vp, fontName){
  const items = [], rotated = [];
  for (const it of tc.items) {
    if (typeof it.str !== 'string' || !it.str) continue;
    const t = mul(vp.transform, it.transform);
    const size = Math.hypot(t[2], t[3]) || it.height || 0;
    const o = {str: it.str, x: t[4], y: t[5], w: it.width * vp.scale, size, font: fontName(it.fontName), eol: it.hasEOL};
    if (t[0] > 0 && Math.abs(t[1]) <= 0.2 * Math.abs(t[0])) items.push(o); else rotated.push(o);
  }
  return {items, rotated};
}

/* Everything needed to decide a page's mode. Coordinates of results: figures and columns as
   [y0,x0,y1,x1] in 0-1000 of the page as displayed (PDF rotation applied). */
export async function analysePage(page, {ops = true} = {}){
  const L = await pdfLib(), OPS = L.OPS;
  const vp = page.getViewport({scale: 1}), W = vp.width, H = vp.height, A = W * H;
  let ol = null;
  if (ops) { try { ol = await page.getOperatorList(); } catch (e) { ol = null; } }
  const tc = await page.getTextContent();
  const names = {};
  const fontName = id => {
    if (!(id in names)) { let n = id; try { if (page.commonObjs.has(id)) { const f = page.commonObjs.get(id); n = f?.name || f?.loadedName || id; } } catch (e) {} names[id] = String(n); }
    return names[id];
  };
  const {items, rotated} = textItems(L, tc, vp, fontName);
  const chk = textChecks(items, {checkFonts: ops});
  if (rotated.length > Math.max(20, items.length * 0.3)) chk.reasons.push('text ghooma hua');

  // images and vector paths from the operator list
  let scanned = false; const figs = [];
  if (ol) {
    const imgs = [], paths = [];
    let ctm = [1, 0, 0, 1, 0, 0]; const stack = [];
    const IMG = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject, OPS.paintJpegXObject].filter(v => v != null));
    for (let i = 0; i < ol.fnArray.length; i++) {
      const f = ol.fnArray[i], a = ol.argsArray[i];
      if (f === OPS.save) stack.push(ctm);
      else if (f === OPS.restore) ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
      else if (f === OPS.transform) ctm = mul(ctm, a);
      else if (f === OPS.paintFormXObjectBegin) { stack.push(ctm); if (a?.[0]) ctm = mul(ctm, a[0]); }
      else if (f === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
      else if (IMG.has(f)) imgs.push(bboxOf(mul(vp.transform, ctm), [0, 0, 1, 1]));
      else if (f === OPS.constructPath) {
        if (a?.[0] === OPS.endPath) continue;          // clipping only
        const mm = a?.[a.length - 1];
        if (mm && mm.length === 4 && isFinite(mm[0])) paths.push(bboxOf(mul(vp.transform, ctm), mm));
      }
    }
    const clip = b => [Math.max(0, b[0]), Math.max(0, b[1]), Math.min(W, b[2]), Math.min(H, b[3])];
    const cand = [];
    for (const b0 of imgs) {
      const b = clip(b0), fa = area(b) / A;
      if (fa > 0.6) scanned = true;
      else if (fa >= 0.012 && b[2] - b[0] >= 0.04 * W && b[3] - b[1] >= 0.03 * H) cand.push({box: b, n: 10, img: true});
    }
    for (const b0 of paths) { const b = clip(b0); if (area(b) < 0.85 * A && (b[2] > b[0] || b[3] > b[1])) cand.push({box: b, n: 1}); }
    const textArea = box => items.reduce((s, it) => { const cx = it.x + it.w / 2, cy = it.y - it.size / 3; return cx > box[0] && cx < box[2] && cy > box[1] && cy < box[3] ? s + it.w * it.size : s; }, 0);
    for (const c of clusterBoxes(cand, 0.012 * Math.max(W, H))) {
      const b = c.box, w = b[2] - b[0], h = b[3] - b[1];
      if (!(c.img || c.n >= 10)) continue;
      if (w < 0.06 * W || h < 0.04 * H || area(b) < 0.015 * A || area(b) > 0.8 * A) continue;
      if (!c.img && textArea(b) / area(b) > 0.35) continue;   // a table or a box around text, not a figure
      figs.push(b);
    }
  }
  if (scanned) chk.reasons.unshift('scan kiya hua page');
  figs.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const built = buildMarkdown(items, W, H, figs);
  const mode = chk.reasons.length ? 'ai' : figs.length ? 'localfig' : 'local';
  const to1000 = b => [Math.round(b[1] / H * 1000), Math.round(b[0] / W * 1000), Math.round(b[3] / H * 1000), Math.round(b[2] / W * 1000)];
  return {mode, reasons: chk.reasons, chars: chk.chars, aspect: W / H, w: W, h: H, scanned,
    md: built.md, text: built.text || rotated.map(i => i.str).join(' '), columns: built.columns.map(to1000), figs: figs.map(to1000), nFigs: figs.length};
}

/* Text-only guess for the estimate (no operator list: cheap, no images decoded). */
export async function quickPage(page){
  const L = await pdfLib(), vp = page.getViewport({scale: 1});
  const {items} = textItems(L, await page.getTextContent(), vp, id => id);
  const chk = textChecks(items, {checkFonts: false});
  return {ai: chk.reasons.length > 0, chars: chk.chars, aspect: vp.width / vp.height};
}

/* ---------- local Markdown from the text layer ---------- */
const escMd = s => s.replace(/([\\`*_$<])/g, '\\$1').replace(/^(\s*)([#>+])/, '$1\\$2');
/* items in viewport units; figs [x0,y0,x1,y1]. Returns {md, text, columns:[x0,y0,x1,y1]} */
export function buildMarkdown(items0, W, H, figs = []){
  const inFig = it => figs.findIndex(b => { const cx = it.x + it.w / 2, cy = it.y - it.size / 3; return cx > b[0] && cx < b[2] && cy > b[1] && cy < b[3]; });
  const items = items0.filter(it => it.str.trim() && inFig(it) < 0);
  const sizes = items.map(i => i.size).sort((a, b) => a - b), sz = sizes[sizes.length >> 1] || 10;
  // 1. lines by baseline
  items.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines = [];
  for (const it of items) {
    const ln = lines.find(l => Math.abs(l.y - it.y) <= 0.45 * Math.max(sz, Math.min(l.size, it.size)) && l.items.every(o => it.x >= o.x + o.w - 0.5 * sz || it.x + it.w <= o.x + 0.5 * sz));
    if (ln) { ln.items.push(it); ln.size = Math.max(ln.size, it.size); } else lines.push({y: it.y, size: it.size, items: [it]});
  }
  // 2. segments: a line split at big horizontal gaps (column gutters)
  const segs = [];
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    let cur = null;
    for (const it of l.items) {
      const gap = cur ? it.x - cur.x1 : 0;
      if (!cur || gap > 1.5 * sz) { cur = {x0: it.x, x1: it.x + it.w, y: l.y, size: it.size, parts: [], bold: true}; segs.push(cur); }
      else if (gap > 0.15 * it.size && !/\s$/.test(cur.parts.at(-1) || '') && !/^\s/.test(it.str)) cur.parts.push(' ');
      cur.parts.push(it.str); cur.x1 = Math.max(cur.x1, it.x + it.w); cur.size = Math.max(cur.size, it.size); cur.bold = cur.bold && isBold(it.font);
    }
  }
  for (const s of segs) s.text = s.parts.join('').replace(/\s+/g, ' ').trim();
  // 3. columns from x coverage: gutters = empty vertical strips between the text's left and right edges
  const BINS = 200, cov = new Uint16Array(BINS), bin = x => Math.max(0, Math.min(BINS - 1, Math.floor(x / W * BINS)));
  for (const s of segs) for (let b = bin(s.x0); b <= bin(s.x1); b++) cov[b]++;
  const minX = Math.min(...segs.map(s => s.x0)), maxX = Math.max(...segs.map(s => s.x1)), thr = Math.floor(0.02 * segs.length);
  let gutters = [];
  for (let b = bin(minX) + 1, start = -1; b <= bin(maxX); b++) {
    const empty = b < bin(maxX) && cov[b] <= thr;
    if (empty && start < 0) start = b;
    if (!empty && start >= 0) { if (b - start >= 2) gutters.push([start * W / BINS, b * W / BINS]); start = -1; }
  }
  const colsOf = gs => { const xs = [minX - 1, ...gs.flatMap(g => [g[0], g[1]]), maxX + 1], cs = []; for (let i = 0; i < xs.length; i += 2) cs.push([xs[i], xs[i + 1]]); return cs; };
  const crosses = (s, gs) => gs.some(g => s.x0 < g[0] && s.x1 > g[1]);
  // a column must hold enough of the text, otherwise its gutter was just ragged line ends
  for (let again = true; again && gutters.length;) {
    again = false;
    const cs = colsOf(gutters), inner = segs.filter(s => !crosses(s, gutters));
    const counts = cs.map(c => inner.filter(s => s.x0 >= c[0] - 1 && s.x1 <= c[1] + 1).length);
    const k = counts.findIndex(n => n < Math.max(3, 0.1 * inner.length));
    if (k >= 0) { gutters.splice(Math.min(k, gutters.length - 1), 1); again = true; }
  }
  const cols = colsOf(gutters);
  // 4. reading order: bands between spanning blocks; inside a band, whole columns left to right
  const blocks = segs.map(s => ({...s, span: crosses(s, gutters)}));
  figs.forEach((b, i) => blocks.push({fig: i + 1, x0: b[0], x1: b[2], y: b[1], size: sz, span: crosses({x0: b[0], x1: b[2]}, gutters)}));
  const spans = blocks.filter(b => b.span).sort((a, b) => a.y - b.y);
  const colOf = b => { const cx = (b.x0 + b.x1) / 2; const k = cols.findIndex(c => cx >= c[0] && cx <= c[1]); return k < 0 ? 0 : k; };
  const order = [], cut = [-Infinity, ...spans.map(s => s.y), Infinity];
  for (let i = 0; i < cut.length - 1; i++) {
    for (let c = 0; c < cols.length; c++) {
      const inBand = blocks.filter(b => !b.span && colOf(b) === c && b.y >= cut[i] && b.y < cut[i + 1]).sort((a, b) => a.y - b.y || a.x0 - b.x0);
      if (inBand.length) order.push({brk: true}, ...inBand);
    }
    if (i < spans.length) order.push({brk: true}, spans[i]);
  }
  // 5. paragraphs, headings, bullets. A paragraph break is a gap clearly bigger than the page's own line pitch.
  const gaps = [];
  for (let i = 1; i < order.length; i++) { const a = order[i - 1], b = order[i]; if (!a.brk && !b.brk && !a.fig && !b.fig && Math.abs(a.size - b.size) < 0.15 * sz) { const g = b.y - a.y; if (g > 0 && g < 3 * b.size) gaps.push(g); } }
  gaps.sort((a, b) => a - b);
  const pitch = gaps[gaps.length >> 1] || 1.2 * sz;
  const out = [], text = [];
  let para = null, prev = null;
  const flush = () => { if (para) out.push(para.join(' ')); para = null; };
  for (const b of order) {
    if (b.brk) { flush(); prev = null; continue; }
    if (b.fig) { flush(); out.push(`[[FIG ${b.fig}]]\n> **Figure ${b.fig}:** (varnan baaki: Figures tab mein "Varnan dobara likho" dabaiye)`); prev = null; continue; }
    text.push(b.text);
    const t = escMd(b.text);
    const big = b.size >= 1.2 * sz && b.text.length < 120, bullet = BULLETS.test(b.text) || /^[-–]\s/.test(b.text), num = /^\(?(\d{1,3}|[a-zA-Z]|[ivx]{1,4})[.)]\s/.test(b.text);
    const gapBig = prev && (b.y - prev.y > Math.max(1.75 * Math.max(prev.size, b.size), 1.3 * pitch) || Math.abs(b.size - prev.size) > 0.15 * sz);
    if (big) { flush(); out.push((b.size >= 1.5 * sz ? '# ' : '## ') + t); prev = null; continue; }
    if (!para || gapBig || bullet || num || (prev && prev.bold !== b.bold)) {
      flush();
      para = [bullet ? '- ' + t.replace(/^[•●▪◦‣∙·■□➢►✓\-–]\s*/u, '') : t];
    } else {
      const last = para[para.length - 1];
      if (/[a-z]-$/.test(last) && /^[a-z]/.test(t)) para[para.length - 1] = last.slice(0, -1) + t; else para.push(t);
    }
    prev = b;
  }
  flush();
  // a short paragraph that is all bold reads as a heading
  const md = out.join('\n\n');
  const boldFix = [];
  for (const b of order) if (!b.brk && !b.fig && b.bold && b.text.length < 100) boldFix.push(escMd(b.text));
  let mdB = md;
  for (const t of new Set(boldFix)) mdB = mdB.replace(new RegExp(`(^|\\n\\n)${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\n\\n|$)`), `$1**${t}**`);
  const columns = cols.map(c => { const ss = segs.filter(s => !crosses(s, gutters) && s.x0 >= c[0] - 1 && s.x1 <= c[1] + 1); return ss.length ? [c[0], Math.min(...ss.map(s => s.y - s.size)), c[1], Math.max(...ss.map(s => s.y + s.size * 0.3))] : null; }).filter(Boolean);
  return {md: mdB.trim(), text: text.join('\n'), columns: cols.length > 1 ? columns : []};
}
