# PRD — Curved text (text laid along an arc)

**Status:** decisions recorded (2026-12-17 and 2026-12-19), step 0 spike done (section 16), build not started. First written 2026-12-15, second CTO review 2026-12-16. For **any layout where a customer can add text**, not only stamps (section 2A). Written after PR #495; re-checked and updated 2026-12-17 against `main` at `b94fd07` (after PR #506: side swaps fixed in #504, frame captions removed in #505/#506).
**Owner:** Kannan. **Phase:** 2 of vector output (phase 1 is `services/vector_print.py`, PR #495).
**How to read the evidence tags:** **[read]** = verified by reading the code at the cited `path:line`. **[inferred]** = my reasoning, not checked in code or in a browser. **[not checked]** = I could not look; what would settle it is said.

---

## 0. Owner's decisions (all six answered; 2026-12-19 decisions below)

The owner answered all six on 2026-12-17, going with the recommendations; Q3 and Q6 were updated on 2026-12-19 (see those rows). The trade-off column is kept so the reason is on record. Work on the build has not started.

| # | Question | Decision | Trade-off |
|---|---|---|---|
| Q1 | **Which scripts work on a curve?** English (Latin) only first, or Indian scripts too? | **Decided: Latin only in the first release**; a curved text with an Indian-script letter is refused with a clear message. Indian scripts later; step 0 also draws one Hindi and one Tamil word on a ring to inform that. | Latin-only is small and testable against the real stamp. Indian scripts need the letters placed as joined clusters (conjuncts, reordered vowel signs), which is a separate piece of work in each renderer (section 6.4). Stamps for Hindi-speaking customers wait. |
| Q2 | **Ready-made round-stamp templates?** | **Decided: not in the first release.** | Without them, the customer builds the ring from scratch. Making 2 or 3 templates with ops can follow once the editor control exists. |
| Q3 | **Minimum text size** on a curve (and for vector prints in general). | **Decided (owner, 2026-12-19): warn, do not block, below 9 pt** (about 37.5 px at 300 DPI; 9 pt is about 3.2 mm of font size; about 2.3 mm of capital height (estimated, not measured from the font; for information only)). A printed test ring is the suggested check. See "What the size number means" below. | A warning can be ignored and give a bad stamp. |
| Q4 | **Curved text is to be used on any layout. Is it offered everywhere at once, and is there a per-layout off/on tick?** | **Decided: one global setting, `off` then `vector` (layouts marked for vector PDF output) then `all`. No per-layout tick.** | Simple, and nobody has to tick layouts one by one. But photo layouts, calendars and books all get the button the day it goes to `all`, so each kind must be tested first. A per-layout tick gives finer control, but calendar and book editors have no "Print file" box to hold it, so it would have to be built there too. |
| Q5 | **How does it relate to template decoration and `lib/overlay-geometry.ts` / `lib/overlay-text.ts`?** | **Decided: its own overlay type (`arcText`) with its own helper file** (section 5). | A separate type costs a few more code places to touch (listed in section 7) but means an older program never mistakes it for plain text. |
| Q6 | **Editor control design.** | **Decided (owner, 2026-12-19): curved text is its own "Curve" section in the Text ("add text") tab.** The presets Top arc, Bottom arc and Full ring were agreed by the owner in reply to the presets picture (2026-12-19). On 2026-12-19 the owner also decided the Full ring defaults: it starts at the top, centred; long text is shrunk to fit the ring; the sliders are Radius, Letter spacing and Position on ring. | A preset-first design is simple for a non-technical customer; a free "drag the arc" design is much harder to make behave the same in print. |

**What the size number means** (owner's question: is the size shown in the editor the size printed?). **[read]** The number is the letter size in **pixels of the print file at the layout's DPI** (300 unless ops set it higher), used unscaled (`CanvasEditorSidebar.tsx` size field; `overlay_renderer.py:265`; the PDF converts it through the layout's millimetres, `vector_print.py:586-590`). So it is true to print, but it is **not** a point size or millimetres: at 300 DPI, 300 pixels is one inch, so 24 is about 2 mm of letter box (capitals about 1.5 mm), and 8, the smallest the size box allows, is about 0.7 mm (dragging a corner can go smaller). The screen is zoomed, so on-screen size is not real size. At 600 DPI the same number prints half as large. The mm figures assume a PDF printed at 100%; **[not checked]** on paper. **Decided (owner, 2026-12-19):** the minimum-size warning is set in points of font size, 9 pt (37.5 px at 300 DPI); the capital height is about 2.3 mm (estimated), for information only.

**Why Indian scripts come later** (Q1). (1) Letters join and reorder: in कि the vowel sign is drawn before the consonant, and some consonants fuse, so the ring must be placed group by group, not character by character, identically in three engines. (2) Hindi, Bengali and Punjabi hang from a top line that runs along the whole word; turning each group separately breaks that line into steps **[inferred]**. Tamil has no top line and may be easier **[inferred]**. Nothing here is tried.

**Reading note:** sections 5 to 13 are written on these answers. Where they still say "recommendation" or "(Proposal.)" about something not in the table above (for example the handles in 6.5 or R17), that detail is still open. Also open, with their recommendations: where the browser gets the kerned widths (section 15), how to honour the date-grid rule on calendars (R19: A or B), the tolerance numbers (R3, 6.2) and the R12 numbers (step 4); list in section 16.

Two things I am **not** asking, but you should know: (a) I could not query the production database (the read was refused by the permission system), so I do not know how many vector layouts exist or their real canvas sizes; the test values in section 12 are illustrative. (b) The Fabric copy I could read is 7.2.0 (section 16 ran 7.4.0), but the lockfile says 7.4.0 (section 4).

---

## 1. One-page summary

**The problem.** A customer cannot put text on a curve on any layout today; the clearest case is the round rubber stamp, which cannot be made at all. A round stamp has text running around the rim (a top arc and a bottom arc), a centre logo or lines, and straight text lines. The editor has only straight text (`Textbox`), so the ring text cannot be made. The sample (`stamp1.png`: "SUPREMO TEXTILE LTD." on the top arc reading clockwise, "www.supremo.web" on the bottom arc reading left to right with the letter tops pointing at the centre, straight address lines, a small logo) shows exactly this.

**The proposal.** Add a new kind of text layer, "arc text": one line of text placed letter by letter on a circle, with a centre, a radius, a position on the ring, a size and a letter spacing. It must look the same in four places: the live editor, the card thumbnail, the raster print file, and the vector PDF for stamps.

**Why it is risky, in one sentence.** Each of the four places measures letters with a different engine (the browser, Pillow/FreeType, HarfBuzz), so on a curve a tiny width error becomes a visible angle error, and the program on the server that prints the file may be older than the program in the browser.

**Biggest design choices (1 and 3 decided in section 0; 2 open for review; kerned spacing and per-letter placement decided 2026-12-19, see 6.1):**
1. **A new overlay type, not a new field on text.** An older worker that meets an unknown *field* on a text overlay silently prints straight text (section 5.2, **[read]**). An unknown *type* is at least not mistaken for text. Even so, the raster print only logs and skips an unknown type, so the real protection is deploy order plus a switch (sections 5.3 and 10).
2. **One placement rule, written once and tested four times.** Each letter is centred on its own advance width and turned to the circle's tangent, baseline on the circle (this is also what Fabric does, section 4), using the font's kerned advances from HarfBuzz (6.1, item 4). Pinned by one fixture file read by the TypeScript and Python tests, the same way `calendar-grid.json` and `shape-catalog.json` are.
3. **Latin first** (Q1), **warn not block** on size (Q3), **off by default behind one switch, then layouts marked for vector PDF output, then every layout** (Q4, section 10).

**Size:** a medium-to-large change, spread over about six steps (section 13). The core risk is front-loaded: step 0 is a small spike that measures how far the three engines disagree before anything else is built.

---

## 2. Problem, goal, scope

**Who is affected.**
- **Customer** (on any layout, vector PDF layouts first): wants text around a ring and cannot make it.
- **Ops** (layout authors): want to put a ring of text on a layout or template, and need it to print identically in every renderer.
- **Stamp operator** (the person who makes the rubber from the PDF): needs a true vector outline of every letter, in black, on the arc the customer saw. A wrong angle or overlapping letters means a rejected or bad stamp.

**Goal.** A customer can build a round stamp end to end (ring text top and bottom, straight lines, a logo) and the PDF the operator receives matches the screen.

**Out of scope for this PRD** (and not decided here): text on an arbitrary freehand path; text on a path that is not a circle arc; right-to-left scripts (Arabic, Hebrew; already unsupported, `services/text_coverage.py` keeps them unprintable per CLAUDE.md "Indian scripts print" section **[read]**); mirroring (operator does it, CLAUDE.md "Vector print layouts" **[read]**); several lines of text on one arc (multi-line, section 8); colour work beyond black ink; a ring drawing tool (the ring itself is an ordinary shape overlay).

---

## 2A. Where curved text works, by layout kind

A curved text is a layer on **one card** (one printed sheet as the customer sees it), like straight text. So it works wherever there is a card to open in the canvas editor. In the editor code, "Add New Text" is not switched off for calendars, books or vector layouts (`CanvasEditorSidebar.tsx`, the "Add New Text" button, `:1066-1082`; only the background tab is hidden on see-through and vector layouts, `:355-357`) **[read]**.

| Layout kind | Text today? | Curved text, and what to watch |
|---|---|---|
| Generic, one print area | Yes, once a photo is added (no card before that) | **Covered.** |
| Generic, many print areas | Yes | **Covered.** The ring sits on the whole sheet, not inside one print area. With several cards, the customer adds it to each card (there is no "copy to all cards" for their own text). Default position: see R16. **[inferred]** |
| Front/back, magnet sets, sides of different sizes | Yes, per side | **Covered, with one new code path to teach.** Each side has its own cards. Sides of the same shape swap whole cards, ring included. Sides of different shapes lay the photos out again and carry each card's text, pictures and colours across, and keep the photo's turn, Fit/Cover and blur (`cardForSide`, `side-cards.ts:89-110`; `useCardActions.ts` swap branch; PR #504). On a page of another shape, anything that is not straight text has its width and height rescaled (`keepShape`, `side-cards.ts:69-76`); **a ring has neither, so without its own branch there its size becomes not-a-number** (section 7). Such a swap is refused while a card waits for a photo. Two-sided **vector** layouts whose sides differ used to lose typed text on a swap; fixed in PR #508 (merged 2026-12-17), which moves the typed items across. |
| Calendar month pages | Yes, on a photo card, not on a month page | **Covered, but never on the date grid (R19, owner decision 2026-12-17). Under option B (recommended) not offered on month pages at all; the rest of this row describes what option A has to handle.** Month *i* prints photo card *(i mod N)* **including its text** (`engine.py:1424-1425`) **[read]**, so one ring repeats on every month that reuses that card. The card shows this (the repeat card is a faded copy of the first) **[read]**. The date grid prints **over** text (`engine.py:890-960`, text is drawn, then the grid) **[read]**. The page card draws the grid on top too, but the **canvas editor, where the ring is placed, does not draw the grid at all** (no calendar drawing in `FabricEditor.tsx`) **[read]**, so the customer can place a ring under it without seeing. |
| Calendar whole-year poster | Yes (one photo card) | **Covered, never on a date grid (R19); under option B not offered here.** Only the first card's text reaches the single sheet; the grids print over text **[read]** (same branch, one surface takes card 0). |
| Calendar cover sheets | Yes, once the cover has a photo | **Covered**, no repeat. The one calendar mask, when set to print, lies over text. **[read]** z-order / **[inferred]** for covers. |
| Book cover and inner pages | Yes, per page with a photo | **Covered.** Customer text is **not** moved by the gutter shift; only the layout's own built-in items are (`book_layout.py:470-476`) **[read]**. A back cover with no print area has no card, so no text. **[inferred]** |
| Book "page overrides" / calendar per-month overrides / text built into a layout file | No editor control; raw layout file only | **Not covered.** These print, but I found no preview of them in the customer editor **[inferred]**, and the book gutter shift assumes a left edge and a width (`book_layout.py:220-232`) **[read]**, so a ring (centre, no width or radius) could be moved up to half the gutter past the page edge. Recommendation: refuse the new type in layout files at save. |
| Vector PDF layouts, one or more sides | Yes, on a blank card, no photo | **Covered** (PDF outlines). Calendars and books cannot be vector (`layout_admin.py:432`) **[read]**. |
| Dashboard print sheet (imposition) | Same cards | **Covered only if the browser drawing is right:** this file is drawn by the browser (`useImposition.ts:302` renders with `isExport`), not by the server, so here the thumbnail renderer **is** the print **[read]**. Test it (section 12). **Existing gaps, not part of this feature's decisions:** the Imposition button is offered for vector PDF layouts too (`dialogs/DownloadOptionsDialog.tsx:112-122`, no check), where the sheet is a coloured browser picture and not the black vector PDF; and on a product with several sides every card is drawn on the open side's layout (no `layoutOverride` at `:302`) **[read, not run]**. |
| See-through (transparent) background | Yes | **Covered**, R7. |
| Blurred bleed / canvas wrap | Yes | **Covered.** Text is drawn over the wrap ring, so letters outside the print area go round the side of the canvas. Warn, R17. **[inferred]** |
| "Bleed area" print file | Yes | **Covered.** Anything outside the bleed area shows on screen and preview but is cut from the print, as straight text is (`vector_print.py:649` and the raster crop) **[read]**. A ring is big, so warn, R17. |
| Frame picture | Yes | **Covered.** The picture is preview only; it can hide letters on screen that will print (or show a ring that sits on the frame and is then cut off). **[inferred]** |
| Turned (landscape/portrait) layout | Yes | **Covered.** Customer text is added after the turn; templates are offered only in the way they face. A layout with built-in text never turns (`layout_orientation.py:84-85`) **[read]**. |
| Shared templates (same window box) | Generic and vector layouts only; **never calendars or books** (`api/views/templates.py:61`) **[read]** | **Covered**, R14, R15. **Trap:** one template is shared onto other layouts of the same window box, so a ring made on a vector layout can turn up on a photo layout; see section 10 for what the switch must then do. |
| Old-design import | Imports straight text only (`online-canvas-import.ts:335`) **[read]** | **Not covered.** If the old tool had curved text, it would arrive straight; whether it has any is **[not checked]** (needs a real export with curved text). |
| Raster PDF export | Yes | **Covered** by the raster print: same pixels in a PDF page. **[inferred]** |
| Dashboard and embed | Same editor | **Covered.** |
| Saved design, restore, reorder | Text is saved with the design | **Covered except:** a typed-only stamp (no photo) cannot be reordered today, and a restore that falls back to "photos only" drops all text (CLAUDE.md "Vector print layouts", "Restoring a design") **[read]**. A design restored onto a layout whose shape changed may have a ring running off the sheet. |
| Phone canvas editor | Yes | **Covered**, R18. **[not checked]** on a device. |
| Very small / very large / very wide canvases | Yes | **Covered** only with R16: a radius measured as a share of the width runs off the top and bottom of a wide sheet (a mug). |
| Direct partner API | No customer text at all **[inferred]** | **Not applicable.** |

---

## 3. What already exists (overlap check)

| What | Where | Status for this work |
|---|---|---|
| Fabric 7 text on a path (`Text.path`, `pathSide`, `pathStartOffset`, `pathAlign`) | Fabric package, `src/shapes/Text/Text.ts:319-335` (read in the 7.2.0 copy in the main checkout) **[read]** | **Partial, but not its layout.** The browser renderers keep a `FabricText` (and may need a path set, 6.3) but place each letter themselves (6.1); its own path layout misses the tolerance (section 16). Limits in section 4. |
| The straight-text layout functions `wrap_text`, `layout_text` | `backend/django/services/overlay_renderer.py:159-253` **[read]** | **Intentional parallel / not reusable** — they lay out lines in a box. An arc has no box and no wrapping. The font loading, `printable_text` and size caps around them *are* reused. |
| Per-glyph vector outlines with HarfBuzz and a transform per glyph | `services/vector_print.py:240-297` (`_Font.shape`, `_text`: `TransformPen` per glyph with `turn.translate(...).scale(...)`) **[read]** | **Partial — extend.** Arc text is the same loop with a different per-glyph transform. This is the cheapest of the four. |
| Raster text drawing and turning a strip | `overlay_renderer.py:259-328` (`_draw_text`, strip + `_composite_rotated`) **[read]** | **Partial — extend.** Arc text draws each letter to a small strip and turns it with the existing `_composite_rotated`. |
| Moving overlays between layouts | `lib/layout-template.ts` `placeOverlay` (`editor/layout/[name]/layout-template.ts:185-210`) **[read]** | **Must be extended** (section 7): an unknown type falls into the generic branch and gets `width`/`height` set from fields it does not have. |
| Overlay checks | `vector_print.py:163-214` (`check_overlays`, `inks_something`), `services/template_decoration.py:80-100` (`_check_overlay`), `api/validators.py:134-170` (`_check_overlays`) **[read]** | **Must be extended** (section 7). |
| Parity-fixture pattern | `storage/parity-fixtures/*.json` (e.g. `shape-catalog.json`, `frame-corner.json`) **[read, listing]** | **Reuse the pattern** for a new `arc-text.json`. |
| Group moves | `editor/layout/[name]/group-selection.ts:73-82` (`shiftOverlays` changes only `x` and `y`) **[read]** | **Reuse unchanged** if the arc's `x`,`y` are the circle's centre (section 5.1). |
| Unprintable-text handling | `useUnprintableText.ts`, `services/text_coverage.py` | **Must be extended** to the new type (it filters overlays by what it recognises; `useUnprintableText.ts:23,136,148` select `type === 'text'` **[read]**). |

No existing code lays text along a circle in any of the four places. **[read]** — I searched `overlay_renderer.py`, `vector_print.py`, `fabric-renderer.ts`, `FabricEditor.tsx` for `path`/`arc`/`curve`; the only `path` hits are shape SVG paths.

---

## 4. What Fabric 7 offers (verified from its source)

Read in `frontend/nextjs/node_modules/fabric` of a checkout that had it installed, as **version 7.2.0**, while `package.json` asks for `^7.4.0` and `pnpm-lock.yaml` pins `fabric@7.4.0` **[read]**. The step 0 spike (section 16) ran 7.4.0 in Chromium, but the code reading below was not re-checked against it: do that before relying on it (a diff of `Text.ts` between the two would settle it).

| Question | Finding |
|---|---|
| Is there text on a path? | Yes. `FabricText` has `path?: Path`, `pathStartOffset`, `pathSide` (`'left'|'right'`), `pathAlign` (`baseline|center|ascender|descender`) (`Text.ts:295-335`). The docs call it **BETA** and say **"SVG import/export is not yet supported"** (`Text.ts:283`). |
| Does it wrap? | **No.** `Textbox.ts` contains no `path` handling at all (grep: zero hits), and on a path `initDimensions` sets `width/height` to the path's own box (`Text.ts:479-481`). So arc text must be a plain `FabricText`, not the `Textbox` the editor uses for text today. |
| How is each letter placed? | Per grapheme: the letter's *centre of advance* is put on the path at `position + kernedWidth/2`, and turned by the path's tangent (`_setGraphemeOnPath`, `Text.ts:960-969`). Baseline sits on the path (default `pathAlign: 'baseline'`). |
| Which widths does it use? | `kernedWidth` from `_measureChar`, i.e. the **browser's own text measurement**, plus `charSpacing`. This is the drift source (section 6.2). |
| Alignment on the path | Only left / centre / right; "justify" is a todo (`Text.ts:929`). Alignment is worked out from the full path length, so a path longer than the text is aligned within it. |
| Direction | `pathSide: 'right'` reverses traversal and turns letters by 180 degrees (`Text.ts:892, 931, 968`). I found no clear statement of which side of a clockwise circle is "outside"; **[inferred]**: with a clockwise path starting at the top and `pathSide: 'left'`, letter tops point outward; a counter-clockwise path gives tops inward. Needs a 10-minute browser test. |
| Past the end | If the position runs past the path length it wraps round (`positionInPath %= totalPathLength`, `Text.ts:939`), so a too-long text overlaps itself silently. |
| Serialisation | `toObject` includes `path` (`Text.ts:1775`). The editor does **not** serialise Fabric objects (it saves its own overlay objects), so this matters little; see the undo rule in CLAUDE.md "Undo and redo hand the editor a design" **[read]**. |
| Editing | **[not checked]** whether `IText`/in-canvas typing works on a path. The editor's text boxes are edited on the canvas today. Recommendation: do not offer on-canvas typing for arc text; edit in the sidebar (Q6). |
| Selection box | The object's width/height are the **path's** box. For a full-circle path the box is the circle's square and its centre is the circle's centre; for a partial arc the box centre is not the circle's centre. See section 6.5. |

**Verdict:** Fabric's feature is enough to *draw* arc text in both browser renderers, but it is BETA, uses the browser's measurement, and cannot be the source of truth. The print must follow a rule we write down and test, not "whatever Fabric did".

---

## 5. Data shape and compatibility

### 5.1 Proposed shape (recommendation)

A new overlay, alongside `text | shape | image`:

```
{ "type": "arcText",
  "id": ..., "templateId"?, "templateEdited"?,        // as text overlays carry today
  "text": "SUPREMO TEXTILE LTD.",
  "x": 50, "y": 50,                // the CIRCLE'S CENTRE, % of canvas (so group moves just shift x,y)
  "radius": 38,                    // % of canvas WIDTH, to the BASELINE (so the ring is a true circle). DEFAULTS and limits must come from the SHORTER side (R16)
  "centerAngle": 0,                // degrees; 0 = top, clockwise positive; where the middle of the text sits
  "reading": "cw",                 // "cw": reads clockwise, letter tops point outward (top arc)
                                   // "ccw": reads counter-clockwise, tops point inward (bottom arc, as in the sample)
  "letterSpacing": 0,              // em fraction; negative allowed down to a floor
  "fontSize": 40, "fontFamily": "Inter", "fontWeight": 400, "color": "#000000" }
```

Notes on the choices:
- **Centre, not corner.** `x`,`y` is the circle centre, so `shiftOverlays` (changes only x and y, `group-selection.ts:73-82` **[read]**) moves a whole ring correctly with no change to that file.
- **No `rotation` field.** `centerAngle` *is* the rotation. Two ways to turn one thing would disagree.
- **Radius as % of canvas width**, converted by the same `sizeX` as other widths in `placeOverlay`; font size in print px, like text (`types.ts:26-43` comments **[read]**), scaled by `pxScale`.
- **Baseline on the circle** (Fabric's default, `pathAlign: 'baseline'`). A designer who wants letters centred on the ring line adds half the cap height; the editor can offer that later.
- **Why `reading` instead of `pathSide`**: the owner-facing idea is "top arc / bottom arc". Both are the same placement rule walked the other way (6.1); we do not use Fabric's `pathSide`, and the owner never sees it.
- **Not justified to an arc span** in the first release (centred, with letter spacing). Stamp makers often spread text to fill an arc; that needs a `spanDegrees` field and is a follow-up, not decided here.

### 5.2 What an older program does with new data — what the code does today

- **A new field on an existing text overlay** (for example `curve`): `_draw_text` reads only the keys it knows (`text, fontSize, color, fontFamily, fontWeight, x, y, width, textAlign, rotation`, plus the engine's own `_shaped`) and ignores the rest (`overlay_renderer.py:259-328`) **[read]**. `check_overlays` checks types and the values of the fields it knows, and ignores unknown fields (`vector_print.py:163-189`) **[read]**. So an old worker **silently prints straight text in the wrong place**, which is the worst outcome. This is why I recommend against a field on text.
- **A new `type`:**
  - Raster print: `render_overlays` hits the `else` branch, logs `Unknown overlay type — skipping`, and carries on (`overlay_renderer.py:111-117`) **[read, re-checked in review]**. The text is **silently missing** from an ordinary print file. Better than wrong text, still silent.
  - Vector print: `check_overlays` (run at the submit by `api/views/render.py:36-44` **[read]**, and again in the worker by `render_vector_pdf`, `vector_print.py:636` and `:647`, **[read, added in review]**, so an OLD vector worker also refuses loudly) raises "Unknown item in this design." → the order is refused with a 400 **before** anything is stored. This is loud, which is what we want. But it only protects us if the *web server* is the new code; an old web server with a new editor is the problem case (below).
  - Template save: `_check_overlay` raises "type must be text, shape or image" (`template_decoration.py:85`) **[read]**, so an old server refuses to save a template that contains it. Loud, good.
  - **Raster layouts are not checked at the submit at all today**: `_refuse_vector_design` runs only for vector layouts (`render.py:31-48`, called at `:750`), so a raster submit carrying an unknown type reaches the worker. **[read, added in review]**
  - Job already queued: a render uses the job's own snapshot (`render_state` on the job, CLAUDE.md "Ownership contract" **[read]**), so a job queued before a worker upgrade is read by whichever worker picks it up.
- **The two programs that can be out of step.** `deploy.sh` rebuilds and swaps backend and workers separately (`./deploy.sh [frontend|backend|workers|both]`, CLAUDE.md "Deployment" **[read]**), and the memory note "stale celery worker image" records that the worker is a separate image. So the web server, the worker and the browser editor can each be on a different version for a while.

### 5.3 Recommendation on version safety (do both)

1. **A new type** (above), so no older code mistakes it for plain text.
2. **Fail loudly in the raster print too, for workers built after this change.** Changing the `else` branch of `render_overlays` to `raise` is **not enough**: that function wraps each overlay in `except Exception` (`overlay_renderer.py:118-123`, only `FontUnavailable` is re-raised) and the engine wraps the whole call in another `except Exception: ... continuing without overlays` (`layout_engine/engine.py:890-900`, again only `FontUnavailable` re-raised) **[read, added in review]**. A plain raise would be swallowed twice and the file would still print without the text. It needs a dedicated exception class that is (a) re-raised in both places, and (b) caught in `render_canvas_task` beside `LayoutHasNoFrames` (`api/tasks.py:636`) so the job fails at once without retry. **That holds for plain generic and vector layouts only.** For calendars and books the engine wraps any error in `RuntimeError("Render failed on …")` (`layout_engine/engine.py:1304`, `:1469`, `:1591`) **[read]**, so the catch beside `LayoutHasNoFrames` never matches and the job **retries three times before it fails**: still loud, but slower, and the retries re-render everything. Either re-raise the dedicated error unwrapped at those three places or accept the retries. This does **not** help a worker that is already old when this ships (nothing can; section 10 deploy order is the protection), it only protects against *later* new types.
   **Does anything rely on skipping today? Not found, not proven.** The editor's `Overlay` union has only text/shape/image (`types.ts:82-85`), the template validator allows only those (`template_decoration.py:83`), and the vector path already refuses anything else. But a generic layout's own `overlays` are **not** type-checked at save (`api/validators.py:134-170` ignores `type` and runs only for calendars and books), so a stored layout or template carrying a stray type would start failing real orders. **Before shipping the tightening, scan every stored `LayoutCatalogue.definition` (layout, surface, calendar, book and cover overlays) and `LayoutTemplate.decoration` for overlay types outside text/shape/image [not checked: no access in this review].** Cheaper alternative with the same protection for the new type: raise only for the named new type `arcText` when this code cannot draw it, and leave the skip for everything else. (Not "when the switch is off": that would fail saved and queued orders, section 10.)
   **The same two catches also swallow a fault inside the new drawing code** (a missing radius, a bad number, a memory error on one letter): the print would go out without the ring and report success **[read]** (`overlay_renderer.py:118-123`, `engine.py:890-900`). So **any** failure to draw an `arcText` must raise the same dedicated error, not only an unknown type (R9).
3. **A refusal at the submit for the web server**, not only the worker: the submit refuses bad overlays for vector layouts only (`check_overlays`); add a check for raster layouts too (new code path in `api/views/render.py`; today raster submits check no overlay at all), so a stale browser tab cannot submit a design the server will not draw. The same gap applies to R10's caps: they exist only in `check_overlays`, so on raster layouts (Q4) there are no text caps today.

Existing designs are unaffected: they contain no `arcText`, and a design is only changed when a customer adds one. **[inferred]** — nothing rewrites saved overlays.

---

## 6. How it behaves in each place, and where they can drift

### 6.1 The one rule (to be written once, tested everywhere)

*Plain version:* the aim is that the letters on the screen and in the printed file sit in the same places. "Kerning" is the small adjustment a font makes to a letter pair ("AV" sits closer than "AA"). "Per-letter placement" means the browser draws each letter at its own spot on the ring. The screen does not yet match the print: the browser misses by 0.5 to 3.6 px per letter, and the print does not kern yet. Section 16 has the measurements.

For a text of graphemes `g1..gn` with advances `a1..an` (font units scaled to print px) and extra spacing `s = letterSpacing × fontSize`:
1. Total length `L = Σ(ai + s)` (minus the trailing `s`).
2. The text is centred on the angle `centerAngle`: the start is `centerAngle − L/(2·radius)` for `cw` and `centerAngle + L/(2·radius)` for `ccw` (formulas in step 3).
3. Each grapheme's **advance midpoint** sits at distance `s_i = Σ_{j<i}(aj+s) + ai/2` from the start of the text (`s_i` starts from zero; the centring is only in the angle formulas, so nothing is counted twice). Its position is `centre + radius·(sin θ, −cos θ)` and its **baseline** is on the circle. Two cases: **`cw` (top arc):** `θ_i = centerAngle − L/(2·radius) + s_i/radius`, the letter is turned clockwise by `θ_i`, tops point outward. **`ccw` (bottom arc):** the angle *decreases* along the text: `θ_i = centerAngle + L/(2·radius) − s_i/radius`; each letter is turned by `θ_i + 180°` so its top points at the centre, and the text still reads left to right. Nothing is mirrored (no letter is flipped); only the walking direction and the turn change **[inferred]**; the fixture's `ccw` cases settle it.
4. **Decided (owner, 2026-12-19): kerned advances, from HarfBuzz** (revised 2026-12-17 after the step-0 spike, section 16; it replaces the earlier "no kerning" proposal). Each letter uses its HarfBuzz kerned advance plus `s`. Measured: Fabric 7.4's kerned totals equal HarfBuzz's kerned totals to 0.00 px in all 18 cases, so the browser and the vector PDF already agree with HarfBuzz kerning on kerned totals. Dropping kerning would have made the browser disagree with the rule, since Fabric always kerns (`_measureChar`, `kernedWidth` = measureText(pair) − measureText(prev)). Pillow's basic layout does not kern, so the raster arc path must place letters from HarfBuzz positions (see 6.2, Advance widths).

Fabric does its own arc layout (`_measureLine` from `index.mjs:15719`, `_setGraphemeOnPath` at `15773`, dist 7.4.0, **[read]**): each grapheme's centre is at its kerned width's midpoint along the path, and its kerned width is measureText(prev+cur) minus measureText(prev) (`15670`, `15686`). **Cause of the per-letter residual, matched numerically on two fonts, one string (2026-12-19; the live editor build was not run):** Fabric attaches each letter pair's kern to the second letter, HarfBuzz to the first. Predicted offsets from this rule match the measured Fabric offsets within 0.1 px in both test fonts (the rule was tested on two fonts and one string; it is not yet shown for other text) (`docs/spikes/curved-text/kern_cause.py` and `kern_cause.out`, section 16). Per-letter browser placement would remove this error, but it is untested. The browser could be fed the rule's advances only by a different formula, which this change does not test. The spike showed the totals agree with the rule, but the per-letter positions do not: max position error 0.5 to 3.6 px, max angle error 0.13 to 0.87 degrees (section 16). **Decided (owner, 2026-12-19), as the way kerning is done on a ring; the spike did not test this placement, so it is untested in code:** the browser renderers place each grapheme themselves on the rule's arc positions inside one Fabric object per overlay (below), and do not rely on Fabric's path layout. Setting `charSpacing` cannot fix a per-letter error.

**How the browser does it (shown to work in a spike, Chromium only, section 16, 2026-12-20; not yet built in product code).** It stays **one Fabric object per overlay**, not one per letter: the editor assumes one object per overlay (`lib/fabric-selection.ts:26` looks it up by `__overlayIdx`; layer order at `FabricEditor.tsx:~1358`; read-back after a gesture at `:~1591`) **[read]**. The Fabric subclass run was Chromium only; the later kerned-width test (section 16, end) added real Chrome and the iOS simulator's Safari for the widths, not for the subclass. The reproduction used **one `FabricText` subclass that overrides the private `_measureLine`** and then overwrites each grapheme's `renderLeft`, `renderTop` and `angle` in `__charBounds` from this rule; the drawn ink changed and survived Fabric's `initDimensions` **[reproduced once, not product code]**. Two catches: (1) on a path Fabric draws each glyph at minus half **its own box width** (`charBox.width` in `_renderChars`, dist ~15918-15935), not `kernedWidth` (that only feeds underline and Fabric's own positioning), so product code must set that width to the HarfBuzz advance, or offset the centre by the difference **[read, 7.4.0 dist]**; (1b) the per-letter drawing and the object's width and height are gated on `this.path` (dist ~15431, ~15932), so a path must still be set, or `_renderChars` and `initDimensions` overridden too; (2) `_measureLine` and `__charBounds` are **private**, so a Fabric upgrade can break this: it needs a Jest test that pins what we rely on, like `lib/__tests__/fabric-gesture.test.ts` **[inferred]**. Selection, hit testing, SVG export and typing on the canvas under the subclass are **not checked**. **New open question: where the browser gets the HarfBuzz kerned advances.** Fabric's own measuring is the browser's (it matches HarfBuzz in total but not per letter). Three options: (a) the server sends the advances (one more request, and the editor then depends on it); (b) HarfBuzz runs in the page (a new library in the editor bundle); (c) take the pair kerns from the browser's own measuring and attach each to the **first** letter of the pair (as HarfBuzz does) instead of the later one (as Fabric does), with no server call and no library; the cause match in section 16 suggests the offsets are exactly that. **Recommendation (a recommendation, not a decision): try (c) first** because it adds nothing, and fall back to (b) if it misses the tolerance; settling this is a **gate on step 3** (section 13). Not decided, not tested.

### 6.2 Where each place can disagree

| Risk | Detail | Why it matters on an arc |
|---|---|---|
| **Advance widths** | Browser `measureText` (Fabric) vs FreeType `getlength` (Pillow, `overlay_renderer.py:292`, basic layout for English) vs HarfBuzz `x_advance` (`vector_print.py:255-268`). CLAUDE.md already records "a line within a few px of the box edge can still break differently, GPOS kerning applies in the browser only" **[read]**. | An error `e` px in total length becomes an angle error `e / radius`. At a 40 mm round stamp (about 470 px across at 300 DPI) a 3 px error on a 150 px radius is about 1.1 degrees at the end of the text; letters are 20-30 px wide, so it is visible against the ring but small. **Measured in step 0 (section 16):** Pillow basic (no kerning) vs HarfBuzz (no kerning) differs by at most 5.5 px in total (0.67 degrees at 20 mm radius); HarfBuzz kerned vs unkerned differs by up to 22.6 px, so the print must use HarfBuzz kerned advances, not Pillow's, for arc text. |
| **Font file** | The editor draws from the print's own font file then a blank font (`overlayFontStack`, `lib/overlay-fonts.ts`; CLAUDE.md "Editor and thumbnail draw from the print's own font file" **[read]**), and pins the bundled Inter to `opsz 14` (`vector_print.py:244-252` mirrors it **[read]**); **in Safari that pin probably does not hold for canvas text, see the Safari finding at the end of section 16**. Arc text must go through the same stack. | A different optical size changes every advance. |
| **Rounding** | Pillow `draw.text` takes whole-pixel positions (`round(...)`, `overlay_renderer.py:301`); the vector PDF has none. A per-glyph strip rotated by `_composite_rotated` resamples, is pasted at a whole pixel, and is not turned at all under 0.5 degrees. | The raster print and the PDF will differ by sub-pixel amounts per glyph even when right. The parity test needs a tolerance. **Measured (2026-12-20, Pillow 13, existing `_composite_rotated` on 720 angles):** worst error 0.69 px along the radius (0.50 px on each axis). **Proposal (owner decides):** 1 px (0.08 mm at 300 DPI) between the raster print and the editor; 0.5 px between the vector PDF and the editor (the PDF has no rounding), which holds only if the raster path stays at that 1 px. The 0.5 degree angle target is fine as it is. The golden print test pixel-compares only the raster. |
| **Start angle / direction** | `reading` cw vs ccw; whether `centerAngle` means the middle of the text or its start. | A sign error puts the text at the wrong end of the ring. Tested by the shared fixture. |
| **Baseline vs centre** | Fabric's `pathAlign` default is baseline (`Text.ts:656-669`); Pillow code uses anchor `"ls"` (left-baseline) for straight text; the PDF writes outlines in font units from the baseline **[read]**. | If one renderer used the letter's centre line, the whole text would sit about half a cap height off the ring. Fixed by the rule (baseline on circle) and one fixture. |
| **Bottom text** | For `ccw`, letters must be mirrored in direction (tops inward) but still read left to right. | The classic fault: bottom text upside down or reading backwards. A fixture case for each. |
| **Selection box in the live editor** | See 6.5. | Not a print drift but a usability one. |
| **Vector preview** | A vector layout's preview is the raster path drawn "shaped" (`engine.py:1147-1149` **[read]**), i.e. preview = Pillow, PDF = HarfBuzz. | Two Python engines must agree with each other as well as with the browser. |

### 6.3 Per renderer

- **Live editor (`FabricEditor.tsx`).** Build **one** `FabricText` subclass per overlay that places each letter itself from the rule in 6.1 (override of the private `_measureLine`, then write each letter's `renderLeft`, `renderTop`, `angle` and box width; see 6.1 for the catches). It does **not** use Fabric's path *layout* (`pathSide`, `pathStartOffset`, `_setGraphemeOnPath`), but a path must still be set, or `_renderChars` and `initDimensions` overridden as well (6.1), so section 4's path findings are partly background only. The existing text branch is at `FabricEditor.tsx:1310-1327` and creates a `Textbox` **[read]**; arc text is a new branch there. It must also be added to the in-place update, the rebuild signature (`needsFullRebuild`, CLAUDE.md "Undo and redo" **[read]**) and `lib/fabric-gesture.ts` hold rules ("any new line in that block that sets `left`, `top`, a scale or an angle from state must skip `inHand`" **[read]**).
- **Thumbnail (`fabric-renderer.ts`).** Text is built at `fabric-renderer.ts:~502-510` as a `Textbox` (the font filter just before it is at `:496`) **[read]**; add the same subclass branch, sizes multiplied by the thumbnail multiplier like the rest.
- **Raster print (`overlay_renderer.py`).** A new `_draw_arc_text`: shape with the same font loader and `printable_text`; for each grapheme draw to a small RGBA strip and place it with the existing `_composite_rotated` helper (as the rotated-text path does at `overlay_renderer.py:305-327` **[read]**, including the `keep_alpha`/see-through handling). The caps `_cap(...)` apply.
- **Vector PDF (`vector_print.py`).** A new `_arc_text` next to `_text` (`:270-297`): reuse `_Font.shape` for glyphs and advances, but compute each glyph's transform from the rule instead of one `turn`. Black only, as today.
- **Wrapper.** `_KINDS`, `_STRINGS`, `_NUMBERS` in `check_overlays` (`vector_print.py:152-157`), `inks_something` (`:192-214`, which has branches for image/shape/text only, so a design with **only** arc text would be judged "nothing to ink" and refused **[read]**) must all learn the new type.

### 6.4 Indian scripts, mixed scripts, spaces (why Q1 is Latin first)

- The vector print already shapes Indian scripts with HarfBuzz in script runs (`_runs`, `vector_print.py:229-238` **[read]**). On a straight line that is enough. On a curve each *cluster* (a base letter with its signs and conjunct form) must be placed as one unit, and HarfBuzz's output order is the visual order, not the typed order (reordered vowel signs). Splitting by HarfBuzz `cluster` index is possible **[inferred]**, but not tried.
- The browser would split by grapheme (Fabric uses `Intl.Segmenter` where present, `util/lang_string.ts:30-36` **[read]**) and measure each with the browser; Pillow would need Raqm per cluster. Three different cluster rules is exactly the drift we want to avoid for the first release.
- **Mixed scripts** ("Dr. " + Hindi) inherit the same problem; refuse in the first release.
- **Spaces** are graphemes with an advance and no ink; they take part in length and spacing. A leading or trailing space shifts centring; trim them on save (proposal).
- **Emoji and unprintable characters.** The straight-text rule is "the print leaves out what the font lacks, and the editor removes it with a toast" (`printable_text`, `text_coverage.py:260-277`; `useUnprintableText.ts`) **[read]**. Apply the same to arc text so all renderers lay out the *same remaining* letters; otherwise the length differs and the ring rotates. `useUnprintableText` must be taught the new type (**[read]**, `:23,136,148`).
- **Right-to-left:** unsupported, as for straight text; refuse.

### 6.5 Editor control and handles (Q6: the Curve section and the three sliders are decided 2026-12-19; the rest below is a proposal)

- The Text tab today has font, size, colour, left/centre/right alignment, delete and a text box (`CanvasEditorSidebar.tsx:940-983` **[read]**). Decided (owner, 2026-12-19): arc text gets a **Curve** section with presets **Top arc**, **Bottom arc** and **Full ring**. Full ring starts at the top, centred; long text on it is shrunk to fit the ring. The three sliders are decided: **Radius**, **Letter spacing** and **Position on ring**. The "Top" / "Bottom" buttons and the rotate handle are a proposal, and so are the exact Top arc and Bottom arc settings ("Top" / "Bottom" buttons that set `centerAngle` and `reading`, and a rotate handle). No left/centre/right (it is always centred on its angle). **Band mismatch to design for:** the baseline is on the circle, so top-arc letters stand *outside* the radius and bottom-arc letters (tops inward) stand *inside* it. At one radius the two arcs are therefore about one letter height apart, unlike the sample stamp where both sit in one band. So the Bottom arc preset needs a **larger radius** than the Top arc preset (about one cap height more) **[inferred]**; the exact preset values are the owner's call (still open).
- **Selection:** the object's box is the circle's square (the spike measured Fabric's own path object; the subclass's box is **not checked**), which would sit over everything inside a stamp (the logo, straight lines) and take their clicks. Options: per-pixel hit testing as the template artwork uses (`perPixelTargetFind`, `FabricEditor.tsx:~1350` **[read]**), or a small drag handle on the text itself. Not decided. Step 0 (section 16): per-pixel hit testing rejects a click in the blank centre of a full-circle text (measured on Fabric's own path object, not the subclass); a click on a letter was not tested.
- **Handles:** whole-object drag moves the centre (`x,y`); corner scaling scales radius and font size together (a new `arcFromObject` beside `textBoxFromObject`, `lib/overlay-geometry.ts:137-152` **[read]**); no side handles (as for text, `hideTextBoxVerticalHandles`, `:158`). Proposed: the rotate handle changes `centerAngle` (the text's place on the ring); the existing rotate handle is otherwise hidden for this type.

---

## 7. Everything that must learn the new type (checklist, all **[read]** as to where they are)

| Place | What changes |
|---|---|
| `editor/layout/[name]/types.ts:82` | add the `ArcTextOverlay` interface to the `Overlay` union |
| `FabricEditor.tsx`, `fabric-renderer.ts` | new build branch; `needsFullRebuild` signature; `objectInHand` rules; the in-place update `applyOverlayToObject` (`FabricEditor.tsx:230`, one branch per type) and the selection report (`:1663`, names text, shape and image only) **[read]** |
| `layout-template.ts:185-210` `placeOverlay` | **new branch**: `x,y` as now, `radius` via `sizeX`, `fontSize` via `pxScale`. Without it the generic fallthrough sets `width`/`height` to `NaN` from the missing fields. |
| `side-cards.ts:69-76` `keepShape` (swap between sides of different shapes) | **new branch**: it returns straight text untouched and, when the two pages differ in shape, rescales `width`/`height` on everything else, so a ring would get not-a-number sizes. Size the ring here as R16 does. Put the branch before the "same shape, leave it" return: a ring's radius follows the page width but its letter size is in print pixels **[inferred]** |
| `services/template_decoration.py:80-100` | allow the type, check number ranges and text length |
| `api/validators.py:134-170` | its range checks read `x,y,width,height` only and run for calendar/book layouts only (no `type` check, no generic-layout call); `radius` and `centerAngle` need their own range check wherever arcs are accepted. Also refuse `arcText` inside a layout definition at save, for every product type (section 2A) |
| `vector_print.py` `_KINDS/_STRINGS/_NUMBERS`, `inks_something`, new `_arc_text` | as 6.3 |
| `overlay_renderer.py` `render_overlays` dispatch, new `_draw_arc_text`, unknown-type raise | as 5.3 and 6.3 |
| `useUnprintableText.ts:23,136,148`, `canvasText` | each filters on `o.type === 'text'` **[read]**; arc text is skipped unless taught, so emoji would stay and lengths would differ per renderer |
| `FabricEditor.tsx:352-359`, `fabric-renderer.ts:496` | the overlay-font loading filters on `type === 'text'` **[read, added in review]**. Missed for `arcText`, its print font never loads and the browser draws the blank font: **invisible text** in the editor and thumbnail |
| `LayersPanel.tsx:107-109` | an unknown type falls into the image branch (label 'Icon'); needs its own row |
| `FabricEditor.tsx:1599-1615` | the object-to-overlay read-back after a gesture is per type; add the arc branch |
| `lib/overlay-geometry.ts`, `group-selection.ts` | arc handles; group move unchanged, but `groupAlignments` tests `type === 'text'` (`group-selection.ts:126`) **[read]**: a ring must count as text there (Centre/Middle only), or it is offered edge alignment |
| `lib/fabric-selection.ts:25-26`, the sidebar's selected-layer type | recognise the new kind of selected layer (`lib/fabric-selection.ts:26`) **[read]** |
| `services/book_layout.py:220-232` and `lib/book-layout.ts` | only if the type is ever allowed inside layout files (section 2A recommends refusing it) |
| `layout_engine/engine.py:1304`, `:1469`, `:1591` | the three `RuntimeError("Render failed on …")` wrappers (cover sheet at 1304, calendar month at 1469, book page at 1591) hide the dedicated error from the catch in `api/tasks.py:636`; let it pass through, or the job retries three times before failing (5.3) |
| `engine.py` vector preview (`_shaped` flag) | the arc preview must shape as the PDF does **[read]** |
| `api/views/render.py:31-48` and `:750` submit guards | check arcs on **raster** submits too (values, caps); refuse the type only where this code cannot draw it, never because the switch is off (section 10). Calendars: the date-grid refusal (R19, option A) or the non-cover refusal (option B) |
| Calendar canvas editor (`FabricEditor.tsx`, `CanvasEditorModal.tsx`) | R19, **if option A**: outline every date grid the card prints under (an editor guide only, never in a print or export), and stop Save changes while a ring touches one. The canvas editor draws no grid today. Reuse `calendarCardPages` (`lib/calendar.ts:324-344`), which already gives each month its grid block, per-month overrides included, for one-month-a-page layouts. It returns nothing for a whole-year poster: there the twelve blocks are `calendars[]`, **except** where `surfaceOverrides["month_MM"].calendars` replaces one (the print uses the override, `engine.py:1352-1361`), and which month a block is depends on the customer's English or Financial choice **[read]** |
| Server date-grid check (R19) | **if option A:** reuse `materialize_surfaces` (`services/calendar_layout.py:151`) for each month's grid; the ring's letter positions come from the shared rule (6.1), so the web server needs that code and the print font too. The submit already loads the layout (`render.py:743`) and carries the customer's calendar type (`canvases[].calendar.calendarType`, `useServerRender.ts:350-352`), which must be passed in **[read]**. The function also reads theme, holiday and palette files, so a storage fault there needs handling at submit **[inferred]**. Cover canvases (`cover_front`, `cover_back`) have no grid and are not tested |
| `useImposition.ts` (print sheet) | it prints what `fabric-renderer.ts` draws (`useImposition.ts:302`), so: no drawing code of its own; the print font for `arcText` must load before the sheet is drawn; and a test compares a sheet's ring with the server print of the same card. That the button also shows on vector PDF layouts, with a coloured browser sheet, is an existing gap (section 2A), not decided here |
| `restore_manifest.py` `referenced_uploads` | **no change**: it reads only `image` overlays (`:104-107` **[read]**) |
| Webhook payload | **no change**: carries URLs and counts, not overlays (CLAUDE.md webhook payload **[read]**) |
| `docs/` and `CLAUDE.md` | the "Three Frame Renderers" list gains arc text and its fixture |

**Restore and saved designs.** `editor_state` is an opaque copy of the editor's design (`api/views/embed.py:836-848` help text **[read]**); the restore manifest bumps `SCHEMA_VERSION` only when restore code must change to read the design (CLAUDE.md "Restore manifest" **[read]**). A new overlay type in a design needs no schema bump on the way in; **on a rollback of the editor**, an older editor meeting an `arcText` overlay would draw nothing for it (its build branches handle only text/shape/image, `FabricEditor.tsx:1310-1358` **[read]**), would list it in Layers as an "Icon" row (`LayersPanel.tsx:107-109` **[read]**) and — **[inferred, not run]** — would keep it in state and save it again unchanged; its submit then sends the ring to the server, so the server-side checks of 5.3 are what protect a stale tab. Check this in step 1 before relying on it.

---

## 8. Requirements

Numbered, testable. "R" is required for the first release; "F" is a follow-up.

**Placement**
- R1. When a customer adds curved text and types "SUPREMO", it appears on a ring around the centre of the print area, reading clockwise, tops outward, in the live editor and on the card thumbnail.
- R2. When the customer chooses "Bottom arc", the text reads left to right along the bottom of the ring with the letter tops pointing at the centre (as the sample's "www.supremo.web").
- R3. When the customer changes radius, size, letter spacing or position on the ring, the live editor, thumbnail, raster print and vector PDF all show the change with each letter's angle within **a tolerance fixed in step 0**: **proposed: 0.5 degrees per letter; position error 1 px for the raster print and 0.5 px for the vector PDF, both at print size (not yet tested for per-letter placement; the spike measured only Fabric's own layout, section 16).** Fabric's own path layout misses 0.5 degrees (0.87 degrees worst case), so the proposal holds only if the browser places each letter itself (see 6.1, Fabric paragraph). For the raster print the measured rounding alone is up to 0.69 px, so the proposal there is 1 px, and 0.5 px for the vector PDF against the editor (6.2, Rounding; owner decides). The tolerance is a rule about each letter, not about the total length, which the spike showed agrees.
- R4. When the customer moves a group that contains a ring, the ring keeps its shape and moves by the same distance as the others (shifts `x,y` only).
- R5. When the design is saved and the page reloaded, or restored from the embedding page **as a design**, the ring is exactly as left. (A "photos only" restore drops it, as it drops all text; a typed-only stamp cannot be reordered today.)

**Printing**
- R6. On a vector layout the PDF contains the letters of the arc as outlines (no embedded font, no picture), black, on the same arc the customer saw; white text stays white as today.
- R7. On a raster layout the print file draws the same arc, including on a see-through background (no dark fringe, the `keep_alpha` rule).
- R8. When the text has characters the font cannot print, they are left out in all four places and the editor tells the customer why (as for straight text).
- R9. A design containing curved text is never printed as straight text and never silently without it: an older program either draws it correctly or fails the order with a message, and so does a current program that hits any error while drawing it (section 5.3).

**Limits**
- R10. A curved text may hold at most **N** characters (proposal 100, shorter than the straight limit of 2,000, `vector_print.py:158`) and at most **G** letters in total per side (proposal 400); counts also join the existing 5,000-characters-per-side total (`:160`) and the 100-items-per-side cap (`:159`).
- R11. When the text is longer than the full circle at the chosen radius and size, the editor shrinks the letters so it fits on one turn (decided 2026-12-19), but never below 9 pt: once the text would need smaller letters, the editor stops accepting more characters (decided 2026-12-19); the text is never allowed to wrap round onto itself (Fabric would do so silently, section 4). The customer sees the shrink in the preview, and the print uses the same size: **the shrunk size is saved in the design** (written into `fontSize` when the text or radius changes), not recomputed separately by each renderer, so no place can shrink it differently.
- R12. Radius, size and spacing are bounded (radius above a floor so letters cannot fold in on themselves; spacing negative down to a floor; letter size and radius also capped against the sheet, because each letter is drawn on its own picture in memory and the straight-text cap of twice the sheet's long side is far too big per letter on a large canvas). **The numbers (radius floor, spacing floor, per-letter caps) are not decided; they are set in step 4 from measurements, and are not invented here.** A value outside the bounds is refused at the submit with a message, never clamped silently in one renderer only.
- R13. **Latin only** in the first release (Q1): a curved text with an Indian-script or right-to-left letter is refused with a message.

**Templates and layouts**
- R14. When a template containing a ring is applied to a layout of another size with the same window box, the ring keeps its place and relative size (`placeOverlay` branch, section 7).
- R15. When ops save a template or layout containing the new type, it is accepted (after the server knows it) and a copy applied to a card gets a fresh id and the template tag like other overlays (`templateOverlays`, `layout-template.ts:227-235` **[read]**).

**Every layout kind (section 2A)**
- R16. When a customer adds curved text on any sheet (square, wide, tall, very small, very large), it starts fully inside the sheet: centred on what the layout prints, with radius and letter size taken from the **shorter** side. On a mug-shaped sheet no letter starts off the page.
- R17. When part of a ring falls outside what will be printed (off the sheet, outside the bleed area, or on the wrap round the side), the editor says so. It warns, it does not block. (Proposal.)
- R18. On a phone, every ring control is reachable in the canvas editor's bottom sheet, and a ring can be moved and resized by touch.
- R19. **Curved text is not allowed on a calendar's date grid** (owner decision, 2026-12-17). (Option A; see the next bullet for B.) The canvas editor shows where each date grid sits, will not save a ring that touches it, and the server refuses such a submit with a message. Calendars only; straight text is unchanged.
  - **Owner's answer (2026-12-20): curved text is disabled on the date grid; everywhere else it is allowed.** Photo cards, generic print areas, books, covers and every other canvas take a ring as they take text: a ring is one more layer on a card, so those layouts need no special code beyond the shared work in section 7. The only layout with a rule of its own is the calendar's date grid. **Still open (how to honour it, owner decides):** (A) block only the grid's own area: an outline layer in the canvas editor, a server check with its own font and grid code, and the likeliest source of a customer who saves a design and is then refused at submit (the costliest item here); or (B) simply do not offer the Curve section on calendar month pages and the whole-year poster, and keep it on cover sheets (no date grid there): a few lines, no grid outline, no server grid check. The server must still refuse an `arcText` on a calendar canvas whose `surface_key` is not `cover_front` or `cover_back` (a plain type check, no font or grid code): hiding the control alone would let a direct submit print a ring under the grid. In the editor it needs one new yes/no prop from `CanvasEditorModal.tsx`, which already knows the product type and the open side. Recommendation: B in release 1, A later if customers need a ring on a calendar's photo area. This is a rule about calendars alone: it does not depend on the global switch, so photo layouts and books are not removed by it.
  - How it could be read and built (proposals, not part of the owner's decision): "touches" means a **letter** overlaps the grid block, month heading included, so a big ring that goes round a grid without crossing it is fine. One photo card prints on several months, a month can have its grid elsewhere, and adding or removing photos changes which months a card serves, so test each ring against **every month's grid** together. The editor must keep a small margin wider than the browser/server drift (6.2), or it will save a ring the server then refuses. A saved ring on a layout whose grid ops have since moved is refused at submit; the message must say which card to open. Feasible from what the code already holds (section 7); **[not checked]** in a browser.
- R20. When curved text, or any text on a vector PDF layout, has a font size under the owner's minimum of 9 pt (Q3, 37.5 px at 300 DPI) (for a curved text that is shrunk to fit the ring, the floor and input stop in R11 apply instead), the editor warns and does not block, however the size was set (size box or dragging). The capital height of 9 pt is about 2.3 mm, for information only.

**Not requirements** (stated so nobody assumes them): justify-to-arc; several lines on one arc; on-canvas typing for arc text; arbitrary paths; Indian scripts (F, later; Q1); ready-made stamp templates (F, Q2); a free-form ring drawing tool.

---

## 9. Edge cases and states

| Case | Proposed behaviour |
|---|---|
| Empty text | Not drawn, not an error (as straight text: `_draw_text` returns when empty, `overlay_renderer.py:261-263` **[read]**). The editor removes an empty arc text when its box is left, as it does for text (**[inferred]**). |
| One letter | Placed at `centerAngle`. |
| Very short on a big radius | Tiny arc; fine. |
| Longer than the circle | R11 (shrink to fit, decided 2026-12-19). |
| Fills most of the circle, ends nearly meet | Allowed; the editor shows a gap warning under a threshold (F). |
| Rotation / group moves | `centerAngle` is the rotation; groups shift `x,y` only (R4). A group is never resized or turned (CLAUDE.md "Several items selected together" **[read]**). |
| Multi-line (`\n`) | Not supported on an arc: newline refused/removed in the editor; two rings are two overlays. |
| Spaces at ends | Trimmed on save. |
| Emoji / unprintable | Left out everywhere, same remaining letters (6.4). |
| Font not available | The raster path raises `FontUnavailable` and the job retries then fails rather than printing in another font (`overlay_renderer.py:118-121`) **[read]**; the vector path does the same via `printable_text` (`vector_print.py:207`). No change. |
| See-through sheet | Must not darken edges (R7). |
| Existing data | No saved design has the type; no migration. |
| Permissions | None new: same roles as text. |
| Turned layout | Customer and template rings are added to the already-turned sheet; nothing turns a design. Built-in layout text blocks a turn (`layout_orientation.py:84-85`) **[read]**. |
| Offline / tiny screens | The sidebar controls follow the phone sheet rules (CLAUDE.md "The canvas editor on a phone" **[read]**); not designed here. |

---

## 10. Rollout, switch and rollback

**Order (matters, section 5.2):**
1. **Workers and web server first**, carrying the reader and the stricter "unknown type fails" rule, with the **switch off**: nothing yet creates the type, so nothing can meet an older program.
2. Check `docker ps` that the worker is not restarting (CLAUDE.md "A crash-looping container" **[read]**) and that the worker's image really is the new one (memory note "stale celery worker image").
3. Then the browser editor, still switch off.
4. Set the switch to `vector`; the stamp operator checks a real stamp. Then test each kind in section 2A and set it to `all`.

**The switch (decided, Q4).** One runtime setting, off by default, like `SERVER_PHOTO_COPIES` (`webkit|all|off`, read from `/api/config` through `lib/runtime-config.ts`, changed with `docker compose up -d backend`, no rebuild; CLAUDE.md **[read]**): `CURVED_TEXT = off | vector | all`. No per-layout tick.

- **The switch controls only who can add a new ring. It never controls printing.** The server draws any ring it is sent, whatever the switch says (the limits of R10, R12 and R13 and the calendar date-grid rule, R19, apply at every submit, switch or no switch). If the submit refused rings while off, every saved design, reorder and queued job that already has one would fail the moment someone switched off.
- **Templates follow the switch.** A template is shared across layouts of the same window box, so under `vector` a template with a ring must not be offered on a layout that is not a vector layout, and under `off` not offered anywhere. (Proposal; needs a check in the template list and in `/editor/init`.)
- **What one switch cannot do:** turn rings off for one layout kind only. If calendars alone show a fault after `all`, the choice is `vector` (which also removes it from photo layouts and books) or leave it on. A switch per kind would fix that at the cost of more settings; that is part of Q4. **Option B of R19 (hide the Curve section on calendar month pages) is a rule in the editor, not part of this switch,** so it leaves photo layouts and books untouched.

**Rollback.** Switching off hides the button; designs already carrying a ring still print. **Rolling the code back is the dangerous case, and waiting for queued jobs is not enough:** saved drafts and open tabs can submit a ring days later, and code from before this work does not check raster submits, so it prints **without the ring and reports success** (**[read]**, 5.2). So:
- **Never roll the web server or the worker back to a version from before step 1** once rings exist. Step 1 is the release that knows the type and fails loudly where it cannot draw it; that is the oldest safe version. Rolling back from step 2 or later to step 1 fails orders with a message instead of printing them wrong.
- If something is wrong with rings, switch off first and fix forward.

Designs saved with a ring stay in `editor_state` and reappear when the code returns (inferred, see section 7).

**Migration:** none (no database column). **Cost on the worker:** per-letter strips and per-glyph transforms; bounded by R10 (side total 400 letters). A text-heavy side already took 23 s and 0.9 GB at 100 full texts (comment at `vector_print.py:160`), which is why the caps exist; the arc cap must be measured the same way (step 4).

---

## 11. Success measure

1. **The stamp operator accepts a customer-built round stamp** printed from the PDF with no manual redrawing, on the first 10 stamp orders that use a ring. Read it as: count of orders where the operator reports a redraw or rejection for ring text (target 0).
2. **Engines agree.** The shared fixture passes in all four places within the tolerances of R3, and a real engine pixel test of an `arcText` on the raster print passes (section 12). Read it as: CI-free local suites green and the fixture's expected positions unchanged across a Fabric version bump.

---

## 12. Test plan

1. **Fixture** `storage/parity-fixtures/arc-text.json`, read by a TypeScript Jest test and a Python test (same pattern as `shape-catalog.json`). Each case gives inputs (radius, size, spacing, angle, reading, font advances) and expected per-glyph position and angle. Production-like canvases: **[not checked]** I could not read production layouts; illustrative values: a 40 mm round stamp at 300 DPI is about 472 px across, ring radius about 150 px, font 36-48 px. Ask for the real stamp sizes before fixing the numbers. Cases: top arc, bottom arc, one letter, a text filling about 300 degrees, spacing negative, a non-square canvas (radius in % of width), a turned/zero angle, a scaled canvas (the thumbnail multiplier).
2. **Python, real engine** `services/tests/test_arc_text.py` (pattern of `test_overlay_text_layout.py`, which measures ink with the bundled Inter, `:1-60` **[read]**): ink centroid of each letter on the circle within tolerance; bottom arc letters not mirrored; see-through sheet has clean alpha; vector PDF paths read back and compared with the raster at the same points.
3. **Golden print** case beside `round_badge_with_bleed` in `test_print_golden.py` (**[read]** named in CLAUDE.md) for an arc on a round badge.
4. **Jest**: `placeOverlay` for the new type (no `NaN`), `check_overlays` / template validator accept and reject cases, the sidebar controls, the editor's in-place update keeping a ring in the hand, undo, group move (R4).
5. **Browser**: Playwright check that the card's ring pixels and the real print file's agree at chosen points (as `e2e/wrap.spec.ts` does for the wrap, CLAUDE.md **[read]**), in Chromium and, since the thumbnail uses the browser's text engine, **Safari on the iOS simulator**.
6. **Real stamp.** A PDF of the sample-style stamp given to the stamp operator to make a rubber, and the result compared with the screen. Not replaceable by tests.
7. **Old-worker check, vector layouts only.** Run a vector design with a ring against a worker built from the commit before the change: it must fail the job (or refuse at the submit), not print straight text. On **raster** layouts an old worker cannot pass this: it skips an unknown type and prints without the ring (`overlay_renderer.py:116-117`), so for raster the protection is deploy order and step 1 only. Settle this by running it; I only read the code. Also: with the switch `off`, a saved design with a ring still submits and prints it.
8. **Date grid (R19), the tests below are for option A; under option B: the Curve section is absent on month and poster pages and present on cover sheets, and the server still refuses an `arcText` on a calendar canvas that is not a cover.** Editor: the grids are outlined and a ring over one cannot be saved. Server: the same ring sent directly is refused; a ring clear of the letters is accepted; include a month with its own grid position, a poster, a financial-year order and fewer photos than months.
9. **Per layout kind (before `all`).** One real render of each row of section 2A, including a calendar month that reuses a photo, a book page, a swapped pair of sides (same and different shapes), a wrap, a see-through sheet, a turned layout and the dashboard print sheet.

---

## 13. Phased build order (relative size, no dates)

| Step | What | Size |
|---|---|---|
| 0 | **Spike, no product code** — **done 2026-12-17, section 16.** Results: kerned HarfBuzz is the rule's advance; Fabric's own layout misses 0.5 degrees, so per-letter browser placement is decided (2026-12-19) as the way to do it, untested in code; R3 0.5 degrees remains a proposal; position tolerance proposed 1 px raster and 0.5 px PDF. | S |
| 1 | **Safety first, still off**: the new type is known to every checker (section 7), the stricter unknown-type rule, the placeOverlay branch; no renderer yet, so a ring sent to this release **fails the order** (this makes it the oldest safe rollback target, section 10). Deploy workers first. | M |
| 2 | **Print**: raster `_draw_arc_text` and vector `_arc_text`, fixture, real-engine and golden tests. Verifiable by itself with hand-written JSON. **After this step, print a test ring (9, 12 and 18 pt) from the PDF: it confirms or changes the tolerance and minimum-size numbers.** | M |
| 3 | **Browser renderers** (gate: how the browser gets the kerned advances is settled and shown within tolerance, 6.1): Fabric branch in the editor and thumbnail, in-place update, undo, group move, handles; parity tests. | L |
| 4 | **Editor controls**, limits and messages (R10-R13), the small-text warning (R20), unprintable text, phone sheet; the calendar date-grid rule (R19: option A in editor and server, or option B, hiding the Curve section on month pages and the poster, plus the server's refusal of a ring on a calendar canvas that is not a cover; needed before `all`); worker memory measurement with the caps. | M |
| 5 | **Switch to `vector`**, real stamp check; then test every kind in section 2A and switch to `all`. | M |
| 6 (F) | Indian scripts on a curve; ready-made templates; justify-to-arc. | L |

The step-0 spike is the gate: if the engines cannot be brought within a tolerable angle error with the kerned HarfBuzz rule and per-letter browser placement, steps 2-3 change shape.

---

## 14. Risks (summary)

- **Drift between engines** (section 6.2): mitigated by one rule (kerned HarfBuzz advances), fixture, step-0 measurement.
- **Older worker meets a ring** (5.2): mitigated by type, strict unknown-type rule, deploy order, switch.
- **Fabric text-on-path is BETA**; the spike (2026-12-17) measured 7.4.0 in Chromium, not 7.2.0, and found it misses the letter tolerance: mitigated by placing letters ourselves through one `FabricText` subclass that overrides private Fabric members (`_measureLine`, `__charBounds`), and a Jest test that pins the Fabric behaviour we rely on (the same idea as `lib/__tests__/fabric-gesture.test.ts`, which CLAUDE.md says fails first on a Fabric upgrade **[read]**).
- **Selection box covers the stamp's other items** (6.5).
- **Memory/time per side** (R10, step 4).
- **Safari** is the browser most likely to differ (no canvas `filter`, different text measurement): thumbnail and editor must be checked there.

---

## 15. What I could not verify

- Fabric 7.4.0 was run in Chromium only (spike harness, not committed; section 16). Still not run: Safari, the live editor's own build, on-path editing, a clockwise `pathSide` check, and the live editor's build of the per-letter fix (the cause is matched numerically on two fonts, section 16). Whether a click on a letter hits it with per-pixel selection: not tested.
- Where the browser gets HarfBuzz kerned advances: **tested 2026-12-20 (section 16): the browser's own pair kerns, attached to the first letter, match HarfBuzz within 0.1 px in Chrome, and in Safari for Parisienne as it is; for Inter, Safari matches only with `font-optical-sizing: none` on the canvas (as the editor builds its canvas today it is off by up to 5.26 px per letter, 14.2 degrees), so that option looks usable with that fix; owner confirms.** Still not checked: a real iPhone, desktop Safari, Firefox, Android, Indian scripts, other fonts and weights. A gate on step 3 until confirmed.
- Production data (layout sizes, number of vector layouts): the database read was refused.
- Stored overlay types in production layouts and templates (needed before tightening the unknown-type rule, 5.3).
- That an old editor round-trips an unknown overlay type unchanged (read its build and Layers code, did not run it).
- Whether an older editor keeps an unknown overlay type in saved state (inferred).
- On a real screen, per layout kind: what a side swap between different shapes does to text (read, not run), and whether the old design tool has curved text.
- The minimum text size for rubber (Q3, 9 pt, decided by the owner 2026-12-19) has not been checked on a printed ring; the stamp operator's acceptance is untested.
- Second review (2026-12-16): section 2A checked row by row against the code; still nothing run.
- Update of 2026-12-17 (against `b94fd07`): line references re-checked by reading; still nothing run. The new swap behaviour (#504) and the imposition gaps are **[read, not run]**. Fabric line numbers in this entry are from 7.2.0; section 16 measured 7.4.0 in Chromium, and section 4's code reading was not re-checked against 7.4.0.
- Third check (2026-12-17): the ring-size fault on a side swap, the vector side-swap loss and where the calendar grid boxes come from were traced in code. Still **[read]**, not run.
- No code was run; no tests were executed. Review additions were read-only checks of the worktree; Fabric 7.4.0 was run from its npm tarball in the spike (section 16), but section 4's `Text.ts` reading is from the 7.2.0 copy and was not re-checked against 7.4.0.

---

## 16. Step-0 spike results (2026-12-17)

Scratch work only, no product code (the cause script is `docs/spikes/curved-text/kern_cause.py`; the spike harness is not committed). Angle convention: the figure is the angle at one end of a centred text, half the total length difference over the radius. Method: HarfBuzz 0.57 and Pillow 13.0 in Python; Fabric **7.4.0** (npm tarball) run in Chromium, with a 1400 px canvas, a full-circle path of radius 236 px (20 mm at 300 DPI), `textAlign` left, `pathStartOffset` 0. Fonts: Inter (variable file, optical size pinned to 14 with the editor's `variationSettings` descriptor, and a static opsz-14 instance for comparison), Parisienne. Sizes 2.5, 4 and 6 mm em. Two texts per font and size.

| Measured | Result | Decision it feeds |
|---|---|---|
| Pillow basic vs HarfBuzz, both unkerned | total differs by at most 5.5 px (0.67 degrees at 20 mm) | Pillow's advances are close enough for total length, but per-letter raster placement should still come from HarfBuzz |
| HarfBuzz kerned vs unkerned | total differs by up to 22.6 px (up to 2.7 degrees at each end) | Kerning must be used (6.1 item 4) |
| Fabric 7.4 kerned total vs HarfBuzz kerned total | 0.00 px, all 18 cases | Browser and PDF agree on kerned advances |
| Fabric per-letter position vs HarfBuzz kerned rule | max 0.5 to 3.6 px; max angle 0.13 to 0.87 degrees; worst Parisienne 6 mm | Fabric's path layout misses R3; per-letter browser placement is decided in 6.1 and untested in code |
| Variable Inter, optical size not pinned | totals off by up to 85 px (up to about 10 degrees at each end) | The pin must stay on arc text; the production editor pins it (checked) for Chrome; **Safari probably ignores it for canvas text, see the Safari finding at the end of this section** |
| Selection box of the full-circle path text | 473 x 473 px, the circle's square | Per-pixel hit testing or a handle is still needed (6.5) |
| Per-pixel hit test, blank centre | no hit | Works for the centre; a click on a letter not tested |
| Cause of the per-letter error (2026-12-19) | Fabric puts each pair's kern on the later letter; predicted per-letter offsets match measured within 0.1 px (Inter 6 mm and Parisienne 6 mm, "ACME STAMP CO"; script `docs/spikes/curved-text/kern_cause.py`) | Per-letter browser placement would remove it; placement itself is untested |
| Devanagari "नमस्ते" and Tamil "தமிழ்" (fixture fonts) | Fabric 3 graphemes each; HarfBuzz 3 clusters each | Counts agree on these two words; reordering and Q1 scope not decided by this |

Tolerances proposed (not fixed by the spike): **R3 angle 0.5 degrees per letter; position proposed 1 px for the raster print and 0.5 px for the vector PDF (6.2)**, to be tested for per-letter browser placement and for Pillow's raster rounding before they are fixed. **These are working targets, not decisions:** they cannot be confirmed before the print path exists and a ring has been printed; the printed test ring after step 2 (section 13) confirms or changes them (and the 9 pt minimum), and the owner then decides. Not checked: Safari, the Hindi and Tamil fixtures beyond two words, and the real stamp.

Decided by the owner (2026-12-19): the Curve section of the Text tab; kerned spacing as the rule, with per-letter browser placement as the way to achieve it; minimum warning at 9 pt. Decided 2026-12-19: Full ring starts at the top, long text on it shrinks to fit, and the three sliders. Still open: the Top arc and Bottom arc settings (the Bottom preset's radius, see 6.5), the Top/Bottom buttons and rotate handle (proposed), where the browser gets the kerned widths (section 15), how to honour the date-grid rule on calendars (R19: A or B), the tolerance numbers (R3, 6.2) and the R12 numbers.

**Reproduced independently (2026-12-20).** A second run of the spike, Fabric 7.4.0 in Chromium, one text, one size, only the two 6 mm cases. Facts: kerned totals match HarfBuzz at 0.000 px. Per-letter error **relative to the first letter**: Inter 1.97 px (0.48 degrees), Parisienne 3.63 px (0.88 degrees). **Not re-anchored** (taking the first letter as it is): Inter worst 3.18 px (0.77 degrees), because the first letter is itself 1.21 px off; so the browser and the PDF must **anchor the text the same way**, not only space it the same way. A second, small error: Fabric approximates the circle with curves (path length 1483.02 against the true 1482.83), up to 0.28 px (0.07 degrees); placing letters on an exact circle removes it. The cause (the kern attached to the later letter) is confirmed in Fabric's source. The per-letter rule worked as a `FabricText` subclass (6.1): the drawn ink changed and survived `initDimensions`. **Limits:** Chromium only; two 6 mm cases; one text each; selection, hit testing, SVG export and on-canvas editing under the subclass unverified; fonts were Inter from `fonts_assets/Inter-Variable.ttf` and Parisienne from a repository test fixture.

**Browser's own kerned widths, tested (2026-12-20, owner asked for Chrome and the iOS simulator).** Option: each letter's advance is its own width plus its pair's kern, attached to the first letter, read from the browser's `measureText`, with no server call and no library. Compared with HarfBuzz kerned advances (kern on, ligatures off, the repo's Inter with optical size 14, and Parisienne), 16 cases (2 fonts, 4 texts, 2 sizes: 6 mm and 3.2 mm em). **[reproduced in a scratch spike, outside the repo]**

| Browser | Worst per-letter error | Worst running error | At 236 px radius |
|---|---|---|---|
| Playwright Chromium 153 | 0.008 px | 0.098 px | 0.024 degrees |
| The owner's real Chrome 159 (Claude in Chrome) | 0.008 px | 0.098 px | 0.024 degrees |
| iOS simulator Safari 27.2, Parisienne | 0.000 px | 0.000 px | 0 |
| iOS simulator Safari, Inter, a plain canvas with no optical-sizing style (what the editor is thought to use, not checked in the editor) | 5.26 px | 58.3 px | 14.2 degrees (wrong font cut, see below) |
| iOS simulator Safari, Inter, canvas styled `font-optical-sizing: none` | 0.000 px | 0.000 px | 0 |

- **Kerning is real:** Inter "AVATAR To You" at 6 mm carries 32.7 px of kerning in both the browser and HarfBuzz. Summing the pairs equals `measureText` of the whole string to 0.000 px in all three browsers. The code must never set `fontKerning='none'` (Chrome then loses up to 32.7 px, 7.9 degrees; Safari's canvas has no such property, so this result is Chrome only).
- **Safari finding (a possible existing fault, not caused by this feature):** Safari ignores the font descriptor's `opsz 14` for canvas text and picks the optical size from the font size (its numbers equal HarfBuzz at opsz 32). Setting `font-optical-sizing: none` on a canvas attached to the page fixes it; `font-variation-settings` on the canvas did nothing. So the editor's existing opsz-14 pin (section 6.2, Font file row) probably does not hold in Safari for straight text either. **[not checked in the editor]**: worth its own check before the build relies on it.
- **Not verified:** a real iPhone, desktop Safari, Firefox, Android; Indian scripts, ligature fonts, letter-spacing, other fonts and weights; sizes below 37.8 px (Safari's automatic optical size changes again); whether the Safari fix works on Fabric's own measuring canvas and the thumbnail renderer's canvases (the fix was tested only on a canvas attached to the page; those two are detached, so they are untested). The 3.2 mm test size was 37.80 px, not 37.5 px; both sides used the same size. The simulator ran under a high Mac load (95-104 while it booted); these are measurements, not timed gestures, and agreed across repeated loads.
