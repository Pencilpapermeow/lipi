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

## Current work: v2
`FEATURES.md` is the spec for the next version (layout pass, page splitting, perspective crop, enhancement, profiles, zoom tiles, LaTeX check, region re-read, handwriting dictionary, model fallback). `test/fixtures.md` describes the owner's 12 real test pages in `test/pages/` and what the output must contain. v2 may split the app into a few static files (no build step); the rule "single index.html" below applies to v1 only.

## Files
- `index.html` — the whole app (HTML + CSS + JS, no build step). Libraries from jsDelivr: marked 12.0.2, DOMPurify 3.5.0, KaTeX 0.16.11. Google Fonts: Noto Sans + Noto Sans Devanagari.
- `test/mock_test.py` — offline smoke test with a mocked Gemini API (instructions inside). Run it after every change.
- `.gitignore` — keeps test photos, node_modules and screenshots out of the public repo.

## How the app works
- **Pages**: Camera or Gallery (multi-select) → each page stored in IndexedDB (`lipi` db, `kv` store, key `pages`) as the original Blob plus results. Settings live in localStorage under `lipi.*` (`key`, `model`, `models`, `verify`, `kind`, `nomr`).
- **Model choice**: `GET /v1beta/models` with the user's key; filtered to Gemini `generateContent` models (no tts/image/embedding/live/audio); sorted so the newest non-lite Flash comes first. Gemini model names change often — never hard-code one.
- **Pass 1** (`P_MAIN + P_HAND + KIND_HINT`): image sent as the user rotated it (max 3072 px, JPEG 0.92) to `POST /v1beta/models/{model}:generateContent`, `generationConfig.mediaResolution = MEDIA_RESOLUTION_HIGH` (dropped automatically if the API rejects it). The reply is plain text with sections, **not JSON** (LaTeX backslashes break JSON):
  ```
  ===ROTATION===   0|90|180|270 (clockwise, to make the page upright)
  ===FIGURES===    [{"id":1,"label":"...","box_2d":[ymin,xmin,ymax,xmax]}]  (0–1000, on the image as sent)
  ===MARKDOWN===   page text; figures as a line [[FIG n]] + blockquote "> **Figure n:** ..."
  ===UNCERTAIN===  bullet list or "none"
  ```
- The app then rotates the page by ROTATION and transforms the boxes with `rotBox()` (90: `[x0,1000-y1,x1,1000-y0]`, 180: `[1000-y1,1000-x1,1000-y0,1000-x0]`, 270: `[1000-x1,y0,1000-x0,y1]`). From then on, boxes are relative to the **upright** page (`p.rot`).
- **Pass 2 – double-check** (optional, on by default, `P_VERIFY`): upright page + zoomed crops of up to 12 figures + the draft → `===CHANGES===` and the corrected `===MARKDOWN===`. The result is rejected (the draft is kept) if it is cut off, shorter than 75 % of the draft, or has a different set of `[[FIG n]]` markers.
- **Figures**: `cropFig()` crops from the upright page (2600 px source, 12/1000 padding, max 1400 px output). Box editor (`<dialog>`): the user draws a new rectangle with a finger. "Varnan dobara likho" (`P_DESC`) rewrites one figure's description from the page + crop and replaces the blockquote after its marker (`setDesc`).
- **Handwriting**: `P_HAND` is always included; the `kind` setting (auto / print / hand) only adds a hint. Handwritten additions on printed pages come out as `*✍ ...*`.
- **Rendering**: maths is pulled out before marked (`@@Mn@@` tokens), the HTML goes through DOMPurify, then KaTeX and figure `<figure>`s are put back. Model text is never inserted as raw HTML.
- **Export**: "Text copy" (figures become `**[Figure P1-2: label · image: fig-p1-2.jpg]**`, descriptions stay); "Text + figures share" (Web Share API with `pages.md` + all `fig-p*-*.jpg` files, so they can go straight into the Claude/Duet app); "HTML download" (one self-contained file); "Figures download".
- **Errors**: 429 → wait for `retryDelay` and retry up to 3 times (daily quota → tell the user to switch models); 5xx/network → retry twice.

## Deploying (GitHub Pages)
- Public repo `lipi` on the owner's GitHub account, `index.html` at the root of `main`, Pages from `main` / root.
- URL: `https://<github-username>.github.io/lipi/` (lower-case username).
- After a push, Pages takes 1–2 minutes to update; on the tablet a hard refresh may be needed.

## Ideas for later (only if the owner asks)
- PWA manifest + service worker so the app shell opens offline.
- Draggable corner handles in the box editor; pinch-zoom on the tablet.
- A "send to Kagaku" export (Kagaku is his separate quiz app).
- Per-page "only re-run double-check" button.

## Rules when changing the app
- Keep it static (v1: one `index.html`; v2: a few files allowed), no backend, no build step.
- Do not weaken the prompts' fidelity rules (no paraphrasing, no solving, LaTeX for all maths, figure rubric).
- After every change run `python test/mock_test.py` and check there are no JS errors, then look at `test/shot-1.png`.
- Never commit test photos (book pages) or `test/out/` to the public repo.
- Talk to the owner in clean, polite Hindi (Latin script), explaining the why before the how.
