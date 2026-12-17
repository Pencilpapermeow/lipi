# Test fixtures: the owner's real pages

These 12 photos and screenshots are in `test/pages/` (git-ignored: never commit them; the repo is public and they are copyrighted book pages or private notes). They are the kinds of pages Lipi must handle. For each: what makes it hard, and checks the final Markdown must pass. "Must contain" means the content must be there, with equivalent LaTeX accepted (e.g. `\frac{1}{2}` or `\tfrac12`). Read every image yourself before trusting a check; if you are sure a check is wrong, fix it here and say why.

Checks marked **[v1 fails?]** are the ones the v2 features are meant to fix. Note in `test/out/report.md` whether they pass.

---

## 01-printed-physics-p248.jpg — printed module, upright, 2 columns, many figures
Hard: two columns; 7 figures; a sliver of the next page on the right edge.
- Questions 39 (continued at top left) to 48 in order: left column 39–43, right column 44–48. "INTEGER TYPE QUESTIONS" is a heading before 43.
- Q40: 600 kg, 300 kg, 10 kW, 60%. Q41: M = 20 kg, V₀ = 2 m/s, F = 10 N, t = 2 s. Q42: 3000 kg, 1000 kg, 3 m/s, 0.5 m/s². Q43: 3/4 on the table, answer form nμmgl/64. Q44: k = 200 N m⁻¹, m₁ = 3 kg, m₂ = 5 kg, g = 10 m/s², μ = 0.2. Q45: x × (5mg/k). Q46: P₀ = 4 W, M = 12 kg, v = 3 m/s, distance 7x. Q48: 2 kg, radius 5 m, 200 N/m.
- 7 figures (Q39, 40, 42, 44, 45, 47, 48). Figure 48's description names B (top), C, D, A, the 5 m radius, the 7 m distance and the spring from the wall.
- Must NOT contain text from the right-edge sliver ("A soldier has to", "If the highest sp", "An elastic s").
- Metadata: JEE Prayas Module-1 | PHYSICS, page 248.

## 02-printed-rotated-motion-in-plane.jpg — printed, photographed sideways
Hard: needs rotation; 2 columns; multiple-correct options.
- Heading "MULTIPLE CORRECT TYPE QUESTIONS".
- Ball thrown down the incline: 25 m below the horizontal, maximum height 20 m, 75 m; options tan⁻¹(4/3), tan⁻¹(3/4), tan⁻¹(3/2), tan⁻¹(2/3).
- Ball rolled off a table at 4 m/s hits the ground after 0.4 s; options include height 0.8 m, 60° with the vertical, 1.6 m, vertical velocity 4 m/s.
- River 2 m/s, boat 3 m/s, ball 10 m/s at 60°; options include 5 m/s, 3 m/s, 0 m/s, 5√2 m/s.
- Shell: muzzle velocity 45 m s⁻¹, airplane 215 m s⁻¹.
- Football question options: cot α = cot θ + cot φ, tan α = tan θ − tan φ, cot α = cot θ − cot φ, tan α = tan θ + tan φ.
- Footer topic: Motion in a Plane.

## 03-printed-rotated-exercise1-p44.jpg — printed, sideways, 2 columns
- Headings: Exercise-1, TOPICWISE, POSITION, DISTANCE AND DISPLACEMENT, SPEED AND VELOCITY, CONSTANT ACCELERATION.
- Q1: 6 m north, 8 m east, 10 m vertically upwards; options 10√2 m, 10 m, 10/√2 m, 20 m.
- Q2: P(−4 m, −5 m, +8 m) to Q(7 m, −2 m, −3 m); options 3 m, √43 m, √251 m, √83 m.
- Q6: 30 km/hr and 50 km/hr; options 42.5, 40.0, 37.5, 35.0 km/hr.
- Q8: 2/5th and 3/5th; option (d) 5v₁v₂/(3v₁ + 2v₂).
- Q10: 20 s, first 10 s, next 10 s; options S₁ = S₂, S₂/2, S₂/3, S₂/4.
- Q11: (p² − p + 1)th second; options S₁ + S₂, S₁S₂, S₁ − S₂, S₁/S₂.
- Figures: Q3 (circle, O, A, B, R) and Q9 (t–s graph, semicircle-like curve).
- Must NOT contain the right-edge sliver (Q12–18 fragments). Page 44.

