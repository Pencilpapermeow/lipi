/* Lipi v2 prompts. Fidelity rules (no paraphrasing, no solving, LaTeX for all maths,
   figure rubric) come from v1 and must not be weakened. */

export const RUBRIC = String.raw`The description must let a blind solver redraw the figure and solve the problem. Include, as applicable:
- One line: what kind of figure it is and what it shows overall.
- Every object and EVERY printed label exactly as printed (letters, masses, "Spring 1", "Motor driven pulley"...), every number with its unit, and exactly what each dimension measures (from which point to which point).
- Layout: where each object is relative to the others (left/right/above/below, resting on, hanging from), orientation of surfaces (horizontal, vertical, inclined at angle ... measured from ...), connections (string over a pulley, spring between blocks, rod pivoted at ...).
- Hatching means a fixed support / wall / ground / ceiling: say which surfaces are fixed. Say if a surface is marked smooth, rough or with a friction coefficient.
- Lines: solid vs dashed vs dotted and what each appears to be (path, reference line, radius, axis); every arrow, its label and its direction; every angle: its label, its vertex and the two lines that form it.
- Graphs: axis names, variables and units, origin, tick values, the shape of each curve (straight line, parabola, semicircle, exponential...), intercepts, slopes if evident, marked points and their coordinates.
- Circuits: every element with its value and how the nodes connect. Chemistry: structures by name plus atom-by-atom connectivity (or SMILES), apparatus parts and their arrangement. Biology: every labelled part and what the label line points to.
- Anything visible that the text does not state but a solver needs (which end of a rope is fixed, that a spring is horizontal, that a block sits at the edge...). Describe what is drawn; if you must infer, write "appears to". Never solve the problem. If part of the figure is cut off, say which part. Use LaTeX ($...$) for symbols and values.`;

/* ---------- [B] layout pass ---------- */
export const P_LAYOUT = `You look at a photo or screenshot of study material and describe its layout only. Do not transcribe.
Return JSON:
{
 "kind": "textbook" | "notebook" | "slide" | "screenshot_of_notes" | "screenshot_of_book" | "other",
 "rotation": 0 | 90 | 180 | 270,
 "pages": [
   { "quad": [[y,x],[y,x],[y,x],[y,x]],
     "columns": [[ymin,xmin,ymax,xmax], ...],
     "dense": true|false,
     "source": "book/module/lecture name if printed on it, else null",
     "page_number": "as printed, else null",
     "chapter_or_topic": "as printed in a header or footer, else null",
     "subject": "physics|chemistry|maths|biology|other|null" }
 ],
 "ignore": ["short notes on what is NOT content"],
 "issues": ["short notes on problems that affect reading"]
}
Field rules:
- kind: "textbook" = printed book or module page (also printed pages with a few handwritten marks); "notebook" = handwritten notes; "slide" = a lecture slide or video frame; "screenshot_of_notes" / "screenshot_of_book" = a device screenshot (status bar, app toolbars visible) showing handwritten notes / a printed page.
- rotation: clockwise degrees that make the text upright.
- pages: each separate physical page or slide that is fully or mostly visible, in reading order (left page first). A two-page spread of a book or notebook is TWO pages.
- quad: the page's 4 corners on the image AS RECEIVED (before any rotation), each [y,x] normalised to 0-1000, in this order: top-left, top-right, bottom-right, bottom-left of the page as read upright. Follow the real paper edges, including perspective; for a page that runs off the photo edge, use the photo edge.
- columns: the text columns or panels inside that page, in reading order, as boxes on the image as received (0-1000). Hand-ruled columns in a notebook count. One column: one box.
- dense: true if the page has small text or many symbols that need zooming.
- Ignore slivers of neighbouring pages (less than about a third of a page visible): they are not pages. For a screenshot, the page quad must exclude the device status bar, app toolbars and page counters.
- ignore: e.g. app toolbars, status bar, neighbouring book, fingers, cloth, slivers of other pages, teacher photos.
- issues: e.g. "blurred area", "finger covers text at bottom right", "faint pencil", "glare", "erased pencil marks".`;

