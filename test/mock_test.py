"""Offline test for Lipi v2 with a MOCKED Gemini API (no key, no usage).

Setup (once, from the repo root):
    cd test && npm init -y && npm i marked@12.0.2 dompurify@3.5.0 katex@0.16.11
    pip install playwright pillow    (Chromium must be available to Playwright)
Put the owner's fixture photos in test/pages/ (git-ignored; see test/fixtures.md).
Run:  python test/mock_test.py      -> prints PASS/FAIL per check, writes test/shot-*.png
Exit code 1 if any check fails.

It does NOT check real transcription quality: that is test/real_eval.py (needs a key).
"""
import base64, io, json, os, pathlib, re, sys, threading, time, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from PIL import Image, ImageOps, ImageFilter, ImageEnhance
from playwright.sync_api import sync_playwright

T = pathlib.Path(__file__).resolve().parent
ROOT = T.parent
PG = T / 'pages'
NM = T / 'node_modules'
LIBS = {
    'marked@12.0.2/marked.min.js': NM / 'marked/marked.min.js',
    'dompurify@3.5.0/dist/purify.min.js': NM / 'dompurify/dist/purify.min.js',
    'katex@0.16.11/dist/katex.min.js': NM / 'katex/dist/katex.min.js',
    'katex@0.16.11/dist/katex.min.css': NM / 'katex/dist/katex.min.css',
}
FX = {k: PG / v for k, v in {
    'spread11': '11-textbook-spread-ionic-equilibrium-p158-159.jpg',
    'slide07': '07-slide-pw-jee-mains-2025.png',
    'note06': '06-notebook-rotated-city-test.jpg',
    'print01': '01-printed-physics-p248.jpg',
}.items()}
for k, p in FX.items():
    assert p.exists(), f'missing fixture {p.name} in test/pages/'
ALL = sorted(p for p in PG.iterdir() if p.suffix.lower() in ('.jpg', '.jpeg', '.png'))

# [A] quality calibration variants: every fixture blurred (6 px Gaussian) and darkened (35 %), in test/out (git-ignored)
VAR = T / 'out' / 'variants'
VAR.mkdir(parents=True, exist_ok=True)
for p in ALL:
    for tag, fn in (('blur6', lambda im: im.filter(ImageFilter.GaussianBlur(6))), ('dark35', lambda im: ImageEnhance.Brightness(im).enhance(0.35))):
        out = VAR / f'{p.stem}__{tag}.jpg'
        if not out.exists():
            fn(ImageOps.exif_transpose(Image.open(p)).convert('RGB')).save(out, quality=90)

RESULTS = []
def check(name, cond, info=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info and not cond else ''))

def wait_until(fn, timeout=60, step=0.25):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = fn()
            if v: return v
        except Exception:
            pass
        time.sleep(step)
    return None

# ---------- local server (ES modules and workers need http, not file://) ----------
class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/index.html'

# ---------- fixture fingerprints: tell which photo a layout request carries ----------
def fp(im):
    return list(ImageOps.exif_transpose(im).convert('L').resize((16, 16)).tobytes())
FPS = {k: fp(Image.open(p)) for k, p in FX.items()}
def which(b64):
    v = fp(Image.open(io.BytesIO(base64.b64decode(b64))))
    return min(FPS, key=lambda k: sum((a - b) ** 2 for a, b in zip(FPS[k], v)))

LAYOUT = {
    'spread11': {'kind': 'textbook', 'rotation': 0, 'pages': [
        {'quad': [[60, 5], [40, 500], [985, 505], [990, 0]], 'columns': [[60, 40, 960, 280], [60, 285, 960, 500]], 'dense': True,
         'source': None, 'page_number': '158', 'chapter_or_topic': 'Ionic Equilibrium', 'subject': 'chemistry'},
        {'quad': [[40, 505], [60, 965], [960, 975], [985, 510]], 'columns': [[60, 520, 960, 740], [60, 745, 960, 950]], 'dense': True,
         'source': None, 'page_number': '159', 'chapter_or_topic': 'Ionic Equilibrium', 'subject': 'chemistry'}],
        'ignore': ['another book at the top (PHYSICS)'], 'issues': []},
    'slide07': {'kind': 'slide', 'rotation': 0, 'pages': [
        {'quad': [[192, 8], [192, 995], [937, 995], [937, 8]], 'columns': [[200, 30, 930, 990]], 'dense': False,
         'source': 'PW lecture', 'page_number': None, 'chapter_or_topic': None, 'subject': 'maths'}],
        'ignore': ['status bar', 'PDF viewer toolbar'], 'issues': []},
    # quad given in a scrambled corner order on purpose: the app must order it
    'note06': {'kind': 'notebook', 'rotation': 270, 'pages': [
        {'quad': [[1000, 1000], [0, 120], [0, 1000], [1000, 120]], 'columns': [[0, 560, 1000, 1000], [0, 120, 1000, 560]], 'dense': True,
         'source': 'notebook-06', 'page_number': None, 'chapter_or_topic': 'Relations', 'subject': 'maths'}],
        'ignore': [], 'issues': ['erased pencil marks']},
}

def read_md(tag):
    return rf'''**1.** Page {tag}: two blocks of masses $m_1$ and $m_2$, spring $k = 200\ \text{{N m}}^{{-1}}$.

[[FIG 1]]
> **Figure 1:** first description.

$$\frac{{mv^2}}{{r}} = N - mg$$

**2.** A collar $B$ ...

[[FIG 2]]
> **Figure 2:** second description.'''

# [G] a page whose transcription has broken LaTeX: one the fix request repairs, one it cannot
BROKEN = r'''

Half of it: $\frac{1}{2$ and a macro $\notacommand{x}$.'''

def read_reply(tag, rot=0):
    return f'''===ROTATION===
{rot}
===FIGURES===
[{{"id":1,"label":"figure A","box_2d":[150,520,300,850]}},{{"id":2,"label":"figure B","box_2d":[700,500,950,900]}}]
===MARKDOWN===
{read_md(tag) + (BROKEN if tag == 'p158' else '')}
===UNCERTAIN===
- a digit [?]'''