## 04-notebook-spread-functions.jpg — handwritten spread, 2 pages × 2 hand-ruled columns, dim light
Hard: spread; the writer's 5 looks like S; struck-out words; Hinglish; hand-drawn sin graphs with shading.
- Split into 2 pages. **[v1 fails?]**
- [eˣ]² + [eˣ + 1] − 3 = 0 → t² + t − 2 = 0 → (t + 2)(t − 1) = 0 → [eˣ] = 1 → 1 ≤ eˣ < 2 → 0 ≤ x < ln 2 → x ∈ [0, logₑ2).
- The struck-out text in the first line ("Satisfying[ ... ]" crossed out) is omitted.
- Hinglish kept as written, not translated: "yaha log le sakte h bcuz 1 se 2 ke bich eˣ is increasing function"; "Inequality me decreasing fⁿ lagane ya hatane par inequality sign reverse".
- Fractional part function: g(x) = {x} = x − [x]; 0 ≤ {x} < 1; {x} + {−x} = 0 if x ∈ I, 1 if x ∉ I; {x + n} = {x}.
- f(x) = 1, g(x) = sec²x − tan²x, D = R − (2n + 1)π/2.
- **5x, not Sx**: f(x) = √(log₂((5x − x²)/4)) and x ∈ [1, 4]. **[v1 fails?]** (this is what the handwriting dictionary is for)
- log base ½ version: x ∈ (0, 1] ∪ [4, 5).
- √(sin x)/√((8 − x)(x − 2)): x ∈ (2, π] ∪ [2π, 8).
- √(sin x) + √(16 − x²): x ∈ [−4, −π] ∪ [0, π].
- The sin-graph figures say where the shading is (using 2, π, 2π, 8 / −4, −π, 0, π) and mention 3.14 and 9.42 written on the axis.

## 05-notebook-spread-relations.jpg — handwritten spread with hand-drawn tables
- Split into 2 pages. **[v1 fails?]**
- Bell numbers: B₀ = 1, B₁ = 1, B₂ = 2, B₃ = 5; B_{n+1} = Σ_{r=0}^{n} ⁿC_r B_r (drawn in a cloud: bold or side-note).
- Cloud note: number of equivalence relations on a set = number of ways it can be partitioned into disjoint subsets.
- aRb if 2a + 3b is a multiple of 5; transitive line 2a + 3c = 5(k + k′ − b).
- A = {2, 3, 6, 7}, B = {4, 5, 6, 8}; (a₁, b₁) R (a₂, b₂) iff a₁ + a₂ = b₁ + b₂.
- Two Markdown tables, exactly: **[v1 fails?]**
  - A + A: row 2: 4 5 8 9; row 3: 5 6 9 10; row 6: 8 9 12 13; row 7: 9 10 13 14.
  - B + B: row 4: 8 9 10 12; row 5: 9 10 11 13; row 6: 10 11 12 14; row 8: 12 13 14 16.
- Common sums 8, 9, 10, 12, 13, 14; 2 + 8 + 6 + 3 + 4 + 2 ⇒ 25 elements (circled ⇒ bold). The ARITHMETIC section must not flag this (it adds up).
- True/false list: "R and S are transitive ⇒ R ∪ S is transitive: F", then four T lines (R ∩ S transitive; R ∪ S symmetric; R ∩ S reflexive; R ∩ S symmetric).
- Equivalence class of (1, −1) with "Circle" written as the answer.
- Faint erased pencil in the empty lower-left area is not transcribed. **[v1 fails?]**

## 06-notebook-rotated-city-test.jpg — handwritten, sideways, purple pen over erased pencil, arrow diagrams
- Rotated upright. Title "City test-01".
- R = {(1, 3), (2, 2), (3, 2)} and S = {(2, 1), (3, 2), (2, 3)}, "then RoS = ?".
- The arrow (mapping) diagrams are also written as explicit arrow lists. **[v1 fails?]**
- Second question: domain of 3/(4 − x²) + log₁₀(x³ − x); x³ − x > 0 appears; a sign chart with −2, 2 (and −1, 0, 1) is described as intervals with signs. **[v1 fails?]**
- Erased pencil under the purple writing is not transcribed. **[v1 fails?]**

