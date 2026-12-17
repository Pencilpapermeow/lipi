/* Lipi v2 text helpers: reply sections, maths segments, KaTeX check, lenient JSON,
   token diff for the handwriting dictionary and the region re-read preview. */

export const FIGRE = /\[\[\s*FIG\s*(\d+)\s*\]\]/gi;
export const markers = md => [...md.matchAll(FIGRE)].map(m => +m[1]);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

export function sections(t){
  t = t.trim().replace(/^```[a-z]*\n([\s\S]*?)\n```$/i, '$1');
  const o = {}, marks = []; const re = /^===\s*([A-Z]+)\s*===\s*$/gm; let m;
  while ((m = re.exec(t))) marks.push([m[1], m.index, re.lastIndex]);
  marks.forEach((k, i) => o[k[0]] = t.slice(k[2], i + 1 < marks.length ? marks[i + 1][1] : t.length).trim());
  return o;
}
export const noneish = s => /^(none|-\s*none)\.?$/i.test((s || '').trim());

/* ---------- [G] maths segments + KaTeX check ---------- */
const MATHRE = /(?<!\\)\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<!\\)\$((?:\\\$|[^$\n])+?)\$/g;   // \$ is a literal dollar, not maths
export function mathSegments(md){
  const out = []; let m; MATHRE.lastIndex = 0;
  while ((m = MATHRE.exec(md))) {
    const display = m[1] != null || m[2] != null, tex = m[1] ?? m[2] ?? m[3] ?? m[4];
    const open = m[0].startsWith('$$') ? 2 : m[0].startsWith('$') ? 1 : 2;
    out.push({i: out.length, tex, display, start: m.index, end: m.index + m[0].length, texStart: m.index + open, texEnd: m.index + m[0].length - open});
  }
  return out;
}
export function katexError(tex, display){
  try { katex.renderToString(tex, {displayMode: display, throwOnError: true, strict: 'ignore'}); return null; }
  catch (e) { return String(e.message || e).replace(/^KaTeX parse error:\s*/, '').slice(0, 200); }
}
/* Broken segments with 2 lines of context each. */
export function brokenMath(md){
  const lines = md.split('\n');
  return mathSegments(md).map(s => ({...s, error: katexError(s.tex, s.display)})).filter(s => s.error).map(s => {
    const ln = md.slice(0, s.start).split('\n').length - 1;
    return {...s, context: lines.slice(Math.max(0, ln - 1), ln + 2).join('\n')};
  });
}
/* Apply fixes [{i, fixed}] only where the fixed TeX compiles. Returns {md, fixed, still}. */
export function applyMathFixes(md, broken, fixes){
  const byI = new Map((Array.isArray(fixes) ? fixes : []).filter(f => f && Number.isInteger(+f.i) && typeof f.fixed === 'string').map(f => [+f.i, f.fixed]));
  let out = md, fixed = [], still = [];
  for (const s of [...broken].sort((a, b) => b.start - a.start)) {
    const f = byI.get(s.i);
    if (f != null && !katexError(f, s.display)) { out = out.slice(0, s.texStart) + f + out.slice(s.texEnd); fixed.push(s.i); }
    else still.push(s);
  }
  return {md: out, fixed, still: still.reverse()};
}

/* ---------- lenient JSON (models sometimes leave LaTeX backslashes single) ---------- */
const TEX_BFNRT = new Set('beta bar bf big bigg bigl bigr Bigl Bigr binom bmod boldsymbol bot bullet bmatrix begin frac forall flat footnotesize nabla neq ne nu neg not notin ni nleq ngeq newline nolimits nparallel nmid theta tau times text textbf textit textrm textsf texttt tan tanh tfrac therefore tilde to top triangle triangleq rightarrow right rho rangle rbrace rfloor rceil rm rvert rVert rightleftharpoons rightharpoonup frown'.split(' '));
export function repairJSON(s){
  return s.replace(/\\(\\|"|\/|u[0-9a-fA-F]{4}|[a-zA-Z]+|.)/g, (m, w) => {
    if (w === '\\' || w === '"' || w === '/' || /^u[0-9a-fA-F]{4}$/.test(w)) return m;
    if (/^[bfnrt]/.test(w) && !TEX_BFNRT.has(w)) return m; // a real JSON escape (\n, \t ...)
    return '\\\\' + w;
  });
}
export function parseJSONLoose(text){
  let t = String(text || '').trim().replace(/^```[a-z]*\s*\n?|```\s*$/gi, '').trim();
  const a = Math.min(...['[', '{'].map(c => t.indexOf(c)).filter(i => i >= 0));
  const b = Math.max(t.lastIndexOf(']'), t.lastIndexOf('}'));
  if (!isFinite(a) || b < a) throw new Error('no JSON');
  t = t.slice(a, b + 1);
  try { return fixTabs(JSON.parse(repairJSON(t))); } catch (e) { return fixTabs(JSON.parse(t)); }
}
/* A strict parse may have turned \frac into a form feed + "rac", \theta into a tab... */
function fixTabs(v){
  if (typeof v === 'string') return v.replace(/[\f\b\t\r](?=[a-zA-Z])/g, c => '\\' + ({'\f': 'f', '\b': 'b', '\t': 't', '\r': 'r'}[c]));
  if (Array.isArray(v)) return v.map(fixTabs);
  if (v && typeof v === 'object') { const o = {}; for (const k in v) o[k] = fixTabs(v[k]); return o; }
  return v;
}