/* ---------- [E] read pass: shared core ---------- */
const CORE = String.raw`You are converting an image of a study page (Indian JEE / NEET / olympiad material: Physics, Chemistry, Mathematics, Biology) into text. The text will be given to an AI tutor who will NEVER see the image, so it must let them solve every question exactly as if they were holding the page. Accuracy matters more than speed: read every character carefully.

STEP 1 - ORIENTATION. The app has already cropped this page out of the photo and rotated it upright, so ROTATION is normally 0. Only if the page is clearly still sideways or upside down, give how many degrees it must be rotated CLOCKWISE to read upright: 90, 180 or 270.

STEP 2 - SCOPE. Transcribe only the main page. Ignore slivers of a neighbouring page, the binding, fingers, cloth and shadows: lines of a neighbouring page are not content.
- Text hidden by a finger, a fold, glare or another object: write what is visible and "[dhaka hua]" where text is hidden. Never guess hidden words or numbers.
- Text cut off at the image edge: write what is visible and add "[cut off]".

STEP 3 - READING ORDER. Follow the page's own layout. On multi-column pages finish each column top to bottom before the next one (left first). Keep section headings (e.g. "INTEGER TYPE QUESTIONS", "SPEED AND VELOCITY") as Markdown headings (###). Each question starts on a new line with its number in bold, e.g. **44.** Put each option on its own line: (a) ..., (b) ... Keep a question that continues into the next column in one piece.

STEP 4 - FIDELITY. Copy the wording exactly. Never paraphrase, summarise, correct or solve. Keep every number, unit, sign, decimal point, subscript, superscript, prime, vector arrow, hat, bracket, blank (write ______ for a fill-in blank) and the page's own notation (ℓ as \ell, μ as \mu, θ as \theta, v₀ as v_0). Keep the writer's or book's own spelling, even when it is wrong. Double-check easily confused pairs: 1 / l / ℓ / I, 0 / O / θ, 5 / S, 2 / z, μ / u, ν / v, × / x, minus / hyphen / dash.

STEP 5 - MATHS. Write all mathematics in LaTeX: inline as $...$, standalone equations as $$...$$. Fractions \frac{}{}, roots \sqrt{}, vectors \vec{v}, units upright like $10\,\text{m/s}^2$ or $200\ \text{N m}^{-1}$. Chemistry with subscripts and charges: $\text{H}_2\text{SO}_4$, $\text{SO}_4^{2-}$, arrows \rightarrow, \rightleftharpoons. Use only standard LaTeX that KaTeX can render (no \ce). Never write maths as plain ASCII like a/b or x^2 outside $...$.

STEP 6 - FIGURES. Every diagram, graph, drawing, apparatus, circuit, structure or picture that carries information is a figure. Number figures 1, 2, 3 ... in reading order. Where the figure sits relative to the text (usually right after the text of the question it belongs to), write a line containing only [[FIG n]] and directly below it a description as a blockquote starting "> **Figure n:**".
` + RUBRIC + String.raw`
Data tables are not figures: write them as Markdown tables. Match-the-column lists too.

STEP 7 - BOUNDING BOXES. For each figure give a box on IMAGE 1 (the full page, as you received it): [ymin, xmin, ymax, xmax] normalised to 0-1000, tight around the whole figure including its labels and dimension lines but excluding surrounding paragraph text.

STEP 8 - DOUBT. If a character is truly unreadable, write your best reading followed by [?] and list it under UNCERTAIN. Never invent text that is not on the page.`;

const FORMAT = `Reply in exactly this format and nothing else:
===ROTATION===
<0|90|180|270>
===FIGURES===
<JSON array like [{"id":1,"label":"two blocks joined by a spring, force F","box_2d":[ymin,xmin,ymax,xmax]}], or [] if none>
===MARKDOWN===
<the full page in Markdown>
===UNCERTAIN===
<bullet list, or "none">`;

/* v1 handwriting rules (kept whole) */
const HAND = String.raw`HANDWRITING RULES (apply to every handwritten part):
- Language: keep Hindi in Devanagari, English in Latin script, and Hinglish (Hindi written in Latin letters) exactly as the writer wrote it. Never translate. Read Devanagari matras, half-letters and the nukta carefully. Keep Devanagari digits (१, २) if the writer used them.
- Keep the writer's own words, abbreviations (e.g. "eqn", "wrt", "∴", "∵", "s.t."), symbols and notation, even if non-standard. Do not tidy up or complete them.
- Working and derivations: one line of working per line, in the writer's order. Keep "=" chains, "⇒" steps, side calculations (put them right after the step they belong to, as "*(side work:* ... *)*"), and final answers. Underlined, circled or boxed results go in **bold**.
- Corrections: omit text that is struck out or scribbled over; if a value was overwritten, keep the final value. If you cannot tell which one is final, write both as "old → new [?]".
- Layout: headings the writer made bigger or underlined become ### headings; bullets and numbered points stay as lists; arrows linking ideas (A → B) stay as arrows. A mind-map or flowchart is a figure: give its box and describe every node and every arrow (from which node to which).
- Hand-drawn diagrams and rough sketches are figures too: describe them with the same rules as printed figures, and say which values or labels the writer added.
- Ambiguous characters: handwriting makes 1/7, 4/9, 5/S, u/v/ν, a/α, n/η, t/+, x/×, z/2, l/1, r/γ easy to confuse. Decide from the maths and context; if still unsure, write your best reading followed by [?] and list it under UNCERTAIN with the alternatives.`;