calls = []   # dicts: kind, model, nparts, text, tag
CORS = {'access-control-allow-origin': '*'}
HANG = {'on': False, 'routes': []}          # read requests never answered (to reload in the middle of a queue)
QUOTA = set()                 # models that answer "daily quota used up"
REGION = [0]
QUOTA_ERR = {'error': {'code': 429, 'status': 'RESOURCE_EXHAUSTED',
    'message': 'You exceeded your current quota. Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 250',
    'details': [{'@type': 'type.googleapis.com/google.rpc.QuotaFailure', 'violations': [{'quotaId': 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'}]},
                {'@type': 'type.googleapis.com/google.rpc.RetryInfo', 'retryDelay': '20s'}]}}

def gem(route):
    req = route.request
    if req.method == 'GET':
        return route.fulfill(json={'models': [
            {'name': 'models/gemini-9.9-flash', 'displayName': 'Fake Flash', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.9-flash-lite', 'displayName': 'Fake Lite', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.8-flash', 'displayName': 'Older Flash', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.9-flash-tts', 'supportedGenerationMethods': ['generateContent']}]}, headers=CORS)
    model = req.url.split('/models/')[1].split(':')[0]
    body = json.loads(req.post_data)
    parts = body['contents'][0]['parts']
    t = parts[0]['text']
    c = {'model': model, 'nparts': len(parts), 'text': t, 'gc': body.get('generationConfig', {})}
    if model in QUOTA:
        c['kind'] = 'quota'; calls.append(c)
        return route.fulfill(status=429, json=QUOTA_ERR, headers=CORS)
    if t.startswith('You look at a photo'):
        c['kind'] = 'layout'; c['tag'] = which(parts[1]['inline_data']['data'])
        out = json.dumps(LAYOUT[c['tag']]) if c['tag'] in LAYOUT else 'Sorry, I cannot help with that.'
    elif t.startswith('You are converting'):
        c['kind'] = 'read'
        tag = 'p158' if 'number: 158' in t else 'p159' if 'number: 159' in t else 'slide' if 'PW lecture' in t else 'note06' if 'notebook-06' in t else 'fallback'
        c['tag'] = tag
        if HANG['on']:
            c['hung'] = True; calls.append(c); HANG['routes'].append(route); return     # never answered
        out = read_reply(tag, 90 if tag == 'fallback' else 0)
    elif t.startswith('You are a meticulous'):
        c['kind'] = 'verify'
        draft = t.split('DRAFT:\n', 1)[1]
        c['tag'] = 'p159' if 'Page p159' in draft else 'p158' if 'Page p158' in draft else 'other'
        c['draft'] = draft
        arith = '- line 3: $2 + 3 = 6$ does not add up' if c['tag'] == 'p159' else 'none'
        out = '===CHANGES===\n- fixed something\n===ARITHMETIC===\n' + arith + '\n===MARKDOWN===\n' + draft
    elif t.startswith('These LaTeX segments'):
        c['kind'] = 'latexfix'
        segs = re.findall(r'--- i = (\d+) \((?:display|inline)\)\nLaTeX: (.*)', t)
        c['segs'] = segs
        # fixes the unclosed brace; returns the unknown macro unchanged (still broken -> must be listed in notes)
        out = json.dumps([{'i': int(i), 'fixed': tex + '}' if tex.endswith('{2') else tex} for i, tex in segs])
    elif t.startswith('Image 1 is a zoomed crop'):
        c['kind'] = 'region'; REGION[0] += 1
        if REGION[0] == 1:   # LaTeX-heavy, properly escaped JSON; find occurs once
            out = json.dumps({'find': r'$$\frac{mv^2}{r} = N - mg$$', 'replace': r'$$\frac{m v^2}{r} = N + mg \quad (\theta = 30^\circ,\ \text{bottom})$$'})
        else:                # single backslashes (\t, \f would become control characters) and a find that is not in the text
            out = r'{"find": "this sentence is not on the page", "replace": "$\theta = 30^\circ$ and $\frac{1}{2}$, \text{ok}"}'
    elif t.startswith('Image 1 is a study'):
        c['kind'] = 'desc'; out = r'> **Figure 1:** redone description with $\theta$.'
    else:
        c['kind'] = 'other'; out = 'none'
    calls.append(c)
    route.fulfill(json={'candidates': [{'content': {'parts': [{'text': 'x', 'thought': True}, {'text': out}]}, 'finishReason': 'STOP'}]}, headers=CORS)

def libs(route):
    for k, v in LIBS.items():
        if k in route.request.url:
            return route.fulfill(path=str(v))
    route.fulfill(status=404, body='')  # KaTeX fonts: harmless

def setup(pg):
    pg.route('https://cdn.jsdelivr.net/**', libs)
    pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    pg.route('https://generativelanguage.googleapis.com/**', gem)

def state(pg):
    return pg.evaluate('''() => ({photos: __lipi.st.photos.map(p => ({id: p.id, rot: p.rot, kind: p.layout?.kind, fallback: !!p.layout?.fallback})),
        pages: __lipi.st.pages.map(p => ({id: p.id, photoId: p.photoId, idx: p.idx, w: p.w, h: p.h, md: p.md, status: p.status, rot: p.rot, tiles: (p.tiles||[]).length, quad: p.quad, kind: p.kind, figs: p.figs.length}))})''')

def statuses(pg):
    return pg.eval_on_selector_all('.st', 'e=>e.map(x=>x.textContent)')

def pure_tests(pg):
    r = pg.evaluate('''async () => {
      const I = await import('./imaging.js'), out = {};
      // homography: corners map to corners within 0.5 px
      const q = [[37.2, 51.9], [1803.4, 12.1], [1751.0, 1290.7], [12.5, 1333.3]], W = 1500, H = 1100;
      const Hm = I.solveH([[0,0],[W,0],[W,H],[0,H]], q);
      out.homErr = Math.max(...[[0,0],[W,0],[W,H],[0,H]].map((p, i) => { const [x, y] = I.applyH(Hm, ...p); return Math.hypot(x - q[i][0], y - q[i][1]); }));
      // quad rotation: 4 x 90 = identity, 90 then 270 = identity, matches rotBox
      const qd = [[100, 200], [120, 800], [900, 780], [880, 210]];
      const r4 = [90,90,90,90].reduce((a, d) => I.rotQuad(a, d), qd);
      out.rot4 = JSON.stringify(r4) === JSON.stringify(qd);
      out.rot90_270 = JSON.stringify(I.rotQuad(I.rotQuad(qd, 90), 270)) === JSON.stringify(qd);
      const b = [100, 200, 300, 600], rb = I.rotBox(b, 90), rp = I.rotQuad([[100,200],[300,600]], 90);
      out.rotMatchesBox = rb[0] === Math.min(rp[0][0], rp[1][0]) && rb[1] === Math.min(rp[0][1], rp[1][1]);
      // ordering a scrambled quad
      out.order = JSON.stringify(I.orderQuad([[900, 780], [100, 200], [880, 210], [120, 800]])) === JSON.stringify(qd);
      // boxToPage: the page quad itself maps to the whole page
      const qp = [[100, 50], [900, 80], [880, 700], [60, 650]];
      out.boxFull = JSON.stringify(I.boxToPage([0, 0, 1000, 1000], [[0,0],[1000,0],[1000,1000],[0,1000]], 1000, 1000, 800, 600));
      out.tiles2 = I.tileBoxes([[0,0,1000,500],[0,500,1000,1000]], true).length;
      out.tilesBands = I.tileBoxes([], true).length;
      // layout parsing: invalid -> throws; sliver dropped; bad values clamped
      const L = __lipi.parseLayout({kind: 'weird', rotation: 45, pages: [{quad: [[0,0],[0,600],[1000,600],[1000,0]]}, {quad: [[0,950],[0,1000],[1000,1000],[1000,950]]}, {quad: 'x'}]});
      out.parse = L.kind === 'other' && L.rotation === 0 && L.pages.length === 1;
      try { __lipi.parseLayout({pages: []}); out.parseEmpty = false; } catch (e) { out.parseEmpty = true; }
      // warp of a synthetic image: a red square inside a known quad lands in the middle
      const src = new ImageData(400, 300); for (let i = 0; i < src.data.length; i += 4) src.data[i + 3] = 255;
      for (let y = 140; y < 160; y++) for (let x = 190; x < 210; x++) src.data[(y * 400 + x) * 4] = 255;
      const wimg = I.warp(src, [[100, 50], [300, 50], [300, 250], [100, 250]], 200, 200);
      out.warpCenterRed = wimg.data[(100 * 200 + 100) * 4];
      out.warpCornerBlack = wimg.data[(5 * 200 + 5) * 4];
      return out;
    }''')
    check('homography: corners map to corners within 0.5 px', r['homErr'] < 0.5, r['homErr'])
    check('quad rotation: 4 x 90 = identity', r['rot4'])
    check('quad rotation: 90 then 270 = identity', r['rot90_270'])
    check('quad rotation agrees with v1 rotBox', r['rotMatchesBox'])
    check('orderQuad fixes a scrambled quad', r['order'])
    check('boxToPage maps the page quad to the whole page', r['boxFull'] == '[0,0,1000,1000]', r['boxFull'])
    check('zoom tiles: 2 columns -> 4 half tiles', r['tiles2'] == 4, r['tiles2'])
    check('zoom tiles: dense single column -> 3 bands', r['tilesBands'] == 3, r['tilesBands'])
    check('layout parse: bad kind/rotation fixed, sliver and junk dropped', r['parse'])
    check('layout parse: no pages -> error (falls back to v1)', r['parseEmpty'])
    check('warp: quad centre lands in page centre', r['warpCenterRed'] > 200 and r['warpCornerBlack'] < 30, r)

    k = pg.evaluate(r'''async () => { const X = await import('./text.js');
      const md = 'ok $x^2$ and $$\\frac{a}{b}$$ bad $\\frac{1}{2$ and $\\notacommand{y}$ chem $\\text{H}_2\\text{O}$';
      const br = X.brokenMath(md);
      const fx = X.applyMathFixes(md, br, [{i: br[0].i, fixed: '\\frac{1}{2}'}, {i: br[1].i, fixed: '\\alsobad{y}'}]);
      return {n: X.mathSegments(md).length, broken: br.map(b => b.tex), good: X.katexError('\\sqrt{x}', false) === null, md: fx.md, fixed: fx.fixed.length, still: fx.still.map(s => s.tex)}; }''')
    check('KaTeX check: finds exactly the 2 broken segments', k['n'] == 5 and k['broken'] == ['\\frac{1}{2', '\\notacommand{y}'] and k['good'], k)
    check('KaTeX check: only fixes that compile are applied', k['fixed'] == 1 and '$\\frac{1}{2}$' in k['md'] and '$\\notacommand{y}$' in k['md'] and k['still'] == ['\\notacommand{y}'], k)

    files = ['test/pages/' + p.name for p in ALL]
    e = pg.evaluate('''async (files) => { const I = await import('./imaging.js'), out = {};
      const load = async (f, max) => { const bm = await createImageBitmap(await (await fetch(f)).blob(), {imageOrientation: 'from-image'});
        const s = Math.min(1, max / Math.max(bm.width, bm.height)), c = new OffscreenCanvas(Math.round(bm.width * s), Math.round(bm.height * s)), x = c.getContext('2d');
        x.drawImage(bm, 0, 0, c.width, c.height); return x.getImageData(0, 0, c.width, c.height); };
      const L = (q, i) => 0.299 * q[i] + 0.587 * q[i + 1] + 0.114 * q[i + 2];
      for (const f of files) {
        const a = await load(f, 1600), d0 = new Uint8ClampedArray(a.data), n = d0.length / 4;
        I.enhance(a); const d = a.data;
        const lum = new Float32Array(n); for (let k = 0; k < n; k++) lum[k] = L(d0, k * 4);
        const thr = Float32Array.from(lum).sort()[Math.floor(n * 0.04)];   // darkest 4 % = ink
        let ink = 0, inkAfter = 0, inkWhite = 0, red = 0, rb = 0, ra = 0;
        for (let k = 0, i = 0; k < n; k++, i += 4) {
          if (lum[k] <= thr) { ink++; const la = L(d, i); inkAfter += la; if (la > 200) inkWhite++; }
          if (d0[i] > 90 && d0[i] > d0[i + 1] + 45 && d0[i] > d0[i + 2] + 45) { red++; rb += d0[i] - Math.max(d0[i + 1], d0[i + 2]); ra += d[i] - Math.max(d[i + 1], d[i + 2]); }
        }
        const name = f.split('/').pop(), stem = name.replace(/\\.[^.]+$/, '');
        const qs = {}; for (const [t, g] of [['orig', f], ['blur6', `test/out/variants/${stem}__blur6.jpg`], ['dark35', `test/out/variants/${stem}__dark35.jpg`]]) qs[t] = I.quality(await load(g, 1000));
        out[name] = {inkBefore: Math.round(thr), inkAfter: Math.round(inkAfter / ink), inkWhitePct: 100 * inkWhite / ink, red, redBefore: red ? rb / red : 0, redAfter: red ? ra / red : 0, q: qs};
      } return out; }''', files)
    bad_ink = {n: (v['inkBefore'], v['inkAfter'], round(v['inkWhitePct'], 2)) for n, v in e.items() if v['inkAfter'] > 90 or v['inkWhitePct'] > 1}
    check(f'enhancement on all {len(e)} fixtures: ink stays dark, none turns white', not bad_ink and len(e) >= 11, bad_ink)
    reds = {n: (v['red'], round(v['redBefore']), round(v['redAfter'])) for n, v in e.items() if n[:2] in ('08', '09', '10')}
    check('enhancement keeps red notes red (R >> G,B) on 08/09/10', len(reds) == 3 and all(r > 500 and a > 40 and a >= 0.8 * b for r, b, a in reds.values()), reds)
    flag = lambda q: q['dark'] or q['blurry']
    passing = [n for n, v in e.items() if flag(v['q']['orig'])]
    check('quality: every fixture passes (no warning)', not passing, {n: e[n]['q']['orig'] for n in passing})
    nb = [n for n, v in e.items() if not v['q']['blur6']['blurry']]
    check('quality: every 6 px-blurred variant is flagged blurry', not nb, {n: e[n]['q']['blur6'] for n in nb})
    nd = [n for n, v in e.items() if not v['q']['dark35']['dark']]
    check('quality: every 35 %-dark variant is flagged dark', not nd, {n: e[n]['q']['dark35'] for n in nd})

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 800, 'height': 1280})
    ctx.add_init_script('''Object.defineProperty(navigator, 'wakeLock', {configurable: true, value: {request: async () => {
        window.__wl = (window.__wl || 0) + 1; const l = {released: false, listeners: [], addEventListener(t, f){ this.listeners.push(f); },
        release: async () => { window.__wlr = (window.__wlr || 0) + 1; l.released = true; l.listeners.forEach(f => f()); }}; return l; }}});''')
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.on('console', lambda m: m.type == 'error' and 'Failed to load resource' not in m.text and errs.append('console: ' + m.text))
    setup(pg)
    pg.goto(URL)
    pg.wait_for_function('window.__lipi')
    pure_tests(pg)

    pg.fill('#key', 'AIzaFAKE'); pg.click('#keySave')
    wait_until(lambda: pg.eval_on_selector('#model', 'e=>e.value'))
    check('model list: newest non-lite flash chosen', pg.eval_on_selector('#model', 'e=>e.value') == 'gemini-9.9-flash')

    pg.set_input_files('#gal', [str(FX['spread11']), str(FX['slide07']), str(FX['note06']), str(FX['print01'])])
    wait_until(lambda: pg.eval_on_selector_all('.card', 'e=>e.length') == 4)
    pg.click('#convAll')
    ok = wait_until(lambda: len([p for p in state(pg)['pages'] if p['status'] == 'done']) == 5 and not pg.eval_on_selector('#convAll', 'e=>e.disabled'), 120)
    s = state(pg)
    check('batch finishes: 4 photos -> 5 pages done', ok, [p['status'] for p in s['pages']])
    lay = [c for c in calls if c['kind'] == 'layout']
    check('layout pass uses the lite model', lay and all(c['model'] == 'gemini-9.9-flash-lite' for c in lay), [c['model'] for c in lay])
    check('layout pass asks for JSON and minimal thinking', lay and lay[0]['gc'].get('responseMimeType') == 'application/json' and 'thinkingConfig' in lay[0]['gc'])
    ph = {p['id']: p for p in s['photos']}
    by_photo = {}
    for p in s['pages']: by_photo.setdefault(p['photoId'], []).append(p)
    pids = [p['id'] for p in s['photos']]
    spread, slide, note, fb = (by_photo[i] for i in pids)
    check('spread splits into 2 pages', len(spread) == 2 and all(p['md'] for p in spread))
    check('each spread page is taller than wide', all(p['h'] > p['w'] for p in spread), [(p['w'], p['h']) for p in spread])
    reads = {c['tag']: c for c in calls if c['kind'] == 'read'}
    r158 = reads.get('p158', {'text': '', 'nparts': 0})
    check('textbook profile in the read prompt', 'PRINTED PAGE RULES' in r158['text'] and 'Khoobsurat Baat' in r158['text'] and 'NOTEBOOK RULES' not in r158['text'])
    check('page metadata in the read prompt', 'printed page number: 158' in r158['text'] and 'Ionic Equilibrium' in r158['text'])
    check('layout "ignore" notes passed to the read prompt', 'another book at the top' in r158['text'])
    check('zoom tiles sent for a 2-column page (1 page + 4 tiles)', r158['nparts'] == 3 + 2 * 4, r158['nparts'])
    rot = ph[pids[2]]['rot']
    check('rotated notebook photo: photo rotated by 270', rot == 270, rot)
    check('rotated notebook page is upright (portrait)', note[0]['h'] > note[0]['w'], (note[0]['w'], note[0]['h']))
    check('notebook profile in the notebook read prompt', 'NOTEBOOK RULES' in reads.get('note06', {'text': ''})['text'])
    sl = slide[0]
    check('slide profile in the slide read prompt', 'SLIDE RULES' in reads.get('slide', {'text': ''})['text'])
    aspect = sl['h'] / sl['w']
    check('screenshot quad excludes status bar + toolbar (page aspect)', 0.5 < aspect < 0.65, aspect)
    top = pg.evaluate(f'''async () => {{ const b = await (await (async () => {{ const r = indexedDB.open('lipi'); await new Promise(x => r.onsuccess = x);
        return new Promise(x => {{ const q = r.result.transaction('kv').objectStore('kv').get('pimg:{sl['id']}'); q.onsuccess = () => x(q.result); }}); }})());
        const bm = await createImageBitmap(b), c = new OffscreenCanvas(bm.width, Math.round(bm.height * 0.05)), x = c.getContext('2d'); x.drawImage(bm, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i+1] + d[i+2]; return s / (d.length / 4) / 3; }}''')
    check('slide page top strip is the dark slide, not the white status bar', top < 90, top)
    check('layout failure falls back to one whole-photo page (v1)', ph[pids[3]]['fallback'] and len(fb) == 1 and fb[0]['md'])
    check('fallback page honours ROTATION from the read pass', fb[0]['rot'] == 90, fb[0]['rot'])
    check('verify pass ran for every page', len([c for c in calls if c['kind'] == 'verify']) == 5)

    # [F] verify additions
    vers = {c['tag']: c for c in calls if c['kind'] == 'verify'}
    v158 = vers.get('p158', {'text': ''})['text']
    check('verify prompt has the profile, page metadata and ARITHMETIC', 'PRINTED PAGE RULES' in v158 and 'printed page number: 158' in v158 and '===ARITHMETIC===' in v158)
    p159 = pg.evaluate(f"__lipi.st.pages.find(p => p.id === '{spread[1]['id']}').arithmetic")
    check('ARITHMETIC doubts kept as notes, page text unchanged', '2 + 3 = 6' in (p159 or '') and '2 + 3 = 6' not in spread[1]['md'], p159)
    notes159 = pg.inner_text(f'#pg-{spread[1]["id"]} .notes')
    check('card shows "Ganit mein shak" note', 'Ganit mein shak' in notes159)

    # [G] LaTeX check and fix
    fx = [c for c in calls if c['kind'] == 'latexfix']
    check('[G] broken LaTeX triggers a text-only fix request (after read and after verify)', len(fx) == 2 and all(c['nparts'] == 1 for c in fx) and len(fx[0]['segs']) == 2 and len(fx[1]['segs']) == 1, [(c['nparts'], c.get('segs')) for c in fx])
    md158 = spread[0]['md']
    check('[G] the fix that compiles is applied', r'$\frac{1}{2}$' in md158 and r'$\frac{1}{2$' not in md158)
    check('[G] verify got the fixed draft', r'$\frac{1}{2}$' in vers.get('p158', {'draft': ''})['draft'])
    check('[G] the segment still broken is kept as written and listed in the notes',
          r'\notacommand{x}' in md158 and 'LaTeX jo theek nahi' in pg.inner_text(f'#pg-{spread[0]["id"]} .notes') and 'notacommand' in pg.inner_text(f'#pg-{spread[0]["id"]} .notes'))
    pg.locator(f'#pg-{spread[0]["id"]} .notes').screenshot(path=str(T / 'shot-4-notes.png'))
    check('[G] other pages (no broken LaTeX) make no fix request', all('Page p158' in c['text'] or 'notacommand' in c['text'] for c in fx))

    # [D] enhancement: auto mode skips slides, flattens uneven notebook photos
    enh = pg.evaluate('Object.fromEntries(__lipi.st.pages.map(p => [p.id, p.enhanced]))')
    check('[D] auto: slide page not enhanced', enh[sl['id']] is False, enh)
    check('[D] auto: unevenly lit notebook page enhanced', enh[note[0]['id']] is True, enh)
    nid = note[0]['id']
    check('[D] card says "roshni sudhaari"', 'roshni sudhaari' in pg.inner_text(f'#pg-{nid} .meta'))
    pg.click(f'#pg-{nid} [data-act=view]'); time.sleep(0.6)
    t1 = pg.inner_text('#edTitle')
    pg.click('#edBtns [data-ed=vorig]'); wait_until(lambda: 'asli' in pg.inner_text('#edTitle'), 15)
    t2 = pg.inner_text('#edTitle')
    pg.screenshot(path=str(T / 'shot-3-tasveer.png'))
    check('[D] "Tasveer": enhanced vs original view', 'sudhaari' in t1 and 'asli' in t2, (t1, t2))
    pg.click('#edBtns [data-ed=venh]')
    ok = wait_until(lambda: pg.evaluate(f"(p => p.enhMode === 'never' && p.enhanced === false)(__lipi.st.pages.find(p => p.id === '{nid}'))"), 20)
    check('[D] per-page switch turns enhancement off and remakes the page image', ok)
    pg.click('#edClose'); time.sleep(0.2)

    # [A] quality warning: a darkened photo gets a non-blocking warning on its card
    pg.set_input_files('#gal', [str(VAR / (FX['print01'].stem + '__dark35.jpg'))])
    wait_until(lambda: len(pg.query_selector_all('.card .warn')) >= 1, 20)
    warns = pg.eval_on_selector_all('.card .warn', 'e => e.map(x => x.textContent)')
    check('[A] dark photo shows "Photo andheri hai" (and the good photos show nothing)', len(warns) == 1 and 'Photo andheri' in warns[0], warns)
    darkph = pg.evaluate('__lipi.st.photos.at(-1).id')
    check('[A] the warning does not block: Convert button is enabled', pg.is_enabled(f'#ph-{darkph} [data-act=convph]'))
    pg.click(f'#ph-{darkph} [data-act=delph]'); pg.click(f'#ph-{darkph} [data-act=delph]'); time.sleep(0.5)
    pg.screenshot(path=str(T / 'shot-1.png'), full_page=True)

    # [I] "Meri likhawat": seed suggestion, learn from an edit, rule reaches the next NOTEBOOK prompt only
    lrn = pg.inner_text(f'#pg-{nid} .learn')
    check('[I] seed suggestion (5 looks like S) shown after the first notebook read', 'Kya yah yaad' in lrn and 'sujhaav' in lrn and pg.evaluate('__lipi.rules.length') == 0, lrn)
    pg.click(f'#pg-{nid} [data-t=txt]')
    md_note = pg.evaluate(f"__lipi.st.pages.find(p => p.id === '{nid}').md")
    pg.fill(f'#pg-{nid} textarea.ed', md_note.replace('$m_2$', '$m_5$'))
    pg.click(f'#pg-{nid} [data-t=pre]'); time.sleep(0.3)
    lrn = pg.inner_text(f'#pg-{nid} .learn')
    check('[I] leaving the Text tab suggests the substitution m_2 -> m_5', 'm_2' in lrn and 'm_5' in lrn, lrn)
    pg.locator(f'#pg-{nid} .learn').screenshot(path=str(T / 'shot-6-learn.png'))
    sug = pg.evaluate(f"__lipi.st.pages.find(p => p.id === '{nid}').suggest")
    i5 = next(i for i, r in enumerate(sug) if r['to'] == 'm_5')
    pg.fill(f'#pg-{nid} input[data-lnote="{i5}"]', 'mera 5 kabhi 2 jaisa')
    pg.click(f'#pg-{nid} [data-act=lyes][data-i="{i5}"]'); time.sleep(0.3)
    pg.click(f'#pg-{nid} [data-act=lno][data-i="0"]'); time.sleep(0.3)
    rl = pg.evaluate('__lipi.rules')
    check('[I] only the confirmed pair is saved, with its note (seed declined)', len(rl) == 1 and rl[0]['from'] == 'm_2' and rl[0]['to'] == 'm_5' and rl[0]['note'] == 'mera 5 kabhi 2 jaisa' and not pg.query_selector(f'#pg-{nid} .learn'), rl)
    pg.evaluate("document.querySelector('#setBox').open = true; document.querySelector('details.rules').open = true")
    pg.locator('#setBox').screenshot(path=str(T / 'shot-7-settings.png'))
    check('[I] Settings lists the rule', pg.eval_on_selector('#rulesList input[data-rf=to]', 'e => e.value') == 'm_5')
    n_calls = len(calls)
    for pid_ in (nid, spread[1]['id']):
        pg.click(f'#pg-{pid_} [data-act=conv]'); pg.click(f'#pg-{pid_} [data-act=conv]')
        wait_until(lambda: pg.evaluate(f"(p => p.status === 'done' && !document.querySelector('#pg-{pid_} [data-act=conv]').disabled)(__lipi.st.pages.find(p => p.id === '{pid_}'))") and len(calls) > n_calls, 30)
        time.sleep(0.3)
    new = calls[n_calls:]
    rn = [c for c in new if c['kind'] == 'read' and c['tag'] == 'note06']
    vn = [c for c in new if c['kind'] == 'verify' and 'Page note06' in c.get('draft', '')]
    rt = [c for c in new if c['kind'] == 'read' and c['tag'] == 'p159']
    vt = [c for c in new if c['kind'] == 'verify' and c['tag'] == 'p159']
    hw = lambda c: "THE WRITER'S HANDWRITING" in c['text'] and '"m_2" is "m_5"' in c['text'] and 'mera 5 kabhi 2 jaisa' in c['text']
    check('[I] the rule is in the next notebook read and verify prompts', rn and vn and hw(rn[-1]) and hw(vn[-1]), [c['kind'] for c in new])
    check('[I] the rule is NOT in a textbook prompt', rt and vt and "WRITER'S HANDWRITING" not in rt[-1]['text'] and "WRITER'S HANDWRITING" not in vt[-1]['text'])
    with pg.expect_download() as dl:
        pg.click('#rulesExport')
    exp = T / 'out' / 'rules-export.json'; dl.value.save_as(str(exp))
    ej = json.loads(exp.read_text())
    check('[I] Export JSON contains the rule', ej['rules'][0]['to'] == 'm_5' and ej['rules'][0]['note'] == 'mera 5 kabhi 2 jaisa', ej)
    pg.click('#rulesList [data-rdel]'); pg.click('#rulesList [data-rdel]'); time.sleep(0.3)
    gone = pg.evaluate('__lipi.rules.length')
    pg.set_input_files('#rulesImport', str(exp)); time.sleep(0.5)
    check('[I] delete, then Import JSON brings the rule back', gone == 0 and pg.evaluate('__lipi.rules.length') == 1 and pg.evaluate('__lipi.rules[0].note') == 'mera 5 kabhi 2 jaisa')
    pg.evaluate("document.querySelector('#setBox').open = false")

    # [H] region re-read: find matches once (LaTeX-heavy JSON) -> diff -> apply; then a find that does not match (single backslashes)
    p158 = spread[0]['id']
    def draw_region():
        pg.click(f'#pg-{p158} [data-act=region]'); time.sleep(0.5)
        bb = pg.locator('#edCanvas').bounding_box()
        pg.mouse.move(bb['x'] + bb['width'] * .2, bb['y'] + bb['height'] * .4); pg.mouse.down()
        pg.mouse.move(bb['x'] + bb['width'] * .8, bb['y'] + bb['height'] * .6, steps=5); pg.mouse.up()
        pg.click('#edBtns [data-ed=rread]')
    draw_region()
    wait_until(lambda: pg.query_selector('#edBtns [data-ed=rok]'), 15)
    rc = [c for c in calls if c['kind'] == 'region']
    check('[H] region request: crop + whole page + current text', rc and rc[0]['nparts'] == 5 and 'CURRENT TRANSCRIPTION' in rc[0]['text'] and 'Page p158' in rc[0]['text'])
    ex = pg.inner_html('#edExtra')
    check('[H] find matches once: before/after diff shown', '<del>' in ex and '<ins>' in ex and 'katex' in ex, ex[:300])
    pg.screenshot(path=str(T / 'shot-5-region.png'))
    pg.click('#edBtns [data-ed=rok]'); time.sleep(0.4)
    m = pg.evaluate(f"(p => [p.md, p.modelMd])(__lipi.st.pages.find(p => p.id === '{p158}'))")
    check('[H] "Theek hai" replaces only that part (LaTeX intact)', r'N + mg \quad (\theta = 30^\circ,\ \text{bottom})$$' in m[0] and 'N - mg' not in m[0] and 'Page p158' in m[0] and r'\frac{1}{2}$' in m[0] and m[1] == m[0], m[0][-400:])
    draw_region()
    wait_until(lambda: pg.query_selector('#regionOut'), 15)
    out_txt = pg.eval_on_selector('#regionOut', 'e => e.value')
    check('[H] find does not match: replacement shown with a copy button, text not changed',
          out_txt == r'$\theta = 30^\circ$ and $\frac{1}{2}$, \text{ok}' and pg.query_selector('#edBtns [data-ed=rcopy]') and pg.evaluate(f"__lipi.st.pages.find(p => p.id === '{p158}').md") == m[0], out_txt)
    pg.click('#edClose'); time.sleep(0.2)

    # figure box editor + describe (v1 features still work)
    pid = spread[1]['id']
    pg.click(f'#pg-{pid} [data-t=fig]'); pg.click(f'#pg-{pid} [data-act=box]'); time.sleep(0.5)
    bb = pg.locator('#edCanvas').bounding_box()
    pg.mouse.move(bb['x'] + bb['width'] * .1, bb['y'] + bb['height'] * .1); pg.mouse.down()
    pg.mouse.move(bb['x'] + bb['width'] * .5, bb['y'] + bb['height'] * .3, steps=5); pg.mouse.up()
    pg.click('#edBtns [data-ed=save]'); time.sleep(.5)
    pg.click(f'#pg-{pid} [data-act=desc]')
    ok = wait_until(lambda: 'redone description' in pg.evaluate(f"__lipi.st.pages.find(p => p.id === '{pid}').md"), 10)
    check('figure box editor + "Varnan dobara likho"', ok)

    # pages editor: drag a corner of page 2 of the spread (loupe visible), save twice (confirm)
    pg.click(f'#pg-{spread[0]["id"]} [data-act=quads]'); time.sleep(0.8)
    bb = pg.locator('#edCanvas').bounding_box()
    pg.mouse.click(bb['x'] + bb['width'] * .75, bb['y'] + bb['height'] * .5)   # select page 2
    q = spread[1]['quad'][2]  # BR corner of page 2 [y, x]
    sx, sy = bb['x'] + bb['width'] * q[1] / 1000, bb['y'] + bb['height'] * q[0] / 1000
    pg.mouse.move(sx, sy); pg.mouse.down(); pg.mouse.move(sx - 40, sy - 30, steps=6)
    pg.screenshot(path=str(T / 'shot-2-pages-editor.png'))
    pg.mouse.up()
    pg.click('#edBtns [data-ed=save]'); time.sleep(.3)
    confirm = pg.inner_text('#edBtns [data-ed=save]')
    pg.click('#edBtns [data-ed=save]'); time.sleep(1)
    s2 = state(pg)
    sp2 = [p for p in s2['pages'] if p['photoId'] == pids[0]]
    check('pages editor: asks before dropping a converted page', 'Pakka' in confirm, confirm)
    check('pages editor: unchanged page keeps its text, changed page is reset',
          len(sp2) == 2 and sp2[0]['id'] == spread[0]['id'] and sp2[0]['md'] and not sp2[1]['md'], [(p['id'], bool(p['md'])) for p in sp2])

    # reload persistence
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.pages.length')
    wait_until(lambda: len(pg.query_selector_all('.card .ph img[src^="data:"]')) >= 5, 30)
    s3 = state(pg)
    check('reload keeps pages and results', len(s3['pages']) == 5 and len([p for p in s3['pages'] if p['md']]) == 4, [(p['status'], bool(p['md'])) for p in s3['pages']])
    check('reload: page thumbnails rebuilt from stored page images', len(pg.query_selector_all('.card .ph img[src^="data:"]')) == 5)

    # tablet layouts
    for w, h, name in [(1280, 800, 'landscape'), (800, 1280, 'portrait')]:
        pg.set_viewport_size({'width': w, 'height': h}); time.sleep(0.5)
        pg.screenshot(path=str(T / f'shot-tablet-{name}.png'))
        over = pg.evaluate('document.documentElement.scrollWidth > innerWidth + 1')
        check(f'tablet {name} {w}x{h}: no horizontal overflow', not over)
        pg.click('.card [data-act=quads]'); time.sleep(0.6)
        pg.screenshot(path=str(T / f'shot-tablet-{name}-editor.png'))
        fits = pg.evaluate('(() => { const r = document.querySelector("#edBtns").getBoundingClientRect(), c = document.querySelector("#edCanvas").getBoundingClientRect(); return r.bottom <= innerHeight && c.bottom <= innerHeight; })()')
        check(f'tablet {name}: pages editor fits on screen (no scrolling to reach corners)', fits)
        pg.click('#edClose'); time.sleep(0.2)

    # v1 data migration: an old "pages" record becomes a photo + page with its text
    pg.evaluate('''async () => { const r = indexedDB.open('lipi'); await new Promise(x => r.onsuccess = x);
        const blob = await (await fetch('test/pages/07-slide-pw-jee-mains-2025.png')).blob();
        await new Promise(x => { const t = r.result.transaction('kv', 'readwrite'); const s = t.objectStore('kv');
          s.delete('state'); s.put([{id: 'v1page', name: 'old.jpg', blob, userRot: 0, rot: 0, status: 'done', md: 'OLD v1 TEXT $x^2$\\n\\n[[FIG 1]]\\n> **Figure 1:** old.', figs: [{id: 1, label: 'old', box: [100,100,400,400]}], changes: '', uncertain: ''}], 'pages'); t.oncomplete = x; }); }''')
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.pages.length')
    s4 = state(pg)
    check('v1 data is migrated (text and figure kept)', len(s4['pages']) == 1 and 'OLD v1 TEXT' in s4['pages'][0]['md'] and s4['pages'][0]['figs'] == 1)
    wait_until(lambda: pg.query_selector('.card figure img[src^="data:"]'), 15)
    check('migrated page renders its figure crop', pg.query_selector('.card figure img[src^="data:"]') is not None)

    # [J] estimate, Tez, queue that survives a reload ("Jaari rakho"), wake lock, quota fallback
    pg.set_input_files('#gal', [str(FX['print01']), str(FX['slide07'])])
    wait_until(lambda: len(pg.evaluate('__lipi.st.photos')) == 3 and 'lagbhag' in pg.inner_text('#estimate'), 20)
    est = pg.inner_text('#estimate')
    check('[J] estimate before the batch (2 photos: layout 2 + read 2 + verify 2)', 'lagbhag 6 requests' in est and 'layout 2' in est and 'double-check 2' in est, est)
    pg.evaluate("document.querySelector('#setBox').open = true"); pg.check('#fast'); time.sleep(0.2)
    est2 = pg.inner_text('#estimate'); pg.uncheck('#fast'); pg.evaluate("document.querySelector('#setBox').open = false")
    check('[J] Tez (fast) skips verify in the estimate', 'lagbhag 4 requests' in est2 and 'Tez' in est2, est2)
    HANG['on'] = True
    pg.click('#convAll')
    wait_until(lambda: any(c.get('hung') for c in calls), 30)
    q1 = pg.evaluate('__lipi.st.queue.length'); wl1 = pg.evaluate('window.__wl || 0')
    check('[J] batch holds a screen wake lock while running', wl1 >= 1 and q1 == 2, (wl1, q1))
    time.sleep(0.6)   # queue is saved
    for r in HANG['routes']:
        try: r.abort()
        except Exception: pass
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.photos.length === 3')
    time.sleep(0.5)
    check('[J] after a reload mid-batch: "Jaari rakho" offered', pg.is_visible('#resume') and 'ruk gaya' in pg.inner_text('#allState') and pg.evaluate('__lipi.st.queue.length') == 2, pg.inner_text('#allState'))
    HANG['on'] = False; QUOTA.add('gemini-9.9-flash'); n_calls = len(calls)
    pg.click('#resume')
    ok = wait_until(lambda: pg.evaluate("!__lipi.running && __lipi.st.queue.length === 0 && __lipi.st.pages.length === 3 && __lipi.st.pages.every(p => p.status === 'done')"), 60)
    check('[J] "Jaari rakho" finishes the queue', ok, pg.evaluate('__lipi.st.pages.map(p => p.status + ":" + p.err)'))
    newp = pg.evaluate("__lipi.st.pages.filter(p => !p.md.includes('OLD v1')).map(p => ({id: p.id, model: p.model}))")
    new = calls[n_calls:]
    qhits = [c for c in new if c['kind'] == 'quota']
    check('[J] daily quota -> same step retried with the next model (gemini-9.8-flash)', len(newp) == 2 and all(p['model'] == 'gemini-9.8-flash' for p in newp), newp)
    check('[J] a used-up model is skipped for the rest of the day (only one 429)', len(qhits) == 1 and pg.evaluate("JSON.parse(localStorage.getItem('lipi.spent'))['gemini-9.9-flash']") == pg.evaluate("new Intl.DateTimeFormat('en-CA', {timeZone: 'America/Los_Angeles'}).format(new Date())"), [c['model'] for c in qhits])
    stx = pg.inner_text(f'#pg-{newp[0]["id"]} .st')
    check('[J] status line says which model finished the page', 'gemini-9.8-flash' in stx and 'doosre model' in stx, stx)
    check('[J] wake lock released when the queue ends', pg.evaluate('(window.__wl || 0) >= 1 && (window.__wlr || 0) >= 1'))

    sys.path.insert(0, str(T)); from real_eval import COLLECT_JS
    col = pg.evaluate(COLLECT_JS)
    check('real_eval collector reads every photo (text, meta, figure crops)', len(col) == 3 and all(p['md'] and all(f['src'].startswith('data:image/jpeg') for f in p['figs']) for r in col.values() for p in r['pages']), list(col))

    print('API calls:', [(c['kind'], c['model'], c.get('tag'), c['nparts']) for c in calls])
    check('no JS errors', not errs, errs)
    b.close()

srv.shutdown()
bad = [n for n, ok in RESULTS if not ok]
print(f'\n{len(RESULTS) - len(bad)}/{len(RESULTS)} checks passed' + (': FAILED ' + '; '.join(bad) if bad else ''))
sys.exit(1 if bad else 0)
