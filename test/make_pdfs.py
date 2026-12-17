"""Make the test PDFs for Lipi's PDF input ([M], FEATURES_PDF.md) in test/pdfs/ (git-ignored).

    pip install reportlab matplotlib pikepdf pillow
    python test/make_pdfs.py          (needs the fixture photos in test/pages/)

t1-twocol.pdf    born-digital, 2 columns + full-width headings, plain English  -> all "Local text"
t2-maths.pdf     p.1 maths in mathtext (fractions, subscripts, Greek); p.2 prose + one vector figure
t3-scan.pdf      fixture photos 01 (upright) and 03 (sideways) as image-only pages -> AI, rotation
t4-hindi.pdf     Devanagari in visual (broken) order in a font named like a legacy one -> AI
t5-password.pdf  t1 encrypted, user password "lipi123"
t6-big.pdf       800 image-only pages, over 100 MB
"""
import io, pathlib, sys
from PIL import Image, ImageOps

T = pathlib.Path(__file__).resolve().parent
PG, OUT = T / 'pages', T / 'pdfs'
OUT.mkdir(exist_ok=True)
A4 = (595.27, 841.89)

def t1():
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.platypus import BaseDocTemplate, Frame, PageTemplate, Paragraph, FrameBreak, NextPageTemplate
    ss = getSampleStyleSheet()
    body = ParagraphStyle('b', parent=ss['BodyText'], fontName='Times-Roman', fontSize=10.5, leading=13.5, spaceAfter=6)
    h1 = ParagraphStyle('h1', parent=ss['Title'], fontName='Helvetica-Bold', fontSize=20, leading=24, spaceAfter=8)
    h2 = ParagraphStyle('h2', parent=body, fontName='Times-Bold', fontSize=10.5)
    W, H = A4; m = 50; g = 24; cw = (W - 2 * m - g) / 2
    title = Frame(m, H - m - 60, W - 2 * m, 60, id='t')
    left = Frame(m, m, cw, H - 2 * m - 70, id='l'); right = Frame(m + cw + g, m, cw, H - 2 * m - 70, id='r')
    left2 = Frame(m, m, cw, H - 2 * m, id='l2'); right2 = Frame(m + cw + g, m, cw, H - 2 * m, id='r2')
    doc = BaseDocTemplate(str(OUT / 't1-twocol.pdf'), pagesize=A4, title='Two columns')
    doc.addPageTemplates([PageTemplate('first', [title, left, right]), PageTemplate('rest', [left2, right2])])
    words = ('motion force energy momentum friction gravity pressure density velocity acceleration displacement '
             'work power torque inertia equilibrium oscillation wave sound light heat').split()
    story = [Paragraph('Chapter One: Laws of Motion', h1), FrameBreak(), NextPageTemplate('rest')]
    for i in range(1, 46):
        if i % 9 == 1: story.append(Paragraph(f'Section {i // 9 + 1} Summary', h2))
        sent = ' '.join(words[(i * 3 + k) % len(words)] for k in range(38))
        story.append(Paragraph(f'Para {i:02d}. In this paragraph the reader meets {sent}, and the paragraph ends here with marker END{i:02d}.', body))
        if i == 5:
            for b in ('first bullet about mass', 'second bullet about weight'): story.append(Paragraph('\u2022 ' + b, body))
    doc.build(story)

def t2():
    import matplotlib
    matplotlib.use('Agg')
    matplotlib.rcParams.update({'pdf.fonttype': 42, 'mathtext.fontset': 'cm'})
    import matplotlib.pyplot as plt
    from matplotlib.backends.backend_pdf import PdfPages
    with PdfPages(OUT / 't2-maths.pdf') as pdf:
        f = plt.figure(figsize=(8.27, 11.69)); y = 0.94
        lines = [r'Q1. A body of mass $m$ moves with speed $v$; its kinetic energy is $K = \frac{1}{2}mv^{2}$.',
                 r'Q2. Water is $H_{2}O$; the angle satisfies $\alpha + \beta = \theta$ and $\sin\theta = \frac{3}{5}$.',
                 r'Q3. Evaluate $\int_{0}^{1} x^{2}\,dx = \frac{1}{3}$ and $\sum_{n=1}^{N} n = \frac{N(N+1)}{2}$.',
                 r'Q4. For an ideal gas $PV = nRT$, with $R = 8.314\ \mathrm{J\,mol^{-1}\,K^{-1}}$ and $\Delta U = q + w$.',
                 r'Q5. The equilibrium $N_{2} + 3H_{2} \rightleftharpoons 2NH_{3}$ has $K_{c} = \frac{[NH_{3}]^{2}}{[N_{2}][H_{2}]^{3}}$.']
        for l in lines * 3:
            f.text(0.06, y, l, fontsize=12); y -= 0.06
        pdf.savefig(f); plt.close(f)
        f = plt.figure(figsize=(8.27, 11.69))
        prose = ('This page has ordinary printed prose and one diagram. The diagram below shows a block resting on a '
                 'rough horizontal floor, pulled by a string that makes a fixed angle with the floor. Read the '
                 'paragraph, look at the diagram, and answer the questions that follow in your notebook. The text '
                 'continues after the diagram with two more sentences that must stay below the figure marker.')
        import textwrap
        y = 0.94
        for l in textwrap.wrap(prose, 90): f.text(0.06, y, l, fontsize=12); y -= 0.03
        ax = f.add_axes([0.15, 0.42, 0.7, 0.32])
        ax.add_patch(plt.Rectangle((2, 0), 3, 2, fill=False, lw=2))
        ax.plot([0, 10], [0, 0], 'k-', lw=2)
        for x in range(0, 10): ax.plot([x, x + 0.5], [0, -0.4], 'k-', lw=1)     # hatching = many paths
        ax.annotate('', xy=(8.5, 3.5), xytext=(5, 1), arrowprops=dict(arrowstyle='->', lw=2))
        ax.add_patch(plt.Circle((7, 2.2), 0.6, fill=False, lw=1.5))
        ax.text(3.2, 0.9, 'M', fontsize=16); ax.text(7.2, 3.0, 'F', fontsize=16); ax.text(5.6, 1.0, '30°', fontsize=12)
        ax.set_xlim(-0.5, 10.5); ax.set_ylim(-1, 4.5); ax.set_aspect('equal'); ax.axis('off')
        y = 0.36
        for l in textwrap.wrap('After the figure: the first question asks for the normal reaction. The second question asks '
                               'for the least force needed to start the motion of the block along the floor.', 90):
            f.text(0.06, y, l, fontsize=12); y -= 0.03
        pdf.savefig(f); plt.close(f)