const HAND_ON_PRINT = `- Handwritten marks on a PRINTED page (answers written next to questions, ticks or crosses on options, underlines, margin notes): keep the printed text as it is, and put each handwritten addition in italics right after what it refers to, prefixed with ✍ , e.g. *✍ ans: (c)* or *✍ note: use energy conservation*. A tick on an option becomes *✍ ticked*.`;

const TEXTBOOK = String.raw`PRINTED PAGE RULES:
- Coloured or bordered boxes, callouts and panels (e.g. "Khoobsurat Baat", "Note", "Concept", "SKC", tips, solved-example boxes): render each as a blockquote whose first line is its title in bold, e.g. "> **Khoobsurat Baat**", followed by its content (every line starting with "> "). Keep the box at its place in the reading order.
- Mascot or sticker speech bubbles and banner captions (e.g. "Is scale ko halke mei mat lena, samjhe"): keep their text as an italic line *(sticker: ...)* next to the content they sit beside. Do not describe the cartoon.
- Photos of people (teachers, students) are decorative: never describe a person and never make them a figure; just skip them. Keep any text printed on or beside them.
- Colour scales, colour-coded keys and similar graphics that carry information (e.g. a pH scale of coloured dots with acidic / neutral / alkaline labels) are figures.
- "Sol." blocks: keep every step, aligned equations as $$\begin{aligned}...\end{aligned}$$ when the book aligns them, and side notes in brackets where they sit.
- Hindi printed in Devanagari stays in Devanagari, English in Latin, mixed lines stay mixed.
` + HAND_ON_PRINT;

const NOTEBOOK = String.raw`NOTEBOOK RULES (in addition to the handwriting rules):
- Ink colours: decide which colour is the main writing ink. Text in another colour (often red notes added later, or a different pen for headings) is kept in place and marked once per run, e.g. "*(laal syahi)* Ions ke upar ka formal charge ...". Use the colour's Hindi name: laal (red), neeli (blue), hari (green), baingani (purple), kaali (black). Highlighter is ignored except that highlighted words go in **bold**.
- Erased pencil: faint ghost marks under or between the real writing are erased work. Ignore them. Only transcribe marks that are clearly intended (dark enough and consistent with the line they are on).
- Columns drawn by hand with vertical lines, and horizontal rules separating questions: follow them (whole left column first), and put "---" between separate questions or topics.
- Clouds, circles and boxes drawn around a line or formula mean emphasis: put it in **bold**. A cloud-shaped bubble with its own text is a side note: "> *(side note)* ...".
- A tick (✓) or cross next to a statement or option: "*✍ ticked*" / "*✍ crossed*". T/F written next to statements: keep as written.
- Grids and tables drawn by hand (e.g. a table of sums): Markdown table, every cell exactly as written, circled cells in **bold**.
- Arrow diagrams between sets or columns of elements (mappings, relations, function diagrams): besides the figure, write the mapping as a list "1 → 3, 2 → 2, 3 → 2" in the order drawn; say which oval or column each list belongs to.
- Number lines and sign charts (wavy-curve method): figure plus a line "Sign chart: (−∞, −2): +, (−2, 0): −, ..." with the critical points and whether they are filled or hollow dots.
- Hand-drawn graphs with shading: figure plus "Shaded where: x ∈ ..." using the values written on the axes.
- The writer's own spelling mistakes stay as written (e.g. "Stennous"); never correct them.`;

const SLIDE_UI = `- Transcribe only the slide or page content. Ignore the device status bar (time, date, battery), browser or PDF viewer toolbars, file names, page counters (e.g. "42 / 87", "2 of 3", "84%") and watermarks.`;

const SLIDE = `SLIDE RULES:
` + SLIDE_UI + `
- Keep the slide's title or tag line (e.g. "QUESTION [JEE Mains 2025 (4 April)]") as a heading and any answer line (e.g. "Ans. A") at the end as "**Ans.** A".
- Options shown as badges (A, B, C, D) become "(A) 540" lines.
- Coloured text carries no extra meaning unless the slide says so; do not mark colours.`;

