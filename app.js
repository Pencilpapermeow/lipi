/* Lipi v2 app. Photos -> [B] layout pass -> [C] split + perspective (worker)
   -> [E] read pass with profile + zoom tiles -> verify -> results. */
import * as P from './prompts.js';
import {FIGRE, markers, esc, sections, noneish, parseJSONLoose, brokenMath, applyMathFixes, substitutions, diffHTML} from './text.js';
import {rotBox, rotQuad, orderQuad, FULL_QUAD, quadArea, normDeg} from './imaging.js';

const $ = s => document.querySelector(s);
const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const LS = {get(k, d){ try { const v = localStorage.getItem('lipi.' + k); return v === null ? d : v; } catch (e) { return d; } }, set(k, v){ try { localStorage.setItem('lipi.' + k, v); } catch (e) {} }};
const LSJ = {get(k, d){ try { return JSON.parse(LS.get(k, '')) ?? d; } catch (e) { return d; } }, set(k, v){ LS.set(k, JSON.stringify(v)); }};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------------- state ---------------- */
const st = {photos: [], pages: [], queue: []};   // queue: photo ids still to convert in the running/paused batch
let rules = [];                                    // [I] the writer's handwriting rules (IndexedDB key 'rules')
const busy = new Set(), tab = new Map(), thumbs = new Map();
const photoOf = p => st.photos.find(ph => ph.id === p.photoId);
const pagesOf = ph => st.pages.filter(p => p.photoId === ph.id).sort((a, b) => a.idx - b.idx);
const pageNo = p => st.pages.indexOf(p) + 1;
const photoNo = ph => st.photos.indexOf(ph) + 1;
function sortPages(){ const o = new Map(st.photos.map((p, i) => [p.id, i])); st.pages.sort((a, b) => o.get(a.photoId) - o.get(b.photoId) || a.idx - b.idx); }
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
function snapshot(){ return {v: 2, photos: st.photos, queue: st.queue, pages: st.pages.map(p => ({...p, figs: p.figs.map(f => ({id: f.id, label: f.label, box: f.box}))}))}; }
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
  if (!blob) { await makePageImages(photoOf(p), [p]); blob = await idb.get('pimg:' + p.id); }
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
const ptDate = () => new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date());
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
  throw new ApiError('Sabhi models ka aaj ka muft quota khatam ho gaya. Kal dopahar lagbhag 1:30 baje (Bharat samay) ke baad phir koshish kijiye; tab tak ka kaam save hai.', true);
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
async function layoutPass(ph, onWait){
  const c = rotCanvas(await photoBmp(ph), ph.rot, 1280);
  const r = await gemini([{text: P.P_LAYOUT}, imgPart(c, 0.85)], {model: layoutModel(), json: true, think: true, onWait});
  return parseLayout(parseJSONLoose(r.text));
}
function newPage(ph, spec, idx, kind){
  return {id: uid(), photoId: ph.id, idx, quad: spec.quad, columns: spec.columns || [], dense: !!spec.dense, meta: spec.meta || {}, kind: kind || 'other',
    rot: 0, md: '', modelMd: '', figs: [], changes: '', uncertain: '', arithmetic: '', status: '', err: '', enhMode: null};
}
async function dropPage(p){ st.pages = st.pages.filter(x => x !== p); thumbs.delete(p.id); pageBmps.delete(p.id); dropUp(p); await idb.del('pimg:' + p.id).catch(() => {}); }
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