/* ---------- token diff ---------- */
export const tokenize = s => String(s).match(/\\[a-zA-Z]+|\{[^{}\s]{1,12}\}|[A-Za-z0-9\u0900-\u097F]+|\s+|[^\sA-Za-z0-9]/gu) || [];
const isWs = t => /^\s+$/.test(t);

/* LCS diff over tokens -> ops [{op:'=', a:[..], b:[..]}, {op:'~', a:[..], b:[..]}]. */
export function diffTokens(A, B, maxCells = 8e6){
  let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0; while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const a = A.slice(p, A.length - s), b = B.slice(p, B.length - s), n = a.length, m = b.length;
  const ops = [];
  if (p) ops.push({op: '=', a: A.slice(0, p), b: B.slice(0, p)});
  if (n * m > maxCells) { ops.push({op: '~', a, b}); }
  else if (n || m) {
    const W = m + 1, L = new Uint32Array((n + 1) * W);
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i * W + j] = a[i] === b[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    let i = 0, j = 0, cur = null;
    const push = (op, x, y) => { if (!cur || cur.op !== op) { cur = {op, a: [], b: []}; ops.push(cur); } if (x != null) cur.a.push(x); if (y != null) cur.b.push(y); };
    while (i < n || j < m) {
      if (i < n && j < m && a[i] === b[j]) { push('=', a[i], b[j]); i++; j++; }
      else if (j < m && (i === n || L[i * W + j + 1] >= L[(i + 1) * W + j])) { push('~', null, b[j]); j++; }
      else { push('~', a[i], null); i++; }
    }
  }
  if (s) ops.push({op: '=', a: A.slice(A.length - s), b: B.slice(B.length - s)});
  return ops;
}

/* [I] small substitutions (<= 3 non-space tokens each side), with a little left context
   when a side has no token of 2+ characters (so "2" -> "{1/2}" becomes "\log_2" -> "\log_{1/2}"). */
export function substitutions(oldText, newText){
  const ops = diffTokens(tokenize(oldText), tokenize(newText)), out = [], seen = new Set();
  ops.forEach((o, k) => {
    if (o.op !== '~') return;
    const ca = o.a.filter(t => !isWs(t)), cb = o.b.filter(t => !isWs(t));
    if (!ca.length || !cb.length || ca.length > 3 || cb.length > 3) return;
    let from = o.a.join('').trim(), to = o.b.join('').trim();
    if (from === to) return;
    const strong = t => /^(\\[a-zA-Z]+|[A-Za-z0-9\u0900-\u097F]{2,})$/.test(t);
    if (!ca.some(strong) && !cb.some(strong)) {
      const prev = ops[k - 1]?.op === '=' ? ops[k - 1].a : [];
      let ctx = '', added = 0;
      for (let q = prev.length - 1; q >= 0 && added < 2; q--) {
        if (isWs(prev[q])) break;
        ctx = prev[q] + ctx; added++;
        if (strong(prev[q])) break;
      }
      from = ctx + from; to = ctx + to;
    }
    const key = from + '\u0000' + to;
    if (!seen.has(key)) { seen.add(key); out.push({from, to}); }
  });
  return out;
}

/* Before/after HTML with <del>/<ins> marks (escaped). */
export function diffHTML(oldText, newText){
  const ops = diffTokens(tokenize(oldText), tokenize(newText));
  const side = which => ops.map(o => o.op === '=' ? esc(o[which].join('')) : (o[which].length ? (which === 'a' ? `<del>${esc(o.a.join(''))}</del>` : `<ins>${esc(o.b.join(''))}</ins>`) : '')).join('');
  return {before: side('a'), after: side('b')};
}