export const KINDS = ['textbook', 'notebook', 'slide', 'screenshot_of_notes', 'screenshot_of_book', 'other'];
export const isNotebook = k => k === 'notebook' || k === 'screenshot_of_notes';

/* profile text for a kind */
export function profile(kind){
  switch (kind) {
    case 'textbook': return TEXTBOOK;
    case 'notebook': return HAND + '\n\n' + NOTEBOOK;
    case 'slide': return SLIDE;
    case 'screenshot_of_notes': return 'SCREENSHOT RULES:\n' + SLIDE_UI + '\n\n' + HAND + '\n\n' + NOTEBOOK;
    case 'screenshot_of_book': return 'SCREENSHOT RULES:\n' + SLIDE_UI + '\n\n' + TEXTBOOK;
    default: return 'The page type is unclear. If parts are handwritten, apply these rules to them:\n' + HAND + '\n' + HAND_ON_PRINT;
  }
}

/* [I] confirmed handwriting rules, notebook profiles only */
export function rulesBlock(kind, rules){
  const ok = (rules || []).filter(r => r?.from?.trim() && r?.to?.trim() && r.from.trim() !== r.to.trim() && r.from !== '?');
  if (!isNotebook(kind) || !ok.length) return '';
  const lines = ok.slice(-40).map(r => `- What can look like "${r.from}" is "${r.to}".` + (r.note ? ` (${r.note})` : ''));
  return `\n\nTHE WRITER'S HANDWRITING (confirmed by the writer):\n` + lines.join('\n');
}

export function metaLine(m){
  if (!m) return '';
  const bits = [m.source && `source: ${m.source}`, m.subject && `subject: ${m.subject}`, m.page_number && `printed page number: ${m.page_number}`, m.chapter_or_topic && `chapter/topic: ${m.chapter_or_topic}`].filter(Boolean);
  return bits.length ? `\n\nPage information from a layout check (for context only, do not add it to the text): ${bits.join('; ')}.` : '';
}

function layoutNotes(l){
  const ig = (l?.ignore || []).filter(Boolean), is = (l?.issues || []).filter(Boolean);
  let s = '';
  if (ig.length) s += `\nNot content (ignore): ${ig.join('; ')}.`;
  if (is.length) s += `\nKnown problems in the photo: ${is.join('; ')}.`;
  return s ? '\n\nNotes from a layout check of the whole photo (may be imperfect):' + s : '';
}

export function tilesNote(tiles){
  if (!tiles?.length) return '';
  return `\n\nIMAGES: Image 1 is the full page. Images 2 to ${tiles.length + 1} are zoomed tiles of the same page, each introduced by a short label; tiles overlap, so do not repeat text that appears in two tiles. Use the tiles to read small characters, but follow the reading order of the full page. Figure boxes always refer to Image 1.`;
}

/* [M] a PDF page's own text layer, as a hint only */
export function textLayerNote(t){
  if (!t || !t.trim()) return '';
  return '\n\nPDF TEXT LAYER: This text layer was extracted from the PDF. It may have broken maths, wrong order and broken Hindi. The image is the truth; use the text layer only to confirm spellings and numbers.\n<<<\n' + t.slice(0, 15000) + '\n>>>';
}

export function readPrompt({kind, meta, layout, tiles, rules, textLayer}){
  return CORE + '\n\n' + profile(kind) + rulesBlock(kind, rules) + metaLine(meta) + layoutNotes(layout) + tilesNote(tiles) + textLayerNote(textLayer) + '\n\n' + FORMAT;
}