def t3():
    ims = [ImageOps.exif_transpose(Image.open(PG / n)).convert('RGB') for n in
           ('01-printed-physics-p248.jpg', '03-printed-rotated-exercise1-p44.jpg')]
    ims[0].save(OUT / 't3-scan.pdf', save_all=True, append_images=ims[1:], resolution=200, quality=85)

def t4():
    from reportlab.pdfgen import canvas
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
    pdfmetrics.registerFont(TTFont('KrutiDev010', '/usr/share/fonts/truetype/freefont/FreeSerif.ttf'))
    c = canvas.Canvas(str(OUT / 't4-hindi.pdf'), pagesize=A4)
    # visual order, as old Hindi PDFs store it: the i-matra comes BEFORE its consonant
    vis = '\u093f\u0915\u0924\u093e\u092c \u0915\u0947 \u0907\u0938 \u092a\u0928\u094d\u0928\u0947 \u092a\u0930 \u0928\u093f\u092f\u092e \u0926\u093f\u090f \u0917\u090f \u0939\u0948\u0902 \u0914\u0930 \u0938\u0935\u093e\u0932 \u0939\u0932 \u0915\u0930\u0928\u0947 \u0915\u0947 \u0924\u0930\u0940\u0915\u0947 \u0938\u092e\u091d\u093e\u090f \u0917\u090f \u0939\u0948\u0902'
    vis = vis.replace('\u0928\u093f', '\u093f\u0928').replace('\u0926\u093f', '\u093f\u0926')
    y = 780
    for i in range(14):
        c.setFont('KrutiDev010', 14); c.drawString(50, y, f'{i + 1}. ' + vis); y -= 26
    c.save()

def t5():
    import pikepdf
    with pikepdf.open(OUT / 't1-twocol.pdf') as p:
        p.save(OUT / 't5-password.pdf', encryption=pikepdf.Encryption(user='lipi123', owner='owner-lipi', R=6))

def t6(n=800):
    import pikepdf
    from pikepdf import Name
    srcs = []
    for name in ('04-notebook-spread-functions.jpg', '05-notebook-spread-relations.jpg', '08-screenshot-notes-eudiometry.png',
                 '09-screenshot-notes-cations-anions.png', '10-screenshot-notes-list-of-ions.png', '12-textbook-spread-nlm-hindi-p77.jpg'):
        im = ImageOps.exif_transpose(Image.open(PG / name)).convert('RGB'); im.thumbnail((1500, 1500))
        b = io.BytesIO(); im.save(b, 'JPEG', quality=80); srcs.append((b.getvalue(), im.width, im.height))
    avg = sum(len(s[0]) for s in srcs) / len(srcs)
    pad = max(0, int(135_000 - avg))          # JPEG comment padding so the file passes 100 MB
    pdf = pikepdf.new()
    for i in range(n):
        data, w, h = srcs[i % len(srcs)]
        data = data[:2] + (b'\xff\xfe' + (pad + 2).to_bytes(2, 'big') + bytes(pad) if 0 < pad < 65000 else b'') + data[2:] if pad else data
        img = pikepdf.Stream(pdf, data)
        img.Type, img.Subtype, img.Width, img.Height = Name.XObject, Name.Image, w, h
        img.ColorSpace, img.BitsPerComponent, img.Filter = Name.DeviceRGB, 8, Name.DCTDecode
        pw, ph = w * 72 / 150, h * 72 / 150
        content = pikepdf.Stream(pdf, f'q {pw:.2f} 0 0 {ph:.2f} 0 0 cm /Im0 Do Q'.encode())
        page = pikepdf.Dictionary(Type=Name.Page, MediaBox=[0, 0, pw, ph], Contents=content,
                                  Resources=pikepdf.Dictionary(XObject=pikepdf.Dictionary(Im0=img)))
        pdf.pages.append(pikepdf.Page(page))
    pdf.save(OUT / 't6-big.pdf')

if __name__ == '__main__':
    for fn in (t1, t2, t3, t4, t5, t6):
        if len(sys.argv) > 1 and fn.__name__ not in sys.argv[1:]: continue
        fn(); print('made', fn.__name__)
    for p in sorted(OUT.glob('*.pdf')): print(f'{p.name:18s} {p.stat().st_size / 1e6:8.1f} MB')
