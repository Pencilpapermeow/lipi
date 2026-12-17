# Lipi — study page photo → text (for an AI tutor)

## Who and why
- Owner: Uttam, a JEE Advanced 2027 dropper (Physics Wallah material). He talks in clean, polite Hindi; the app's UI text is in that Hindi (Latin script). Keep that style for any new UI text.
- Lipi turns photos of study pages into text that he pastes or shares into another Claude app ("Duet"), so that app never has to read images. Pages can be:
  - printed books / modules (often two columns, sometimes photographed sideways or upside down),
  - handwritten notes in Hindi (Devanagari), English or Hinglish, with maths working,
  - printed pages with his handwritten answers, ticks and margin notes.
- Main device: an Android **tablet**, Chrome, app added to the Home screen.

## Hard constraints
1. **Must not use Claude usage credits.** It calls the Google Gemini API directly from the browser with the owner's own free API key (aistudio.google.com/apikey). No backend, no Claude API.
2. Output quality must be as close as possible to what Claude would write: exact transcription, all maths in LaTeX, and figure descriptions precise enough that a tutor who never sees the image can redraw the figure and solve the problem.
3. Figures are cropped out of the photo and placed inside the text where they belong.
4. The API key lives only in the browser's localStorage. Never commit a key; never add analytics or any other network calls.

## Status: v2 is built
`FEATURES.md` is the v2 spec ([A]–[J]); all of it is implemented. `test/fixtures.md` describes the owner's real test pages in `test/pages/` (git-ignored) and the checks their output must pass. Known gaps: fixture `02-printed-rotated-motion-in-plane.jpg` was never supplied; `test/real_eval.py` has not been run yet (it needs the owner's key in `GEMINI_API_KEY`).

Deliberate differences from the spec's wording (each one was checked on the fixtures):
- [A] darkness uses the 95th-percentile brightness, not the mean (the dark slide fixture has a low mean but is fine). Thresholds: `QUALITY` in `imaging.js`.
- [D] the background is the mean of each block's brightest pixels, spread with a 3×3 max filter, smoothed, and never below 45 % of normal paper brightness (otherwise ink-filled blocks and black screen borders turned white). In "auto" a page whose lighting is already even is not enhanced.
- The rotate buttons live in the pages editor ("Pages theek karo").

## Files (static ES modules, no build step)
- `index.html` — markup + CSS; loads marked 12.0.2, DOMPurify 3.5.0, KaTeX 0.16.11 from jsDelivr (pinned), Google Fonts (Noto Sans + Noto Sans Devanagari), then `app.js` as a module.
- `app.js` — state, storage, Gemini calls (with model fallback), pipeline, cards, dialogs (figure box, pages editor with loupe, "Tasveer", region re-read), queue, settings, handwriting rules. `window.__lipi` = test hooks.
- `prompts.js` — every prompt: layout `P_LAYOUT`, read `readPrompt` (core rules + profile + handwriting rules + page metadata + layout notes + tiles note), `verifyPrompt`, `P_DESC`, `latexFixPrompt`, `regionPrompt`; profiles in `profile(kind)`.
- `imaging.js` — pure pixel/geometry functions: rotation of points/boxes/quads, `orderQuad`, homography (`solveH`, `applyH`, `warp`), `boxToPage`, `tileBoxes`, `quality`, `lightingStats`, `enhance`.
- `worker.js` — module Web Worker (OffscreenCanvas): `quality` and `pages` (decode with EXIF → rotate → perspective-warp each quad → enhance → JPEG + zoom tiles).
- `text.js` — Markdown sections, figure markers, KaTeX checks (`brokenMath`, `applyMathFixes`), lenient JSON for LaTeX (`repairJSON`, `parseJSONLoose`), token diff (`diffTokens`, `substitutions`, `diffHTML`).
- `test/mock_test.py` — offline test with a mocked Gemini API (setup inside). `test/real_eval.py` — real run with the owner's key (see Testing). `test/fixtures.md` — the checks.
- `.gitignore` — keeps `test/pages/`, `test/out/`, node_modules and screenshots out of the public repo.

