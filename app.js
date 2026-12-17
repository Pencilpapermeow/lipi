/* Lipi v2 app. Photos -> [B] layout pass -> [C] split + perspective (worker)
   -> [E] read pass with profile + zoom tiles -> verify -> results. */
import * as P from './prompts.js';
import {FIGRE, markers, esc, sections, noneish, parseJSONLoose, brokenMath, applyMathFixes, substitutions, diffHTML} from './text.js';
import {rotBox, rotQuad, orderQuad, FULL_QUAD, quadArea, normDeg, tileBoxes} from './imaging.js';

const $ = s => document.querySelector(s);
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LS = {get(k, d){ try { const v = localStorage.getItem('lipi.' + k); return v === null ? d : v; } catch (e) { return d; } }, set(k, v){ try { localStorage.setItem('lipi.' + k, v); } catch (e) {} }};
const LSJ = {get(k, d){ try { return JSON.parse(LS.get(k, '')) ?? d; } catch (e) { return d; } }, set(k, v){ LS.set(k, JSON.stringify(v)); }};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------------- state ---------------- */
const st = {photos: [], pages: [], queue: [], pdfs: [], pause: null};   // queue: photo ids and 'pdf:<id>:<page>' still to convert; pause: all quotas used up
let rules = [];                                    // [I] the writer's handwriting rules (IndexedDB key 'rules')
const busy = new Set(), tab = new Map(), thumbs = new Map();
const photoOf = p => st.photos.find(ph => ph.id === p.photoId);
const pagesOf = ph => st.pages.filter(p => p.photoId === ph.id).sort((a, b) => a.idx - b.idx);
const pageNo = p => st.pages.indexOf(p) + 1;
const photoNo = ph => st.photos.indexOf(ph) + 1;
/* photo pages first (their numbers P1, P2 … stay as before), then PDF pages in PDF and page order */
function sortPages(){
  const o = new Map(st.photos.map((p, i) => [p.id, i])), d = new Map(st.pdfs.map((x, i) => [x.id, i]));
  const key = p => p.pdfId ? [1, d.get(p.pdfId) ?? 1e9, p.pno, p.sub || 0] : [0, o.get(p.photoId) ?? 1e9, p.idx, 0];
  st.pages.sort((a, b) => { const A = key(a), B = key(b); for (let i = 0; i < 4; i++) if (A[i] !== B[i]) return A[i] - B[i]; return 0; });
}
const pdfOf = p => st.pdfs.find(d => d.id === p.pdfId);
const pdfPages = d => st.pages.filter(p => p.pdfId === d.id).sort((a, b) => a.pno - b.pno || (a.sub || 0) - (b.sub || 0));
const kindSetting = () => LS.get('kind', 'auto');
const kindOf = p => { const k = kindSetting(); return k !== 'auto' ? k : (p.kind || 'other'); };
/* [D] "Roshni sudhaar": auto | always | never. A page may override it (p.enhMode); null = follow the setting. */
const enhMode = () => LS.get('enh', 'auto');

/* ---------------- storage ---------------- */
const idb = {
  db: null,
  open(){ return this.db ? Promise.resolve(this.db) : new Promise((res, rej) => {
    const r = indexedDB.open('lipi', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(this.db = r.result); r.onerror = () => rej(r.error);
  }); },
  async tx(mode, fn){ const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const r = fn(t.objectStore('kv')); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); },
  put(k, v){ return this.tx('readwrite', s => s.put(v, k)); },
  get(k){ return this.tx('readonly', s => s.get(k)); },
  del(k){ return this.tx('readwrite', s => s.delete(k)); }
};
let saveT;
function snapshot(){ return {v: 2, photos: st.photos, queue: st.queue, pdfs: st.pdfs, pause: st.pause, pages: st.pages.map(p => ({...p, figs: p.figs.map(f => ({id: f.id, label: f.label, box: f.box, hi: !!f.hi}))}))}; }
function save(now){ clearTimeout(saveT); const go = () => idb.put('state', snapshot()).catch(() => {}); if (now) return go(); saveT = setTimeout(go, 500); }

