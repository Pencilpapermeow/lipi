# Lipi v2 — accuracy features (spec for Claude Code)

Read `CLAUDE.md` first: it explains v1, the hard constraints (no Claude credits, Gemini free key from the browser, static site on GitHub Pages, tablet first) and the existing code. This file says what to add in v2 and how. The real pages these features are built for are in `test/pages/` and described in `test/fixtures.md`. Look at every one of them before you design anything.

## Overall pipeline in v2

```
photo ──► [A] quality check (local) ──► [B] layout pass (cheap model, 1 request)
      ──► [C] crop / split / perspective-correct each page (local)
      ──► [D] enhance (local, skipped for screenshots and slides)
      ──► [E] read pass: page + zoom tiles + profile rules + handwriting notes (1 request per page)
      ──► [F] verify pass (optional, 1 request per page)
      ──► [G] LaTeX check and fix (local check; 1 text-only request only if something is broken)
      ──► result, with region re-read [H] and the handwriting dictionary [I] available afterwards
```

One photo can become several pages (a spread). Each result page keeps a link to its source photo and its box/quad there, so the user can adjust it and re-run.

Code organisation: v1 is a single `index.html`. In v2 you may split it into a few static files with no build step (for example `index.html`, `app.js`, `prompts.js`, `imaging.js`, and `worker.js` for heavy pixel work). Plain ES modules are fine. Pin every CDN library to an exact version.

Request budget per printed page with defaults: layout 1 (cheap model) + read 1 + verify 1 (+ rarely 1 LaTeX fix). Show the user how many requests a batch will use before it starts, and add a "Tez (fast)" setting that skips verify.

---

## [A] Photo quality check (local, no API)
- On adding a photo, compute on a ≤1000 px greyscale copy: mean luminance, and blur as the variance of a 3×3 Laplacian.
- Show a non-blocking warning on the card: "Photo andheri hai" / "Photo dhundhli hai — dobara khinchiye to behtar". Calibrate the thresholds on `test/pages/`: every fixture there should pass, but a fixture blurred with a 6 px Gaussian or darkened to 35 % brightness should be flagged. Put the thresholds in named constants.

## [B] Layout pass (1 cheap request per photo)
- Model: the newest `flash-lite` from the user's model list (fall back to the main model). Image: the whole photo at ≤1280 px. Ask for minimal thinking if the model accepts it (`thinkingConfig`); if the API rejects that field, drop it and remember (like `mediaResolution` in v1).
- Reply as JSON (no LaTeX here, so JSON is safe). Validate it, and if it is unusable, fall back to "one page, whole photo, rotation from the read pass" (the v1 behaviour).
- Draft prompt (improve it if your tests show you should):

```
You look at a photo or screenshot of study material and describe its layout only. Do not transcribe.
Return JSON:
{
 "kind": "textbook" | "notebook" | "slide" | "screenshot_of_notes" | "screenshot_of_book" | "other",
 "rotation": 0 | 90 | 180 | 270,            // clockwise degrees that make the text upright
 "pages": [                                 // each separate physical page or slide that is fully or mostly visible, in reading order (left page first)
   { "quad": [[y,x],[y,x],[y,x],[y,x]],     // its 4 corners on the image AS RECEIVED, 0-1000, order: top-left, top-right, bottom-right, bottom-left of the page as read upright
     "columns": [[ymin,xmin,ymax,xmax], ...], // text columns or panels inside it, in reading order, on the image as received
     "dense": true|false,                   // small text or many symbols that need zooming
     "source": "book/module/lecture name if printed on it, else null",
     "page_number": "as printed, else null",
     "chapter_or_topic": "as printed in a header or footer, else null",
     "subject": "physics|chemistry|maths|biology|other|null" }
 ],
 "ignore": ["short notes on what is NOT content: app toolbars, status bar, neighbouring book, fingers, cloth, slivers of other pages"],
 "issues": ["blurred area", "finger covers text at bottom right", "faint pencil", "glare", ...]
}
Ignore slivers of neighbouring pages (less than about a third of a page visible). For a screenshot, the page quad must exclude the device status bar and app toolbars.
```

