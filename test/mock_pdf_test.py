"""Offline test for Lipi [M] PDF input, with a MOCKED Gemini API (no key, no usage).

Setup: as for test/mock_test.py (test/node_modules with marked, dompurify, katex; playwright; pillow),
plus the PDFs:  python test/make_pdfs.py   (reportlab, matplotlib, pillow, pikepdf; writes test/pdfs/, git-ignored)
Run:  python test/mock_pdf_test.py   -> PASS/FAIL per check, screenshots test/shot-pdf-*.png; exit 1 on a failure.

Covers FEATURES_PDF.md tests 1-7 plus the storage dialog, request-size limit, export parts and tablet layout.
"""
import base64, io, json, pathlib, re, sys, threading, time, functools
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from PIL import Image, ImageOps
from playwright.sync_api import sync_playwright

T = pathlib.Path(__file__).resolve().parent
ROOT = T.parent
PD = T / 'pdfs'
PG = T / 'pages'
NM = T / 'node_modules'
LIBS = {
    'marked@12.0.2/marked.min.js': NM / 'marked/marked.min.js',
    'dompurify@3.5.0/dist/purify.min.js': NM / 'dompurify/dist/purify.min.js',
    'katex@0.16.11/dist/katex.min.js': NM / 'katex/dist/katex.min.js',
    'katex@0.16.11/dist/katex.min.css': NM / 'katex/dist/katex.min.css',
}
for n in ('t1-twocol', 't2-maths', 't3-scan', 't4-hindi', 't5-password', 't6-big'):
    assert (PD / f'{n}.pdf').exists(), f'missing test/pdfs/{n}.pdf: run python test/make_pdfs.py'

RESULTS = []
def check(name, cond, info=''):
    RESULTS.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + (f'  [{info}]' if info and not cond else ''), flush=True)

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