function toast(msg, ms = 3200){ const t = $('#toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = 'none', ms); }

/* ---------------- worker ---------------- */
let wk, wkId = 0; const wkWait = new Map();
function work(op, args){
  if (!wk) {
    wk = new Worker(new URL('./worker.js', import.meta.url), {type: 'module'});
    wk.onmessage = ({data}) => { const w = wkWait.get(data.id); if (!w) return; wkWait.delete(data.id); data.ok ? w.res(data.out) : w.rej(new Error(data.err)); };
    wk.onerror = e => { for (const w of wkWait.values()) w.rej(new Error('Image worker: ' + (e.message || 'error'))); wkWait.clear(); wk = null; };
  }
  return new Promise((res, rej) => { const id = ++wkId; wkWait.set(id, {res, rej}); wk.postMessage({id, op, args}); });
}

/* ---------------- images (memory is tight on a tablet: small LRU caches) ---------------- */
function lruSet(map, k, v, max){ map.delete(k); map.set(k, v); while (map.size > max) { const [k0, v0] = map.entries().next().value; map.delete(k0); v0?.close?.(); } return v; }
const photoBlobs = new Map(), photoBmps = new Map(), pageBmps = new Map(), upCache = new Map();
async function photoBlob(ph){ if (!photoBlobs.has(ph.id)) lruSet(photoBlobs, ph.id, await idb.get('photo:' + ph.id), 6); return photoBlobs.get(ph.id); }
async function photoBmp(ph){
  if (photoBmps.has(ph.id)) return lruSet(photoBmps, ph.id, photoBmps.get(ph.id), 2);
  const b = await photoBlob(ph);
  const bmp = await createImageBitmap(b, {imageOrientation: 'from-image'}).catch(() => createImageBitmap(b));
  return lruSet(photoBmps, ph.id, bmp, 2);
}
function rotCanvas(bmp, deg, max){
  deg = normDeg(deg);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const sw = deg % 180 ? h : w, sh = deg % 180 ? w : h;
  const c = document.createElement('canvas'); c.width = sw; c.height = sh;
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high';
  x.translate(sw / 2, sh / 2); x.rotate(deg * Math.PI / 180); x.drawImage(bmp, -w / 2, -h / 2, w, h);
  return c;
}
function cropCanvas(src, box, max, pad = 0){
  const W = src.width, H = src.height; let [y0, x0, y1, x1] = box.map(Number);
  y0 = Math.max(0, y0 - pad); x0 = Math.max(0, x0 - pad); y1 = Math.min(1000, y1 + pad); x1 = Math.min(1000, x1 + pad);
  const sx = x0 / 1000 * W, sy = y0 / 1000 * H, sw = Math.max(8, (x1 - x0) / 1000 * W), sh = Math.max(8, (y1 - y0) / 1000 * H);
  const s = Math.min(1, max / Math.max(sw, sh));
  const c = document.createElement('canvas'); c.width = Math.round(sw * s); c.height = Math.round(sh * s);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high';
  x.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c;
}
const jpeg = (c, q = 0.92) => c.toDataURL('image/jpeg', q);
const imgPart = (c, q) => ({inline_data: {mime_type: 'image/jpeg', data: jpeg(c, q).split(',')[1]}});

/* Page images: produced by the worker from the photo + quad, kept as JPEG blobs in IndexedDB. */
async function makePageImages(ph, list){
  if (!list.length) return;
  const res = await work('pages', {blob: await photoBlob(ph), rot: ph.rot, kind: kindOf(list[0]),
    pages: list.map(p => ({quad: p.quad, columns: p.columns, dense: p.dense, mode: p.enhMode || enhMode()}))});
  for (let i = 0; i < list.length; i++) {
    const p = list[i], r = res[i];
    await idb.put('pimg:' + p.id, r.blob);
    Object.assign(p, {w: r.w, h: r.h, enhanced: r.enhanced, tiles: r.tiles, hasImg: true});
    pageBmps.get(p.id)?.close?.(); pageBmps.delete(p.id); dropUp(p);
  }
}
async function pageBmp(p){
  if (pageBmps.has(p.id)) return lruSet(pageBmps, p.id, pageBmps.get(p.id), 3);
  let blob = p.hasImg ? await idb.get('pimg:' + p.id) : null;
  if (!blob) { if (p.pdfId) await makePdfImage(p); else await makePageImages(photoOf(p), [p]); blob = await idb.get('pimg:' + p.id); }
  return lruSet(pageBmps, p.id, await createImageBitmap(blob), 3);
}
function dropUp(p){ for (const k of [...upCache.keys()]) if (k.startsWith(p.id + ':')) upCache.delete(k); }
/* upright page canvas (page image rotated by p.rot); needs pageBmp(p) loaded */
function upright(p, max){
  const k = p.id + ':' + p.rot + ':' + max;
  if (!upCache.has(k)) lruSet(upCache, k, rotCanvas(pageBmps.get(p.id), p.rot, max), 4);
  return upCache.get(k);
}
async function ensureVisuals(p){
  if (p.pdfId) return pdfVisuals(p);
  const need = p.figs.some(f => !f.src) || !thumbs.has(p.id);
  if (!need) return;
  await pageBmp(p);
  if (!thumbs.has(p.id)) thumbs.set(p.id, jpeg(upright(p, 260), 0.8));
  for (const f of p.figs) cropFig(p, f);
}
function cropFig(p, f){
  if (f.src) return f.src;
  if (!pageBmps.has(p.id)) return '';
  return f.src = jpeg(cropCanvas(upright(p, 2600), f.box, 1400, 12), 0.9);
}
async function photoThumb(ph){
  const k = 'ph:' + ph.id + ':' + ph.rot;
  if (!thumbs.has(k)) thumbs.set(k, jpeg(rotCanvas(await photoBmp(ph), ph.rot, 260), 0.8));
  return thumbs.get(k);
}

/* ---------------- Gemini ---------------- */
let noMediaRes = LS.get('nomr', '') === '1';
const thinkMode = LSJ.get('think', {});
function modelList(){ return LSJ.get('models', []).map(m => m.id); }
function mainModel(){ return LS.get('model', ''); }
function layoutModel(){
  const lites = modelList().filter(m => /lite/.test(m));
  return lites[0] || mainModel();
}
class ApiError extends Error { constructor(msg, fatal){ super(msg); this.fatal = fatal; } }

async function callModel(model, parts, {json, think, onWait} = {}){
  const key = LS.get('key', '');
  if (!key) throw new ApiError('Settings mein Gemini API key daaliye.', true);
  if (!model) throw new ApiError('Settings mein model chuniye (Refresh dabaiye).', true);
  for (let attempt = 0; ; attempt++) {
    const gc = {};
    if (!noMediaRes) gc.mediaResolution = 'MEDIA_RESOLUTION_HIGH';
    if (json) gc.responseMimeType = 'application/json';
    const tm = thinkMode[model] || 'level';
    if (think && tm === 'level') gc.thinkingConfig = {thinkingLevel: 'minimal'};
    if (think && tm === 'budget') gc.thinkingConfig = {thinkingBudget: 0};
    const body = {contents: [{role: 'user', parts}], generationConfig: gc};
    let r, j;
    try {
      r = await fetch(`${BASE}/models/${encodeURIComponent(model)}:generateContent`, {method: 'POST', headers: {'Content-Type': 'application/json', 'x-goog-api-key': key}, body: JSON.stringify(body)});
      j = await r.json().catch(() => ({}));
    } catch (e) { if (attempt < 2) { onWait?.('Network mein dikkat, dobara koshish...'); await sleep(5000); continue; } throw new ApiError('Internet se jud nahi paaya.'); }
    if (r.ok) {
      const c = j.candidates?.[0];
      const text = (c?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('');
      if (!text) throw new ApiError('Model ne khaali jawab diya' + (c?.finishReason ? ` (${c.finishReason})` : '') + '. Dobara koshish kijiye.');
      return {text, cut: c.finishReason === 'MAX_TOKENS', model};
    }
    const msg = j.error?.message || ('HTTP ' + r.status), det = JSON.stringify(j.error?.details || '');
    if (r.status === 400 && !noMediaRes && /media.?resolution/i.test(msg)) { noMediaRes = true; LS.set('nomr', '1'); continue; }
    if (r.status === 400 && think && /think/i.test(msg) && tm !== 'none') { thinkMode[model] = tm === 'level' ? 'budget' : 'none'; LSJ.set('think', thinkMode); continue; }
    if (r.status === 429) {
      if (/per.?day|PerDay|daily/i.test(msg + det)) throw Object.assign(new ApiError(`${model} ka aaj ka muft quota khatam.`, true), {quota: true});
      const d = (j.error?.details || []).find(x => x.retryDelay)?.retryDelay;
      const wait = Math.min(70, Math.ceil(parseFloat(d) || 30));
      if (attempt < 3) { for (let s = wait; s > 0; s--) { onWait?.(`Muft limit: ${s}s ruk kar dobara...`); await sleep(1000); } continue; }
    }
    if (r.status >= 500 && attempt < 2) { onWait?.('Google ka server vyast hai, dobara koshish...'); await sleep(6000); continue; }
    if (r.status === 400 && /API key/i.test(msg)) throw new ApiError('API key galat lag rahi hai. Settings mein jaanchiye.', true);
    throw new ApiError(msg);
  }
}
/* [J] automatic model fallback: a model whose daily quota is used up is skipped until the next
   midnight Pacific time (Google resets free quotas then); the same step is retried with the next model. */
const ptDate = () => ptDateAt(Date.now());
const spentToday = m => LSJ.get('spent', {})[m] === ptDate();
function markSpent(m){ const s = LSJ.get('spent', {}); for (const k in s) if (s[k] !== ptDate()) delete s[k]; s[m] = ptDate(); LSJ.set('spent', s); }
async function gemini(parts, opts = {}){
  const first = opts.model || mainModel();
  const order = [...new Set([first, ...modelList()])].filter(Boolean);
  if (!order.length || !LS.get('key', '')) return callModel(first, parts, opts);   // throws the right "key / model" message
  for (const m of order) {
    if (spentToday(m)) continue;
    try { return await callModel(m, parts, opts); }
    catch (e) {
      if (!e.quota) throw e;
      markSpent(m); toast(`${m} ka aaj ka muft quota khatam; ab agle model se kar raha hoon.`, 5000); opts.onWait?.('Agla model…');
    }
  }
  throw Object.assign(new ApiError(`Sabhi models ka aaj ka muft quota khatam ho gaya. ${resetText()} ke baad "Jaari rakho" dabaiye; ab tak ka kaam save hai.`, true), {allQuota: true});
}
/* Google resets free quotas at midnight Pacific time: the next reset in the user's own clock */
const ptDateAt = t => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date(t));
function nextReset(){
  const d0 = ptDateAt(Date.now()); let lo = Date.now(), hi = lo + 26 * 3600e3;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (ptDateAt(mid) === d0) lo = mid; else hi = mid; }
  return new Date(Math.ceil(hi / 60000) * 60000);
}
/* "Kal (18 Dec, 1:30 pm)" or, when Google's day turns later today here, "Aaj (1:30 pm)" */
function resetText(){
  const t = nextReset(), today = new Date().toDateString() === t.toDateString();
  return `${today ? 'Aaj' : 'Kal'} (${t.toLocaleString('en-IN', today ? {hour: 'numeric', minute: '2-digit'} : {day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit'})})`;
}

/* Gemini rejects inline requests over about 20 MB. Parts are built at the first level that fits:
   lower JPEG quality first, then the long side, then the number of zoom tiles. */
let REQ_LIMIT = 19.5e6, lastFit = 0;
const LADDER = [{q: 0.92, max: 3072, tile: 1600, nt: 9}, {q: 0.8, max: 3072, tile: 1600, nt: 9}, {q: 0.7, max: 3072, tile: 1600, nt: 9},
  {q: 0.7, max: 2400, tile: 1300, nt: 9}, {q: 0.65, max: 2000, tile: 1100, nt: 9}, {q: 0.65, max: 2000, tile: 1100, nt: 2}, {q: 0.6, max: 1600, tile: 900, nt: 0}];
const reqSize = parts => parts.reduce((n, x) => n + (x.text?.length || 0) + (x.inline_data?.data.length || 0), 0);
async function fitParts(build){
  let parts;
  for (let i = 0; i < LADDER.length; i++) { parts = await build(LADDER[i]); lastFit = i; if (reqSize(parts) <= REQ_LIMIT) break; }
  return parts;
}

/* ---------------- [B] layout ---------------- */
const clamp = v => Math.max(0, Math.min(1000, Number(v)));
function parseLayout(o){
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw new Error('layout: not an object');
  const kind = P.KINDS.includes(o.kind) ? o.kind : 'other';
  const rotation = [0, 90, 180, 270].includes(+o.rotation) ? +o.rotation : 0;
  const str = v => (typeof v === 'string' && v.trim() && !/^null$/i.test(v.trim())) ? v.trim().slice(0, 120) : null;
  const okBox = b => Array.isArray(b) && b.length === 4 && b.every(v => isFinite(+v));
  let pages = (Array.isArray(o.pages) ? o.pages : []).filter(p => Array.isArray(p?.quad) && p.quad.length === 4 && p.quad.every(pt => Array.isArray(pt) && pt.length === 2 && pt.every(v => isFinite(+v))))
    .map(p => ({quad: orderQuad(p.quad.map(pt => pt.map(clamp))), columns: (Array.isArray(p.columns) ? p.columns : []).filter(okBox).map(b => b.map(clamp)).filter(b => b[2] - b[0] > 20 && b[3] - b[1] > 20),
      dense: !!p.dense, meta: {source: str(p.source), page_number: str(p.page_number != null ? String(p.page_number) : null), chapter_or_topic: str(p.chapter_or_topic), subject: str(p.subject)}}))
    .filter(p => quadArea(p.quad) > 1000 * 1000 * 0.03);
  if (!pages.length) throw new Error('layout: no pages');
  const big = Math.max(...pages.map(p => quadArea(p.quad)));
  pages = pages.filter(p => quadArea(p.quad) >= big * 0.25).slice(0, 4); // slivers of a neighbouring page are not pages
  const list = v => (Array.isArray(v) ? v : []).map(s => String(s).slice(0, 160)).filter(Boolean).slice(0, 8);
  return {kind, rotation, pages, ignore: list(o.ignore), issues: list(o.issues)};
}
/* Apply the layout rotation to the photo and bring quads/columns into the rotated frame. */
function rotateLayout(L){
  const r = L.rotation;
  return {...L, pages: L.pages.map(p => ({...p, quad: orderQuad(rotQuad(p.quad, r)), columns: p.columns.map(b => rotBox(b, r))}))};
}
async function layoutPass(ph, onWait){ return layoutPassImg(rotCanvas(await photoBmp(ph), ph.rot, 1280), onWait); }
async function layoutPassImg(c, onWait){
  const r = await gemini([{text: P.P_LAYOUT}, imgPart(c, 0.85)], {model: layoutModel(), json: true, think: true, onWait});
  return parseLayout(parseJSONLoose(r.text));
}
function newPage(ph, spec, idx, kind){
  return {id: uid(), photoId: ph.id, idx, quad: spec.quad, columns: spec.columns || [], dense: !!spec.dense, meta: spec.meta || {}, kind: kind || 'other',
    rot: 0, md: '', modelMd: '', figs: [], changes: '', uncertain: '', arithmetic: '', status: '', err: '', enhMode: null};
}
async function dropPage(p){ st.pages = st.pages.filter(x => x !== p); thumbs.delete(p.id); pageBmps.get(p.id)?.close?.(); pageBmps.delete(p.id); dropUp(p); await idb.del('pimg:' + p.id).catch(() => {}); for (const f of p.figs) if (f.hi) await idb.del(figKey(p, f)).catch(() => {}); }
async function setPages(ph, specs, kind){
  for (const p of pagesOf(ph)) await dropPage(p);
  specs.forEach((s, i) => st.pages.push(newPage(ph, s, i, kind)));
  sortPages();
}

/* ---------------- conversion ---------------- */
async function convertPhoto(ph){
  if (busy.has(ph.id)) return; busy.add(ph.id); ph.err = '';
  try {
    if (!ph.layout?.kind) {
      ph.status = 'Pages pehchaan raha hoon…'; renderAll();
      let L = null;
      try { L = rotateLayout(await layoutPass(ph, s => { ph.status = s; paintPhotoStatus(ph); })); }
      catch (e) { if (e.fatal) throw e; ph.layoutErr = String(e.message || e); }
      if (ph.layout?.manual) {               // the user drew the pages: keep them, take kind and notes
        ph.layout = {...ph.layout, kind: L?.kind || 'other', ignore: L?.ignore || [], issues: L?.issues || []};
        const ps = pagesOf(ph);
        ps.forEach((p, i) => { p.kind = ph.layout.kind; if (L && L.rotation === 0 && L.pages.length === ps.length) { p.meta = L.pages[i].meta; p.columns = L.pages[i].columns; p.dense = L.pages[i].dense; p.hasImg = false; } else p.dense = true; });
      } else if (L) {
        ph.rot = normDeg(ph.rot + L.rotation);
        ph.layout = {kind: L.kind, ignore: L.ignore, issues: L.issues, pages: L.pages};
        await setPages(ph, L.pages, L.kind);
      } else {                                  // v1 behaviour: one page, whole photo, rotation from the read pass
        ph.layout = {kind: kindSetting() === 'auto' ? 'other' : kindSetting(), fallback: true, ignore: [], issues: [], pages: [{quad: FULL_QUAD, columns: [], dense: true, meta: {}}]};
        await setPages(ph, ph.layout.pages, ph.layout.kind);
      }
      ph.status = ''; save(); renderAll();
    }
    const todo = pagesOf(ph).filter(p => !p.md);
    ph.status = 'Pages kaat raha hoon…'; paintPhotoStatus(ph);
    await makePageImages(ph, todo.filter(p => !p.hasImg));
    ph.status = '';
    for (const p of todo) await convertPage(p);
  } catch (e) {
    ph.status = 'error'; ph.err = e.message || String(e);
    if (e.fatal) throw e;                     // no key / all quotas used: stop the batch instead of failing every page
  } finally {
    busy.delete(ph.id); save(); renderAll();
  }
}

/* o.local = {md, figs, model}: text already made (PDF text layer), skip the read pass;
   o.textLayer: the PDF's text layer as a hint; o.verify: override the Tez setting. */
async function convertPage(p, o = {}){
  if (busy.has(p.id)) return; busy.add(p.id);
  const t0 = Date.now(); let stage = '';
  const status = s => { p.status = s; p.err = ''; paintStatus(p); };
  const tick = setInterval(() => status(`${stage} ${Math.round((Date.now() - t0) / 1000)}s`), 1000);
  try {
    const ph = photoOf(p), bmp = await pageBmp(p);
    const verify = o.verify ?? !fast(), kind = kindOf(p), tiles = p.tiles || [];
    p.rot = 0; dropUp(p); thumbs.delete(p.id);
    let md, figs, extra = 0, unc = '', r1 = {cut: false, model: o.local?.model || ''};
    if (o.local) { md = o.local.md; figs = o.local.figs; }
    else {
      stage = verify ? 'Padh raha hoon (1/2)…' : 'Padh raha hoon…'; status(stage);
      const parts = await fitParts(L => {
        const tl = tiles.slice(0, L.nt);
        const ps = [{text: P.readPrompt({kind, meta: p.meta, layout: ph ? ph.layout : p.layout, tiles: tl, rules, textLayer: o.textLayer})}, {text: 'Image 1: the full page'}, imgPart(upright(p, L.max), L.q)];
        tl.forEach((t, k) => ps.push({text: `Image ${k + 2}: zoomed tile of ${t.label} of the same page; tiles overlap, so do not repeat text that appears in two tiles.`}, imgPart(cropCanvas(bmp, t.box, L.tile), L.q)));
        return ps;
      });
      r1 = await gemini(parts, {onWait: s => stage = s});
      const s1 = sections(r1.text);
      if (!s1.MARKDOWN) throw new Error('Jawab ka format samajh nahi aaya. Dobara convert kijiye.');
      extra = normDeg(parseInt(s1.ROTATION) || 0);
      try { const a = s1.FIGURES || '[]'; figs = JSON.parse(a.slice(a.indexOf('['), a.lastIndexOf(']') + 1) || '[]'); } catch (e) { figs = []; }
      figs = (Array.isArray(figs) ? figs : []).filter(f => Array.isArray(f.box_2d) && f.box_2d.length === 4)
        .map((f, i) => ({id: +f.id || i + 1, label: String(f.label || ''), box: rotBox(f.box_2d.map(Number), extra)}));
      p.rot = extra; dropUp(p);
      md = s1.MARKDOWN; unc = (s1.UNCERTAIN || '').trim();
    }
    stage = 'LaTeX jaanch…';
    const g1 = await fixLatex(md, s => stage = s); md = g1.md;
    let latexFixed = g1.fixed, latexStill = g1.still;
    for (const n of markers(md)) if (!figs.find(f => f.id === n)) figs.push({id: n, label: '', box: [100, 100, 400, 900]});
    Object.assign(p, {figs, md, uncertain: noneish(unc) ? '' : unc, changes: '', arithmetic: '', latexFixed: 0, latexBroken: [], cut: r1.cut, model: r1.model});
    await figsReady(p).catch(() => {});
    await renderPage(p);
    if (verify) {
      stage = o.local ? 'Double-check…' : 'Double-check (2/2)…';
      const parts2 = await fitParts(L => {
        const vt = (extra ? [] : tiles).slice(0, L.nt), fs = p.figs.slice(0, 12).filter(f => f.src);
        const ps = [{text: P.verifyPrompt({kind, meta: p.meta, rules, nFigs: fs.length, tiles: vt}) + md}, {text: 'Image 1: the page'}, imgPart(upright(p, L.max), L.q)];
        vt.forEach((t, k) => ps.push({text: `Image ${k + 2}: zoomed tile of ${t.label}:`}, imgPart(cropCanvas(bmp, t.box, L.tile), L.q)));
        for (const f of fs) ps.push({text: `Zoomed crop of Figure ${f.id}:`}, {inline_data: {mime_type: 'image/jpeg', data: f.src.split(',')[1]}});
        return ps;
      });
      const r2 = await gemini(parts2, {onWait: s => stage = s});
      const s2 = sections(r2.text);
      const before = markers(md).sort().join(), after = s2.MARKDOWN ? markers(s2.MARKDOWN).sort().join() : '';
      if (s2.MARKDOWN && !r2.cut && s2.MARKDOWN.length > md.length * 0.75 && before === after) {
        p.md = s2.MARKDOWN; const ch = (s2.CHANGES || '').trim(); p.changes = noneish(ch) ? 'Koi badlaav nahi chahiye tha.' : ch;
        p.arithmetic = noneish(s2.ARITHMETIC) ? '' : (s2.ARITHMETIC || '').trim(); p.model = r2.model;
        stage = 'LaTeX jaanch…';
        const g2 = await fixLatex(p.md, s => stage = s); p.md = g2.md; latexFixed += g2.fixed; latexStill = g2.still;
      } else p.changes = 'Double-check ka jawab adhoora tha, isliye pehla version rakha gaya.';
    }
    p.latexFixed = latexFixed; p.latexBroken = latexStill.map(s => ({tex: s.tex, error: s.error}));
    p.modelMd = p.md; p.status = 'done'; p.at = Date.now();
    if (P.isNotebook(kind) && LS.get('seed', '') !== '1') { LS.set('seed', '1'); p.suggest = [...(p.suggest || []), {...SEED, seed: true}]; }
  } catch (e) {
    p.status = 'error'; p.err = e.message || String(e);
    if (e.fatal) throw e;
  } finally {
    clearInterval(tick); busy.delete(p.id); save(); await renderPage(p); paintTop();
  }
}

/* ---------------- [I] "Meri likhawat": the writer's handwriting dictionary ---------------- */
const SEED = {from: 'S', to: '5', note: 'My 5 can look like S, especially before x (5x − x² can look like Sx − x²).'};
const ruleKey = r => r.from + '\u0000' + r.to;
async function saveRules(){ await idb.put('rules', rules).catch(() => {}); paintRules(); }
/* called when the user leaves the Text tab of a page: small word-level substitutions become suggestions */
function learnFrom(p){
  if (!P.isNotebook(kindOf(p)) || !p.modelMd || p.md === p.modelMd) return;
  const known = new Set([...rules.map(ruleKey), ...(p.noLearn || []), ...(p.suggest || []).map(ruleKey)]);
  const fresh = substitutions(p.modelMd, p.md).filter(r => !known.has(ruleKey(r)));
  if (fresh.length) { p.suggest = [...(p.suggest || []), ...fresh].slice(-12); save(); }
}
function learnHTML(p){
  if (!p.suggest?.length) return '';
  return `<div class="learn"><b>Kya yah yaad rakhein?</b><div class="mute">Aapne model ka padha hua text badla. Agar yah aapki likhawat ki aadat hai, to aage ke notebook pages padhte waqt model ko bataya jaayega. Sirf wahi yaad rakha jaata hai jo aap "Yaad rakho" se pakka karein.</div>` +
    p.suggest.map((r, i) => `<div class="lrow"><span class="pair"><code>${esc(r.from)}</code> → <code>${esc(r.to)}</code>${r.seed ? ' <span class="mute">(sujhaav)</span>' : ''}</span>
      <input data-lnote="${i}" data-p="${p.id}" placeholder="Note (chahein to), jaise: mera 5 S jaisa dikhta hai" value="${esc(r.note || '')}" aria-label="Note">
      <button class="pri" data-act="lyes" data-i="${i}" data-p="${p.id}">Yaad rakho</button><button data-act="lno" data-i="${i}" data-p="${p.id}">Nahi</button></div>`).join('') + `</div>`;
}
function learnDecide(p, i, yes){
  const r = p.suggest?.[i]; if (!r) return;
  const note = document.querySelector(`#pg-${p.id} input[data-lnote="${i}"]`)?.value.trim() ?? r.note ?? '';
  p.suggest.splice(i, 1);
  if (yes) { if (!rules.some(x => ruleKey(x) === ruleKey(r))) rules.push({id: uid(), from: r.from, to: r.to, note, at: Date.now()}); saveRules(); toast('Yaad rakh liya. Agle notebook pages mein kaam aayega.'); }
  else p.noLearn = [...(p.noLearn || []), ruleKey(r)];
  save(); renderPage(p);
}
function paintRules(){
  $('#rulesCount').textContent = rules.length ? `(${rules.length})` : '';
  $('#rulesList').innerHTML = rules.length ? rules.map(r => `<div class="rrow" data-rid="${r.id}">
      <input data-rf="from" value="${esc(r.from)}" aria-label="Model ne kya padha"><span>→</span><input data-rf="to" value="${esc(r.to)}" aria-label="Asal mein kya hai">
      <input data-rf="note" value="${esc(r.note || '')}" placeholder="Note" aria-label="Note"><button data-rdel="${r.id}" aria-label="Niyam hatao">🗑</button></div>`).join('')
    : '<p class="help">Abhi koi niyam nahi. Notebook page ka text sudhaarkar Text tab se bahar aaiye; app poochhega ki kya yaad rakhna hai.</p>';
}

/* [G] after each pass: compile every maths segment with KaTeX; if some fail, one text-only
   request asks for minimal fixes. Only fixes that now compile are applied. */
async function fixLatex(md, onWait){
  const broken = brokenMath(md);
  if (!broken.length) return {md, fixed: 0, still: []};
  let fixes = [];
  try {
    const r = await gemini([{text: P.latexFixPrompt(broken.slice(0, 40))}], {json: true, onWait});
    const o = parseJSONLoose(r.text); fixes = Array.isArray(o) ? o : (o?.fixes || o?.segments || []);
  } catch (e) { if (e.fatal) throw e; }
  const res = applyMathFixes(md, broken, fixes);
  return {md: res.md, fixed: res.fixed.length, still: res.still};
}

async function describeFig(p, f){
  const btn = document.querySelector(`[data-act=desc][data-f="${f.id}"][data-p="${p.id}"]`); if (btn) { btn.disabled = true; btn.textContent = 'Likh raha hoon…'; }
  try {
    await pageBmp(p); f.src = null; f.hi = false; await figsReady(p);
    const ctx = p.md.slice(0, 12000);
    const pr = P.P_DESC.replaceAll('NUM', f.id).replace('CONTEXT', ctx);
    const r = await gemini([{text: pr}, imgPart(upright(p, 2400)), {inline_data: {mime_type: 'image/jpeg', data: f.src.split(',')[1]}}]);
    let d = r.text.trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
    if (!d.startsWith('>')) d = d.split('\n').map(l => '> ' + l).join('\n');
    p.md = setDesc(p.md, f.id, d); save(); await renderPage(p); toast(`Figure ${f.id} ka varnan naya likha gaya.`);
  } catch (e) { toast(e.message, 5000); renderPage(p); }
}
function setDesc(md, n, desc){
  const lines = md.split('\n'); const i = lines.findIndex(l => new RegExp(String.raw`\[\[\s*FIG\s*${n}\s*\]\]`, 'i').test(l));
  if (i < 0) return md + `\n\n[[FIG ${n}]]\n${desc}`;
  let j = i + 1; while (j < lines.length && lines[j].trim() === '') j++;
  let k = j; while (k < lines.length && lines[k].trimStart().startsWith('>')) k++;
  if (k === j) k = i + 1, j = i + 1;
  lines.splice(j, k - j, ...(desc ? desc.split('\n') : []));
  return lines.join('\n');
}

/* ---------------- rendering ---------------- */
const libs = () => window.marked && window.DOMPurify && window.katex;
function renderMD(md, figHTML){
  if (!libs()) return '<pre style="white-space:pre-wrap">' + esc(md) + '</pre>';
  const math = []; let t = md;
  const keep = (tex, d) => { math.push([tex, d]); return `@@M${math.length - 1}@@`; };
  t = t.replace(/(?<!\\)\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (m, a, b) => keep(a ?? b, true));
  t = t.replace(/\\\(([\s\S]+?)\\\)|(?<!\\)\$((?:\\\$|[^$\n])+?)\$/g, (m, a, b) => keep(a ?? b, false));   // \$ = a literal dollar
  t = t.replace(FIGRE, (m, n) => `\n\n@@F${n}@@\n\n`);
  let h = marked.parse(t, {gfm: true, breaks: true});
  h = DOMPurify.sanitize(h, {FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img'], FORBID_ATTR: ['style', 'color', 'bgcolor']});
  h = h.replace(/<p>@@F(\d+)@@<\/p>|@@F(\d+)@@/g, (m, a, b) => figHTML(+(a || b)));
  h = h.replace(/@@M(\d+)@@/g, (m, i) => { const [tex, d] = math[+i]; try { return katex.renderToString(tex, {displayMode: d, throwOnError: false, strict: 'ignore'}); } catch (e) { return esc(tex); } });
  return h;
}
const figName = (p, n) => p.pdfId ? `${slug(pdfOf(p))}-p${p.pno}${p.sub ? String.fromCharCode(97 + p.sub) : ''}-${n}.jpg` : `fig-p${pageNo(p)}-${n}.jpg`;
const figBlock = p => n => { const f = p.figs.find(f => f.id === n); if (!f) return `<p><i>[Figure ${n}]</i></p>`; return `<figure class="fig"><img alt="Figure ${n}" src="${cropFig(p, f)}"><figcaption>Figure ${n}${f.label ? ' — ' + esc(f.label) : ''} · ${esc(figName(p, n))}</figcaption></figure>`; };
const metaText = m => [m?.source, m?.subject && m.subject[0].toUpperCase() + m.subject.slice(1), m?.page_number && 'p.' + m.page_number, m?.chapter_or_topic].filter(Boolean);

function stText(p){
  if (busy.has(p.id)) return [p.status, ''];
  if (p.status === 'error') return ['Galti: ' + p.err, 'err'];
  if (p.status === 'done') return [`Taiyaar · ${p.figs.length} figure${p.figs.length === 1 ? '' : 's'}${p.model ? ' · ' + p.model : ''}${p.model && mainModel() && p.model !== mainModel() ? ' (doosre model ne poora kiya)' : ''}${p.cut ? ' · jawab beech mein kata, dobara convert kijiye' : ''}`, 'ok'];
  return ['Convert hona baaki', ''];
}
function paintStatus(p){ const el = document.querySelector(`#pg-${p.id} .st`); if (!el) return; const [t, c] = stText(p); el.textContent = t; el.className = 'st ' + c; }
function paintPhotoStatus(ph){ const el = document.querySelector(`#ph-${ph.id} .st`); if (el) el.textContent = ph.status; }
const KIND_NAME = {textbook: 'chhapi kitaab', notebook: 'haath ke notes', slide: 'slide', screenshot_of_notes: 'notes ka screenshot', screenshot_of_book: 'kitaab ka screenshot', other: 'prakar saaf nahi'};

const MODE_NAME = {local: 'Local text', localfig: 'Local text + figures', ai: 'AI'};
function pageTitle(p){
  if (p.pdfId) { const n = pdfPages(pdfOf(p) || {}).filter(x => x.pno === p.pno).length; return `${pdfOf(p)?.name || 'PDF'} · p.${p.pno}${n > 1 ? ` (${(p.sub || 0) + 1}/${n})` : ''}`; }
  const ph = photoOf(p), n = pagesOf(ph).length;
  return `Photo ${photoNo(ph)}${n > 1 ? ` · page ${p.idx + 1}/${n}` : ''}`;
}
function cardHTML(p){
  const [stx, cls] = stText(p), b = busy.has(p.id) || busy.has(p.photoId), cur = tab.get(p.id) || 'pre', ph = photoOf(p);
  const mt = metaText(p.meta);
  const badge = p.pdfId && p.mode ? ` <span class="badge ${p.mode}">${MODE_NAME[p.mode]}</span>` : '';
  const why = p.pdfId && p.mode === 'ai' && p.reasons?.length ? ' · AI kyon: ' + esc(p.reasons.join(', ')) : '';
  let h = `<div class="ph"><img alt="" src="${thumbs.get(p.id) || ''}"><div>
    <h3>${esc(pageTitle(p))}${p.pdfId ? '' : ` <span class="mute">· P${pageNo(p)}</span>`}${badge}</h3>
    <div class="meta">${esc(KIND_NAME[kindOf(p)] || '')}${mt.length ? ' · ' + esc(mt.join(' · ')) : ''}${p.hasImg && p.enhanced ? ' · roshni sudhaari' : ''}${why}</div>
    <div class="st ${cls}">${esc(stx)}</div>${p.md ? '' : qualityWarn(ph)}
    <div class="row" style="margin-top:8px">
      <button class="pri" data-act="conv" data-p="${p.id}" ${b ? 'disabled' : ''}>${p.md ? 'Dobara convert' : 'Convert'}</button>
      ${ph ? `<button data-act="quads" data-ph="${ph.id}" ${b ? 'disabled' : ''}>Pages theek karo</button>
      <button data-act="view" data-p="${p.id}" ${b ? 'disabled' : ''}>Tasveer</button>` : `<select data-pmode="${p.id}" aria-label="Is page ka tareeka" ${b ? 'disabled' : ''}>${[['', 'Tareeka: PDF jaisa'], ['local', 'Sirf text layer'], ['ai', 'AI se padho']].map(([v, t]) => `<option value="${v}" ${(p.force || '') === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`}
      <button data-act="del" data-p="${p.id}" ${b ? 'disabled' : ''} aria-label="Page hatao">🗑</button>
    </div></div></div>`;
  if (!p.md) return h;
  h += `<div class="tabs" role="tablist">
    <button role="tab" data-act="tab" data-t="pre" data-p="${p.id}" aria-selected="${cur === 'pre'}">Preview</button>
    <button role="tab" data-act="tab" data-t="txt" data-p="${p.id}" aria-selected="${cur === 'txt'}">Text</button>
    <button role="tab" data-act="tab" data-t="fig" data-p="${p.id}" aria-selected="${cur === 'fig'}">Figures (${p.figs.length})</button></div>`;
  const m = p.meta || {};
  h += `<div class="pane" ${cur === 'pre' ? '' : 'hidden'} data-pane="pre">
    <details class="metabox"><summary>Page ki jaankari (export mein upar likhi jaati hai)</summary><div class="mgrid">
      <input data-meta="source" data-p="${p.id}" placeholder="Kitaab / module" value="${esc(m.source || '')}" aria-label="Kitaab ya module">
      <input data-meta="subject" data-p="${p.id}" placeholder="Vishay" value="${esc(m.subject || '')}" aria-label="Vishay">
      <input data-meta="page_number" data-p="${p.id}" placeholder="Page number" value="${esc(m.page_number || '')}" aria-label="Page number">
      <input data-meta="chapter_or_topic" data-p="${p.id}" placeholder="Chapter / topic" value="${esc(m.chapter_or_topic || '')}" aria-label="Chapter ya topic">
    </div></details>
    ${learnHTML(p)}
    <div class="md">${renderMD(p.md, figBlock(p))}</div>`;
  const notes = [
    p.changes && ['Double-check ne kya sudhara', p.changes, false],
    p.uncertain && ['Inhe ek baar khud dekh lijiye', p.uncertain, true],
    p.arithmetic && ['Ganit mein shak: inhe jaanch lijiye', p.arithmetic, true],
    p.latexBroken?.length && ['LaTeX jo theek nahi ho saka: Text tab mein dekh lijiye', p.latexBroken.map(b => `- \`\` ${b.tex.replace(/\s+/g, ' ')} \`\` — ${b.error.replace(/\s+at position[\s\S]*$/, '')}`).join('\n'), true],
    p.latexFixed && ['LaTeX jaanch', `${p.latexFixed} jagah ganit ka LaTeX compile nahi ho raha tha; sirf compile hone laayak chhota sudhaar kiya gaya, matlab wahi hai.`, false]].filter(Boolean);
  if (notes.length) h += `<div class="notes">` + notes.map(([t, body, open]) => `<details ${open ? 'open' : ''}><summary>${t}</summary><div class="md">${renderMD(body, () => '')}</div></details>`).join('') + `</div>`;
  h += `<div class="row" style="margin-top:12px"><button data-act="copy1" data-p="${p.id}">Is page ka text copy</button><button data-act="region" data-p="${p.id}" ${b ? 'disabled' : ''}>Hissa dobara padho</button></div></div>`;
  h += `<div class="pane" ${cur === 'txt' ? '' : 'hidden'} data-pane="txt"><textarea class="ed" data-p="${p.id}" aria-label="${esc(pageTitle(p))} ka text">${esc(p.md)}</textarea><div class="mute">Yahan seedhe sudhaar sakte hain. [[FIG n]] jahan likha hai wahan figure ki tasveer lagegi.</div></div>`;
  h += `<div class="pane" ${cur === 'fig' ? '' : 'hidden'} data-pane="fig"><div class="figs">` + p.figs.map(f => `<div class="fc"><img alt="" src="${cropFig(p, f)}"><b>Figure ${f.id}</b><span class="mute">${esc(f.label)}</span>
    <button data-act="box" data-p="${p.id}" data-f="${f.id}">Dabba theek karo</button>
    <button data-act="desc" data-p="${p.id}" data-f="${f.id}">Varnan dobara likho</button></div>`).join('') +
    `</div><div class="row" style="margin-top:12px"><button data-act="addfig" data-p="${p.id}">+ Chhoota figure jodo</button></div><p class="mute">Agar kisi figure ka dabba galat kata ho to "Dabba theek karo". Dabba badalne ke baad "Varnan dobara likho" dabaiye taaki varnan nayi tasveer se mel khaaye.</p></div>`;
  return h;
}
/* [A] quality warning (never blocks converting) */
function qualityWarn(ph){
  const q = ph?.quality; if (!q || (!q.dark && !q.blurry)) return '';
  const w = q.dark && q.blurry ? 'Photo andheri aur dhundhli hai' : q.dark ? 'Photo andheri hai' : 'Photo dhundhli hai';
  return `<div class="warn">⚠ ${w} — dobara khinchiye to behtar. Phir bhi convert kar sakte hain.</div>`;
}
async function checkQuality(ph){
  try { const q = await work('quality', {blob: await photoBlob(ph)}); ph.quality = {dark: q.dark, blurry: q.blurry, p95: q.p95, lapVar: q.lapVar}; }
  catch (e) { ph.quality = {}; }
}
function photoCardHTML(ph, thumb){
  const b = busy.has(ph.id);
  const stx = ph.status === 'error' ? 'Galti: ' + ph.err : (ph.status || (ph.layout?.manual ? 'Pages taiyaar, convert hona baaki' : 'Convert hona baaki'));
  return `<div class="ph"><img alt="" src="${thumb}"><div>
    <h3>Photo ${photoNo(ph)}</h3><div class="st ${ph.status === 'error' ? 'err' : ''}">${esc(stx)}</div>${qualityWarn(ph)}
    <div class="row" style="margin-top:8px">
      <button class="pri" data-act="convph" data-ph="${ph.id}" ${b ? 'disabled' : ''}>Convert</button>
      <button data-act="quads" data-ph="${ph.id}" ${b ? 'disabled' : ''}>Pages theek karo</button>
      <button data-act="delph" data-ph="${ph.id}" ${b ? 'disabled' : ''} aria-label="Photo hatao">🗑</button>
    </div></div></div>`;
}
function cardEl(id, parent = $('#pages')){
  let el = document.getElementById(id);
  if (!el) { el = document.createElement('article'); el.className = 'card'; el.id = id; parent.append(el); }
  return el;
}
async function renderPage(p){
  if (!st.pages.includes(p)) return;
  if (p.pdfId && !document.getElementById('pg-' + p.id)) return;     // PDF page cards exist only for the part on screen
  if (p.pdfId) { const el0 = document.getElementById('pg-' + p.id); if (!el0.innerHTML) el0.innerHTML = cardHTML(p); }   // text first, pictures when rendered
  await ensureVisuals(p).catch(() => {});
  const el = p.pdfId ? document.getElementById('pg-' + p.id) : cardEl('pg-' + p.id);
  if (el) el.innerHTML = cardHTML(p);
}
let renderSeq = 0;
async function renderAll(){
  const seq = ++renderSeq, box = $('#pages'), want = [];
  for (const ph of st.photos) { const ps = pagesOf(ph); if (ps.length) ps.forEach(p => want.push('pg-' + p.id)); else want.push('ph-' + ph.id); }
  for (const el of [...box.children]) if (!want.includes(el.id)) el.remove();
  for (const id of want) { const el = cardEl(id); box.append(el); }
  paintTop(); renderPdfs();
  for (const ph of st.photos) {
    if (seq !== renderSeq) return;
    const ps = pagesOf(ph);
    if (!ps.length) { const t = await photoThumb(ph).catch(() => ''); if (seq === renderSeq && document.getElementById('ph-' + ph.id)) cardEl('ph-' + ph.id).innerHTML = photoCardHTML(ph, t); }
    for (const p of ps) { if (seq !== renderSeq) return; await renderPage(p); }
  }
}
function paintTop(){
  $('#empty').hidden = st.photos.length > 0 || st.pdfs.length > 0;
  const done = st.pages.filter(p => p.md && !p.pdfId).length, total = st.photos.reduce((n, ph) => n + Math.max(1, pagesOf(ph).length), 0);
  $('#exportBar').style.display = done ? 'block' : 'none';
  const lp = st.queue.filter(id => st.photos.some(ph => ph.id === id)).length, lq = st.queue.filter(id => id.startsWith('pdf:')).length, left = lp + lq;
  const leftT = [lp && `${lp} photo`, lq && `${lq} PDF page`].filter(Boolean).join(' + ');
  const pre = st.photos.length ? `${done}/${total} taiyaar` : '';
  $('#allState').textContent = running ? [pre, 'batch chal raha hai, screen jagi rahegi'].filter(Boolean).join(' · ')
    : st.pause && left ? `Aaj ka muft quota khatam. ${st.pause.when} jaari rakhein? ${leftT} baaki.`
    : left ? [pre, `pichhla batch beech mein ruk gaya: ${leftT} baaki`].filter(Boolean).join(' · ') : pre;
  $('#convAll').disabled = running; $('#resume').hidden = running || !left;
  for (const d of st.pdfs) paintPdf(d);
  const e = estimate(); $('#estimate').textContent = !running && e.n ? estimateText(e) : '';
  document.body.style.paddingBottom = done ? '90px' : '0';
}

/* ---------------- export ---------------- */
const ready = () => st.pages.filter(p => p.md && !p.pdfId);   // the bottom bar exports photos; each PDF has its own export
function header(p){ const mt = metaText(p.meta); return `<!-- Page ${pageNo(p)}${mt.length ? ' · ' + mt.join(' · ').replace(/--/g, '-') : ''} -->`; }
function exportText(){
  return ready().map(p => { const no = pageNo(p);
    return header(p) + '\n' + p.md.replace(FIGRE, (m, n) => { const f = p.figs.find(f => f.id === +n); return `**[Figure P${no}-${n}${f?.label ? ': ' + f.label : ''} · image: fig-p${no}-${n}.jpg]**`; });
  }).join('\n\n---\n\n');
}
async function copyText(t){ try { await navigator.clipboard.writeText(t); toast('Copy ho gaya. Ab jahan chahein paste kijiye.'); } catch (e) { const ta = document.createElement('textarea'); ta.value = t; document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast('Copy ho gaya.'); } catch (_) { toast('Copy nahi hua; Text tab se khud select kijiye.'); } ta.remove(); } }
const dataBlob = async u => (await fetch(u)).blob();
async function figFiles(){ const out = []; for (const p of ready()) { await ensureVisuals(p); for (const f of p.figs) out.push([`fig-p${pageNo(p)}-${f.id}.jpg`, cropFig(p, f)]); } return out; }
function download(name, blob){ const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000); }
async function htmlDoc(){
  for (const p of ready()) await ensureVisuals(p);
  const body = ready().map(p => { const mt = metaText(p.meta); return `<section><h2 class="pg">Page ${pageNo(p)}${mt.length ? ` <small>${esc(mt.join(' · '))}</small>` : ''}</h2>${renderMD(p.md, figBlock(p))}</section>`; }).join('<hr>');
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lipi pages</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css"><style>body{font:16px/1.55 "Noto Sans",system-ui,sans-serif;max-width:820px;margin:0 auto;padding:16px;color:#14201a}blockquote{margin:10px 0;padding:8px 12px;border-left:4px solid #ff7a1a;background:#fff6ee}figure{text-align:center;margin:12px 0}figure img{max-width:100%;border:1px solid #ddd}figcaption{font-size:13px;color:#666}.katex-display{overflow-x:auto}h2.pg{color:#0f3d2e}h2.pg small{font-size:14px;color:#666;font-weight:400}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:4px 8px}</style></head><body>${body}</body></html>`;
}