- Show the detected pages as outlines on the photo, with a "Pages theek karo" editor (see [C]) before or after reading. The user can also mark "yah ek hi page hai".

## [C] Crop, split and perspective correction (local)
- For each page quad: compute the homography from the quad to a rectangle (width = mean of top and bottom edge lengths, height = mean of left and right edges, in source pixels, capped at 3200 px on the long side) and warp with bilinear sampling. Do it in a Web Worker on `ImageData`. Write the 4-point homography solver yourself (8×8 linear system, Gaussian elimination); it is about 40 lines.
- Apply the layout `rotation` first, then transform the quads with the same rotation maths as `rotBox()` applied to points.
- Quad editor: the v1 `<dialog>` canvas with 4 draggable corner handles (44 px touch targets), a magnifier loupe while dragging (tablet fingers hide the corner), "Reset" and "Poori photo". Default to the layout quad.
- Pages produced from one photo are separate cards ("Photo 3 · page 1/2") but share the source photo blob in IndexedDB (do not duplicate the 10 MB original).
- Keep the v1 figure boxes working: figure boxes are relative to the corrected page image.

## [D] Enhancement (local; skip for `slide` and screenshots)
- Flatten lighting per channel: background = the image downscaled to about 1/24, blurred, upscaled back; out = clamp(255 × in / background). Then stretch contrast per channel between the 0.5 and 99.5 percentiles. This keeps ink colour (red, blue, purple pens) and makes faint pencil darker.
- The read pass gets the enhanced page. Figure crops are cut from the enhanced page too (they look cleaner).
- Setting: "Roshni sudhaar: auto / hamesha / kabhi nahi". The card can show original vs enhanced.
- Check on every fixture that enhancement never turns ink white or loses the colour of the red notes (`1b509d26`, `4f515f6f`).

## [E] Read pass with profiles and zoom tiles
- Profiles: split the prompt into a shared core (v1 STEPS 1–8 and RUBRIC, minus anything profile-specific) plus one module per `kind`. Below are drafts; put them in `prompts.js`.
- Zoom tiles: if the page is `dense` or has 2+ columns, add up to 6 tiles after the full page image: each layout column (or, without columns, overlapping horizontal bands of about 40 % height with 10 % overlap) cut from the enhanced page at up to 1600 px. Put a text part before each image: "Image k: zoomed tile of column 2 (top half) of the same page; tiles overlap, so do not repeat text that appears in two tiles." The full page stays image 1 and is what the figure boxes refer to.
- Since the page is already upright and cropped, tell the model so, and expect `ROTATION` 0. If it is not 0, still honour it (v1 logic).
- Page metadata from [B] goes into the result header (editable) and into exports: `<!-- Page 3 · JEE Prayas Module-1 | Physics · p.248 · Work, Energy -->`.

### Profile drafts

TEXTBOOK (printed books, modules, solved-example books):
```
- Coloured or bordered boxes, callouts and panels (e.g. "Khoobsurat Baat", "Note", "Concept", "SKC", tips, solved-example boxes): render each as a blockquote whose first line is its title in bold, e.g. "> **Khoobsurat Baat**", followed by its content. Keep the box at its place in the reading order.
- Mascot or sticker speech bubbles and banner captions (e.g. "Is scale ko halke mei mat lena, samjhe"): keep their text as an italic line *(sticker: ...)* next to the content they sit beside. Do not describe the cartoon.
- Photos of people (teachers, students) are decorative: never describe a person; just skip them. Keep any text printed on or beside them.
- Colour scales, colour-coded keys and similar graphics that carry information (e.g. a pH scale of coloured dots with acidic / neutral / alkaline labels) are figures.
- "Sol." blocks: keep every step, aligned equations as $$\begin{aligned}...\end{aligned}$$ when the book aligns them, and side notes in brackets where they sit.
- Hindi printed in Devanagari stays in Devanagari, English in Latin, mixed lines stay mixed.
```

