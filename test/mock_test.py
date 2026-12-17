"""Offline smoke test for Lipi with a MOCKED Gemini API (no key, no usage).

Setup (once, from the repo root):
    cd test && npm init -y && npm i marked@12.0.2 dompurify@3.5.0 katex@0.16.11
    pip install playwright && python -m playwright install chromium
Put 2+ page photos (.jpg) in test/pages/  (this folder is git-ignored).
Run:  python test/mock_test.py      -> prints results, writes test/shot-*.png

What it checks: model list loads, multi-file add, pass 1 + double-check pass,
auto-rotation (2nd page is answered with ROTATION 90), figure crops, figure
box editor, "describe figure", KaTeX rendering, reload persistence, JS errors.
It does NOT check real transcription quality: that needs a real key.
"""
import json, time, pathlib
from playwright.sync_api import sync_playwright

T = pathlib.Path(__file__).resolve().parent
NM = T / 'node_modules'
LIBS = {
    'marked@12.0.2/marked.min.js': NM / 'marked/marked.min.js',
    'dompurify@3.5.0/dist/purify.min.js': NM / 'dompurify/dist/purify.min.js',
    'katex@0.16.11/dist/katex.min.js': NM / 'katex/dist/katex.min.js',
    'katex@0.16.11/dist/katex.min.css': NM / 'katex/dist/katex.min.css',
}
IMGS = sorted(str(p) for p in (T / 'pages').glob('*.jp*g'))[:2]
assert len(IMGS) == 2, 'Put two page photos in test/pages/'

P1 = r'''===ROTATION===
0
===FIGURES===
[{"id":1,"label":"figure A","box_2d":[150,520,300,850]},{"id":2,"label":"figure B","box_2d":[700,500,950,900]}]
===MARKDOWN===
**44.** Two blocks of masses $m_1$ and $m_2$, spring $k = 200\ \text{N m}^{-1}$.

[[FIG 1]]
> **Figure 1:** first description.

$$\frac{mv^2}{r} = N - mg$$

**48.** A collar $B$ ...

[[FIG 2]]
> **Figure 2:** second description.
===UNCERTAIN===
none'''

P2 = r'''===ROTATION===
90
===FIGURES===
[{"id":1,"label":"rotated-page figure","box_2d":[300,400,500,600]}]
===MARKDOWN===
### SECTION
**3.** A body moves from $A$ to $B$.

[[FIG 1]]
> **Figure 1:** circle.
===UNCERTAIN===
- a digit [?]'''

calls = []
CORS = {'access-control-allow-origin': '*'}

def gem(route):
    req = route.request
    if req.method == 'GET':
        return route.fulfill(json={'models': [
            {'name': 'models/gemini-9.9-flash', 'displayName': 'Fake Flash', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.9-flash-lite', 'displayName': 'Fake Lite', 'supportedGenerationMethods': ['generateContent']},
            {'name': 'models/gemini-9.9-flash-tts', 'supportedGenerationMethods': ['generateContent']}]}, headers=CORS)
    body = json.loads(req.post_data)
    parts = body['contents'][0]['parts']
    t = parts[0]['text']
    calls.append((t[:30], len(parts)))
    if t.startswith('You are a meticulous'):
        out = '===CHANGES===\n- fixed something\n===MARKDOWN===\n' + t.split('DRAFT:\n', 1)[1]
    elif t.startswith('Image 1 is a study'):
        out = r'> **Figure 1:** redone description with $\theta$.'
    else:
        out = P1 if sum(c[0].startswith('You are converting') for c in calls) == 1 else P2
    route.fulfill(json={'candidates': [{'content': {'parts': [{'text': 'x', 'thought': True}, {'text': out}]}, 'finishReason': 'STOP'}]}, headers=CORS)

with sync_playwright() as pw:
    b = pw.chromium.launch()
    pg = b.new_page(viewport={'width': 800, 'height': 1100})
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    def libs(route):
        for k, v in LIBS.items():
            if k in route.request.url:
                return route.fulfill(path=str(v))
        route.fulfill(status=404, body='')  # KaTeX fonts: harmless
    pg.route('https://cdn.jsdelivr.net/**', libs)
    pg.route('https://fonts.googleapis.com/**', lambda r: r.fulfill(body='', content_type='text/css'))
    pg.route('https://generativelanguage.googleapis.com/**', gem)
    pg.goto((T.parent / 'index.html').as_uri())
    pg.fill('#key', 'AIzaFAKE'); pg.click('#keySave'); time.sleep(1)
    print('model chosen:', pg.eval_on_selector('#model', 'e=>e.value'))
    pg.set_input_files('#gal', IMGS); time.sleep(2)
    pg.click('#convAll')
    for _ in range(60):
        time.sleep(0.5)
        if pg.eval_on_selector_all('.st.ok', 'e=>e.length') == 2: break
    print('API calls:', calls)
    print('status:', pg.eval_on_selector_all('.st', 'e=>e.map(x=>x.textContent)'))
    pg.screenshot(path=str(T / 'shot-1.png'), full_page=True)
    pid = pg.eval_on_selector_all('.card', 'e=>e[1].id.slice(3)')
    pg.click(f'#pg-{pid} [data-t=fig]'); pg.click(f'#pg-{pid} [data-act=box]'); time.sleep(0.5)
    bb = pg.locator('#edCanvas').bounding_box()
    pg.mouse.move(bb['x'] + bb['width'] * .1, bb['y'] + bb['height'] * .1); pg.mouse.down()
    pg.mouse.move(bb['x'] + bb['width'] * .5, bb['y'] + bb['height'] * .3, steps=5); pg.mouse.up()
    pg.screenshot(path=str(T / 'shot-2-editor.png'))
    pg.click('#edSave'); time.sleep(.5)
    pg.click(f'#pg-{pid} [data-act=desc]'); time.sleep(1.5)
    print('page 2 text:\n', pg.evaluate(f"document.querySelector('#pg-{pid} textarea').value"))
    pg.reload(); time.sleep(2)
    print('after reload:', pg.eval_on_selector_all('.st', 'e=>e.map(x=>x.textContent)'))
    print('JS errors:', errs or 'none')
    b.close()
