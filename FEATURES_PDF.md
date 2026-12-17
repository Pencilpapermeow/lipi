# Lipi — [M] PDF input (spec for Claude Code)

Add this file to the repo next to `FEATURES.md`. Read `CLAUDE.md` and `FEATURES.md` first: PDF pages must flow into the same pipeline (read pass, verify, figures, LaTeX check, exports) as photos, reusing that code rather than copying it.

## What the owner wants
- Add a PDF (study material, PW notes, module scans, NCERT, his own scanned notes) and get the same text + figures output as for photos.
- **No artificial size or page limit.** PDFs of 30 MB, 300 MB or 1000+ pages must work. The only real limits are the tablet's memory and storage and the free Gemini quota, and the app must handle both gracefully (stream the file, save progress, pause and resume over days).
- Spend as few Gemini requests as possible.

## Library
- **PDF.js** (`pdfjs-dist`), an exact version at least two weeks old. **Vendor it into the repo** (e.g. `vendor/pdfjs-<version>/`): `pdf.min.mjs`, `pdf.worker.min.mjs`, the `cmaps/` folder and `standard_fonts/`. The worker must be same-origin (a cross-origin worker is blocked and PDF.js would fall back to the slow main-thread mode). Load PDF.js only when the user adds a PDF.

## Opening big files without loading them into memory
- Never `arrayBuffer()` the whole file. Implement a `PDFDataRangeTransport` subclass whose `requestDataRange(begin, end)` reads `file.slice(begin, end).arrayBuffer()` and calls `onDataRange`. Pass `{range: transport, length: file.size, disableAutoFetch: true, disableStream: true, rangeChunkSize: 1 << 20, cMapUrl, cMapPacked: true, standardFontDataUrl}` to `getDocument`.
- Keep the PDF itself in IndexedDB as a Blob so the queue can resume after a reload or the next day (Blobs are stored by reference-ish and read lazily by `slice`). Before saving: `navigator.storage.persist()` and `navigator.storage.estimate()`; if free space is short, tell the user in Hindi how much is needed and offer "PDF save mat karo, sirf is session mein chalao".
- Password-protected PDFs: PDF.js `onPassword` → an in-page password dialog (no `prompt()`). Wrong password → ask again. PDFs that still cannot be opened (DRM, corrupt): a clear Hindi message.
- Render with `page.render` into an `OffscreenCanvas` when available. Free each page (`page.cleanup()`) and canvas after use; process strictly one page at a time. Call `pdf.cleanup()` every ~25 pages. The tablet must not run out of memory on a 1000-page file.

## PDF screen
- After adding a PDF: name, size, page count, and a thumbnail grid that renders thumbnails lazily (`IntersectionObserver`, ~160 px wide, at most ~40 alive at once; virtualise the list for long PDFs).
- Page selection: tap thumbnails, "Sab", and a range box: `1-20, 35, 40-45`. Remember the selection.
- Before starting: an estimate in Hindi, per page mode (see below): "120 pages: 70 bina API (text layer), 50 AI se, lagbhag 130 requests. Muft quota mein shayad 2 din lagenge; app khud ruk kar agle din jaari rakhega."
- The selected pages enter the same queue as photos (from [J]) as cards "PDF-naam · p.12", processed in page order. Wake lock while running. Progress: "37/120".

## Three modes per page (decided automatically, user can override per page or for the whole PDF)
Use the text layer (`page.getTextContent()`) and the operator list (`page.getOperatorList()`) to decide.

1. **Local text (0 requests).** The page has a good text layer, no maths that the text layer breaks, no figures. Build Markdown locally: group text items into lines by baseline (y), detect columns by large x gaps in the line starts and read whole columns in order, mark headings by larger font size or bold font names, keep bullets and numbering. A page is **not** good enough for local text when any of these is true:
   - fewer than ~200 characters, or many private-use (U+E000–U+F8FF) or replacement (U+FFFD) characters;
   - maths fonts or many maths symbols (font names containing CMMI, CMSY, CMEX, Symbol, MT Extra, Math, STIX, Cambria Math; or superscript/subscript items detected by smaller size + raised/lowered baseline; or characters like ∫ ∑ √ ⇌ →);
   - Devanagari from a legacy font (Kruti Dev, Chanakya, DevLys and similar font names) or Devanagari whose matras appear in visual rather than logical order (a cheap check: a matra like "ि" (U+093F) followed by its consonant, rather than after it). Hindi text layers are often broken, so when in doubt, use AI.
   - Show a "Local text" badge on such cards so the user knows no AI read them.