NOTEBOOK (handwritten pages, also when seen through a screenshot):
the v1 HANDWRITING RULES, plus:
```
- Ink colours: decide which colour is the main writing ink. Text in another colour (often red notes added later, or a different pen for headings) is kept in place and marked once per run, e.g. "*(laal syahi)* Ions ke upar ka formal charge ...". Highlighter is ignored except that highlighted words go in **bold**.
- Erased pencil: faint ghost marks under or between the real writing are erased work. Ignore them. Only transcribe marks that are clearly intended (dark enough and consistent with the line they are on).
- Columns drawn by hand with vertical lines, and horizontal rules separating questions: follow them (whole left column first), and put "---" between separate questions or topics.
- Clouds, circles and boxes drawn around a line or formula mean emphasis: put it in **bold**. A cloud-shaped bubble with its own text is a side note: "> *(side note)* ...".
- A tick (✓) or cross next to a statement or option: "*✍ ticked*" / "*✍ crossed*". T/F written next to statements: keep as written.
- Grids and tables drawn by hand (e.g. a table of sums): Markdown table, every cell exactly as written, circled cells in **bold**.
- Arrow diagrams between sets or columns of elements (mappings, relations, function diagrams): besides the figure, write the mapping as a list "1 → 3, 2 → 2, 3 → 2" in the order drawn; say which oval or column each list belongs to.
- Number lines and sign charts (wavy-curve method): figure plus a line "Sign chart: (−∞, −2): +, (−2, 0): −, ..." with the critical points and whether they are filled or hollow dots.
- Hand-drawn graphs with shading: figure plus "Shaded where: x ∈ ..." using the values written on the axes.
- The writer's own spelling mistakes stay as written (e.g. "Stennous"); never correct them.
```

SLIDE (lecture slides, PW / video screenshots):
```
- Transcribe only the slide. Ignore the device status bar, browser or PDF viewer toolbars, page counters (e.g. "42 / 87", "84%") and watermarks.
- Keep the slide's title or tag line (e.g. "QUESTION [JEE Mains 2025 (4 April)]") as a heading and any answer line (e.g. "Ans. A") at the end as "**Ans.** A".
- Options shown as badges (A, B, C, D) become "(A) 540" lines.
- Coloured text carries no extra meaning unless the slide says so; do not mark colours.
```

SCREENSHOT_OF_NOTES / SCREENSHOT_OF_BOOK: the SLIDE rule about ignoring device UI, plus the NOTEBOOK or TEXTBOOK profile.

OTHER: the core only.

Occlusion and cut-off, for every profile:
```
- Text hidden by a finger, a fold, glare or another object: write what is visible and "[dhaka hua]" where text is hidden. Never guess hidden words or numbers.
- Text cut off at the photo edge: "[cut off]". Lines of a neighbouring page are not content.
```

## [F] Verify pass additions
- Same as v1, plus the profile rules and the page metadata.
- Add a section `===ARITHMETIC===`: places where the page's own arithmetic or algebra looks inconsistent (e.g. a sum that does not add up, a sign that flips between two lines). Never change the page text because of this; it is a list for the user ("Inhe jaanch lijiye"). For printed solutions, a mismatch often means a misread digit: in that case fix the transcription if the image clearly shows the other digit, and say so under CHANGES.

## [G] LaTeX check and fix
- After each pass, run every math segment through `katex.renderToString(tex, {throwOnError: true, strict: "ignore"})`.
- If any fail: one text-only request with the list of broken segments, the KaTeX error for each, and 2 lines of surrounding text each; ask for JSON `[{"i": 3, "fixed": "..."}]` that keeps the meaning and changes only what is needed to compile. Apply only fixes that now compile. Anything still broken is listed in the page notes.
- No image in this request.