/* ---------- [F] verify pass ---------- */
export function verifyPrompt({kind, meta, rules, nFigs, tiles}){
  return String.raw`You are a meticulous proofreader. Image 1 is a study page (already cropped and rotated upright).` + (tiles?.length ? ` Then come ${tiles.length} zoomed tiles of the same page.` : '') + (nFigs ? ` Then come zoomed crops of its figures, each introduced by its figure number.` : '') + String.raw` Below is a DRAFT transcription of the page made by another model. The final text will be given to an AI tutor who never sees the image.

Check the draft against the image line by line and character by character:
- every number, sign, decimal point, exponent, subscript, unit, Greek letter, question number, option label and option value;
- reading order (multi-column pages: whole left column first), no missing line, no duplicated line, no text from a neighbouring page, no device status bar or app toolbar text;
- every LaTeX expression is correct and would compile in KaTeX (balanced braces, \frac{}{} and so on), and no maths is left as plain ASCII;
- handwritten parts: Hindi kept in Devanagari and never translated, the writer's own notation and spelling kept, struck-out text and erased pencil omitted, handwritten additions on a printed page kept as *✍ ...*;
- hidden or cut-off text is marked [dhaka hua] / [cut off], never guessed;
- every figure description against its zoomed crop. ` + RUBRIC + String.raw`
Add whatever a solver would need and is missing; remove anything not actually drawn.
Keep the format: every [[FIG n]] marker exactly where it is, blockquote descriptions starting "> **Figure n:**", headings, bold question numbers, options on their own lines. Do not solve anything.

The page type rules that the draft had to follow:
` + profile(kind) + rulesBlock(kind, rules) + metaLine(meta) + String.raw`

ARITHMETIC: also look for places where the page's OWN arithmetic or algebra looks inconsistent (a sum that does not add up, a sign that flips between two lines, a value copied differently). Never change the page's maths because of this. If the image clearly shows a different digit than the draft (a misread), fix the transcription and say so under CHANGES. Otherwise just list the place under ARITHMETIC for the user to check.

Reply in exactly this format:
===CHANGES===
<short bullet list of what you corrected, or "none">
===ARITHMETIC===
<short bullet list of places to check, or "none">
===MARKDOWN===
<the full corrected page in Markdown>

DRAFT:
`;
}

/* ---------- figure description ---------- */
/* [M] figures of a PDF page whose text was taken from the text layer: one request, figures only */
export function figuresPrompt({n, context}){
  return `The ${n} image(s) are figures cropped from one study page, in order: Image k is Figure k. The page's text is already transcribed (below, figures marked [[FIG k]]); use it only to know which question each figure belongs to. For each figure write the description for an AI tutor who will never see it.
` + RUBRIC + `

Reply in exactly this format, one block per figure and nothing else:
===FIGURE 1===
LABEL: <a short label, e.g. "Q44: spring between two blocks">
> **Figure 1:** <the description; all maths in LaTeX $...$>
===FIGURE 2===
...

PAGE TEXT:
` + context.slice(0, 12000);
}

export const P_DESC = String.raw`Image 1 is a study page (upright). Image 2 is a zoomed crop of one of its figures, Figure NUM. Write the description of Figure NUM for an AI tutor who will never see it.
` + RUBRIC + String.raw`
Here is the page's text, for context about which question the figure belongs to:
CONTEXT
Reply with only the blockquote, every line starting with "> ", the first line starting "> **Figure NUM:**".`;

/* ---------- [G] LaTeX fix (text only) ---------- */
export function latexFixPrompt(items){
  return `These LaTeX segments from a transcribed study page do not compile in KaTeX. Fix each one so that it compiles, keeping the meaning and every symbol, number and sign exactly; change only what is needed (balance braces, close environments, replace unsupported commands with standard ones such as \\text{} for chemistry). Do not solve or simplify anything.

Return JSON only: an array like [{"i": 3, "fixed": "..."}], one object per segment, where "fixed" is the corrected LaTeX without the surrounding $ signs. In JSON every backslash must be doubled (write \\\\frac for \\frac).

Segments:
` + items.map(it => `--- i = ${it.i} (${it.display ? 'display' : 'inline'})\nLaTeX: ${it.tex}\nKaTeX error: ${it.error}\nContext:\n${it.context}`).join('\n\n');
}

/* ---------- [H] region re-read ---------- */
export function regionPrompt({kind, rules, text}){
  return String.raw`Image 1 is a zoomed crop of one region of a study page. Image 2 is the whole page, for context only. Below is the current transcription of the WHOLE page. The region in Image 1 may have been transcribed wrongly.

Re-read the region in Image 1 very carefully, character by character, following these rules:
` + profile(kind) + rulesBlock(kind, rules) + String.raw`
- Copy exactly; never paraphrase, correct, summarise or solve. All maths in LaTeX ($...$ inline, $$...$$ display). Keep [[FIG n]] markers and figure blockquotes that belong to this region unchanged unless they are wrong.

Return JSON only: {"find": "<an exact substring of the current transcription that corresponds to this region, copied character for character>", "replace": "<the corrected Markdown for that part>"}.
In JSON every backslash must be doubled: write \\frac, \\theta, \\text (a single backslash before f, n, t, r, b would turn into a control character).

CURRENT TRANSCRIPTION:
` + text;
}