## 07-slide-pw-jee-mains-2025.png — iPad screenshot of a lecture slide (dark background)
- Must NOT contain device or viewer UI: "4:16 PM", "Thu 19 Nov", "pw.live", "42", "/ 87", "84%". **[v1 fails?]**
- Heading: QUESTION [JEE Mains 2025 (4 April)].
- Full question: two sets A and B, three numbers in A.P. each, sums 36 and 36, products p and q, common differences d and D, D = d + 3, d > 0, (p + q)/(p − q) = 19/5, find p − q.
- Options (A) 540, (B) 450, (C) 600, (D) 630; **Ans.** A.

## 08-screenshot-notes-eudiometry.png — screenshot of a photo of handwritten notes, black + red ink
- Must NOT contain "7:30 PM", "Wed 21 Oct", "photo.jpeg", "2 of 3". **[v1 fails?]**
- First line is cut off at the top: "[cut off]" or omitted, not guessed.
- Eudiometer tube; purpose list (volume relationships, composition of gaseous mixture, molecular formula of gases, M.f of gaseous hydrocarbons).
- Red-ink heading "Various Reagents Used for absorbing diff. gases" is marked as red ink. **[v1 fails?]**
- O₃ → Turpentine oil; O₂ → alkaline pyrogallol; Cl₂, CO₂, SO₂ → alkali solⁿ (NaOH; KOH; Ca(OH)₂; HOCH₂CH₂NH₂ — cut at the edge); NH₃ → water; H₂O → CuSO₄, CaCl₂ (anhydrous) → no water molecule in its crystal structure; CO → "Ammonical" Cu₂Cl₂ (writer's spelling kept).
- Red-ink note with [Cu(NH₃)₂]Cl and "coordination complex".
- Hinglish: "alkali → woh base jo pani mein ghulkar OH⁻ deta hai i.e soluble base"; "CuO, Cu(OH)₂ base hai par pani mein nhi ghulte"; "Kuch K.B, jo gas ke Volume ka hisaab-kitab ekdum Saaf aur Unique bana dete hai".

## 09-screenshot-notes-cations-anions.png — screenshot; Devanagari inside English notes; red ink
- Must NOT contain the screenshot UI. **[v1 fails?]**
- Devanagari kept: "ous → छोटा, ic → बड़ा" (not transliterated, not translated).
- Red-ink lines (formal charge note, "Anions", "Cations" headings) marked as red ink. **[v1 fails?]**
- Cations: H⁺, Na⁺, Ca²⁺, K⁺, Mg²⁺, Ba²⁺, Al³⁺, Zn²⁺, NH₄⁺ → ammonium, Hg₂²⁺ → mercurous, Ag⁺, Cu⁺/Cu²⁺ → cuprous, cupric, Fe²⁺/Fe³⁺ → ferrous, ferric, Hg⁺/Hg²⁺ → mercurous, mercuric, Pb²⁺/Pb⁴⁺ → plumbous/plumbic.
- Anions in two columns, all with correct charges, e.g. Nitride (N³⁻), Dichromate (Cr₂O₇²⁻), Permanganate (MnO₄⁻), Thiosulphate (S₂O₃²⁻), Oxalate (C₂O₄²⁻), Acetate (CH₃COO⁻), Oxide (O²⁻). Writer's spelling "Flouride" kept.
- Hinglish: "Aqueous State: pani ke andar ions ko dalne par pani ke molecules ions ko gher lete hai (i.e hydration)".

## 10-screenshot-notes-list-of-ions.png — screenshot; 3 columns; struck-out words; neighbouring page in the margin
- Must NOT contain the margin fragments of the previous page ("−1/2", "−1/3", "+1/2", "3CO₂") nor the screenshot UI. **[v1 fails?]**
- "(8) Sum of all charges of all elements in an ion is equal to the charge on that ion." with the struck-out words omitted.
- Three columns in order (left, middle, right). Includes NC⁻ isocyanide, ClO₄⁻ perchlorate, ClO₃⁻ chlorate, ClO₂⁻ chlorite, ClO⁻ hypochlorite, Cr₂O₇²⁻ dichromate, PO₄³⁻ phosphate, Hg₂²⁺ Mercurous, Hg²⁺ Mercuric.
- Writer's spelling kept: "Stennous", "Stennic" (for Sn²⁺, Sn⁴⁺; the writer's Sn looks like "Sa": the formula should still read Sn).