/* ---------------- editor dialog: figure box / pages (4 corners) ---------------- */
const ed = {mode: null};
const cv = $('#edCanvas');
const cssScale = () => cv.width / cv.getBoundingClientRect().width;
function edPt(e){ const r = cv.getBoundingClientRect(); return [Math.min(1000, Math.max(0, (e.clientY - r.top) / r.height * 1000)), Math.min(1000, Math.max(0, (e.clientX - r.left) / r.width * 1000))]; }
function edButtons(list){ $('#edBtns').innerHTML = list.map(([id, label, cls]) => `<button data-ed="${id}" class="${cls || ''}">${label}</button>`).join(''); }

function edDraw(){
  const x = cv.getContext('2d'), W = cv.width, H = cv.height;
  x.drawImage(ed.img, 0, 0, W, H);
  if (ed.mode === 'quads') return drawQuads(x, W, H);
  if (!ed.box) return;
  const [y0, x0, y1, x1] = ed.box;
  const r = [x0 / 1000 * W, y0 / 1000 * H, (x1 - x0) / 1000 * W, (y1 - y0) / 1000 * H];
  x.fillStyle = '#0008'; x.fillRect(0, 0, W, r[1]); x.fillRect(0, r[1] + r[3], W, H - r[1] - r[3]); x.fillRect(0, r[1], r[0], r[3]); x.fillRect(r[0] + r[2], r[1], W - r[0] - r[2], r[3]);
  x.lineWidth = Math.max(3, W / 300); x.strokeStyle = '#ff7a1a'; x.strokeRect(...r);
}
function drawQuads(x, W, H){
  const s = cssScale(), R = 22 * s;
  ed.quads.forEach((q, qi) => {
    const pts = q.map(([y, xx]) => [xx / 1000 * W, y / 1000 * H]), sel = qi === ed.sel;
    x.beginPath(); pts.forEach(([a, b], i) => i ? x.lineTo(a, b) : x.moveTo(a, b)); x.closePath();
    x.fillStyle = sel ? '#ff7a1a22' : '#1d8a5522'; x.fill();
    x.lineWidth = Math.max(3, 3 * s); x.strokeStyle = sel ? '#ff7a1a' : '#1d8a55'; x.stroke();
    const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
    x.font = `bold ${Math.round(28 * s)}px sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.fillStyle = '#000a'; x.beginPath(); x.arc(cx, cy, 24 * s, 0, 7); x.fill(); x.fillStyle = '#fff'; x.fillText(String(qi + 1), cx, cy);
    if (sel) pts.forEach(([a, b]) => { x.beginPath(); x.arc(a, b, R, 0, 7); x.fillStyle = '#ff7a1a55'; x.fill(); x.lineWidth = 2 * s; x.strokeStyle = '#fff'; x.stroke(); x.beginPath(); x.arc(a, b, 4 * s, 0, 7); x.fillStyle = '#fff'; x.fill(); });
  });
  if (ed.drag && ed.pt) { // loupe: a finger hides the corner, so show it magnified away from the finger
    const [py, px] = ed.pt, X = px / 1000 * W, Y = py / 1000 * H, LR = 70 * s, Z = 2.5;
    let lx = X - 100 * s, ly = Y - 110 * s; if (ly < LR) ly = Y + 110 * s; if (lx < LR) lx = X + 100 * s;
    x.save(); x.beginPath(); x.arc(lx, ly, LR, 0, 7); x.clip();
    x.fillStyle = '#222'; x.fillRect(lx - LR, ly - LR, 2 * LR, 2 * LR);
    const sw = 2 * LR / Z;
    x.drawImage(ed.img, (X - sw / 2) / W * ed.img.width, (Y - sw / 2) / H * ed.img.height, sw / W * ed.img.width, sw / H * ed.img.height, lx - LR, ly - LR, 2 * LR, 2 * LR);
    x.strokeStyle = '#ff7a1a'; x.lineWidth = 2 * s; x.beginPath(); x.moveTo(lx - LR, ly); x.lineTo(lx + LR, ly); x.moveTo(lx, ly - LR); x.lineTo(lx, ly + LR); x.stroke();
    x.restore(); x.beginPath(); x.arc(lx, ly, LR, 0, 7); x.lineWidth = 3 * s; x.strokeStyle = '#fff'; x.stroke();
  }
}
/* the dialog shows either the canvas or an HTML result (region re-read) */
function extra(html){ $('#edExtra').innerHTML = html; $('#edExtra').hidden = !html; document.querySelector('#dlg .cv').hidden = !!html; }
async function regionAction(a, btn){
  const p = ed.p;
  if (a === 'rread') {
    const bx = ed.box; if (!bx || bx[2] - bx[0] < 15 || bx[3] - bx[1] < 15) return toast('Pehle hisse ke chaaron taraf dabba kheenchiye.');
    btn.disabled = true; btn.textContent = 'Padh raha hoon…';
    const kind = kindOf(p);
    const parts = [{text: P.regionPrompt({kind, rules, text: p.md})}, {text: 'Image 1: the region'}, imgPart(cropCanvas(upright(p, 3072), bx, 2000, 8)), {text: 'Image 2: the whole page'}, imgPart(upright(p, 1280), 0.85)];
    const r = await gemini(parts, {json: true, onWait: s => btn.textContent = s});
    let o; try { o = parseJSONLoose(r.text); } catch (e) { throw new Error('Jawab samajh nahi aaya; dobara koshish kijiye.'); }
    const find = typeof o?.find === 'string' ? o.find : '', repl = typeof o?.replace === 'string' ? o.replace : '';
    if (!repl) throw new Error('Model ne is hisse ka text nahi diya; dabba thoda bada karke dobara koshish kijiye.');
    const count = find ? p.md.split(find).length - 1 : 0;
    ed.region = {find, repl, count};
    if (count === 1) {
      const d = diffHTML(find, repl);
      edButtons([['rok', 'Theek hai', 'pri'], ['rno', 'Rehne do']]);
      $('#edTitle').textContent = 'Hissa dobara padha: badlaav dekhiye';
      $('#edHelp').textContent = 'Laal hissa hatega, hara hissa judega. Pasand ho to "Theek hai" dabaiye.';
      extra(`<div class="dh"><b>Pehle</b><pre>${d.before}</pre><b>Ab</b><pre>${d.after}</pre><b>Kaisa dikhega</b><div class="md">${renderMD(repl, () => '')}</div></div>`);
    } else {
      edButtons([['rcopy', 'Copy karo', 'pri'], ['rno', 'Band karo']]);
      $('#edTitle').textContent = 'Hissa dobara padha';
      $('#edHelp').textContent = 'Yah hissa maujooda text mein theek-theek nahi mila, isliye app khud nahi badal raha. Neeche ka text copy karke Text tab mein sahi jagah lagaiye.';
      extra(`<textarea class="ed" id="regionOut" readonly>${esc(repl)}</textarea><div class="md">${renderMD(repl, () => '')}</div>`);
    }
    return;
  }
  if (a === 'rok') {
    const {find, repl} = ed.region;
    p.md = p.md.replace(find, () => repl);
    if (p.modelMd && p.modelMd.split(find).length === 2) p.modelMd = p.modelMd.replace(find, () => repl);   // a model change, not the writer's
    $('#dlg').close(); extra(''); save(); renderPage(p); return toast('Badal diya.');
  }
  if (a === 'rcopy') return copyText(ed.region.repl);
  if (a === 'rno') { $('#dlg').close(); extra(''); }
}
function showDialog(img, title, help){
  extra('');
  ed.img = img; cv.width = img.width; cv.height = img.height;
  $('#edTitle').textContent = title; $('#edHelp').textContent = help;
  if (!$('#dlg').open) $('#dlg').showModal();
  edDraw();
}
async function openBox(p, f, mode){
  await pageBmp(p); Object.assign(ed, {mode, p, f, box: f ? [...f.box] : null, start: null}); extra('');
  if (mode === 'region') {
    edButtons([['rread', 'Dobara padho', 'pri']]);
    return showDialog(upright(p, 1600), 'Hissa dobara padho', 'Jis hisse ka text galat padha gaya hai, uske chaaron taraf ungli se dabba kheenchiye. Sirf wahi hissa zoom karke dobara padha jaayega; baaki text waisa hi rahega.');
  }
  edButtons([['save', 'Save', 'pri'], ...(f ? [['delfig', 'Figure hatao']] : [])]);
  showDialog(upright(p, 1600), f ? `Figure ${f.id} ka dabba` : 'Naya figure: dabba kheenchiye', 'Ungli se figure ke chaaron taraf naya dabba kheenchiye. Labels aur naap ki lines bhi andar aayein.');
}
async function openQuads(ph){
  const bmp = await photoBmp(ph), ps = pagesOf(ph);
  const quads = ps.length ? ps.map(p => p.quad.map(pt => [...pt])) : (ph.layout?.pages || [{quad: FULL_QUAD}]).map(p => p.quad.map(pt => [...pt]));
  Object.assign(ed, {mode: 'quads', ph, bmp, rot: ph.rot, quads, orig: {rot: ph.rot, quads: JSON.stringify(quads)}, sel: 0, drag: null, pt: null, sure: false});
  edButtons([['rl', '↺'], ['rr', '↻'], ['one', 'Ek hi page'], ['add', '+ Page'], ['rm', 'Page hatao'], ['full', 'Poori photo'], ['reset', 'Reset'], ['save', 'Save', 'pri']]);
  showDialog(rotCanvas(bmp, ed.rot, 1600), `Photo ${photoNo(ph)}: pages`, 'Har page ke 4 kone ungli se kheench kar kaagaz ke kinaaron par rakhiye. Kisi page par tap karke use chuniye. Kitaab ka doosra khula page alag page hai; bagal ki patli patti page nahi hai.');
}
/* [D] the page image the model reads; compare with the original (no enhancement) and switch it per page */
async function openView(p){
  await pageBmp(p);
  Object.assign(ed, {mode: 'view', p, showOrig: false, origImg: null, box: null});
  viewUI();
}
function viewUI(){
  const p = ed.p, img = ed.showOrig ? ed.origImg : upright(p, 1600);
  edButtons([...(p.enhanced ? [['vorig', ed.showOrig ? 'Sudhari hui dikhao' : 'Asli dikhao']] : []), ['venh', p.enhanced ? 'Is page par sudhaar band karo' : 'Is page par sudhaar lagao']]);
  showDialog(img, `${pageTitle(p)}: ${ed.showOrig ? 'asli tasveer' : p.enhanced ? 'roshni sudhaari tasveer' : 'tasveer'}`,
    p.enhanced ? 'Model yahi sudhaari hui tasveer padhta hai: kaagaz ek-sa safed, syahi gehri, pen ke rang wahi. Agar kuch fika ya gayab lage to sudhaar band kar dijiye.'
      : 'Is page par roshni sudhaar nahi laga (roshni pehle se ek-si thi, slide/screenshot tha, ya setting band hai). Chhaaya ho to sudhaar lagaakar dekhiye.');
}
async function viewAction(a, btn){
  const p = ed.p, ph = photoOf(p);
  if (a === 'vorig') {
    if (!ed.origImg) {
      btn.disabled = true;
      const [r] = await work('pages', {blob: await photoBlob(ph), rot: ph.rot, kind: kindOf(p), pages: [{quad: p.quad, columns: p.columns, dense: p.dense, mode: 'never'}]});
      const bm = await createImageBitmap(r.blob); ed.origImg = rotCanvas(bm, p.rot, 1600); bm.close?.();
    }
    ed.showOrig = !ed.showOrig; return viewUI();
  }
  if (a === 'venh') {
    btn.disabled = true; btn.textContent = 'Bana raha hoon…';
    p.enhMode = p.enhanced ? 'never' : 'always';
    await makePageImages(ph, [p]);
    thumbs.delete(p.id); p.figs.forEach(f => f.src = null);
    ed.showOrig = false; save(); renderPage(p); viewUI();
    if (p.md) toast('Tasveer badal gayi. Text par asar ke liye "Dobara convert" dabaiye.', 5000);
  }
}
function nearestCorner(pt){
  const s = cssScale(), W = cv.width, H = cv.height; let best = null, bd = 34 * s;
  ed.quads.forEach((q, qi) => q.forEach(([y, x], ci) => { const d = Math.hypot((x - pt[1]) / 1000 * W, (y - pt[0]) / 1000 * H); if (d < bd && (qi === ed.sel || best === null)) { bd = d; best = [qi, ci]; } }));
  return best;
}
function inside(q, [y, x]){ let c = false; for (let i = 0, j = 3; i < 4; j = i++) { const [yi, xi] = q[i], [yj, xj] = q[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; }

cv.addEventListener('pointerdown', e => {
  if (ed.mode === 'view') return;
  cv.setPointerCapture(e.pointerId); const pt = edPt(e);
  if (ed.mode === 'quads') {
    const nc = nearestCorner(pt);
    if (nc) { ed.sel = nc[0]; ed.drag = nc; ed.pt = pt; }
    else { const qi = ed.quads.findIndex(q => inside(q, pt)); if (qi >= 0) ed.sel = qi; }
    return edDraw();
  }
  ed.start = pt; ed.box = [...pt, ...pt]; edDraw();
});
cv.addEventListener('pointermove', e => {
  if (ed.mode === 'view') return;
  if (ed.mode === 'quads') { if (!ed.drag) return; const pt = edPt(e); ed.pt = pt; ed.quads[ed.drag[0]][ed.drag[1]] = pt.map(Math.round); return edDraw(); }
  if (!ed.start) return; const [y, x] = edPt(e), [sy, sx] = ed.start; ed.box = [Math.min(sy, y), Math.min(sx, x), Math.max(sy, y), Math.max(sx, x)]; edDraw();
});
cv.addEventListener('pointerup', () => {
  if (ed.mode === 'quads' && ed.drag) { ed.quads[ed.drag[0]] = orderQuad(ed.quads[ed.drag[0]]); ed.drag = null; ed.pt = null; return edDraw(); }
  ed.start = null;
});
$('#edClose').onclick = () => { $('#dlg').close(); extra(''); };
$('#edBtns').addEventListener('click', async e => {
  const b = e.target.closest('button[data-ed]'); if (!b) return; const a = b.dataset.ed;
  if (ed.mode === 'quads') return quadAction(a, b);
  if (ed.mode === 'view') return viewAction(a, b).catch(err => toast(err.message, 5000));
  if (ed.mode === 'region') return regionAction(a, b).catch(err => { toast(err.message, 6000); b.disabled = false; });
  if (a === 'save') return saveBox();
  if (a === 'delfig') { const {p, f} = ed; p.figs = p.figs.filter(x => x !== f); p.md = setDesc(p.md, f.id, '').replace(new RegExp(String.raw`\n?\[\[\s*FIG\s*${f.id}\s*\]\]\n?`, 'i'), '\n'); $('#dlg').close(); save(); renderPage(p); }
});
function saveBox(){
  const {p, box: bx} = ed;
  if (!bx || bx[2] - bx[0] < 15 || bx[3] - bx[1] < 15) return toast('Pehle chaaron taraf dabba kheenchiye.');
  if (ed.mode === 'box' && ed.f) { ed.f.box = bx.map(Math.round); ed.f.src = null; ed.f.hi = false; }
  else if (ed.mode === 'newfig') { const id = Math.max(0, ...p.figs.map(f => f.id)) + 1; p.figs.push({id, label: '', box: bx.map(Math.round)}); p.md += `\n\n[[FIG ${id}]]\n> **Figure ${id}:** (varnan baaki: Figures tab mein "Varnan dobara likho" dabaiye, aur [[FIG ${id}]] ko Text tab mein sahi jagah le jaaiye)`; tab.set(p.id, 'fig'); }
  $('#dlg').close(); save(); renderPage(p);
}
async function quadAction(a, btn){
  const redraw = () => { ed.img = rotCanvas(ed.bmp, ed.rot, 1600); cv.width = ed.img.width; cv.height = ed.img.height; edDraw(); };
  if (a === 'rl' || a === 'rr') { const d = a === 'rr' ? 90 : -90; ed.rot = normDeg(ed.rot + d); ed.quads = ed.quads.map(q => orderQuad(rotQuad(q, d))); return redraw(); }
  if (a === 'one') { const ys = ed.quads.flat().map(p => p[0]), xs = ed.quads.flat().map(p => p[1]); const [y0, y1, x0, x1] = [Math.min(...ys), Math.max(...ys), Math.min(...xs), Math.max(...xs)]; ed.quads = [[[y0, x0], [y0, x1], [y1, x1], [y1, x0]]]; ed.sel = 0; return edDraw(); }
  if (a === 'add') { ed.quads.push([[250, 250], [250, 750], [750, 750], [750, 250]]); ed.sel = ed.quads.length - 1; return edDraw(); }
  if (a === 'rm') { if (ed.quads.length > 1) { ed.quads.splice(ed.sel, 1); ed.sel = 0; } else toast('Kam se kam ek page chahiye.'); return edDraw(); }
  if (a === 'full') { ed.quads[ed.sel] = FULL_QUAD.map(p => [...p]); return edDraw(); }
  if (a === 'reset') { const ph = ed.ph; ed.rot = ph.rot; ed.quads = (ph.layout?.pages && !ph.layout.manual ? ph.layout.pages : [{quad: FULL_QUAD}]).map(p => p.quad.map(pt => [...pt])); ed.sel = 0; return redraw(); }
  if (a === 'save') {
    const ph = ed.ph, old = pagesOf(ph);
    if (ed.rot === ed.orig.rot && JSON.stringify(ed.quads) === ed.orig.quads) return $('#dlg').close();
    const same = (q1, q2) => q1.every((pt, i) => Math.abs(pt[0] - q2[i][0]) < 2 && Math.abs(pt[1] - q2[i][1]) < 2);
    const keep = ed.rot === ph.rot ? ed.quads.map(q => old.find(p => same(p.quad, q)) || null) : ed.quads.map(() => null);
    const lost = old.filter(p => p.md && !keep.includes(p));
    if (lost.length && !ed.sure) { ed.sure = true; btn.textContent = 'Pakka? Badle pages ka text hatega'; return; }
    for (const p of old) if (!keep.includes(p)) await dropPage(p);
    const kind = ph.layout?.kind;
    ed.quads.forEach((q, i) => {
      const k = keep[i];
      if (k) { k.idx = i; return; }
      const lp = ph.layout?.pages?.[i], np = newPage(ph, {quad: q, columns: [], dense: true, meta: lp?.meta || {}}, i, kind || 'other');
      st.pages.push(np);
    });
    ph.rot = ed.rot;
    ph.layout = {...(ph.layout || {}), manual: true, pages: ed.quads.map((q, i) => ({quad: q, columns: [], dense: true, meta: ph.layout?.pages?.[i]?.meta || {}}))};
    if (!ph.layout.kind && !old.length) { /* kind comes from the layout pass at convert time */ }
    sortPages(); $('#dlg').close(); save(); renderAll();
    toast('Pages save ho gaye. Badle hue pages ko "Convert" kijiye.');
  }
}

/* ---------------- events ---------------- */
async function addFiles(list){
  const added = [];
  for (const file of list) {
    if (!file.type.startsWith('image/')) continue;
    const ph = {id: uid(), name: file.name, rot: 0, layout: null, status: '', err: ''};
    await idb.put('photo:' + ph.id, file); photoBlobs.set(ph.id, file);
    st.photos.push(ph); added.push(ph);
  }
  save(); renderAll();
  for (const ph of added) await checkQuality(ph);
  if (added.length) { save(); renderAll(); }
}
$('#cam').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; addFiles(fs); };
$('#gal').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; addFiles(fs); };
const needsWork = ph => !ph.layout?.kind || !pagesOf(ph).length || pagesOf(ph).some(p => !p.md);
const todoPhotos = () => st.photos.filter(ph => !busy.has(ph.id) && needsWork(ph));
const fast = () => LS.get('fast', '0') === '1';
/* [J] request estimate shown before a batch starts */
function estimate(list = todoPhotos()){
  let lay = 0, read = 0;
  for (const ph of list) { if (!ph.layout?.kind) { lay++; read++; } else read += Math.max(1, pagesOf(ph).filter(p => !p.md).length); }
  const ver = fast() ? 0 : read;
  return {lay, read, ver, n: lay + read + ver};
}
const estimateText = e => `Is batch mein lagbhag ${e.n} requests lagengi: ` + [e.lay && `layout ${e.lay}`, `padhna ${e.read}`, e.ver && `double-check ${e.ver}`].filter(Boolean).join(' + ') + (e.ver ? '' : ' (Tez: double-check nahi)') + '; kabhi-kabhi +1 LaTeX sudhaar.' + (e.lay ? ' Do khule page wali photo se 2 page bante hain, tab thodi zyada.' : '');
/* [J] batch queue: one photo at a time, saved after each, survives a reload ("Jaari rakho"); screen kept awake */
let running = false, wake = null;
async function lockScreen(){
  try { if (running && !wake && navigator.wakeLock && document.visibilityState === 'visible') { wake = await navigator.wakeLock.request('screen'); wake.addEventListener?.('release', () => { wake = null; }); } } catch (e) { wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') lockScreen(); });
async function runQueue(){
  if (running) return; running = true; paintTop(); await lockScreen();
  try {
    while (st.queue.length) {
      const id = st.queue[0];
      if (id.startsWith('pdf:')) { const [, did, n] = id.split(':'), d = st.pdfs.find(x => x.id === did); if (d) await convertPdfToken(d, +n); }
      else { const ph = st.photos.find(x => x.id === id); if (ph && needsWork(ph)) await convertPhoto(ph); }
      st.queue.shift(); await save(true); paintTop();
    }
  } catch (e) {
    if (e.allQuota) { st.pause = {pt: ptDate(), when: resetText()}; toast(`Aaj ka muft quota khatam. ${st.pause.when} jaari rakhein? Ab tak ke pages save hain.`, 9000); }
    else toast(e.message, 8000);
  }
  finally { running = false; const w = wake; wake = null; try { await w?.release(); } catch (e) {} await save(true); paintTop(); }
}
$('#convAll').onclick = () => {
  const todo = todoPhotos().filter(ph => !st.queue.includes(ph.id));
  if (!todo.length && !st.queue.length) return toast('Sab pages pehle se taiyaar hain. Kisi ko dobara chahiye to uska "Dobara convert" dabaiye.');
  if (todo.length) toast(estimateText(estimate(todo)), 6000);
  st.queue.push(...todo.map(ph => ph.id)); save(true); runQueue();
};
/* "Jaari rakho": after a quota pause, try every model again (the user may know the quota is back) */
function resumeQueue(){ if (st.pause) { st.pause = null; LSJ.set('spent', {}); save(true); } runQueue(); }
$('#resume').onclick = resumeQueue;
/* the app stays open overnight: carry on by itself once Google's day has turned */
setInterval(() => { if (st.pause && !running && st.queue.length && ptDate() !== st.pause.pt) resumeQueue(); }, 60000);
async function onCardClick(e){
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const act = b.dataset.act, p = st.pages.find(x => x.id === b.dataset.p), ph = st.photos.find(x => x.id === b.dataset.ph);
  const f = p?.figs.find(f => f.id === +b.dataset.f);
  if (act === 'conv' && p) { if (p.md && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka? Purana text hatega'; return; }
    if (p.pdfId) { const d = pdfOf(p); return convertPdfPage(p).catch(err => toast(err.message, 6000)).finally(() => { save(); paintPdf(d); }); }
    const pph = photoOf(p);
    if (!pph.layout?.kind) return convertPhoto(pph).catch(err => toast(err.message, 6000));
    busy.add(pph.id); renderAll();
    try { if (!p.hasImg) await makePageImages(pph, [p]); busy.delete(pph.id); await convertPage(p); } catch (err) { toast(err.message, 6000); } finally { busy.delete(pph.id); renderAll(); } }
  else if (act === 'convph' && ph) convertPhoto(ph).catch(err => toast(err.message, 6000));
  else if (act === 'quads' && ph) openQuads(ph);
  else if (act === 'view' && p) openView(p);
  else if (act === 'del' && p && p.pdfId) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao?'; return; } const d = pdfOf(p); await dropPage(p); save(); paintPdfCards(d); paintPdf(d); }
  else if (act === 'del' && p) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao?'; return; } const pph = photoOf(p); await dropPage(p); if (!pagesOf(pph).length) await dropPhoto(pph); else pagesOf(pph).forEach((x, i) => x.idx = i); save(); renderAll(); }
  else if (act === 'delph' && ph) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao?'; return; } await dropPhoto(ph); save(); renderAll(); }
  else if (act === 'tab' && p) { if (tab.get(p.id) === 'txt' && b.dataset.t !== 'txt') learnFrom(p); tab.set(p.id, b.dataset.t); renderPage(p); }
  else if ((act === 'lyes' || act === 'lno') && p) learnDecide(p, +b.dataset.i, act === 'lyes');
  else if (act === 'region' && p) openBox(p, null, 'region');
  else if (act === 'copy1' && p && p.pdfId) copyText(pdfPageText(p));
  else if (act === 'copy1' && p) { const no = pageNo(p); copyText(header(p) + '\n' + p.md.replace(FIGRE, (m, n) => `**[Figure P${no}-${n} · image: fig-p${no}-${n}.jpg]**`)); }
  else if (act === 'box' && p) openBox(p, f, 'box');
  else if (act === 'addfig' && p) openBox(p, null, 'newfig');
  else if (act === 'desc' && p && f) describeFig(p, f);
}
$('#pages').addEventListener('click', onCardClick);
$('#pdfs').addEventListener('click', e => { if (e.target.closest('.card[id^="pg-"] button[data-act]')) onCardClick(e); });
async function dropPhoto(ph){ for (const p of pagesOf(ph)) await dropPage(p); st.photos = st.photos.filter(x => x !== ph); photoBlobs.delete(ph.id); photoBmps.delete(ph.id); await idb.del('photo:' + ph.id).catch(() => {}); }
let typeT;
function onCardInput(e){
  const ln = e.target.closest('input[data-lnote]');
  if (ln) { const p = st.pages.find(x => x.id === ln.dataset.p), r = p?.suggest?.[+ln.dataset.lnote]; if (r) { r.note = ln.value; save(); } return; }
  const mi = e.target.closest('input[data-meta]');
  if (mi) { const p = st.pages.find(x => x.id === mi.dataset.p); if (p) { p.meta = {...(p.meta || {}), [mi.dataset.meta]: mi.value.trim() || null}; save(); } return; }
  const ta = e.target.closest('textarea.ed'); if (!ta) return; const p = st.pages.find(x => x.id === ta.dataset.p); if (!p) return;
  p.md = ta.value; clearTimeout(typeT);
  typeT = setTimeout(() => { save(); const pane = document.querySelector(`#pg-${p.id} [data-pane=pre] .md`); if (pane) pane.innerHTML = renderMD(p.md, figBlock(p)); }, 500);
}
$('#pages').addEventListener('input', onCardInput);
$('#pdfs').addEventListener('input', e => { if (e.target.closest('.card[id^="pg-"]')) onCardInput(e); });

$('#copyAll').onclick = () => copyText(exportText());
$('#shareAll').onclick = async () => {
  try {
    const files = [new File([exportText()], 'pages.md', {type: 'text/plain'})];
    for (const [n, u] of await figFiles()) files.push(new File([await dataBlob(u)], n, {type: 'image/jpeg'}));
    if (navigator.canShare?.({files})) await navigator.share({files, title: 'Lipi pages'});
    else toast('Is browser mein files share nahi hoti. Text copy karke figures alag download kijiye.', 5000);
  } catch (e) { if (e.name !== 'AbortError') toast('Share nahi hua: ' + e.message, 5000); }
};
$('#dlHtml').onclick = async () => download('lipi-pages.html', new Blob([await htmlDoc()], {type: 'text/html'}));
$('#dlFigs').onclick = async () => { const fs = await figFiles(); if (!fs.length) return toast('Koi figure nahi hai.'); for (const [n, u] of fs) { download(n, await dataBlob(u)); await sleep(350); } };

/* ---------------- [M] PDF input ----------------
   A PDF is {id, name, size, n, sel, quick, verify, force, part, view, store}. Its pages become ordinary
   pages {pdfId, pno, sub, mode, …} only when they are converted, so a 1000-page PDF costs nothing until used.
   The file is read in ranges (pdfin.js); every PDF.js page job runs one at a time (withPage). */
let PX = null;
const pdfMod = async () => PX || (PX = await import('./pdfin.js'));
const pdfFiles = new Map(), pdfDocs = new Map(), pdfPw = new Map();   // this session only: file, open document, password
const slug = d => (d?.name || 'pdf').replace(/\.pdf$/i, '').replace(/[^\w\u0900-\u097F-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'pdf';
const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const mb = n => n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB';
const figKey = (p, f) => `pfig:${p.id}:${f.id}`;
const isFull = q => JSON.stringify(q || FULL_QUAD) === JSON.stringify(FULL_QUAD);

/* "1-20, 35, 40-45" -> Set of page numbers (null if it cannot be read) */
function parseRange(s, n){
  const out = new Set(), t = String(s || '').replace(/\s*[-–]\s*/g, '-').trim();
  if (!t) return out;
  for (const part of t.split(/[,;\s]+/)) {
    if (!part) continue;
    const m = part.match(/^(\d+)(?:-(\d+))?$/); if (!m) return null;
    let a = +m[1], b = m[2] ? +m[2] : a; if (a > b) [a, b] = [b, a];
    for (let i = Math.max(1, a); i <= Math.min(n, b); i++) out.add(i);
  }
  return out;
}
function fmtRange(set){
  const a = [...set].sort((x, y) => x - y), out = [];
  for (let i = 0; i < a.length; i++) { let j = i; while (j + 1 < a.length && a[j + 1] === a[j] + 1) j++; out.push(j > i ? `${a[i]}-${a[j]}` : `${a[i]}`); i = j; }
  return out.join(', ');
}
const selCache = new Map();
function getSel(d){ const c = selCache.get(d.id); if (c && c.s === d.sel) return c.set; const set = parseRange(d.sel, d.n) || new Set(); selCache.set(d.id, {s: d.sel, set}); return set; }
function setSel(d, set){ d.sel = fmtRange(set); save(); paintPdf(d); paintGrid(d, true); quickScan(d); }

/* ---- file, document, one page at a time ---- */
async function pdfBlob(d){
  if (pdfFiles.has(d.id)) return pdfFiles.get(d.id);
  if (d.store === 'idb') { const b = await idb.get('pdf:' + d.id).catch(() => null); if (b) { pdfFiles.set(d.id, b); return b; } }
  return null;
}
/* ask: may show the password dialog (only for things the user started; thumbnails and the estimate never ask) */
async function pdfDoc(d, ask = true){
  if (pdfDocs.has(d.id)) { const v = pdfDocs.get(d.id); pdfDocs.delete(d.id); pdfDocs.set(d.id, v); return v; }
  const blob = await pdfBlob(d);
  if (!blob) throw Object.assign(new ApiError(`"${d.name}" ki file is session mein nahi hai. PDF card par "File dobara chuniye" se wahi file chuniye.`, true), {nofile: true});
  const X = await pdfMod();
  const pr = X.openPdf(blob, {password: pdfPw.get(d.id), askPassword: ask ? wrong => askPassword(d, wrong) : null})
    .then(({doc, password}) => { if (password) pdfPw.set(d.id, password); return doc; });
  pdfDocs.set(d.id, pr); pr.catch(() => pdfDocs.delete(d.id));
  while (pdfDocs.size > 2) { const [k, v] = pdfDocs.entries().next().value; pdfDocs.delete(k); v.then(doc => doc.loadingTask.destroy()).catch(() => {}); }
  return pr;
}
let pdfChain = Promise.resolve(), pageJobs = 0;
function withPage(d, pno, fn, ask = true){
  const run = pdfChain.then(async () => {
    const doc = await pdfDoc(d, ask), page = await doc.getPage(pno);
    try { return await fn(page, doc); }
    finally { page.cleanup(); if (++pageJobs % 25 === 0) await doc.cleanup().catch(() => {}); }
  });
  pdfChain = run.catch(() => {});
  return run;
}
const toDataURL = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
function plainCanvas(oc){ const c = document.createElement('canvas'); c.width = oc.width; c.height = oc.height; c.getContext('2d').drawImage(oc, 0, 0); return c; }

/* ---- dialogs: password, storage ---- */
function askPassword(d, wrong){
  return new Promise(res => {
    const dl = $('#pwDlg');
    $('#pwMsg').textContent = wrong ? 'Yah password galat hai. Dobara likhiye.' : `"${d.name}" password se band hai. Iska password likhiye (sirf is session mein yaad rahega, kahin save nahi hoga).`;
    $('#pwIn').value = ''; dl.returnValue = '';
    dl.onclose = () => res(dl.returnValue === 'ok' ? $('#pwIn').value : null);
    dl.showModal(); $('#pwIn').focus();
  });
}
function askStorage(need, free){
  return new Promise(res => {
    const dl = $('#stDlg');
    $('#stMsg').textContent = `Is PDF ko save karne ke liye lagbhag ${mb(need)} jagah chahiye, par browser ke paas abhi sirf ${mb(Math.max(0, free))} khaali hai. ` +
      'Save kiye bina bhi is session mein poori PDF chal sakti hai; bas app band ya reload hone ke baad aage badhne ke liye wahi file dobara chunni padegi. Bane hue pages ka text hamesha save rehta hai.';
    dl.returnValue = ''; dl.onclose = () => res(dl.returnValue === 'session' ? 'session' : null);
    dl.showModal();
  });
}
async function storePdf(d, file){
  try { await navigator.storage?.persist?.(); } catch (e) {}
  let free = Infinity;
  try { const e = await navigator.storage?.estimate?.(); if (e?.quota) free = e.quota - (e.usage || 0); } catch (e) {}
  const need = file.size + 30e6;
  if (free < need) return askStorage(need, free);
  try { await idb.put('pdf:' + d.id, file); return 'idb'; }
  catch (e) { return askStorage(need, free); }
}

/* ---- adding ---- */
async function addPdfs(list){
  for (const file of list) {
    const d = {id: uid(), name: file.name || 'document.pdf', size: file.size, n: 0, sel: '', quick: '', verify: 'ai', force: 'auto', part: 20, view: 0, store: 'session'};
    pdfFiles.set(d.id, file);
    toast(`"${d.name}" khol raha hoon…`);
    let doc;
    try { doc = await pdfDoc(d); }
    catch (e) { pdfFiles.delete(d.id); toast(e.message, 8000); continue; }
    d.n = doc.numPages; d.sel = `1-${d.n}`; d.quick = '?'.repeat(d.n);
    const how = await storePdf(d, file);
    if (!how) { pdfFiles.delete(d.id); pdfDocs.get(d.id)?.then(x => x.loadingTask.destroy()).catch(() => {}); pdfDocs.delete(d.id); toast('PDF nahi jodi gayi.'); continue; }
    d.store = how;
    st.pdfs.push(d); save(true); renderPdfs(); paintTop();
    toast(`"${d.name}": ${pl(d.n, 'page')}. Pages chuniye, phir "Convert" dabaiye.`, 5000);
    quickScan(d);
  }
}
$('#pdfIn').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; addPdfs(fs); };

/* ---- estimate: a cheap text-layer look at each selected page (no images decoded) ---- */
function setQuick(d, pno, ch){ if (!d.quick || d.quick.length !== d.n) d.quick = '?'.repeat(d.n); d.quick = d.quick.slice(0, pno - 1) + ch + d.quick.slice(pno); }
const scanning = new Set();
async function quickScan(d){
  if (scanning.has(d.id)) return; scanning.add(d.id);
  try {
    const X = await pdfMod(); let k = 0;
    for (const pno of [...getSel(d)].sort((a, b) => a - b)) {
      if (!st.pdfs.includes(d)) return;
      if ((d.quick || '')[pno - 1] && d.quick[pno - 1] !== '?') continue;
      const r = await withPage(d, pno, page => X.quickPage(page), false);
      setQuick(d, pno, !r.ai ? 'L' : r.chars ? 'A' : 'S');
      if (++k % 20 === 0) { paintPdf(d); save(); }
    }
  } catch (e) { /* no file this session, or a broken page: the estimate stays rough */ }
  finally { scanning.delete(d.id); paintPdf(d); save(); }
}
const DAY_REQ = 100;   // a cautious guess of free requests per day across the models
function pdfVerify(d, mode){ if (fast()) return false; return d.verify === 'all' || (d.verify === 'ai' && mode === 'ai'); }
function pdfEstimate(d){
  const done = new Set(pdfPages(d).filter(p => p.md).map(p => p.pno));
  const todo = [...getSel(d)].filter(n => !done.has(n));
  const c = {L: 0, F: 0, A: 0, S: 0, '?': 0};
  for (const n of todo) { let q = (d.quick || '')[n - 1] || '?'; if (d.force === 'ai' && q !== '?') q = q === 'S' ? 'S' : 'A'; if (d.force === 'local' && q !== '?') q = 'L'; c[q] = (c[q] || 0) + 1; }
  const cost = {L: pdfVerify(d, 'local') ? 1 : 0, F: 1 + (pdfVerify(d, 'local') ? 1 : 0), A: 1 + (pdfVerify(d, 'ai') ? 1 : 0), S: 2 + (pdfVerify(d, 'ai') ? 1 : 0)};
  const known = c.L + c.F + c.A + c.S, kreq = c.L * cost.L + c.F * cost.F + c.A * cost.A + c.S * cost.S;
  const avg = known ? kreq / known : cost.A;
  return {pages: todo.length, local: c.L + c.F, ai: c.A + c.S, unknown: c['?'], req: Math.round(kreq + c['?'] * avg)};
}
function pdfEstimateText(d){
  const e = pdfEstimate(d);
  if (!e.pages) return getSel(d).size ? 'Chune hue sab pages taiyaar hain.' : 'Koi page nahi chuna.';
  const days = Math.ceil(e.req / DAY_REQ);
  return `${pl(e.pages, 'page')}: ${e.local} bina API (text layer), ${e.ai} AI se${e.unknown ? `, ${e.unknown} abhi jaanche ja rahe hain` : ''}, lagbhag ${e.req} requests. ` +
    (!e.req ? 'Koi request nahi lagegi.' : days <= 1 ? 'Muft quota mein shayad aaj hi ho jaayega.' : `Muft quota mein shayad ${days} din lagenge; app khud ruk kar agle din jaari rakhega.`) +
    (e.local ? ' Jin pages mein figure hain, unke varnan ke liye +1 request.' : '');
}

/* ---- converting one PDF page: decide the mode, then reuse the photo pipeline ---- */
function newPdfPage(d, pno, sub){
  return {id: uid(), pdfId: d.id, pno, sub, idx: sub, quad: FULL_QUAD, columns: [], dense: true, meta: {}, kind: 'textbook', rot: 0, lrot: 0,
    md: '', modelMd: '', figs: [], changes: '', uncertain: '', arithmetic: '', status: '', err: '', enhMode: null, mode: null, force: null};
}
async function convertPdfToken(d, pno){
  let recs = pdfPages(d).filter(p => p.pno === pno);
  if (!recs.length) { recs = [newPdfPage(d, pno, 0)]; st.pages.push(recs[0]); sortPages(); paintPdfCards(d); }
  if (recs.every(p => p.md)) return;
  await convertPdfPage(recs[0]);
}
/* the page image the AI reads: rendered at ~3000 px; scans that look grey are enhanced; a layout
   (rotation / page quad from the layout pass) goes through the same worker as photos */
async function makePdfImage(p){
  const d = pdfOf(p), X = await pdfMod();
  const r = await withPage(d, p.pno, async page => {
    const c = await X.renderCanvas(page, X.scaleFor(page, 3000));
    const grey = !!p.scanned && enhMode() !== 'never' && X.paperLevel(c) < 225;
    const out = {blob: await X.canvasBlob(c, 'image/jpeg', 0.92), w: c.width, h: c.height, grey};
    X.freeCanvas(c); return out;
  });
  let blob = r.blob;
  if (r.grey || p.lrot || !isFull(p.quad)) {
    const [w] = await work('pages', {blob, rot: p.lrot || 0, kind: kindOf(p), pages: [{quad: p.quad || FULL_QUAD, columns: p.columns, dense: p.dense, mode: r.grey ? 'always' : 'never'}]});
    blob = w.blob; Object.assign(p, {w: w.w, h: w.h, enhanced: w.enhanced, tiles: w.tiles});
  } else Object.assign(p, {w: r.w, h: r.h, enhanced: false, tiles: tileBoxes(p.columns, p.dense)});
  await idb.put('pimg:' + p.id, blob); p.hasImg = true;
  pageBmps.get(p.id)?.close?.(); pageBmps.delete(p.id); dropUp(p);
}
/* figure crops of a PDF page: the region re-rendered at up to 3x, so vector figures stay sharp.
   Pages cut by a layout quad (scans) are cropped from the page image like photos. */
async function pdfFigs(p){
  const d = pdfOf(p); if (!d) return;
  for (const f of p.figs) {
    if (f.src) continue;
    if (f.hi) { const b = await idb.get(figKey(p, f)).catch(() => null); if (b) { f.src = await toDataURL(b); continue; } f.hi = false; }
    if (p.lrot || !isFull(p.quad) || !(await pdfBlob(d))) { await pageBmp(p).catch(() => {}); cropFig(p, f); continue; }
    const X = await pdfMod();
    const b = await withPage(d, p.pno, async page => {
      const vp = page.getViewport({scale: 1, rotation: ((page.rotate || 0) + (p.rot || 0)) % 360});
      const pad = 12, [y0, x0, y1, x1] = [Math.max(0, f.box[0] - pad), Math.max(0, f.box[1] - pad), Math.min(1000, f.box[2] + pad), Math.min(1000, f.box[3] + pad)];
      const rw = (x1 - x0) / 1000 * vp.width, rh = (y1 - y0) / 1000 * vp.height, s = Math.min(3, 2400 / Math.max(rw, rh, 1));
      const c = await X.renderCanvas(page, s, [x0 / 1000 * vp.width * s, y0 / 1000 * vp.height * s, x1 / 1000 * vp.width * s, y1 / 1000 * vp.height * s], p.rot || 0);
      const out = await X.canvasBlob(c, 'image/jpeg', 0.92); X.freeCanvas(c); return out;
    });
    await idb.put(figKey(p, f), b); f.hi = true; f.src = await toDataURL(b);
  }
}
async function figsReady(p){ if (p.pdfId) return pdfFigs(p); await pageBmp(p); for (const f of p.figs) cropFig(p, f); }
async function pdfThumb(d, pno, long, ask = false){
  const X = await pdfMod();
  return withPage(d, pno, async page => { const c = await X.renderCanvas(page, X.scaleFor(page, long)); const b = await X.canvasBlob(c, 'image/jpeg', 0.75); X.freeCanvas(c); return b; }, ask);
}
async function pdfVisuals(p){
  const d = pdfOf(p); if (!d) return;
  if (!thumbs.has(p.id)) {
    if (p.hasImg && (p.lrot || p.rot || !isFull(p.quad))) { await pageBmp(p); thumbs.set(p.id, jpeg(upright(p, 260), 0.8)); }
    else if (await pdfBlob(d)) thumbs.set(p.id, await toDataURL(await pdfThumb(d, p.pno, 260)).catch(() => ''));
  }
  if (p.figs.some(f => !f.src)) await pdfFigs(p).catch(() => {});
}
/* [K] one request for all figures of a local-text page: label + description for each */
async function figureRequest(p, md){
  const figs = p.figs.filter(f => f.src).slice(0, 12);
  if (!figs.length) return {md, model: ''};
  const scaled = async (f, L) => {
    if (L.q >= 0.9) return f.src.split(',')[1];
    const bm = await createImageBitmap(await dataBlob(f.src)), s = Math.min(1, L.max * 0.6 / Math.max(bm.width, bm.height));
    const c = document.createElement('canvas'); c.width = Math.round(bm.width * s); c.height = Math.round(bm.height * s);
    c.getContext('2d').drawImage(bm, 0, 0, c.width, c.height); bm.close?.();
    return jpeg(c, L.q).split(',')[1];
  };
  const parts = await fitParts(async L => {
    const ps = [{text: P.figuresPrompt({n: figs.length, context: md})}];
    for (let k = 0; k < figs.length; k++) ps.push({text: `Image ${k + 1}: Figure ${k + 1}`}, {inline_data: {mime_type: 'image/jpeg', data: await scaled(figs[k], L)}});
    return ps;
  });
  const r = await gemini(parts, {onWait: s => { p.status = s; paintStatus(p); }});
  const blocks = r.text.split(/^\s*===\s*FIGURE\s*(\d+)\s*===\s*$/mi);
  for (let i = 1; i < blocks.length; i += 2) {
    const f = figs[+blocks[i] - 1]; if (!f) continue;
    const lines = blocks[i + 1].trim().split('\n');
    const li = lines.findIndex(l => /^\s*LABEL\s*:/i.test(l));
    if (li >= 0) { f.label = lines[li].replace(/^\s*LABEL\s*:\s*/i, '').replace(/^["“]|["”]$/g, '').trim().slice(0, 120); lines.splice(li, 1); }
    let desc = lines.join('\n').trim().replace(/^```[a-z]*\n?|```$/g, '').trim();
    if (!desc) continue;
    if (!desc.startsWith('>')) desc = desc.split('\n').map(l => '> ' + l).join('\n');
    md = setDesc(md, f.id, desc);
  }
  return {md, model: r.model};
}
async function convertPdfPage(p0){
  const d = pdfOf(p0); if (!d) return;
  const sibs = () => pdfPages(d).filter(x => x.pno === p0.pno);
  if (sibs().some(x => busy.has(x.id))) return;
  const p = sibs()[0] || p0, X = await pdfMod();
  const status = s => { p.status = s; p.err = ''; paintStatus(p); };
  busy.add(p.id); renderPage(p);
  let a, mode;
  try {
    status('PDF page jaanch raha hoon…');
    a = await withPage(d, p.pno, page => X.analysePage(page));
    const force = p.force || (d.force !== 'auto' ? d.force : null);
    mode = force === 'local' ? (a.nFigs ? 'localfig' : 'local') : force === 'ai' ? 'ai' : a.mode;
    setQuick(d, p.pno, mode === 'local' ? 'L' : mode === 'localfig' ? 'F' : a.chars ? 'A' : 'S');
    for (const x of sibs()) if (x !== p) await dropPage(x);           // sub-pages of an earlier run
    for (const f of p.figs) if (f.hi) await idb.del(figKey(p, f)).catch(() => {});
    Object.assign(p, {mode, reasons: a.reasons, scanned: a.scanned || !a.chars, rot: 0, lrot: 0, quad: FULL_QUAD, layout: null, columns: a.columns,
      dense: a.chars > 1200 || a.scanned || !a.chars, kind: 'textbook', hasImg: false, tiles: [], figs: [], md: '', modelMd: '', suggest: []});
    thumbs.delete(p.id); pageBmps.get(p.id)?.close?.(); pageBmps.delete(p.id); dropUp(p); await idb.del('pimg:' + p.id).catch(() => {});
    if (mode !== 'ai') {
      p.figs = a.figs.map((box, i) => ({id: i + 1, label: '', box}));
      let md = a.md, model = '';
      if (p.figs.length) { status('Figures kaat raha hoon…'); await pdfFigs(p); status('Figures ka varnan likh raha hoon…'); ({md, model} = await figureRequest(p, md)); }
      const g = await fixLatex(md, s => status(s)); md = g.md;
      if (pdfVerify(d, mode)) { busy.delete(p.id); await convertPage(p, {local: {md, figs: p.figs, model}, verify: true}); }
      else Object.assign(p, {md, modelMd: md, changes: '', uncertain: '', arithmetic: '', latexFixed: g.fixed, latexBroken: g.still.map(s => ({tex: s.tex, error: s.error})), cut: false, model, status: 'done', at: Date.now()});
      return;
    }
    // AI: the layout pass only for two-page scans or pages without a text layer (orientation unknown)
    const todo = [p];
    if (a.aspect > 1.25 || !a.chars) {
      status('Page ka dhaancha dekh raha hoon…');
      let L = null;
      try {
        const small = await withPage(d, p.pno, async page => { const c = await X.renderCanvas(page, X.scaleFor(page, 1280)); const pc = plainCanvas(c); X.freeCanvas(c); return pc; });
        L = rotateLayout(await layoutPassImg(small, s => status(s)));
      } catch (e) { if (e.fatal) throw e; p.layoutErr = String(e.message || e); }
      if (L) {
        const kind = L.kind;
        L.pages.forEach((sp, i) => {
          const x = i ? newPdfPage(d, p.pno, i) : p;
          Object.assign(x, {mode, reasons: a.reasons, scanned: p.scanned, lrot: L.rotation, quad: sp.quad, columns: sp.columns, dense: sp.dense, meta: sp.meta, kind, layout: {kind, ignore: L.ignore, issues: L.issues}});
          if (i) { st.pages.push(x); todo.push(x); }
        });
        sortPages(); paintPdfCards(d);
      }
    }
    for (const x of todo) { x.status = 'Page ki tasveer bana raha hoon…'; paintStatus(x); await makePdfImage(x); }
    busy.delete(p.id);
    const verify = pdfVerify(d, 'ai');
    for (const x of todo) { await convertPage(x, {textLayer: todo.length === 1 ? a.text : '', verify}); if (x.status === 'error') break; }
  } catch (e) {
    p.status = 'error'; p.err = e.message || String(e);
    if (e.fatal) throw e;
  } finally {
    busy.delete(p.id);
    for (const x of sibs()) {             // keep memory flat on long runs: big bitmaps and crops of pages not on screen go
      pageBmps.get(x.id)?.close?.(); pageBmps.delete(x.id); dropUp(x);
      if (!document.getElementById('pg-' + x.id)) { thumbs.delete(x.id); x.figs.forEach(f => { if (f.hi) f.src = null; }); }
    }
    save(); for (const x of sibs()) await renderPage(x); paintPdf(d); paintTop();
  }
}

/* ---- export: one document per PDF, in parts ---- */
function pdfHeader(p){ const d = pdfOf(p); return `<!-- ${d.name.replace(/--/g, '-')} · p.${p.pno}${p.sub ? ` (${p.sub + 1})` : ''} · ${p.mode === 'ai' ? 'AI' : 'Local text'} -->`; }
function pdfPageText(p){
  return pdfHeader(p) + '\n' + p.md.replace(FIGRE, (m, n) => { const f = p.figs.find(f => f.id === +n); return `**[Figure p${p.pno}-${n}${f?.label ? ': ' + f.label : ''} · image: ${figName(p, n)}]**`; });
}
function pdfParts(d){
  const pn = [...new Set([...getSel(d), ...pdfPages(d).map(p => p.pno)])].sort((a, b) => a - b), k = Math.max(1, Math.round(+d.part) || 20), out = [];
  for (let i = 0; i < pn.length; i += k) out.push(pn.slice(i, i + k));
  return out;
}
const partLabel = (parts, i) => `Part ${i + 1}/${parts.length} (p.${parts[i][0]}–${parts[i].at(-1)})`;
function pdfExport(d, i){
  const parts = pdfParts(d), only = i == null ? null : new Set(parts[i] || []);
  const ps = pdfPages(d).filter(p => p.md && (!only || only.has(p.pno)));
  const head = i == null || parts.length < 2 ? '' : `<!-- ${d.name.replace(/--/g, '-')} · ${partLabel(parts, i)} -->\n\n`;
  return {text: head + ps.map(pdfPageText).join('\n\n---\n\n'), pages: ps};
}
async function pdfFigFiles(ps){ const out = []; for (const p of ps) { await pdfFigs(p).catch(() => {}); for (const f of p.figs) if (f.src) out.push([figName(p, f.id), f.src]); } return out; }

/* ---- the PDF card ---- */
function pdfShell(d){
  return `<div class="ph"><img class="pthumb" alt=""><div>
    <h3>📄 ${esc(d.name)}</h3>
    <div class="meta" data-x="meta"></div>
    <div class="st" data-x="st"></div>
    <div data-x="nofile"></div>
    <div class="row" style="margin-top:8px"><button class="pri" data-pa="start"></button><button data-pa="del" aria-label="PDF hatao">🗑</button></div>
  </div></div>
  <div class="pbody">
    <div class="pause" data-x="pause" hidden></div>
    <details class="psel"><summary data-x="selsum"></summary>
      <div class="row"><button data-pa="all">Sab</button><button data-pa="none">Koi nahi</button>
        <input data-pa="range" placeholder="Jaise 1-20, 35, 40-45" aria-label="Pages ki range" style="flex:1 1 200px;width:auto"><button data-pa="apply">Lagao</button></div>
      <p class="mute" style="margin:8px 0">Thumbnail par tap karke page chuniye ya hataiye. Hara nishaan = chuna hua.</p>
      <div class="tgrid" data-pdf="${d.id}"><div class="tspace"></div></div>
    </details>
    <div class="pgrid">
      <label>Double-check<select data-pa="verify"><option value="ai">Sirf AI pages</option><option value="all">Haan, sab pages</option><option value="none">Nahi</option></select></label>
      <label>Tareeka<select data-pa="force"><option value="auto">Apne aap (kam requests)</option><option value="local">Sirf text layer (bina AI)</option><option value="ai">Sab pages AI se</option></select></label>
      <label>Ek part mein pages<input type="number" min="1" max="1000" inputmode="numeric" data-pa="part"></label>
    </div>
    <p class="mute est" data-x="est"></p>
    <div class="row pexp" data-x="exp"><select data-pa="partsel" aria-label="Part chuniye"></select><button class="pri" data-pa="copy">Text copy</button><button data-pa="share">Text + figures share</button><button data-pa="dl">Poori .md download</button></div>
    <div class="pcards" id="pcards-${d.id}"></div>
  </div>`;
}
function renderPdfs(){
  const box = $('#pdfs'), want = st.pdfs.map(d => 'pdf-' + d.id);
  for (const el of [...box.children]) if (!want.includes(el.id)) el.remove();
  for (const d of st.pdfs) {
    let el = document.getElementById('pdf-' + d.id);
    if (!el) { el = document.createElement('article'); el.className = 'card pdf'; el.id = 'pdf-' + d.id; el.innerHTML = pdfShell(d); box.append(el); }
    else box.append(el);
    paintPdf(d); paintPdfCards(d);
  }
}
function pdfProgress(d){
  const sel = getSel(d), by = new Map();
  for (const p of pdfPages(d)) by.set(p.pno, (by.get(p.pno) ?? true) && !!p.md);
  let done = 0; for (const n of sel) if (by.get(n)) done++;
  return {done, total: sel.size};
}
/* the card's own picture (page 1): a small data URL kept for the session, outside the grid's LRU */
const headThumbs = new Map(), headTry = new Map();
function paintHead(d, el){
  const im = el.querySelector('.pthumb');
  if (headThumbs.has(d.id)) { if (im.src !== headThumbs.get(d.id)) im.src = headThumbs.get(d.id); return; }
  if (Date.now() - (headTry.get(d.id) || 0) < 5000) return;
  headTry.set(d.id, Date.now());
  pdfBlob(d).then(b => b && pdfThumb(d, 1, 240)).then(b => b && toDataURL(b)).then(u => { if (u) { headThumbs.set(d.id, u); im.src = u; } }).catch(() => {});
}
function paintPdf(d){
  const el = document.getElementById('pdf-' + d.id); if (!el) return;
  paintHead(d, el);
  const q = s => el.querySelector(`[data-x="${s}"]`), set = (s, v) => { const x = q(s); if (x && x.textContent !== v) x.textContent = v; };
  const pr = pdfProgress(d), queued = st.queue.filter(t => t.startsWith(`pdf:${d.id}:`)).length, here = running && queued;
  set('meta', `${mb(d.size)} · ${pl(d.n, 'page')} · ${d.store === 'idb' ? 'file is tablet mein save hai' : 'file save nahi (sirf is session mein)'}`);
  set('st', `${pr.done}/${pr.total} taiyaar` + (here ? ' · chal raha hai, screen jagi rahegi' : queued ? ` · ${queued} page baaki (ruka hua)` : ''));
  const nf = d.store !== 'idb' && !pdfFiles.has(d.id);
  const nfx = q('nofile'); if (nfx && (nfx.dataset.on === '1') !== nf) { nfx.dataset.on = nf ? '1' : ''; nfx.innerHTML = nf ? `<div class="warn">Is PDF ki file save nahi thi, isliye reload ke baad wahi file dobara chunni hogi (bane pages ka text save hai). <label class="btnlike">File dobara chuniye<input type="file" accept="application/pdf,.pdf" data-pa="refile" hidden></label></div>` : ''; }
  const todo = pdfEstimate(d).pages;
  const sb = el.querySelector('[data-pa=start]'); sb.textContent = queued ? `Convert ho raha hai (${queued} baaki)` : `Chune pages convert karo (${todo})`; sb.disabled = !todo || !!queued;
  el.querySelector('[data-pa=del]').disabled = !!here;
  set('selsum', `Pages chuniye: ${getSel(d).size}/${d.n} chune`);
  set('est', pdfEstimateText(d));
  const pz = q('pause'), showP = !!(st.pause && queued && !running);
  if (pz.hidden === showP || (showP && !pz.textContent.includes(st.pause.when))) {
    pz.hidden = !showP; pz.innerHTML = showP ? `<b>Aaj ka muft quota khatam. ${esc(st.pause.when)} jaari rakhein?</b> <button class="pri" data-pa="resume">Jaari rakho</button><div class="mute">App khula raha to Google ka naya din shuru hote hi khud jaari rakhega. Bane hue pages save hain.</div>` : '';
  }
  for (const [k, v] of [['verify', d.verify], ['force', d.force], ['part', String(d.part)]]) { const x = el.querySelector(`[data-pa=${k}]`); if (x && x.value !== v && document.activeElement !== x) x.value = v; }
  const parts = pdfParts(d), ps = el.querySelector('[data-pa=partsel]'), labels = parts.map((_, i) => partLabel(parts, i));
  if (ps.dataset.l !== labels.join('|')) { ps.dataset.l = labels.join('|'); ps.innerHTML = labels.map((l, i) => `<option value="${i}">${esc(l)}</option>`).join(''); }
  if (d.view >= parts.length) d.view = 0; ps.value = String(d.view || 0); ps.hidden = parts.length < 2;
  q('exp').hidden = !pdfPages(d).some(p => p.md);
}
function paintPdfCards(d){
  const box = document.getElementById('pcards-' + d.id); if (!box) return;
  const part = new Set(pdfParts(d)[d.view || 0] || []), ps = pdfPages(d).filter(p => part.has(p.pno)), want = new Set(ps.map(p => 'pg-' + p.id));
  for (const el of [...box.children]) if (!want.has(el.id)) { const p = st.pages.find(x => 'pg-' + x.id === el.id); if (p) { thumbs.delete(p.id); p.figs.forEach(f => { if (f.hi) f.src = null; }); } el.remove(); }
  const fresh = ps.filter(p => !document.getElementById('pg-' + p.id));
  if (fresh.length) for (const p of ps) cardEl('pg-' + p.id, box), box.append(document.getElementById('pg-' + p.id));
  (async () => { for (const p of fresh) await renderPage(p); })();
}

/* ---- thumbnail grid: only the visible rows exist; thumbnails render lazily, at most ~40 kept ---- */
const thumbURLs = new Map(), thumbWant = new Map(); let thumbBusy = false;
const thumbIO = new IntersectionObserver(es => { for (const e of es) { const k = e.target.dataset.k; if (!k) continue; if (e.isIntersecting) wantThumb(k, e.target); else thumbWant.delete(k); } }, {rootMargin: '150px'});
function wantThumb(k, img){
  if (thumbURLs.has(k)) { const u = thumbURLs.get(k); thumbURLs.delete(k); thumbURLs.set(k, u); if (img.src !== u) img.src = u; return; }
  thumbWant.set(k, img); pumpThumbs();
}
async function pumpThumbs(){
  if (thumbBusy) return; thumbBusy = true;
  try {
    while (thumbWant.size) {
      const [k, img] = [...thumbWant.entries()].pop(); thumbWant.delete(k);
      if (!img.isConnected) continue;
      const [id, n] = k.split(':'), d = st.pdfs.find(x => x.id === id); if (!d || !(await pdfBlob(d))) continue;
      const tb = await pdfThumb(d, +n, 240).catch(() => null); if (!tb) continue;
      const u = URL.createObjectURL(tb);
      thumbURLs.set(k, u);
      // keep at most ~40; never drop a picture that is on screen now (PDF card headers, visible cells)
      for (let guard = thumbURLs.size; thumbURLs.size > 40 && guard > 0; guard--) {
        const [k0, u0] = thumbURLs.entries().next().value; thumbURLs.delete(k0);
        if ([...document.querySelectorAll(`img[data-k="${k0}"]`)].some(im => im.isConnected && im.src === u0 && isOnScreen(im))) thumbURLs.set(k0, u0); else URL.revokeObjectURL(u0);
      }
      for (const im of document.querySelectorAll(`img[data-k="${k}"]`)) im.src = u;
    }
  } catch (e) { /* locked or missing file: try again when asked */ }
  finally { thumbBusy = false; }
}
const isOnScreen = el => { const r = el.getBoundingClientRect(); return r.bottom > -200 && r.top < innerHeight + 200 && r.width > 0; };
const CELL_W = 160, CELL_H = 236;
function paintGrid(d, force){
  const g = document.querySelector(`.tgrid[data-pdf="${d.id}"]`); if (!g || !g.clientWidth) return;
  const cols = Math.max(2, Math.floor((g.clientWidth - 8) / CELL_W)), cw = (g.clientWidth - 8) / cols, rows = Math.ceil(d.n / cols);
  g.firstElementChild.style.height = rows * CELL_H + 'px';
  const r0 = Math.max(0, Math.floor(g.scrollTop / CELL_H) - 1), r1 = Math.min(rows, Math.ceil((g.scrollTop + g.clientHeight) / CELL_H) + 1);
  const a = r0 * cols + 1, b = Math.min(d.n, r1 * cols), sel = getSel(d);
  for (const c of [...g.querySelectorAll('.tc')]) { const n = +c.dataset.pno; if (n < a || n > b || force || c.dataset.cw !== String(cw)) { thumbIO.unobserve(c.firstElementChild); c.remove(); } }
  for (let n = a; n <= b; n++) {
    if (g.querySelector(`.tc[data-pno="${n}"]`)) continue;
    const i = n - 1, c = document.createElement('button');
    c.className = 'tc' + (sel.has(n) ? ' on' : ''); c.dataset.pno = n; c.dataset.cw = String(cw); c.setAttribute('aria-pressed', sel.has(n));
    c.style.cssText = `left:${4 + (i % cols) * cw}px;top:${Math.floor(i / cols) * CELL_H}px;width:${cw - 8}px`;
    const k = `${d.id}:${n}`, q = (d.quick || '')[i];
    c.innerHTML = `<img alt="" data-k="${k}" ${thumbURLs.has(k) ? `src="${thumbURLs.get(k)}"` : ''}><span>p.${n}${q === 'L' || q === 'F' ? ' · text' : q === 'A' || q === 'S' ? ' · AI' : ''}</span>`;
    g.append(c); thumbIO.observe(c.firstElementChild);
  }
}
$('#pdfs').addEventListener('scroll', e => { const g = e.target.closest?.('.tgrid'); if (g) { const d = st.pdfs.find(x => x.id === g.dataset.pdf); if (d) requestAnimationFrame(() => paintGrid(d)); } }, true);
$('#pdfs').addEventListener('toggle', async e => {
  const g = e.target.querySelector?.('.tgrid'); if (!g || !e.target.open) return;
  const d = st.pdfs.find(x => x.id === g.dataset.pdf); if (!d) return;
  paintGrid(d, true);
  if (await pdfBlob(d)) try { await pdfDoc(d, true); paintGrid(d, true); quickScan(d); } catch (err) { toast(err.message, 6000); }
}, true);
window.addEventListener('resize', () => { for (const d of st.pdfs) paintGrid(d, true); });

$('#pdfs').addEventListener('click', async e => {
  const card = e.target.closest('.card.pdf'); if (!card || e.target.closest('.card[id^="pg-"]')) return;
  const d = st.pdfs.find(x => 'pdf-' + x.id === card.id); if (!d) return;
  const tc = e.target.closest('.tc');
  if (tc) { const set = new Set(getSel(d)), n = +tc.dataset.pno; set.has(n) ? set.delete(n) : set.add(n); tc.classList.toggle('on', set.has(n)); tc.setAttribute('aria-pressed', set.has(n)); d.sel = fmtRange(set); save(); paintPdf(d); quickScan(d); return; }
  const b = e.target.closest('button[data-pa]'); if (!b) return;
  const a = b.dataset.pa;
  if (a === 'all') setSel(d, new Set(Array.from({length: d.n}, (_, i) => i + 1)));
  else if (a === 'none') setSel(d, new Set());
  else if (a === 'apply') {
    const v = card.querySelector('[data-pa=range]').value, set = parseRange(v, d.n);
    if (!set) return toast('Range samajh nahi aayi. Aise likhiye: 1-20, 35, 40-45');
    if (!set.size) return toast(`Is PDF mein 1 se ${d.n} tak pages hain.`);
    setSel(d, set); toast(`${set.size} pages chune gaye.`);
  }
  else if (a === 'start') {
    const done = new Set(pdfPages(d).filter(p => p.md).map(p => p.pno));
    const toks = [...getSel(d)].sort((x, y) => x - y).filter(n => !done.has(n)).map(n => `pdf:${d.id}:${n}`).filter(t => !st.queue.includes(t));
    if (!toks.length) return toast('Chune hue sab pages pehle se taiyaar hain.');
    if (!(await pdfBlob(d))) return toast('Pehle wahi PDF file dobara chuniye.', 5000);
    try { await pdfDoc(d, true); } catch (err) { return toast(err.message, 6000); }
    toast(pdfEstimateText(d), 7000);
    st.queue.push(...toks); st.pause = null; save(true); paintPdf(d); runQueue();
  }
  else if (a === 'resume') resumeQueue();
  else if (a === 'del') {
    if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao? Iske sab pages ka text bhi hatega'; return; }
    await dropPdf(d); save(true); renderPdfs(); paintTop();
  }
  else if (a === 'copy') { const parts = pdfParts(d); copyText(pdfExport(d, parts.length > 1 ? d.view || 0 : null).text); }
  else if (a === 'share') {
    try {
      const parts = pdfParts(d), i = parts.length > 1 ? d.view || 0 : null, ex = pdfExport(d, i);
      const name = i == null ? `${slug(d)}.md` : `${slug(d)}-part${i + 1}-of-${parts.length}.md`;
      const files = [new File([ex.text], name, {type: 'text/plain'})];
      for (const [n, u] of await pdfFigFiles(ex.pages)) files.push(new File([await dataBlob(u)], n, {type: 'image/jpeg'}));
      if (navigator.canShare?.({files})) await navigator.share({files, title: d.name});
      else toast('Is browser mein files share nahi hoti. Text copy karke figures alag download kijiye.', 5000);
    } catch (err) { if (err.name !== 'AbortError') toast('Share nahi hua: ' + err.message, 5000); }
  }
  else if (a === 'dl') download(`${slug(d)}.md`, new Blob([pdfExport(d, null).text], {type: 'text/markdown'}));
});
$('#pdfs').addEventListener('change', async e => {
  const pm = e.target.closest('select[data-pmode]');
  if (pm) { const p = st.pages.find(x => x.id === pm.dataset.pmode); if (p) { p.force = pm.value || null; save(); toast(p.md ? 'Tareeka badla. Asar ke liye "Dobara convert" dabaiye.' : 'Tareeka badla.'); } return; }
  const card = e.target.closest('.card.pdf'), d = card && st.pdfs.find(x => 'pdf-' + x.id === card.id); if (!d) return;
  const t = e.target, a = t.dataset.pa;
  if (a === 'verify') d.verify = t.value;
  else if (a === 'force') d.force = t.value;
  else if (a === 'part') { d.part = Math.max(1, Math.min(1000, Math.round(+t.value) || 20)); d.view = 0; }
  else if (a === 'partsel') { d.view = +t.value || 0; }
  else if (a === 'refile') {
    const file = t.files[0]; t.value = ''; if (!file) return;
    if (file.size !== d.size) return toast(`Yah wahi file nahi lagti: "${d.name}" ${mb(d.size)} ki thi, yah ${mb(file.size)} ki hai.`, 6000);
    pdfFiles.set(d.id, file); toast('File mil gayi. Ab aage badh sakte hain.'); renderPdfs(); quickScan(d); return;
  }
  else return;
  save(); paintPdf(d); paintPdfCards(d);
});
$('#pdfs').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('[data-pa=range]')) e.target.closest('.row').querySelector('[data-pa=apply]').click(); });
async function dropPdf(d){
  for (const p of pdfPages(d)) await dropPage(p);
  st.queue = st.queue.filter(t => !t.startsWith(`pdf:${d.id}:`)); st.pdfs = st.pdfs.filter(x => x !== d);
  pdfFiles.delete(d.id); pdfPw.delete(d.id); selCache.delete(d.id); headThumbs.delete(d.id);
  const dp = pdfDocs.get(d.id); pdfDocs.delete(d.id); dp?.then(doc => doc.loadingTask.destroy()).catch(() => {});
  await idb.del('pdf:' + d.id).catch(() => {});
  for (const [k, u] of [...thumbURLs]) if (k.startsWith(d.id + ':')) { URL.revokeObjectURL(u); thumbURLs.delete(k); }
}

