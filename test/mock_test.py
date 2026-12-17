"""Offline test for Lipi v2 with a MOCKED Gemini API (no key, no usage).

Setup (once, from the repo root):
    cd test && npm init -y && npm i marked@12.0.2 dompurify@3.5.0 katex@0.16.11
    pip install playwright pillow    (Chromium must be available to Playwright)
Put the owner's fixture photos in test/pages/ (git-ignored; see test/fixtures.md).
Run:  python test/mock_test.py      -> prints PASS/FAIL per check, writes test/shot-*.png
Exit code 1 if any check fails.

It does NOT check real transcription quality: that is test/real_eval.py (needs a key).
"""
import base64, io, json, os, pathlib, sys, threading, time, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from PIL import Image, ImageOps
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

def read_reply(tag, rot=0):
    return f'''===ROTATION===
{rot}
===FIGURES===
[{{"id":1,"label":"figure A","box_2d":[150,520,300,850]}},{{"id":2,"label":"figure B","box_2d":[700,500,950,900]}}]
===MARKDOWN===
{read_md(tag)}
===UNCERTAIN===
- a digit [?]'''

calls = []   # dicts: kind, model, nparts, text, tag
CORS = {'access-control-allow-origin': '*'}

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
    if t.startswith('You look at a photo'):
        c['kind'] = 'layout'; c['tag'] = which(parts[1]['inline_data']['data'])
        out = json.dumps(LAYOUT[c['tag']]) if c['tag'] in LAYOUT else 'Sorry, I cannot help with that.'
    elif t.startswith('You are converting'):
        c['kind'] = 'read'
        tag = 'p158' if 'number: 158' in t else 'p159' if 'number: 159' in t else 'slide' if 'PW lecture' in t else 'note06' if 'notebook-06' in t else 'fallback'
        c['tag'] = tag
        out = read_reply(tag, 90 if tag == 'fallback' else 0)
    elif t.startswith('You are a meticulous'):
        c['kind'] = 'verify'
        out = '===CHANGES===\n- fixed something\n===ARITHMETIC===\nnone\n===MARKDOWN===\n' + t.split('DRAFT:\n', 1)[1]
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

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 800, 'height': 1280})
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
    pg.screenshot(path=str(T / 'shot-1.png'), full_page=True)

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

    print('API calls:', [(c['kind'], c['model'], c.get('tag'), c['nparts']) for c in calls])
    check('no JS errors', not errs, errs)
    b.close()

srv.shutdown()
bad = [n for n, ok in RESULTS if not ok]
print(f'\n{len(RESULTS) - len(bad)}/{len(RESULTS)} checks passed' + (': FAILED ' + '; '.join(bad) if bad else ''))
sys.exit(1 if bad else 0)