async function convertPage(p){
  if (busy.has(p.id)) return; busy.add(p.id);
  const t0 = Date.now(); let stage = '';
  const status = s => { p.status = s; p.err = ''; paintStatus(p); };
  const tick = setInterval(() => status(`${stage} ${Math.round((Date.now() - t0) / 1000)}s`), 1000);
  try {
    const ph = photoOf(p), bmp = await pageBmp(p);
    const verify = !fast(), kind = kindOf(p), tiles = p.tiles || [];
    p.rot = 0; dropUp(p); thumbs.delete(p.id);
    stage = verify ? 'Padh raha hoon (1/2)…' : 'Padh raha hoon…'; status(stage);
    const parts = [{text: P.readPrompt({kind, meta: p.meta, layout: ph.layout, tiles, rules})}, {text: 'Image 1: the full page'}, imgPart(upright(p, 3072))];
    tiles.forEach((t, k) => parts.push({text: `Image ${k + 2}: zoomed tile of ${t.label} of the same page; tiles overlap, so do not repeat text that appears in two tiles.`}, imgPart(cropCanvas(bmp, t.box, 1600))));
    const r1 = await gemini(parts, {onWait: s => stage = s});
    const s1 = sections(r1.text);
    if (!s1.MARKDOWN) throw new Error('Jawab ka format samajh nahi aaya. Dobara convert kijiye.');
    let extra = normDeg(parseInt(s1.ROTATION) || 0);
    let figs = [];
    try { const a = s1.FIGURES || '[]'; figs = JSON.parse(a.slice(a.indexOf('['), a.lastIndexOf(']') + 1) || '[]'); } catch (e) { figs = []; }
    figs = figs.filter(f => Array.isArray(f.box_2d) && f.box_2d.length === 4)
      .map((f, i) => ({id: +f.id || i + 1, label: String(f.label || ''), box: rotBox(f.box_2d.map(Number), extra)}));
    p.rot = extra; dropUp(p);
    let md = s1.MARKDOWN; const unc = (s1.UNCERTAIN || '').trim();
    stage = 'LaTeX jaanch…';
    const g1 = await fixLatex(md, s => stage = s); md = g1.md;
    let latexFixed = g1.fixed, latexStill = g1.still;
    for (const n of markers(md)) if (!figs.find(f => f.id === n)) figs.push({id: n, label: '', box: [100, 100, 400, 900]});
    Object.assign(p, {figs, md, uncertain: noneish(unc) ? '' : unc, changes: '', arithmetic: '', latexFixed: 0, latexBroken: [], cut: r1.cut, model: r1.model});
    await renderPage(p);
    if (verify) {
      stage = 'Double-check (2/2)…';
      const up = upright(p, 3072), vt = extra ? [] : tiles;
      const parts2 = [{text: P.verifyPrompt({kind, meta: p.meta, rules, nFigs: p.figs.length, tiles: vt}) + md}, {text: 'Image 1: the page'}, imgPart(up)];
      vt.forEach((t, k) => parts2.push({text: `Image ${k + 2}: zoomed tile of ${t.label}:`}, imgPart(cropCanvas(bmp, t.box, 1600))));
      for (const f of p.figs.slice(0, 12)) { cropFig(p, f); parts2.push({text: `Zoomed crop of Figure ${f.id}:`}, {inline_data: {mime_type: 'image/jpeg', data: f.src.split(',')[1]}}); }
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
    await pageBmp(p); f.src = null; cropFig(p, f);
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
  t = t.replace(/\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]/g, (m, a, b) => keep(a ?? b, true));
  t = t.replace(/\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g, (m, a, b) => keep(a ?? b, false));
  t = t.replace(FIGRE, (m, n) => `\n\n@@F${n}@@\n\n`);
  let h = marked.parse(t, {gfm: true, breaks: true});
  h = DOMPurify.sanitize(h, {FORBID_TAGS: ['style', 'form', 'input', 'button', 'textarea', 'select', 'img'], FORBID_ATTR: ['style', 'color', 'bgcolor']});
  h = h.replace(/<p>@@F(\d+)@@<\/p>|@@F(\d+)@@/g, (m, a, b) => figHTML(+(a || b)));
  h = h.replace(/@@M(\d+)@@/g, (m, i) => { const [tex, d] = math[+i]; try { return katex.renderToString(tex, {displayMode: d, throwOnError: false, strict: 'ignore'}); } catch (e) { return esc(tex); } });
  return h;
}
const figBlock = p => n => { const f = p.figs.find(f => f.id === n), no = pageNo(p); if (!f) return `<p><i>[Figure ${n}]</i></p>`; return `<figure class="fig"><img alt="Figure ${n}" src="${cropFig(p, f)}"><figcaption>Figure ${n}${f.label ? ' — ' + esc(f.label) : ''} · fig-p${no}-${n}.jpg</figcaption></figure>`; };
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

function pageTitle(p){
  const ph = photoOf(p), n = pagesOf(ph).length;
  return `Photo ${photoNo(ph)}${n > 1 ? ` · page ${p.idx + 1}/${n}` : ''}`;
}
function cardHTML(p){
  const [stx, cls] = stText(p), b = busy.has(p.id) || busy.has(p.photoId), cur = tab.get(p.id) || 'pre', ph = photoOf(p);
  const mt = metaText(p.meta);
  let h = `<div class="ph"><img alt="" src="${thumbs.get(p.id) || ''}"><div>
    <h3>${pageTitle(p)} <span class="mute">· P${pageNo(p)}</span></h3>
    <div class="meta">${esc(KIND_NAME[kindOf(p)] || '')}${mt.length ? ' · ' + esc(mt.join(' · ')) : ''}${p.hasImg && p.enhanced ? ' · roshni sudhaari' : ''}</div>
    <div class="st ${cls}">${esc(stx)}</div>${p.md ? '' : qualityWarn(ph)}
    <div class="row" style="margin-top:8px">
      <button class="pri" data-act="conv" data-p="${p.id}" ${b ? 'disabled' : ''}>${p.md ? 'Dobara convert' : 'Convert'}</button>
      <button data-act="quads" data-ph="${ph.id}" ${b ? 'disabled' : ''}>Pages theek karo</button>
      <button data-act="view" data-p="${p.id}" ${b ? 'disabled' : ''}>Tasveer</button>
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
  h += `<div class="pane" ${cur === 'txt' ? '' : 'hidden'} data-pane="txt"><textarea class="ed" data-p="${p.id}" aria-label="${pageTitle(p)} ka text">${esc(p.md)}</textarea><div class="mute">Yahan seedhe sudhaar sakte hain. [[FIG n]] jahan likha hai wahan figure ki tasveer lagegi.</div></div>`;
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
function cardEl(id){
  let el = document.getElementById(id);
  if (!el) { el = document.createElement('article'); el.className = 'card'; el.id = id; $('#pages').append(el); }
  return el;
}
async function renderPage(p){
  if (!st.pages.includes(p)) return;
  await ensureVisuals(p).catch(() => {});
  cardEl('pg-' + p.id).innerHTML = cardHTML(p);
}
let renderSeq = 0;
async function renderAll(){
  const seq = ++renderSeq, box = $('#pages'), want = [];
  for (const ph of st.photos) { const ps = pagesOf(ph); if (ps.length) ps.forEach(p => want.push('pg-' + p.id)); else want.push('ph-' + ph.id); }
  for (const el of [...box.children]) if (!want.includes(el.id)) el.remove();
  for (const id of want) { const el = cardEl(id); box.append(el); }
  paintTop();
  for (const ph of st.photos) {
    if (seq !== renderSeq) return;
    const ps = pagesOf(ph);
    if (!ps.length) { const t = await photoThumb(ph).catch(() => ''); if (seq === renderSeq && document.getElementById('ph-' + ph.id)) cardEl('ph-' + ph.id).innerHTML = photoCardHTML(ph, t); }
    for (const p of ps) { if (seq !== renderSeq) return; await renderPage(p); }
  }
}
function paintTop(){
  $('#empty').hidden = st.photos.length > 0;
  const done = st.pages.filter(p => p.md).length, total = st.photos.reduce((n, ph) => n + Math.max(1, pagesOf(ph).length), 0);
  $('#exportBar').style.display = done ? 'block' : 'none';
  const left = st.queue.filter(id => st.photos.some(ph => ph.id === id)).length;
  $('#allState').textContent = !st.photos.length ? '' : running ? `${done}/${total} taiyaar · batch chal raha hai, screen jagi rahegi` : left ? `${done}/${total} taiyaar · pichhla batch beech mein ruk gaya: ${left} photo baaki` : `${done}/${total} taiyaar`;
  $('#convAll').disabled = running; $('#resume').hidden = running || !left;
  const e = estimate(); $('#estimate').textContent = !running && e.n ? estimateText(e) : '';
  document.body.style.paddingBottom = done ? '90px' : '0';
}

/* ---------------- export ---------------- */
const ready = () => st.pages.filter(p => p.md);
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
  if (ed.mode === 'box' && ed.f) { ed.f.box = bx.map(Math.round); ed.f.src = null; }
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
      const ph = st.photos.find(x => x.id === st.queue[0]);
      if (ph && needsWork(ph)) await convertPhoto(ph);
      st.queue.shift(); await save(true); paintTop();
    }
  } catch (e) { toast(e.message, 8000); }
  finally { running = false; const w = wake; wake = null; try { await w?.release(); } catch (e) {} await save(true); paintTop(); }
}
$('#convAll').onclick = () => {
  const todo = todoPhotos().filter(ph => !st.queue.includes(ph.id));
  if (!todo.length && !st.queue.length) return toast('Sab pages pehle se taiyaar hain. Kisi ko dobara chahiye to uska "Dobara convert" dabaiye.');
  if (todo.length) toast(estimateText(estimate(todo)), 6000);
  st.queue.push(...todo.map(ph => ph.id)); save(true); runQueue();
};
$('#resume').onclick = () => runQueue();
$('#pages').addEventListener('click', async e => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const act = b.dataset.act, p = st.pages.find(x => x.id === b.dataset.p), ph = st.photos.find(x => x.id === b.dataset.ph);
  const f = p?.figs.find(f => f.id === +b.dataset.f);
  if (act === 'conv' && p) { if (p.md && !b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka? Purana text hatega'; return; }
    const pph = photoOf(p);
    if (!pph.layout?.kind) return convertPhoto(pph).catch(err => toast(err.message, 6000));
    busy.add(pph.id); renderAll();
    try { if (!p.hasImg) await makePageImages(pph, [p]); busy.delete(pph.id); await convertPage(p); } catch (err) { toast(err.message, 6000); } finally { busy.delete(pph.id); renderAll(); } }
  else if (act === 'convph' && ph) convertPhoto(ph).catch(err => toast(err.message, 6000));
  else if (act === 'quads' && ph) openQuads(ph);
  else if (act === 'view' && p) openView(p);
  else if (act === 'del' && p) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao?'; return; } const pph = photoOf(p); await dropPage(p); if (!pagesOf(pph).length) await dropPhoto(pph); else pagesOf(pph).forEach((x, i) => x.idx = i); save(); renderAll(); }
  else if (act === 'delph' && ph) { if (!b.dataset.sure) { b.dataset.sure = 1; b.textContent = 'Pakka hatao?'; return; } await dropPhoto(ph); save(); renderAll(); }
  else if (act === 'tab' && p) { if (tab.get(p.id) === 'txt' && b.dataset.t !== 'txt') learnFrom(p); tab.set(p.id, b.dataset.t); renderPage(p); }
  else if ((act === 'lyes' || act === 'lno') && p) learnDecide(p, +b.dataset.i, act === 'lyes');
  else if (act === 'region' && p) openBox(p, null, 'region');
  else if (act === 'copy1' && p) { const no = pageNo(p); copyText(header(p) + '\n' + p.md.replace(FIGRE, (m, n) => `**[Figure P${no}-${n} · image: fig-p${no}-${n}.jpg]**`)); }
  else if (act === 'box' && p) openBox(p, f, 'box');
  else if (act === 'addfig' && p) openBox(p, null, 'newfig');
  else if (act === 'desc' && p && f) describeFig(p, f);
});
async function dropPhoto(ph){ for (const p of pagesOf(ph)) await dropPage(p); st.photos = st.photos.filter(x => x !== ph); photoBlobs.delete(ph.id); photoBmps.delete(ph.id); await idb.del('photo:' + ph.id).catch(() => {}); }
let typeT;
$('#pages').addEventListener('input', e => {
  const ln = e.target.closest('input[data-lnote]');
  if (ln) { const p = st.pages.find(x => x.id === ln.dataset.p), r = p?.suggest?.[+ln.dataset.lnote]; if (r) { r.note = ln.value; save(); } return; }
  const mi = e.target.closest('input[data-meta]');
  if (mi) { const p = st.pages.find(x => x.id === mi.dataset.p); if (p) { p.meta = {...(p.meta || {}), [mi.dataset.meta]: mi.value.trim() || null}; save(); } return; }
  const ta = e.target.closest('textarea.ed'); if (!ta) return; const p = st.pages.find(x => x.id === ta.dataset.p); if (!p) return;
  p.md = ta.value; clearTimeout(typeT);
  typeT = setTimeout(() => { save(); const pane = document.querySelector(`#pg-${p.id} [data-pane=pre] .md`); if (pane) pane.innerHTML = renderMD(p.md, figBlock(p)); }, 500);
});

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
  if (s?.v === 2) { st.photos = s.photos || []; st.pages = s.pages || []; st.queue = (s.queue || []).filter(id => st.photos.some(ph => ph.id === id)); return; }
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
window.__lipi = {st, parseLayout, rotateLayout, save, fixLatex, pagesOf, ensureVisuals, cropFig, get rules(){ return rules; }, get running(){ return running; }};