/* ---------------- settings ---------------- */
function paintKey(){ $('#keyState').textContent = LS.get('key', '') ? (LS.get('model', '') ? '✓ taiyaar' : 'model chuniye') : 'key chahiye'; }
const ver = n => parseFloat((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
const score = n => ver(n) * 10 + (/flash/.test(n) && !/lite/.test(n) ? 3 : /pro/.test(n) ? 2 : 0) - (/preview|exp/.test(n) ? 0.5 : 0);
async function loadModels(){
  const key = LS.get('key', ''); if (!key) return toast('Pehle key daaliye.');
  $('#loadModels').disabled = true; $('#loadModels').textContent = '…';
  try {
    const r = await fetch(`${BASE}/models?pageSize=1000`, {headers: {'x-goog-api-key': key}}); const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || 'HTTP ' + r.status);
    const ms = (j.models || []).filter(m => m.supportedGenerationMethods?.includes('generateContent') && /^models\/gemini/.test(m.name) && !/(tts|image|embed|live|audio|transcri|robotics|computer|banana)/i.test(m.name))
      .map(m => ({id: m.name.replace('models/', ''), label: m.displayName || m.name})).sort((a, b) => score(b.id) - score(a.id) || (a.id < b.id ? -1 : 1));
    if (!ms.length) throw new Error('Koi model nahi mila.');
    const cur = LS.get('model', ''); const pick = ms.find(m => m.id === cur) ? cur : ms[0].id;
    fillModels(ms); $('#model').value = pick; LS.set('model', pick); LSJ.set('models', ms); toast('Models aa gaye. Chuna gaya: ' + pick);
  } catch (e) { toast('Models nahi aaye: ' + e.message, 6000); }
  finally { $('#loadModels').disabled = false; $('#loadModels').textContent = 'Refresh'; paintKey(); }
}
function fillModels(ms){ $('#model').innerHTML = ms.map(m => `<option value="${esc(m.id)}">${esc(m.label)} (${esc(m.id)})</option>`).join(''); }
$('#keySave').onclick = () => { const k = $('#key').value.trim(); if (!k) return toast('Key khaali hai.'); LS.set('key', k); paintKey(); loadModels(); };
$('#loadModels').onclick = loadModels;
$('#model').onchange = e => { LS.set('model', e.target.value); paintKey(); };
$('#fast').onchange = e => { LS.set('fast', e.target.checked ? '1' : '0'); paintTop(); };
$('#rulesList').addEventListener('change', e => {
  const inp = e.target.closest('input[data-rf]'), row = e.target.closest('[data-rid]'); if (!inp || !row) return;
  const r = rules.find(x => x.id === row.dataset.rid); if (!r) return;
  const v = inp.value.trim(); if (inp.dataset.rf !== 'note' && !v) return paintRules();
  r[inp.dataset.rf] = v; saveRules();
});
$('#rulesList').addEventListener('click', e => {
  const b = e.target.closest('button[data-rdel]'); if (!b) return;
  if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka?'; return; }
  rules = rules.filter(r => r.id !== b.dataset.rdel); saveRules();
});
$('#rulesAdd').onclick = () => { rules.push({id: uid(), from: '?', to: '?', note: '', at: Date.now()}); saveRules(); };
$('#rulesExport').onclick = () => download('lipi-meri-likhawat.json', new Blob([JSON.stringify({app: 'lipi', type: 'handwriting-rules', v: 1, rules: rules.map(({from, to, note, at}) => ({from, to, note, at}))}, null, 2)], {type: 'application/json'}));
$('#rulesImport').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  try {
    const o = JSON.parse(await file.text()), list = Array.isArray(o) ? o : o.rules;
    if (!Array.isArray(list)) throw new Error('format');
    let n = 0;
    for (const r of list) { if (typeof r?.from !== 'string' || typeof r?.to !== 'string' || !r.from.trim() || !r.to.trim()) continue; if (rules.some(x => ruleKey(x) === ruleKey(r))) continue; rules.push({id: uid(), from: r.from.trim(), to: r.to.trim(), note: String(r.note || ''), at: +r.at || Date.now()}); n++; }
    await saveRules(); toast(`${n} niyam jode gaye.`);
  } catch (err) { toast('Yah file Lipi ke niyamon ki JSON nahi lagti.'); }
};
$('#kind').onchange = e => { LS.set('kind', e.target.value); renderAll(); };
$('#enh').onchange = e => LS.set('enh', e.target.value);

