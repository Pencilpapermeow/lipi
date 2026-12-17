"""Real check of Lipi with the owner's Gemini key (uses the FREE quota; nothing is paid).

    GEMINI_API_KEY=... python test/real_eval.py          -> prints the estimate and stops
    GEMINI_API_KEY=... python test/real_eval.py --yes    -> runs every photo in test/pages/
    python test/real_eval.py --report-only               -> rebuilds test/out/report.md from test/out/real/

The key is read from the environment and put ONLY into the headless browser's localStorage
(as the app does on the tablet). It is never written to a file, printed or committed.
Outputs (Markdown + figure crops per page, report.md) go to test/out/ (git-ignored).

Cost: about 3 requests per page (layout 1 on the cheap model + read 1 + double-check 1,
+ rarely 1 LaTeX fix). The 12 fixtures give about 17 pages -> about 40-45 requests.
Run it at most once per change set.

The checks in test/fixtures.md are written for people. This script checks them
semi-automatically: every number and every "quoted" phrase in a check must appear in the
page text (LaTeX accepted: braces, $, ^, _ are ignored when matching), quoted phrases after
"Must NOT contain" must be absent, "Split into N pages" and "N figures" are counted.
A check with nothing machine-checkable is MANUAL: read test/out/real/... yourself.
PASS therefore means "nothing obviously missing", not "perfect".
"""
import base64, datetime, functools, json, os, pathlib, re, sys, threading, time, unicodedata
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

T = pathlib.Path(__file__).resolve().parent
ROOT, PG, OUT = T.parent, T / 'pages', T / 'out'
REAL = OUT / 'real'
NM = T / 'node_modules'
LIBS = {
    'marked@12.0.2/marked.min.js': NM / 'marked/marked.min.js',
    'dompurify@3.5.0/dist/purify.min.js': NM / 'dompurify/dist/purify.min.js',
    'katex@0.16.11/dist/katex.min.js': NM / 'katex/dist/katex.min.js',
    'katex@0.16.11/dist/katex.min.css': NM / 'katex/dist/katex.min.css',
}

# ---------------- fixtures.md -> checks ----------------
def parse_fixtures():
    fx, cur = {}, None
    for line in (T / 'fixtures.md').read_text(encoding='utf-8').splitlines():
        m = re.match(r'^## (\S+\.(?:jpg|jpeg|png))\b', line, re.I)
        if m:
            cur = m.group(1); fx[cur] = []; continue
        if cur and re.match(r'^\s*- ', line):
            fx[cur].append(re.sub(r'^\s*- ', '', line).strip())
        elif line.startswith('## ') or line.startswith('---'):
            cur = None if line.startswith('## ') else cur
    return fx

SUPER = str.maketrans('⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻₀₁₂₃₄₅₆₇₈₉₊₋', '0123456789+-0123456789+-')
def norm(t):
    t = unicodedata.normalize('NFKC', t).translate(SUPER)
    for a, b in ((r'\rightarrow', '→'), (r'\to', '→'), ('->', '→'), (r'\Rightarrow', '⇒'), (r'\implies', '⇒'), (r'\times', '×'), (r'\pm', '±'),
                 (r'\left', ''), (r'\right', ''), (r'\,', ' '), (r'\ ', ' '), (r'\quad', ' '), ('−', '-'), ('–', '-'), ('…', ''), ('...', '')):
        t = t.replace(a, b)
    t = re.sub(r'\\(?:text|mathrm|mathbf|textbf|operatorname)\b', '', t)
    t = re.sub(r'[{}$*_^~`\\]', ' ', t)        # spaces, so \frac{19}{5} -> "frac 19 5" (numbers stay apart)
    return re.sub(r'\s+', ' ', t).strip().lower()
squash = lambda t: re.sub(r'\s+', '', norm(t))   # phrases are compared without any spaces