## [H] Region re-read
- "Hissa dobara padho" button on the result: the user drags a box on the upright page.
- Request: the region crop at up to 2000 px, the whole page at 1280 px for context, and the current page text. Ask for JSON `{"find": "<exact substring of the current text that corresponds to this region>", "replace": "<corrected Markdown for it>"}` (JSON-escape the LaTeX properly; tell the model to double every backslash, and test with a region full of LaTeX).
- If `find` occurs exactly once, show a before/after diff and apply on "Theek hai". Otherwise show the replacement with a copy button and let the user place it.

## [I] "Meri likhawat" — the writer's handwriting dictionary
- When the user edits a NOTEBOOK page's text and leaves the Text tab, compute a word-level diff (simple LCS over tokens that keeps LaTeX commands whole) between the model's text and the edited text. Collect small substitutions (≤ 3 tokens each side), e.g. `Sx` → `5x`, `\log_2` → `\log_{1/2}`.
- Show them in a panel: "Kya yah yaad rakhein?" with each pair and an optional note field (e.g. "Mera 5 S jaisa dikhta hai, x se pehle ho to 5 hai"). Save only what the user confirms.
- Store rules in IndexedDB; Settings has a list to view, edit and delete them, plus Export / Import JSON (backup, since browser storage can be cleared).
- Add the newest ~40 confirmed rules to NOTEBOOK read and verify prompts as "THE WRITER'S HANDWRITING (confirmed by the writer): ..." with the note text when given. Never add them for printed pages.
- Seed suggestion (do not auto-save; show it as a suggested rule the first time a notebook page is read): "My 5 can look like S, especially before x (5x − x² can look like Sx − x²)."

## [J] Reliability and convenience
- Automatic model fallback: when a model reports its daily quota is used up, mark it as used up until the next midnight Pacific time (store the date) and retry the same step with the next model in the sorted list; tell the user in the status line which model finished the page.
- Batch queue: process pages one after another, save after each, survive a page reload (resume pending pages on "Jaari rakho"), and hold a screen wake lock (`navigator.wakeLock.request('screen')`, re-request on `visibilitychange`) while the queue runs.
- Before a batch: "Is batch mein lagbhag N requests lagengi" with the per-step breakdown.
- Exports from v1 keep working, now with the page metadata header and with one page per split page.

---

## Testing that must pass before you push
1. `test/mock_test.py` (extend it): mock the layout pass too. Cases: a spread that splits into 2 pages, a rotated photo, a screenshot whose quad excludes the status bar, a broken LaTeX segment that triggers [G], a region re-read whose `find` matches once and one that does not match, a handwriting rule that ends up in the next notebook prompt and not in a textbook prompt, quota fallback to a second model, a reload in the middle of a queue. No JS errors.
2. Pure-function tests run in the browser via `page.evaluate`: homography (corners map to corners within 0.5 px), quad rotation, LCS diff on LaTeX-containing text, KaTeX check, enhancement on each fixture (mean ink pixel stays dark; red ink stays red: in `1b509d26` sample the red text region and check R ≫ G,B after enhancement), quality thresholds.
3. Real check with Gemini (only if the user has set `GEMINI_API_KEY` in the environment; never write the key to a file or commit it): `test/real_eval.py` loads the real app in headless Chromium, injects the key into localStorage, runs every fixture through the full pipeline, and saves each page's Markdown and figure crops in `test/out/` (git-ignored). Then compare against the checks in `test/fixtures.md` and write `test/out/report.md` with pass/fail per check. This uses the user's free quota (about 3 requests per page, ~40 in total); say so before running and run it at most once per change set unless asked.
4. Look at the screenshots of the tablet layout (1280×800 landscape and 800×1280 portrait) and fix anything cramped.

## What not to do
- Do not add a backend, accounts, analytics, or any network call except Google's Gemini API and the pinned CDNs.
- Do not commit anything from `test/pages/` or `test/out/` (book pages are copyrighted and the repo is public).
- Do not weaken fidelity: no paraphrasing, no solving, no "fixing" the writer's spelling or maths.