/* ---------------- boot ---------------- */
async function loadState(){
  const s = await idb.get('state').catch(() => null);
  if (s?.v === 2) {
    st.photos = s.photos || []; st.pages = s.pages || []; st.pdfs = s.pdfs || []; st.pause = s.pause || null;
    st.queue = (s.queue || []).filter(id => id.startsWith('pdf:') ? st.pdfs.some(d => d.id === id.split(':')[1]) : st.photos.some(ph => ph.id === id));
    return;
  }
  const old = await idb.get('pages').catch(() => null); // v1 data: one page per photo, keep text and figures
  if (Array.isArray(old) && old.length) {
    for (const o of old) {
      if (!o.blob) continue;
      const ph = {id: o.id, name: o.name || '', rot: normDeg(o.rot || 0), status: '', err: '', layout: {kind: 'other', manual: true, migrated: true, ignore: [], issues: [], pages: [{quad: FULL_QUAD, columns: [], dense: false, meta: {}}]}};
      await idb.put('photo:' + ph.id, o.blob);
      st.photos.push(ph);
      st.pages.push({...newPage(ph, {quad: FULL_QUAD, columns: [], dense: false, meta: {}}, 0, 'other'), md: o.md || '', modelMd: o.md || '', figs: o.figs || [], changes: o.changes || '', uncertain: o.uncertain || '', status: o.md ? 'done' : '', enhMode: 'never'});
    }
    await save(true);
  }
}
(async () => {
  $('#key').value = LS.get('key', '');
  if (LS.get('verify', '') === '0' && LS.get('fast', '') === '') LS.set('fast', '1');   // v1 "double-check off" = v2 "Tez"
  $('#fast').checked = fast();
  const k = {print: 'textbook', hand: 'notebook'}[LS.get('kind', 'auto')] || LS.get('kind', 'auto'); LS.set('kind', k);
  $('#kind').value = [...$('#kind').options].some(o => o.value === k) ? k : 'auto';
  $('#enh').value = ['auto', 'always', 'never'].includes(enhMode()) ? enhMode() : 'auto';
  const ms = LSJ.get('models', []); if (ms.length) { fillModels(ms); $('#model').value = LS.get('model', ''); }
  if (!LS.get('key', '')) $('#setBox').open = true;
  paintKey();
  rules = (await idb.get('rules').catch(() => null)) || []; paintRules();
  await loadState();
  for (const p of st.pages) if (p.status && p.status !== 'done' && p.status !== 'error') p.status = p.md ? 'done' : '';
  for (const ph of st.photos) if (ph.status && ph.status !== 'error') ph.status = '';
  renderAll();
  const unchecked = st.photos.filter(ph => !ph.quality);
  for (const ph of unchecked) await checkQuality(ph);
  if (unchecked.length) { save(); renderAll(); }
})();

/* test hooks (used by test/mock_test.py; harmless in normal use) */
window.__lipi = {st, parseLayout, rotateLayout, save, fixLatex, pagesOf, ensureVisuals, cropFig, get rules(){ return rules; }, get running(){ return running; },
  pdfPages, pdfExport, pdfParts, parseRange, fmtRange, pdfEstimate, setReqLimit(n){ REQ_LIMIT = n; }, get lastFit(){ return lastFit; }, reqSize, fitParts};