def evaluate(name, checks, pages):
    hay = norm('\n\n'.join(p['md'] + '\n' + ' '.join(str(v) for v in (p.get('meta') or {}).values() if v) for p in pages))
    hay_sq = hay.replace(' ', '')
    nfig = sum(len(re.findall(r'\[\[\s*FIG\s*\d+\s*\]\]', p['md'], re.I)) for p in pages)
    rows = []
    for c in checks:
        v1 = '[v1 fails?]' in c
        body = c.replace('**[v1 fails?]**', '').replace('[v1 fails?]', '')
        neg_at = body.find('Must NOT contain')
        pos, neg = (body, '') if neg_at < 0 else (body[:neg_at], body[neg_at:])
        missing, present, did = [], [], []
        m = re.search(r'Split into (\d+) pages', pos)
        if m:
            did.append('pages'); n = int(m.group(1))
            if len(pages) != n: missing.append(f'{len(pages)} pages, expected {n}')
            pos = pos.replace(m.group(0), '')
        m = re.search(r'\b(\d+) figures\b', pos)
        if m:
            did.append('figures'); n = int(m.group(1))
            if nfig != n: missing.append(f'{nfig} figures, expected {n}')
            pos = pos.replace(m.group(0), '')
        # a phrase after "looks like" describes the handwriting, it is not expected text; "... or omitted" is optional
        quotes = [] if ' or omitted' in pos else [m.group(1) for m in re.finditer(r'"([^"]+)"', pos) if not re.search(r'look\w* like\s*$', pos[:m.start()])]
        for q in quotes:
            did.append('quote')
            if squash(q) not in hay_sq: missing.append(f'"{q}"')
        nums = re.findall(r'(?<![\w.])\d+(?:\.\d+)?', re.sub(r'"[^"]*"', ' ', pos))
        for n in dict.fromkeys(nums):
            did.append('number')
            if not re.search(r'(?<![0-9.])' + re.escape(n) + r'(?![0-9])', hay): missing.append(n)
        for q in re.findall(r'"([^"]+)"', neg):
            did.append('absent')
            if squash(q) in hay_sq: present.append(f'"{q}"')
        if not did: res, det = 'MANUAL', 'nothing machine-checkable: read the output'
        elif missing or present: res, det = 'FAIL', '; '.join(([f'missing: {", ".join(missing)}'] if missing else []) + ([f'should be absent: {", ".join(present)}'] if present else []))
        else: res, det = 'PASS', ', '.join(sorted(set(did)))
        rows.append({'check': c, 'v1': v1, 'res': res, 'det': det})
    return rows

def write_report(meta):
    fx = parse_fixtures()
    results = json.loads((REAL / 'results.json').read_text(encoding='utf-8')) if (REAL / 'results.json').exists() else {}
    lines = ['# Lipi v2: real check with Gemini', '',
             f"Run: {meta.get('when', '?')} · models: {', '.join(meta.get('models', [])) or '?'} · requests: {meta.get('requests', '?')} "
             f"({', '.join(f'{k}: {v}' for k, v in meta.get('by_model', {}).items())}) · HTTP 429: {meta.get('n429', '?')} · time: {meta.get('secs', '?')} s", '',
             'Method: semi-automatic (see the top of `test/real_eval.py`). PASS = every number and quoted phrase found; '
             'FAIL = something missing (or present that must not be); MANUAL = read the page yourself in `test/out/real/`.', '']
    if not results:
        lines += ['**No real run yet** (GEMINI_API_KEY was not set), so every check below is SKIP.', '']
    total = {'PASS': 0, 'FAIL': 0, 'MANUAL': 0, 'SKIP': 0}
    v1 = {'PASS': 0, 'FAIL': 0, 'MANUAL': 0, 'SKIP': 0}
    body = []
    for name, checks in fx.items():
        r = results.get(name)
        body += ['', f'## {name}', '']
        if not r:
            body.append(f'SKIP: {"photo not in test/pages/" if not (PG / name).exists() else "not converted in this run"}.')
            total['SKIP'] += len(checks); v1['SKIP'] += sum('[v1 fails?]' in c for c in checks); continue
        errs = [p['err'] for p in r['pages'] if p.get('err')] + ([r['err']] if r.get('err') else [])
        body.append(f"{len(r['pages'])} page(s) · models: {', '.join(sorted({p.get('model') or '?' for p in r['pages']}))}" + (f" · errors: {'; '.join(errs)}" if errs else ''))
        body += ['', '| Check | v1 fails? | Result | Detail |', '|---|---|---|---|']
        for row in evaluate(name, checks, r['pages']):
            total[row['res']] += 1
            if row['v1']: v1[row['res']] += 1
            esc = lambda s: s.replace('|', '\\|').replace('\n', ' ')
            body.append(f"| {esc(row['check'][:160])}{'…' if len(row['check']) > 160 else ''} | {'yes' if row['v1'] else ''} | **{row['res']}** | {esc(row['det'])} |")
    lines.append(f"Summary: PASS {total['PASS']} · FAIL {total['FAIL']} · MANUAL {total['MANUAL']} · SKIP {total['SKIP']}  —  "
                 f"checks marked [v1 fails?]: PASS {v1['PASS']} · FAIL {v1['FAIL']} · MANUAL {v1['MANUAL']} · SKIP {v1['SKIP']}")
    (OUT / 'report.md').write_text('\n'.join(lines + body) + '\n', encoding='utf-8')
    print('wrote', OUT / 'report.md'); print(lines[-1])