2. **Local text + figures.** Good text layer, but the page has images (`paintImageXObject`, inline images) or significant vector drawing (many `constructPath` operations in a region). Keep the local text, find figure regions (image transforms give their boxes; cluster vector paths into boxes), crop them from a high-resolution render, and send only the figures to the [K] figure-expert request (1 request for the page, only figures). Insert `[[FIG n]]` at the right place in the reading order by the figure's y position.
3. **AI (same as a photo).** Scanned pages (no or tiny text layer), maths-heavy pages, broken Hindi, and anything mode 1 rejected. Render the page at a scale where the long side is ~3000 px (cap ~3200), apply the PDF's own rotation (`page.rotate` is already applied by PDF.js viewport) and send it through the normal read pass. Differences from photos:
   - skip the quality check, perspective crop and enhancement for born-digital pages; for scanned pages run enhancement only if the page looks greyish (mean background below ~225);
   - run the layout pass only if the page looks like a two-page scan (aspect ratio > 1.25) or the text layer is empty and the orientation is unknown; otherwise skip it (saves a request);
   - if the page has a text layer, add it to the read pass as a hint: "This text layer was extracted from the PDF. It may have broken maths, wrong order and broken Hindi. The image is the truth; use the text layer only to confirm spellings and numbers." (No extra request, and it helps accuracy a lot.)
   - figure crops come from a **re-render of just that region at 3×** (`viewport` with `offsetX/offsetY` / a transform), so vector figures are sharp. This also feeds [K].

The verify pass is optional per PDF ("Double-check: haan / sirf AI pages / nahi"), default "sirf AI pages".

## Request size and quota
- Gemini rejects inline requests over about 20 MB in total. Before every request, sum the base64 sizes; if it is too big, lower JPEG quality, then the long side, then the number of zoom tiles, until it fits.
- When every configured model is out of daily quota, pause the PDF queue with "Aaj ka muft quota khatam. Kal (taareekh) jaari rakhein?" and a "Jaari rakho" button; never lose finished pages.
- Do not use Gemini's own whole-PDF upload: it would make figure crops, per-page progress, resume and per-page model fallback impossible, and its output is capped per request.

## Export for a PDF
- One combined document per PDF with a header per page: `<!-- MyBook.pdf · p.12 · AI | Local text -->`.
- For Duet, long PDFs are split into parts: "Part 1/6 (p.1–20)" each as its own `.md` file in "Text + figures share", with only that part's figure images (each share stays small enough for the target app). Setting: pages per part (default 20).
- "Copy text" offers a part picker for long PDFs.

## Tests (must pass before pushing)
Create test PDFs with a Python script `test/make_pdfs.py` (reportlab, matplotlib's mathtext, Pillow, pikepdf; put them in `test/pdfs/`, git-ignored):
1. Born-digital, 2 columns, plain English text only → all pages "Local text", 0 requests, correct column order.
2. Born-digital with fractions, subscripts and Greek (mathtext) and one embedded figure → AI mode for maths pages, or mode 2 for the figure-only page; the figure is cropped sharply from a 3× render.
3. A "scanned" PDF made from `test/pages/01…03` (images only) → AI mode, rotation handled.
4. A Devanagari page with a legacy-font-like broken order → AI mode.
5. Password-protected PDF (pikepdf) → password dialog works.
6. Big PDF: 800 pages and over 100 MB (repeat scanned pages) → opens in seconds, thumbnails scroll smoothly, memory stays flat while 30 pages are processed with the mocked API (check `performance.memory` in Chromium if available, or at least no crash), reload in the middle and resume.
7. Mocked quota exhaustion in the middle of a PDF → pause, then resume.
Extend `test/mock_test.py` (or add `test/mock_pdf_test.py`) for these. Never commit `test/pdfs/`.