## How the app works (v2)
- **Data**: IndexedDB `lipi`, store `kv`: `state` = `{v: 2, photos, pages, queue}`; `photo:<id>` = original Blob; `pimg:<pageId>` = processed page JPEG (cut, straightened, maybe enhanced); `rules` = handwriting rules. v1's `pages` record is migrated on load. localStorage `lipi.*`: `key`, `model`, `models`, `kind`, `enh` (auto/always/never), `fast` (Tez), `nomr`, `think` (per-model thinking-config fallback), `spent` (model → Pacific date its daily quota ran out), `seed` (handwriting seed suggestion shown).
- A **photo** `{id, name, rot, layout, quality}` becomes one or more **pages** `{id, photoId, idx, quad, columns, dense, meta, kind, rot, md, modelMd, figs, …}`. Quads are in `[y, x]` 0–1000 of the photo rotated by `photo.rot`, corner order TL, TR, BR, BL.
- **[A] quality** on add (worker, ≤1000 px): non-blocking warning on the card.
- **[B] layout pass** (cheapest "lite" model, JSON, minimal thinking): rotation, kind, page quads, columns, density, metadata, things to ignore. Invalid/failed → v1 behaviour (one whole-photo page, rotation from the read pass). The user can fix quads, rotation and the number of pages in "Pages theek karo"; then the layout is `manual`.
- **[C]+[D] page images** in the worker; enhancement per the `enh` setting or the page's own `enhMode` (switch in "Tasveer"; skipped for slides/screenshots in auto).
- **[E] read pass**: upright page (≤3072 px) + zoom tiles (column halves or bands) + profile for the kind (textbook / notebook / slide / screenshots / other) + handwriting rules (notebook kinds only) + metadata. Reply in `===ROTATION/FIGURES/MARKDOWN/UNCERTAIN===` sections, not JSON.
- **[G]** after the read pass and after verify: every maths segment through KaTeX; broken ones → one text-only `latexFixPrompt` request; only fixes that compile are applied; the rest is listed in the page notes.
- **[F] verify** (skipped with "Tez"): page + tiles + figure crops + draft → `===CHANGES/ARITHMETIC/MARKDOWN===`; rejected if cut off, much shorter, or the figure markers change. ARITHMETIC doubts are notes only.
- **[H] "Hissa dobara padho"**: box on the page → crop ≤2000 px + page at 1280 px + current text → JSON `{find, replace}`; one exact match → diff + "Theek hai"; otherwise the replacement with a copy button.
- **[I] "Meri likhawat"**: on leaving the Text tab of a notebook page, `substitutions(modelMd, md)` → "Kya yah yaad rakhein?"; confirmed pairs go to `rules`; Settings lists/edits/deletes them, Export/Import JSON.
- **[J]** `gemini()` skips models in `spent` for today (Pacific date) and retries a step on the next model when a daily quota runs out; the card says which model finished. "Sab pages convert karo" puts photos in `st.queue` (saved; "Jaari rakho" after a reload), holds a screen wake lock, and shows the request estimate before starting.
- **Figures, rendering, export, errors**: as in v1 (crops from the upright processed page; maths pulled out before marked, DOMPurify, KaTeX; export header `<!-- Page N · source · Subject · p.X · topic -->`; 429 → wait `retryDelay`; 5xx/network → retry).

## Testing
- `python test/mock_test.py` after every change (no key, no network except localhost): pure functions, every fixture's enhancement and quality, the whole pipeline with a mocked Gemini, editors, reload, queue, tablet screenshots `test/shot-*.png`. Must end with all checks passed and no JS errors. Look at the screenshots.
- `GEMINI_API_KEY=... python test/real_eval.py --yes` (only when the owner has set the key; tell the owner first that it uses about 40 free requests; at most once per change set). Writes `test/out/real/` and `test/out/report.md`. Never write the key to a file.

## Deploying (GitHub Pages)
- Public repo `lipi` on the owner's GitHub account, `index.html` at the root of `main`, Pages from `main` / root.
- URL: `https://<github-username>.github.io/lipi/` (lower-case username).
- After a push, Pages takes 1–2 minutes to update; on the tablet a hard refresh may be needed.

## Ideas for later (only if the owner asks)
- PWA manifest + service worker so the app shell opens offline.
- Draggable corner handles in the figure box editor; pinch-zoom on the tablet.
- A "send to Kagaku" export (Kagaku is his separate quiz app).
- Per-page "only re-run double-check" button.

## Rules when changing the app
- Keep it static (v1: one `index.html`; v2: a few files allowed), no backend, no build step.
- Do not weaken the prompts' fidelity rules (no paraphrasing, no solving, LaTeX for all maths, figure rubric).
- After every change run `python test/mock_test.py` and check there are no JS errors, then look at the `test/shot-*.png` screenshots (tablet 1280×800 and 800×1280).
- Never commit test photos (book pages) or `test/out/` to the public repo.
- Talk to the owner in clean, polite Hindi (Latin script), explaining the why before the how.