# ---------------- the real run ----------------
# collects every photo's pages (also used by mock_test.py, so it is tested without a key)
COLLECT_JS = '''async () => { const L = __lipi, out = {};
          for (const ph of L.st.photos) {
            const pages = [];
            for (const p of L.pagesOf(ph)) { try { await L.ensureVisuals(p); } catch (e) {}
              pages.push({md: p.md, meta: p.meta, model: p.model, err: p.err, changes: p.changes, uncertain: p.uncertain, arithmetic: p.arithmetic,
                latexBroken: p.latexBroken, enhanced: p.enhanced, figs: p.figs.map(f => ({id: f.id, label: f.label, src: L.cropFig(p, f)}))}); }
            out[ph.name] = {pages, err: ph.err, kind: ph.layout?.kind, quality: ph.quality};
          } return out; }'''

def run():
    from playwright.sync_api import sync_playwright
    key = os.environ.get('GEMINI_API_KEY', '').strip()
    if not key: sys.exit('GEMINI_API_KEY is not set. Nothing was run.')
    photos = sorted(p for p in PG.iterdir() if p.suffix.lower() in ('.jpg', '.jpeg', '.png'))
    print(f'{len(photos)} photos; about 3 free requests per page, roughly {3 * len(photos) + 15} in total.')
    if '--yes' not in sys.argv: sys.exit('Add --yes to run.')
    REAL.mkdir(parents=True, exist_ok=True)

    class Quiet(SimpleHTTPRequestHandler):
        def log_message(self, *a): pass
    srv = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f'http://127.0.0.1:{srv.server_address[1]}/index.html'
    reqs, t0 = [], time.time()
    with sync_playwright() as pw:
        b = pw.chromium.launch(); ctx = b.new_context(viewport={'width': 1280, 'height': 800}); pg = ctx.new_page()
        def libs(route):
            for k, v in LIBS.items():
                if k in route.request.url and v.exists(): return route.fulfill(path=str(v))
            route.continue_()
        pg.route('https://cdn.jsdelivr.net/**', libs)
        pg.on('response', lambda r: ':generateContent' in r.url and reqs.append((r.url.split('/models/')[1].split(':')[0], r.status)))
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(url); pg.wait_for_function('window.__lipi')
        pg.evaluate('k => localStorage.setItem("lipi.key", k)', key)      # localStorage only, as on the tablet
        pg.reload(); pg.wait_for_function('window.__lipi')
        pg.click('#loadModels'); pg.wait_for_function('document.querySelector("#model").value', timeout=60000)
        print('model:', pg.eval_on_selector('#model', 'e => e.value'))
        pg.set_input_files('#gal', [str(p) for p in photos])
        pg.wait_for_function(f'__lipi.st.photos.length === {len(photos)}')
        pg.click('#convAll')
        last = 0
        while True:
            time.sleep(5)
            s = pg.evaluate("({run: __lipi.running, q: __lipi.st.queue.length, done: __lipi.st.pages.filter(p => p.status === 'done').length, n: __lipi.st.pages.length})")
            if time.time() - last > 30: print(f"{int(time.time() - t0)} s · pages done {s['done']}/{s['n']} · photos left {s['q']} · requests {len(reqs)}"); last = time.time()
            if not s['run'] and s['q'] == 0: break
            if time.time() - t0 > 3600: print('stopping after 1 hour'); break
        data = pg.evaluate(COLLECT_JS)
        b.close()
    srv.shutdown()
    for name, r in data.items():
        d = REAL / pathlib.Path(name).stem; d.mkdir(exist_ok=True)
        for i, p in enumerate(r['pages'], 1):
            extra = [f"<!-- model: {p.get('model')} · enhanced: {p.get('enhanced')} -->"]
            for k in ('changes', 'uncertain', 'arithmetic'):
                if p.get(k): extra.append(f'<!-- {k}:\n{p[k]}\n-->')
            (d / f'page-{i}.md').write_text(p['md'] + '\n\n' + '\n'.join(extra) + '\n', encoding='utf-8')
            for f in p['figs']:
                if f['src'].startswith('data:'): (d / f'page-{i}-fig-{f["id"]}.jpg').write_bytes(base64.b64decode(f['src'].split(',', 1)[1]))
            for f in p['figs']: f.pop('src', None)
    (REAL / 'results.json').write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding='utf-8')
    by = {}
    for m, _ in reqs: by[m] = by.get(m, 0) + 1
    meta = {'when': datetime.datetime.now().strftime('%Y-%m-%d %H:%M'), 'models': sorted(by), 'requests': len(reqs), 'by_model': by,
            'n429': sum(1 for _, st in reqs if st == 429), 'secs': int(time.time() - t0), 'js_errors': errors}
    (REAL / 'meta.json').write_text(json.dumps(meta, indent=1), encoding='utf-8')
    if errors: print('JS errors:', errors)
    write_report(meta)

if __name__ == '__main__':
    if '--report-only' in sys.argv:
        m = REAL / 'meta.json'
        write_report(json.loads(m.read_text()) if m.exists() else {})
    else:
        run()