## 11-textbook-spread-ionic-equilibrium-p158-159.jpg — colourful printed spread, 4 columns, callouts and stickers
- Split into 2 pages (158 and 159). Must NOT contain the other book at the top ("PHYSICS", "Theory with solved exam…"). **[v1 fails?]**
- "Khoobsurat Baat" boxes are blockquotes titled **Khoobsurat Baat**. **[v1 fails?]**
- Sticker captions kept as *(sticker: …)*: "Is scale ko halke mei mat lena, samjhe", "in formulae ko baithalo dimag ke kone mei, samjhe", "is effect ko galti se bhi ignore mat kar dena", "bht badhiya sawaal hai". Cartoon faces are not described. **[v1 fails?]**
- pH scale (coloured dots, acidic / neutral / alkaline, "<7" and ">7") is a figure.
- [H⁺] = 10⁻⁶ M, pH = −log 10⁻⁶ = 6. Kw = 10⁻¹⁶ example ⇒ [H⁺] = 10⁻⁸ M, pH = 8 (Neutral).
- Q7 options (A) pH = 7 Neutral point … (D) pH = 7 is basic point; Sol. (D) Kw > 10⁻¹⁴. Q10 has options (A)–(F); Sol. (B), (E), (F).
- Q11: 10⁻⁴ M, 10⁻⁵ M, 10⁻⁶ M HCl → pH 4, 5, 6, with [H⁺]total = [H⁺]acid + [H⁺]H₂O lines.
- COMMON-ION EFFECT; CaCO₃(s) ⇌ Ca²⁺(aq) + CO₃²⁻(aq).
- Q12 answer (B); Q13 answer (a) < (b) < (c) < (d).
- Metadata: Chemistry, Ionic Equilibrium, pages 158 and 159.

## 12-textbook-spread-nlm-hindi-p77.jpg — printed spread, Hindi + English, teacher photos, a finger covering text
- Devanagari kept: "जिस जगह tension पूछी है देखो उसके नीचे total कितना mass है।", "Mall वाली रस्सी अबे मतलब mass वाली रस्सी", "EQUILIBRIUM वाले सवाल".
- Teacher photos are not described. **[v1 fails?]**
- Text under the finger at the bottom is marked [dhaka hua], not guessed. Left-edge cut text marked [cut off]. **[v1 fails?]**
- T_C = 100 N, T_B = (10 + 10)g = 200 N, T_A = 300 N; second figure: T_A = 150, T_B = 200, T_C = 250, T_D = T_E = T_F = 350.
- Body in equilibrium: 6 kg, F = 80 N; T sin θ = 80, T cos θ = 60, tan θ = 80/60 = 4/3, θ = 53, T = 100; T = √(F² + (mg)²).
- Lami's theorem: F₁/sin θ₁ = F₂/sin θ₂ = F₃/sin θ₃; 80/sin(180 − θ) = T/sin 90 = 60/sin(90 + θ).
- Sphere 10 kg between inclines at 60° and 30°: N₁ cos 30 = N₂ cos 60; N₂ sin 60 + N₁ sin 30 = mg = 100.
- Weighing machine: F = 250 N on 15 kg, N = 250 + 150 = 400 N; options 25 kg, 20 kg, 40 kg, 50 kg.
- Strings at B and D: 30°, 37°, 45°, 100 N, 350 N; T₁ sin 45° − T₂ sin 37° = 0; T₁ cos 45° + T₂ cos 37° = 350; T₁ = 150√2 N, T₂ = 250 N.
- Footer: Newton's Laws of Motion & Friction, page 77.