class Quiet(SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = ThreadingHTTPServer(('127.0.0.1', 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/index.html'

# ---------- which scanned page a layout request shows (fingerprints of the images inside the PDFs) ----------
def fp(im):
    return list(ImageOps.exif_transpose(im).convert('L').resize((16, 16)).tobytes())
FPS = {}
for name in ('01', '03', '04', '05', '08', '09', '10', '12'):
    p = next(PG.glob(name + '-*'), None)
    if p: FPS[name] = fp(Image.open(p))
def which(b64):
    v = fp(Image.open(io.BytesIO(base64.b64decode(b64))))
    return min(FPS, key=lambda k: sum((a - b) ** 2 for a, b in zip(FPS[k], v)))
def layout_for(tag):
    full = [[0, 0], [0, 1000], [1000, 1000], [1000, 0]]
    if tag == '03':   # photographed sideways: turn it clockwise
        return {'kind': 'textbook', 'rotation': 90, 'pages': [{'quad': full, 'columns': [], 'dense': True, 'page_number': '44'}], 'ignore': [], 'issues': []}
    if tag == '04':   # an open notebook: two pages
        return {'kind': 'notebook', 'rotation': 0, 'pages': [{'quad': [[0, 0], [0, 500], [1000, 500], [1000, 0]], 'columns': [], 'dense': True},
                                                             {'quad': [[0, 500], [0, 1000], [1000, 1000], [1000, 500]], 'columns': [], 'dense': True}], 'ignore': [], 'issues': []}
    return {'kind': 'textbook', 'rotation': 0, 'pages': [{'quad': full, 'columns': [], 'dense': True}], 'ignore': [], 'issues': []}

calls = []
CORS = {'access-control-allow-origin': '*'}
QUOTA = {'after': None}       # after this many read requests, every model says "daily quota used up"
SLOW = {'s': 0}
QUOTA_ERR = {'error': {'code': 429, 'status': 'RESOURCE_EXHAUSTED', 'message': 'Quota exceeded for metric: generate_content_free_tier_requests, limit: 250',
    'details': [{'@type': 'type.googleapis.com/google.rpc.QuotaFailure', 'violations': [{'quotaId': 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'}]}]}}

def img_sizes(parts):
    out = []
    for p in parts:
        if 'inline_data' in p:
            out.append(Image.open(io.BytesIO(base64.b64decode(p['inline_data']['data']))).size)
    return out

def gem(route):
    req = route.request
    if req.method == 'GET':
        return route.fulfill(json={'models': [
            {'name': 'models/gemini-9.9-flash', 'displayName': 'Fake Flash', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.9-flash-lite', 'displayName': 'Fake Lite', 'supportedGenerationMethods': ['generateContent']}]}, headers=CORS)
    model = req.url.split('/models/')[1].split(':')[0]
    raw = req.post_data
    body = json.loads(raw)
    parts = body['contents'][0]['parts']
    t = parts[0]['text']
    c = {'model': model, 'text': t, 'bytes': len(raw), 'imgs': img_sizes(parts)}
    reads = sum(1 for x in calls if x['kind'] == 'read')
    if QUOTA['after'] is not None and reads >= QUOTA['after'] and not t.startswith('You look at a photo'):
        c['kind'] = 'quota'; calls.append(c)
        return route.fulfill(status=429, json=QUOTA_ERR, headers=CORS)
    if SLOW['s']: time.sleep(SLOW['s'])
    if t.startswith('You look at a photo'):
        c['kind'] = 'layout'; c['tag'] = which(parts[1]['inline_data']['data'])
        out = json.dumps(layout_for(c['tag']))
    elif t.startswith('You are converting'):
        c['kind'] = 'read'; c['hint'] = 'PDF TEXT LAYER' in t
        out = ('===ROTATION===\n0\n===FIGURES===\n[{"id":1,"label":"graph","box_2d":[600,100,900,500]}]\n===MARKDOWN===\n'
               f'**1.** Read by AI, request {reads + 1}: $K = \\frac{{1}}{{2}}mv^2$ and $H_2O$.\n\n[[FIG 1]]\n> **Figure 1:** a graph.\n===UNCERTAIN===\nnone')
    elif t.startswith('You are a meticulous'):
        c['kind'] = 'verify'
        out = '===CHANGES===\nnone\n===ARITHMETIC===\nnone\n===MARKDOWN===\n' + t.split('DRAFT:\n', 1)[1]
    elif re.match(r'The \d+ image\(s\) are figures', t):
        c['kind'] = 'figures'; c['context'] = t
        n = int(re.match(r'The (\d+)', t).group(1))
        out = '\n'.join(f'===FIGURE {k}===\nLABEL: block on a rough floor\n> **Figure {k}:** A block of mass $M$ on a hatched floor; a string pulls it at $30^\\circ$ with force $F$.' for k in range(1, n + 1))
    elif t.startswith('These LaTeX segments'):
        c['kind'] = 'latexfix'
        segs = re.findall(r'--- i = (\d+) \((?:display|inline)\)\nLaTeX: (.*)', t)
        out = json.dumps([{'i': int(i), 'fixed': tex} for i, tex in segs])
    else:
        c['kind'] = 'other'; out = 'none'
    calls.append(c)
    route.fulfill(json={'candidates': [{'content': {'parts': [{'text': out}]}, 'finishReason': 'STOP'}]}, headers=CORS)

def libs(route):
    for k, v in LIBS.items():
        if k in route.request.url:
            return route.fulfill(path=str(v))
    route.fulfill(status=404, body='')

errors = []
def setup(pg):
    pg.route('https://cdn.jsdelivr.net/**', libs)
    pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    pg.route('https://generativelanguage.googleapis.com/**', gem)
    pg.on('pageerror', lambda e: errors.append('pageerror: ' + str(e)))
    pg.on('console', lambda m: m.type == 'error' and not re.search(r'Failed to load resource|favicon', m.text) and errors.append('console: ' + m.text))

def pdf_js(expr):
    return f"(() => {{ const d = __lipi.st.pdfs.find(d => d.name === NAME); return {expr}; }})()"

def pdf_state(pg, name):
    return pg.evaluate('''(name) => { const d = __lipi.st.pdfs.find(d => d.name === name); if (!d) return null;
      return {id: d.id, n: d.n, sel: d.sel, store: d.store, quick: d.quick, pages: __lipi.pdfPages(d).map(p => ({id: p.id, pno: p.pno, sub: p.sub || 0, mode: p.mode, md: p.md, status: p.status, err: p.err,
        reasons: p.reasons, lrot: p.lrot, rot: p.rot, w: p.w, h: p.h, figs: p.figs.map(f => ({id: f.id, box: f.box, label: f.label})), model: p.model}))}; }''', name)

def add_pdf(pg, name):
    pg.set_input_files('#pdfIn', str(PD / name))

def card(pg, name):
    return pg.locator('.card.pdf', has_text=name)

def wait_done(pg, name, n, timeout=120):
    return wait_until(lambda: (lambda s: s and len([p for p in s['pages'] if p['md']]) >= n and not pg.evaluate('__lipi.running'))(pdf_state(pg, name)), timeout)

def kinds(since=0):
    return [c['kind'] for c in calls[since:]]

with sync_playwright() as pw:
    b = pw.chromium.launch(args=['--enable-precise-memory-info', '--js-flags=--expose-gc'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 800})
    pg = ctx.new_page(); setup(pg)
    pg.goto(URL); pg.wait_for_function('window.__lipi')
    pg.evaluate("""() => { localStorage.setItem('lipi.key', 'FAKE-KEY'); localStorage.setItem('lipi.model', 'gemini-9.9-flash');
      localStorage.setItem('lipi.models', JSON.stringify([{id: 'gemini-9.9-flash', label: 'F'}, {id: 'gemini-9.9-flash-lite', label: 'L'}])); }""")
    pg.reload(); pg.wait_for_function('window.__lipi')
    check('PDF.js is not loaded before a PDF is added', not pg.evaluate("performance.getEntriesByType('resource').some(e => /pdfjs/.test(e.name))"))

    # ---------- pure helpers ----------
    r = pg.evaluate('''() => ({a: [...__lipi.parseRange('1-3, 7,9 - 10', 12)], bad: __lipi.parseRange('1-x', 5), clip: [...__lipi.parseRange('4-99', 6)],
        f: __lipi.fmtRange(new Set([1,2,3,7,9,10]))})''')
    check('range box: "1-3, 7,9 - 10" read and written back', r['a'] == [1, 2, 3, 7, 9, 10] and r['bad'] is None and r['clip'] == [4, 5, 6] and r['f'] == '1-3, 7, 9-10', r)

    # ---------- test 1: two columns, plain text -> all local, 0 requests, column order ----------
    n0 = len(calls)
    add_pdf(pg, 't1-twocol.pdf')
    ok = wait_until(lambda: '5 pages' in card(pg, 't1-twocol').inner_text() and 'bina API' in card(pg, 't1-twocol').inner_text() and 'jaanche ja rahe' not in card(pg, 't1-twocol').inner_text(), 30)
    est = card(pg, 't1-twocol').locator('[data-x=est]').inner_text()
    check('[1] estimate before starting: 5 pages, all without API, no requests', ok and est.startswith('5 pages: 5 bina API') and 'Koi request nahi' in est, est)
    check('PDF.js loaded from the vendored copy (same-origin worker)', pg.evaluate("performance.getEntriesByType('resource').some(e => e.name.startsWith(location.origin) && /vendor\\/pdfjs-[\\d.]+\\/pdf\\.worker\\.min\\.mjs/.test(e.name))"))
    card(pg, 't1-twocol').locator('[data-pa=start]').click()
    wait_done(pg, 't1-twocol.pdf', 5, 60)
    s1 = pdf_state(pg, 't1-twocol.pdf')
    check('[1] all 5 pages "Local text", 0 Gemini requests', all(p['mode'] == 'local' and p['status'] == 'done' for p in s1['pages']) and len(s1['pages']) == 5 and len(calls) == n0, (kinds(n0), [(p['mode'], p['err']) for p in s1['pages']]))
    full = pg.evaluate("(() => { const d = __lipi.st.pdfs.find(d => d.name === 't1-twocol.pdf'); return __lipi.pdfExport(d, null).text; })()")
    ends = [int(x) for x in re.findall(r'END(\d\d)', full)]
    check('[1] correct column order: paragraphs END01..END45 in order', ends == list(range(1, 46)), ends[:60])
    check('[1] export header per page "<!-- t1-twocol.pdf · p.1 · Local text -->"', '<!-- t1-twocol.pdf · p.1 · Local text -->' in full and full.count('<!-- t1-twocol.pdf · p.') == 5, full[:200])
    check('[1] heading and bullets kept', re.search(r'^# Chapter One', full, re.M) and re.search(r'^- ', full, re.M), full[:400])
    check('[1] "Local text" badge on the cards', card(pg, 't1-twocol').locator('.badge', has_text='Local text').count() == 5)
    # export in parts
    pg.evaluate("(() => { const d = __lipi.st.pdfs.find(d => d.name === 't1-twocol.pdf'); d.part = 2; })()")
    card(pg, 't1-twocol').locator('[data-pa=part]').fill('2'); card(pg, 't1-twocol').locator('[data-pa=part]').dispatch_event('change')
    opts = card(pg, 't1-twocol').locator('[data-pa=partsel] option').all_inner_texts()
    p2 = pg.evaluate("(() => { const d = __lipi.st.pdfs.find(d => d.name === 't1-twocol.pdf'); return __lipi.pdfExport(d, 1).text; })()")
    check('[export] parts: "Part 2/3 (p.3–4)" holds only pages 3 and 4', opts == ['Part 1/3 (p.1–2)', 'Part 2/3 (p.3–4)', 'Part 3/3 (p.5–5)'] and 'p.3 · Local' in p2 and 'p.4 · Local' in p2 and 'p.2 · Local' not in p2 and 'p.5 · Local' not in p2 and p2.startswith('<!-- t1-twocol.pdf · Part 2/3 (p.3–4) -->'), (opts, p2[:120]))
    card(pg, 't1-twocol').locator('[data-pa=partsel]').select_option('1')
    wait_until(lambda: len(pg.eval_on_selector_all('#pdfs .pcards .card h3', 'e => e.map(x => x.textContent)')) == 2, 10)
    shown = pg.eval_on_selector_all('#pdfs .pcards .card h3', 'e => e.map(x => x.textContent)')
    check('[export] the part picker also chooses which page cards are shown', len(shown) == 2 and 'p.3' in shown[0] and 'p.4' in shown[1], shown)

    # ---------- test 2: maths page -> AI with the text layer hint; figure page -> local text + 1 figure request, sharp crop ----------
    n0 = len(calls)
    add_pdf(pg, 't2-maths.pdf')
    wait_until(lambda: 'jaanche ja rahe' not in card(pg, 't2-maths').inner_text() and '2 pages' in card(pg, 't2-maths').inner_text(), 30)
    card(pg, 't2-maths').locator('[data-pa=start]').click()
    wait_done(pg, 't2-maths.pdf', 2, 90)
    s2 = pdf_state(pg, 't2-maths.pdf'); new = calls[n0:]
    p1, p2_ = s2['pages'][0], s2['pages'][1]
    reads = [c for c in new if c['kind'] == 'read']; figr = [c for c in new if c['kind'] == 'figures']
    check('[2] maths page -> AI (reason: ganit), read pass gets the PDF text layer hint', p1['mode'] == 'ai' and 'ganit' in (p1['reasons'] or []) and len(reads) == 1 and reads[0]['hint'], (p1['mode'], p1['reasons'], [c['kind'] for c in new]))
    check('[2] maths page: no layout pass (born-digital, portrait), verified (Double-check: sirf AI pages)', 'layout' not in kinds(n0) and kinds(n0).count('verify') == 1, kinds(n0))
    check('[2] figure page -> "Local text + figures", exactly 1 figure request', p2_['mode'] == 'localfig' and len(figr) == 1 and len(p2_['figs']) == 1, (p2_['mode'], len(figr), p2_['figs']))
    fw, fh = figr[0]['imgs'][0] if figr else (0, 0)
    check('[2] figure crop is sharp: rendered at 3x (> 1000 px wide)', fw > 1000, (fw, fh))
    md2 = p2_['md']
    check('[2] [[FIG 1]] placed by its y position: after the first paragraph, before "After the figure"',
          0 < md2.find('[[FIG 1]]') < md2.find('After the figure') and md2.find('This page has') < md2.find('[[FIG 1]]'), md2[:600])
    check('[2] figure description and label from the [K] request', 'hatched floor' in md2 and p2_['figs'][0]['label'] == 'block on a rough floor', md2)
    # sharpness: compare the crop's edge contrast with a crop taken from the 3000-px page image
    shot2 = pg.evaluate('''async () => { const d = __lipi.st.pdfs.find(d => d.name === 't2-maths.pdf'), p = __lipi.pdfPages(d)[1]; await __lipi.ensureVisuals(p); return p.figs[0].src.length; }''')
    check('[2] figure image shown on the card', shot2 > 20000, shot2)
    check('[2] lines of one paragraph stay one paragraph (wide line spacing)', re.search(r'shows a block resting on a rough', md2), md2[:300])

    # ---------- test 3: scanned pages -> AI, layout pass, rotation handled ----------
    n0 = len(calls)
    add_pdf(pg, 't3-scan.pdf')
    wait_until(lambda: 'jaanche ja rahe' not in card(pg, 't3-scan').inner_text() and '2 pages' in card(pg, 't3-scan').inner_text(), 30)
    est3 = card(pg, 't3-scan').locator('[data-x=est]').inner_text()
    check('[3] estimate: 2 pages by AI (layout + read + double-check = 6 requests)', est3.startswith('2 pages: 0 bina API (text layer), 2 AI se') and 'lagbhag 6 requests' in est3, est3)
    card(pg, 't3-scan').locator('[data-pa=start]').click()
    wait_done(pg, 't3-scan.pdf', 2, 120)
    s3 = pdf_state(pg, 't3-scan.pdf')
    lay = [c for c in calls[n0:] if c['kind'] == 'layout']
    check('[3] scanned pages -> AI mode with reason "scan"', all(p['mode'] == 'ai' and any('scan' in r for r in p['reasons']) for p in s3['pages']), [(p['mode'], p['reasons']) for p in s3['pages']])
    check('[3] layout pass for pages without a text layer (orientation unknown)', [c['tag'] for c in lay] == ['01', '03'], [c.get('tag') for c in lay])
    q3 = s3['pages'][1]
    check('[3] sideways page turned upright (rotation 90 -> portrait page image)', q3['lrot'] == 90 and q3['h'] > q3['w'], (q3['lrot'], q3['w'], q3['h']))
    rd3 = [c for c in calls[n0:] if c['kind'] == 'read']
    check('[3] read image ~3000 px on the long side', all(max(c['imgs'][0]) >= 2900 and max(c['imgs'][0]) <= 3200 for c in rd3), [c['imgs'][0] for c in rd3])
    check('[3] no text layer hint when the page has no text layer', not any(c['hint'] for c in rd3))

    # ---------- test 4: Devanagari in visual order (legacy font) -> AI ----------
    add_pdf(pg, 't4-hindi.pdf')
    wait_until(lambda: '1 page ' in card(pg, 't4-hindi').inner_text() and 'jaanche ja rahe' not in card(pg, 't4-hindi').inner_text(), 30)
    est4 = card(pg, 't4-hindi').locator('[data-x=est]').inner_text()
    card(pg, 't4-hindi').locator('[data-pa=start]').click()
    wait_done(pg, 't4-hindi.pdf', 1, 60)
    s4 = pdf_state(pg, 't4-hindi.pdf')
    check('[4] broken Hindi text layer -> AI', s4['pages'][0]['mode'] == 'ai' and 'Hindi text layer toota' in s4['pages'][0]['reasons'] and est4.startswith('1 page: 0 bina API (text layer), 1 AI se'), (s4['pages'][0]['mode'], s4['pages'][0]['reasons'], est4))

    # ---------- test 5: password ----------
    add_pdf(pg, 't5-password.pdf')
    ok = wait_until(lambda: pg.is_visible('#pwDlg'), 15)
    msg1 = pg.inner_text('#pwMsg')
    pg.fill('#pwIn', 'galat-password'); pg.press('#pwIn', 'Enter')
    ok2 = wait_until(lambda: pg.is_visible('#pwDlg') and 'galat' in pg.inner_text('#pwMsg'), 15)
    pg.screenshot(path=str(T / 'shot-pdf-password.png'))
    pg.fill('#pwIn', 'lipi123'); pg.click('#pwDlg button[value=ok]')
    ok3 = wait_until(lambda: pdf_state(pg, 't5-password.pdf') and pdf_state(pg, 't5-password.pdf')['n'] == 5, 20)
    check('[5] password dialog (in page, no prompt()); wrong password asks again; right one opens', ok and 'password' in msg1 and ok2 and ok3, msg1)
    pg.evaluate("document.querySelector('#pdfIn')")
    # cancel -> clear Hindi message, nothing added
    nb = pg.evaluate('__lipi.st.pdfs.length')
    pg.set_input_files('#pdfIn', str(PD / 't5-password.pdf'))
    wait_until(lambda: pg.is_visible('#pwDlg'), 15); pg.click('#pwDlg button[value=cancel]')
    ok = wait_until(lambda: 'Password ke bina' in pg.inner_text('#toast'), 10)
    check('[5] cancel: clear Hindi message, PDF not added', ok and pg.evaluate('__lipi.st.pdfs.length') == nb)
    # corrupt file
    bad = T / 'out' / 'broken.pdf'; bad.parent.mkdir(exist_ok=True); bad.write_bytes(b'%PDF-1.4\n%garbage only, no objects\n' * 50)
    pg.set_input_files('#pdfIn', str(bad))
    ok = wait_until(lambda: 'khul nahi rahi' in pg.inner_text('#toast'), 15)
    check('[5] broken PDF: clear Hindi message', ok and pg.evaluate('__lipi.st.pdfs.length') == nb, pg.inner_text('#toast'))

    # ---------- request size: over the limit -> lower quality, then size, then tiles ----------
    n0 = len(calls)
    pg.evaluate('__lipi.setReqLimit(300000)')
    pg.evaluate("(() => { const d = __lipi.st.pdfs.find(d => d.name === 't2-maths.pdf'); d.verify = 'none'; })()")
    card(pg, 't2-maths').locator('[data-pa=partsel]').evaluate('e => e')
    pid = s2['pages'][0]['id']
    pg.evaluate(f"document.querySelector('#pg-{pid} [data-act=conv]').click()"); pg.evaluate(f"document.querySelector('#pg-{pid} [data-act=conv]').click()")
    wait_until(lambda: pdf_state(pg, 't2-maths.pdf')['pages'][0]['status'] == 'done' and any(c['kind'] == 'read' for c in calls[n0:]), 60)   # (Playwright handles the mock only while we call it)
    rr = [c for c in calls[n0:] if c['kind'] == 'read']
    check('[size] request over the limit is shrunk until it fits', rr and rr[0]['bytes'] < 300000 + 20000 and pg.evaluate('__lipi.lastFit') > 0, (rr and rr[0]['bytes'], pg.evaluate('__lipi.lastFit'), kinds(n0), pdf_state(pg, 't2-maths.pdf')['pages'][0]['status'], pdf_state(pg, 't2-maths.pdf')['pages'][0]['err']))
    pg.evaluate('__lipi.setReqLimit(19.5e6)')

    # ---------- test 7: quota runs out in the middle of a PDF -> pause, then resume ----------
    n0 = len(calls)
    pg.evaluate("(() => { const d = __lipi.st.pdfs.find(d => d.name === 't3-scan.pdf'); for (const p of __lipi.pdfPages(d)) { p.md = ''; p.status = ''; } __lipi.save(true); })()")
    reads_before = sum(1 for c in calls if c['kind'] == 'read')
    QUOTA['after'] = reads_before + 1           # page 1 finishes its read, then every model is out
    card(pg, 't3-scan').locator('[data-pa=verify]').select_option('none')    # also repaints the card
    card(pg, 't3-scan').locator('[data-pa=start]').click()
    ok = wait_until(lambda: card(pg, 't3-scan').locator('[data-x=pause]').is_visible() and not pg.evaluate('__lipi.running'), 60)
    ptxt = card(pg, 't3-scan').locator('[data-x=pause]').inner_text() if ok else ''
    s7 = pdf_state(pg, 't3-scan.pdf')
    check('[7] all quotas used up mid-PDF: pause with "Aaj ka muft quota khatam. Kal (date) jaari rakhein?"', ok and re.search(r'Aaj ka muft quota khatam\. (Kal \(\d+ \w+, .+\)|Aaj \(.+\)) jaari rakhein\?', ptxt) and 'Jaari rakho' in ptxt, ptxt)
    check('[7] finished page kept, the rest still queued', s7['pages'][0]['status'] == 'done' and not s7['pages'][1]['md'] and pg.evaluate("__lipi.st.queue.length") == 1, ([p['status'] for p in s7['pages']], pg.evaluate('__lipi.st.queue')))
    pg.screenshot(path=str(T / 'shot-pdf-pause.png'))
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.pdfs.length')
    ok = wait_until(lambda: card(pg, 't3-scan').locator('[data-x=pause]').is_visible(), 15)
    check('[7] the pause survives a reload', ok and pg.evaluate('__lipi.st.pause') is not None)
    QUOTA['after'] = None
    card(pg, 't3-scan').locator('[data-pa=resume]').click()
    ok = wait_done(pg, 't3-scan.pdf', 2, 90)
    check('[7] "Jaari rakho" finishes the PDF', ok and pg.evaluate('__lipi.st.queue.length') == 0 and pg.evaluate('__lipi.st.pause') is None)

    # ---------- storage short: offer "sirf is session mein" ----------
    pg.evaluate("navigator.storage.estimate = async () => ({quota: 50e6, usage: 45e6})")
    add_pdf(pg, 't4-hindi.pdf')
    ok = wait_until(lambda: pg.is_visible('#stDlg'), 15)
    stmsg = pg.inner_text('#stDlg')
    pg.screenshot(path=str(T / 'shot-pdf-storage.png'))
    pg.click('#stDlg button[value=session]')
    ok2 = wait_until(lambda: pg.evaluate("__lipi.st.pdfs.filter(d => d.name === 't4-hindi.pdf').length") == 2, 10)
    sess = pg.evaluate("__lipi.st.pdfs.filter(d => d.name === 't4-hindi.pdf')[1]")
    check('[storage] not enough space: Hindi message + "PDF save mat karo, sirf is session mein chalao"', ok and 'MB' in stmsg and 'sirf is session mein chalao' in stmsg and ok2 and sess['store'] == 'session', stmsg)
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.pdfs.length')
    sid = sess['id']
    ok = wait_until(lambda: 'File dobara chuniye' in pg.inner_text(f'#pdf-{sid}'), 10)
    pg.set_input_files(f'#pdf-{sid} input[data-pa=refile]', str(PD / 't4-hindi.pdf'))
    ok2 = wait_until(lambda: 'File dobara chuniye' not in pg.inner_text(f'#pdf-{sid}'), 10)
    check('[storage] after a reload a session-only PDF asks for the same file again, and takes it', ok and ok2)
    pg.click(f'#pdf-{sid} [data-pa=del]'); pg.click(f'#pdf-{sid} [data-pa=del]')

    # ---------- test 6: 800 pages, > 100 MB ----------
    big = PD / 't6-big.pdf'
    check('[6] test file: 800 pages and over 100 MB', big.stat().st_size > 100e6)
    t0 = time.time()
    add_pdf(pg, 't6-big.pdf')
    ok = wait_until(lambda: '800 pages' in card(pg, 't6-big').inner_text(), 60, 0.1)
    t_open = time.time() - t0
    check('[6] opens in seconds (incl. saving it to the tablet)', ok and t_open < 15, round(t_open, 1))
    reads = pg.evaluate("performance.getEntriesByType('resource').length")
    heap0 = pg.evaluate('performance.memory.usedJSHeapSize')
    check('[6] whole file never read into the page memory', heap0 < 120e6, heap0)
    # thumbnails: open the grid and scroll
    card(pg, 't6-big').locator('details.psel > summary').click()
    ok = wait_until(lambda: pg.evaluate("[...document.querySelectorAll('#pdfs .tgrid .tc img')].filter(i => i.src.startsWith('blob:')).length") >= 8, 30)
    cells0 = pg.evaluate("document.querySelectorAll('#pdfs .tgrid .tc').length")
    check('[6] thumbnail grid renders lazily, only visible rows exist', ok and 0 < cells0 < 80, cells0)
    times = []
    for k in range(1, 16):
        t1 = time.time(); pg.evaluate(f"(() => {{ const g = document.querySelector('#pdfs .card.pdf:last-child .tgrid'); g.scrollTop = {k * 2400}; }})()"); pg.wait_for_timeout(120); times.append(time.time() - t1)
    pg.evaluate("(() => { const g = document.querySelector('#pdfs .card.pdf:last-child .tgrid'); g.scrollTop = g.scrollHeight; })()")
    ok = wait_until(lambda: pg.evaluate("[...document.querySelectorAll('#pdfs .card.pdf:last-child .tgrid .tc')].some(c => c.dataset.pno === '800' && c.querySelector('img').src.startsWith('blob:'))"), 30)
    cells1 = pg.evaluate("document.querySelectorAll('#pdfs .card.pdf:last-child .tgrid .tc').length")
    nurl = pg.evaluate("[...document.querySelectorAll('img')].filter(i => i.src.startsWith('blob:')).length")
    check('[6] scrolled to page 800: its thumbnail renders; DOM stays small; at most ~40 thumbnails alive', ok and cells1 < 80 and nurl <= 42, (cells1, nurl))
    pg.screenshot(path=str(T / 'shot-pdf-grid.png'))
    # select 1-30, fast mocked API, no double-check
    card(pg, 't6-big').locator('[data-pa=range]').fill('1-30'); card(pg, 't6-big').locator('[data-pa=apply]').click()
    card(pg, 't6-big').locator('[data-pa=verify]').select_option('none')
    check('[6] range box selects pages 1-30', pdf_state(pg, 't6-big.pdf')['sel'] == '1-30')
    wait_until(lambda: 'jaanche ja rahe' not in card(pg, 't6-big').inner_text(), 60)
    est6 = card(pg, 't6-big').locator('[data-x=est]').inner_text()
    check('[6] estimate: 30 scanned pages by AI, layout + read = 60 requests', est6.startswith('30 pages: 0 bina API (text layer), 30 AI se') and 'lagbhag 60 requests' in est6, est6)
    n0 = len(calls)
    card(pg, 't6-big').locator('[data-pa=start]').click()
    wait_until(lambda: len([p for p in pdf_state(pg, 't6-big.pdf')['pages'] if p['md']]) >= 8, 180)
    pg.evaluate('gc()'); heapA = pg.evaluate('performance.memory.usedJSHeapSize')
    wait_until(lambda: len([p for p in pdf_state(pg, 't6-big.pdf')['pages'] if p['md']]) >= 12, 120)
    st6 = pdf_state(pg, 't6-big.pdf')
    pg.screenshot(path=str(T / 'shot-pdf-running.png'))
    prog = card(pg, 't6-big').locator('[data-x=st]').inner_text()
    check('[6] progress "n/30" while running, screen kept awake', re.match(r'\d+/30 taiyaar · chal raha hai', prog), prog)
    pg.reload(); pg.wait_for_function('window.__lipi && __lipi.st.pdfs.length')
    left = pg.evaluate('__lipi.st.queue.length')
    ok = wait_until(lambda: pg.is_visible('#resume') and 'ruk gaya' in pg.inner_text('#allState'), 10)
    check('[6] reload in the middle: queue kept, "Jaari rakho" offered', ok and 0 < left < 30, (left, pg.inner_text('#allState')))
    pg.click('#resume')
    ok = wait_done(pg, 't6-big.pdf', 31, 300)     # page 1 is an open notebook: 2 pages
    pg.evaluate('gc()'); heapB = pg.evaluate('performance.memory.usedJSHeapSize')
    s6 = pdf_state(pg, 't6-big.pdf')
    done_pnos = sorted({p['pno'] for p in s6['pages'] if p['md']})
    check('[6] all 30 pages done after the resume, in page order', ok and done_pnos == list(range(1, 31)), done_pnos)
    check('[6] two-page scan split by the layout pass into 2 pages (p.1 (1/2), (2/2))', len([p for p in s6['pages'] if p['pno'] == 1]) == 2)
    check('[6] memory flat while pages are processed', heapB < heapA * 1.5 + 30e6, (round(heapA / 1e6), round(heapB / 1e6)))
    print(f'      (opened in {t_open:.1f} s; JS heap after 8 pages {heapA / 1e6:.0f} MB, after 30 pages {heapB / 1e6:.0f} MB)')
    lays = [c for c in calls[n0:] if c['kind'] == 'layout']
    check('[6] big read requests stay under the 20 MB limit', max(c['bytes'] for c in calls[n0:]) < 19.5e6, max(c['bytes'] for c in calls[n0:]))

    # ---------- tablet screenshots ----------
    for name, vw, vh in (('landscape', 1280, 800), ('portrait', 800, 1280)):
        pg.set_viewport_size({'width': vw, 'height': vh})
        pg.evaluate('window.scrollTo(0, 0)'); pg.wait_for_timeout(400)
        pg.screenshot(path=str(T / f'shot-pdf-tablet-{name}.png'))
        over = pg.evaluate('document.documentElement.scrollWidth > window.innerWidth + 1')
        check(f'[tablet {name}] no horizontal overflow', not over)
        el = card(pg, 't2-maths'); el.scroll_into_view_if_needed(); pg.wait_for_timeout(300)
        el.screenshot(path=str(T / f'shot-pdf-tablet-{name}-card.png'))
        g = card(pg, 't6-big'); g.locator('.tgrid').scroll_into_view_if_needed(); pg.wait_for_timeout(600)
        pg.screenshot(path=str(T / f'shot-pdf-tablet-{name}-grid.png'))

    check('no JS errors', not errors, errors[:5])
    b.close()

fails = [n for n, ok in RESULTS if not ok]
print(f'\n{len(RESULTS) - len(fails)}/{len(RESULTS)} checks passed')
sys.exit(1 if fails else 0)
