# PRD — Curved text (text laid along an arc)

**Status:** shipped, and on for every layout in production since 2026-12-23 (`CURVED_TEXT=all`). What follows is the build spec as written on 2026-12-21, before the code: where they disagree, the code wins.
**Spec status (2026-12-21):** Every owner question is answered (section 0.1); what stays open waits on the printed test ring (0.4) or is settled during the build (0.5). A measuring spike is done (section 15); no product code was written yet.
**Owner:** Kannan. **Phase:** 2 of vector output (phase 1 is `services/vector_print.py`, PR #495). For **any layout where a customer can add text**; round rubber stamps are the first use.
**Evidence tags:** **[read]** = checked by reading the code at the place named (line numbers re-checked 2026-12-21 against `main` at `8297e16`). **[measured]** = run in a scratch spike, not product code. **[inferred]** = reasoning, not checked. **[not checked]** = could not look; what would settle it is said.
**History:** how this document got here is in the Change log at the end. Everything above it is the current state.

## 0. Decisions, cuts and open questions

### 0.1 Decided by the owner

| # | Decision | Date |
|---|---|---|
| D1 | **Latin letters only in release 1.** A ring with an Indian-script letter is refused with a clear message (rule in 5.3). Indian scripts later. | 2026-12-17 |
| D2 | **No ready-made round-stamp templates** in release 1. | 2026-12-17 |
| D3 | **Small text: warn, do not block, below 9 pt** of font size (how 9 pt is worked out: 5.4). | 2026-12-19 |
| D4 | **One global setting: off, then layouts marked for vector PDF output, then all layouts.** No per-layout tick. | 2026-12-17 |
| D5 | **Its own overlay type, `arcText`**, with its own helper file (not a field on straight text). | 2026-12-17 |
| D6 | **Two entry buttons and a Curve section.** The Text tab has **Add text** and **Add curved text** side by side (changed 2026-12-23 after the owner used it; before: three presets Top arc / Bottom arc / Full ring). A selected ring shows **Shape** (Arc, Full circle) and **Position** (Outside, Middle, Inside) as icon buttons (named by tooltip and screen-reader label), and **Radius**, **Letter spacing** and **Position on ring** as small number fields with an icon and a unit (changed 2026-12-23, to save room). A new ring starts as an Outside arc along the top. | 2026-12-19, changed 2026-12-23 |
| D7 | **Long text shrinks to fit, never below 9 pt; then the box stops taking more letters.** Text never wraps round onto itself. | 2026-12-19 |
| D8 | **Kerned spacing** (the font's own letter-pair adjustments), and **the browser places each letter itself** rather than relying on Fabric's own path layout. | 2026-12-19 |
| D9 | **No curved text on a calendar's date grid; allowed everywhere else.** How: D10. | 2026-12-17, 2026-12-20 |
| D10 | **Calendars: no Curve section on month pages and the whole-year poster; cover sheets keep it.** The server refuses an `arcText` on a calendar canvas that is not a cover. Cost accepted: no curved text on the photo part of a month page either. Blocking only the grid area ("option A") is a follow-up. | 2026-12-21 |
| D11 | **Kerned widths come from the browser's own measuring**, each pair's kern attached to the first letter, as measured in 15.3. The ligature check (5.2) stays a gate on the browser step. | 2026-12-21 |
| D12 | **Superseded 2026-12-23 (owner).** Position now says where the letters sit against the circle line: **Outside** stands them on the line facing out, **Middle** puts the line through them, **Inside** hangs them under it facing the centre, so text at the bottom reads upright. Outside and Inside therefore sit on opposite sides of the line and no longer share one band by default; the customer moves a ring with Radius. Choosing Inside also turns the ring half way round (0 to 180 degrees) so it lands at the bottom, as the owner described. | 2026-12-21, superseded 2026-12-23 |
| D13 | **Arcs are not limited to their half of the ring.** A longer line may simply stop next to the other one; do not make it complex. Instead **the editor warns at Save changes when two rings' letters run into each other; it warns, it does not block** (R22). No largest-span field. | 2026-12-21 | **Full ring is no longer a preset (2026-12-23):** it is the Shape **Full circle**, saved as `shape: 'full'` plus a letter spacing that fills 98.5 percent of the circle (about 2 percent margin against the print's 1.005 fit check, because the browser and HarfBuzz measure slightly differently). The spacing is worked out again on every edit until the spacing slider is touched, which sets the ring back to Arc.
| D14 | **Shrink-to-fit remembers the size the customer chose.** The chosen size and the size actually used are both saved; deleting letters lets the text grow back up to the chosen size (4.1). | 2026-12-21 |

### 0.2 Cut from release 1 (owner approved 2026-12-21)

| # | Cut | What replaces it in release 1 |
|---|---|---|
| C1 | **No curved text in templates or layout files.** | Template save already refuses an unknown type (`template_decoration.py:83-84`, `_check_overlay`) **[read]**: leave it refusing. The Curve section is hidden on the template authoring page, which uses the same canvas editor (`editor/layouts/templates/[layout]/[id]/page.tsx:666`) **[read]**. Layout save gets one small new refusal of `arcText` (generic layouts' built-in overlays are not type-checked today, section 7). |
| C2 | **No resize or rotate handles on a ring.** | A ring is selected and moved only. The Radius field and the size box change its size; Position on ring turns it. On a phone: move by touch, resize by the fields. |
| C3 | **No separate release that only fails orders.** | One release carries the drawing code and the safety rule together. Only `arcText` fails loudly (6.4); other unknown types keep today's skip, so no scan of stored layouts is needed. |
| C4 | **No "part of the ring will not print" warning.** | Nothing; a ring cut by the print edge behaves as straight text does today. |
| C5 | **No "Top" / "Bottom" buttons and no rotate handle.** | The three presets and the Position on ring field. |

All five are on the follow-up list (2.3).

### 0.3 Open for the owner

Nothing. The five questions that were here (O1 to O5) were answered on 2026-12-21 and are D10 to D14 above; what each was is in the Change log.

### 0.4 Open until the test ring is printed (owner decides then)

- **The tolerance numbers** (working targets, 6.3): each letter within 0.5 degrees; position within 1 px on the raster print and 0.5 px on the vector PDF.
- **The 9 pt minimum** (D3): not yet seen on rubber.

### 0.5 Open engineering points (settled during the build)

- **How a ring is selected.** Its box is the circle's square and covers everything inside it (the logo, the straight lines), so it could take their clicks. With C2 there are no handles, so only clicking matters. Options: per-pixel hit testing, as template artwork uses (`FabricEditor.tsx:1350`) **[read]**, or a small drag handle on the text. Recommendation was per-pixel on the letters; **changed 2026-12-23** after the owner found that clicking beside or between letters selected nothing (a letter's stroke is a few pixels wide, a finger far wider): the pixel check stays, but the ring draws a solid band wider than its letters for it (`hitBand`), along the ring and past both ends of the text, with at least 30 screen px of margin at any zoom. The blank centre still does not hit. The band is deliberately generous, so a ring close to another item can take clicks meant for it. Fabric 7 does not ask the object `containsPoint`; it judges the object's box and then this pixel check (`pixelFindContext`, pinned in `lib/__tests__/fabric-gesture.test.ts`). Checked in Chromium only; not in Safari or on a phone.
- **The starting values** (D6): a new ring is an Outside arc along the top (radius, size and angle from `ringStart`). Position and Shape change a ring afterwards (`positionPatch`, `editRing`).
- **The limit numbers** (R10, R12): characters per ring, ring letters per side, radius floor, spacing floor, per-letter size caps, and the "fits" tolerance (R11). Set in the limits step from measurements (section 14).
- **Production data.** How many vector layouts exist and their real sizes are **[not checked]** (the read was refused when this was first written); the test sizes in section 13 are illustrative.

## 1. Summary

**The problem.** A customer cannot put text on a curve on any layout. The clearest case is the round rubber stamp, which cannot be made at all: the sample (`stamp1.png`) has "SUPREMO TEXTILE LTD." round the top reading clockwise, "www.supremo.web" along the bottom reading left to right with letter tops towards the centre, straight address lines and a small logo. The editor has only straight text.

**The proposal.** A new kind of text layer, "arc text": one line placed letter by letter on a circle, with a centre, a radius, a place on the ring, a size and a letter spacing. It must look the same in four places: the live editor, the card thumbnail, the raster print file and the vector PDF.

**Why it is risky.** Each of the four places measures letters with a different engine (the browser, Pillow/FreeType, HarfBuzz). On a curve a small width error becomes a visible angle error. And the program on the server that prints may be older than the one in the browser.

**How the risk is handled.** One placement rule written once and tested in all four places from one shared fixture file (section 5); a new type that fails loudly rather than printing wrongly (6.4); off by default behind one setting (section 11).

## 2. Scope

### 2.1 Who and goal

- **Customer:** wants text round a ring.
- **Stamp operator** (makes the rubber from the PDF): needs true vector outlines, black, on the arc the customer saw.
- **Ops:** nothing new in release 1 (C1).

**Goal.** A customer builds a round stamp end to end (ring text top and bottom, straight lines, a logo) and the PDF the operator receives matches the screen.

### 2.2 Out of scope

Freehand or non-circular paths; right-to-left scripts (already unprintable, `text_coverage.py:126-135`) **[read]**; mirroring (the operator does it); several lines on one arc; typing directly on the canvas for a ring (edited in the sidebar); colour beyond black on vector layouts; a ring drawing tool (the ring line is an ordinary shape).

### 2.3 Follow-ups (not release 1)

Indian scripts on a curve; ready-made stamp templates; curved text in templates and layout files, with the template "place on another layout" branch (C1); resize and rotate handles (C2); the "outside what prints" warning (C4); Top / Bottom buttons (C5); spreading text to fill an arc (justify); a warning when one ring's own two ends nearly meet; **calendar option A** (block only the date grid's area, so a ring can sit on a month page's photo). A is the costliest item considered: the canvas editor would have to outline every grid (it draws none today) and stop Save while a ring's letters touch one, and the server would need the font, the placement rule and the grid code at submit (`materialize_surfaces`, `services/calendar_layout.py:151`; the customer's `calendarType` passed in; storage faults handled), with a margin wider than the browser/server drift or the editor saves what the server refuses. The poster's per-month overrides (`calendar_layout.py:279-288`) and one photo card serving several months make every ring a test against every month's grid.

## 3. Where curved text works, by layout kind

A ring is a layer on **one card**, like straight text, so it works wherever a card opens in the canvas editor. "Add New Text" is not switched off for any layout kind (`CanvasEditorSidebar.tsx:1133`; only the background tab is hidden on see-through and vector layouts, `:355-358`) **[read]**.

| Layout kind | Release 1 | What to watch |
|---|---|---|
| Generic, one or many print areas | Yes | The ring sits on the whole sheet, not inside one print area. With several cards the customer adds it to each. A generic layout has no card until a photo is added, so no text before that. |
| Front/back, magnet sets, sides of different sizes | Yes, **one code path to teach** | Sides of the same shape swap whole cards, ring included. Between sides of different shapes, everything that is not straight text has its `width` and `height` rescaled (`keepShape`, `side-cards.ts:69-76`) **[read]**; a ring has neither, so without its own branch it gains not-a-number `width` / `height` (null once saved) and its radius is not refitted to the new page (section 7). The branch is needed even after C1 and C2: a side swap is a customer action. |
| Vector PDF layouts | Yes | Letters as outlines. Calendars and books cannot be vector (`layout_admin.py:431-432`) **[read]**. A typed-only design (no photo) cannot be reordered today. |
| Calendar month pages and whole-year poster | **No (D10)** | Month *i* prints photo card *(i mod N)* with its text (`engine.py:1424-1427`) **[read]**, so one ring repeats on every month that reuses the card. The date grid prints **over** text (overlays at `engine.py:890-900`, the grid after, `:918-944`) **[read]**, and the canvas editor draws no grid, so a customer could place a ring under it unseen. Hence no Curve section here, and the server refuses a ring on these canvases (R19). |
| Calendar cover sheets | Yes | No date grid, no repeat. A calendar mask set to print lies over the cover's text **[read for the draw order, inferred for covers]**. |
| Book cover and inner pages | Yes | Customer text is not moved by the gutter shift; only the layout's own built-in items are (`book_layout.py:473-476`) **[read]**. A back cover with no print area has no card, so no text **[inferred]**. |
| Text built into a layout file (any kind), book and calendar overrides | **No (C1)** | Refused at layout save. |
| Templates | **No (C1)** | Refused at template save; Curve hidden on the authoring page. Templates never apply to calendars or books anyway (`api/views/templates.py:61`) **[read]**. |
| Dashboard print sheet (imposition) | Yes, **test it** | The sheet is drawn by the browser (`useImposition.ts:302`, `isExport`) **[read]**, so there the thumbnail renderer is the print. Existing gaps, not part of this work: the Imposition button also shows on vector layouts (`dialogs/DownloadOptionsDialog.tsx:113`), where the sheet is a coloured browser picture and not the vector PDF; and on a product with several sides every card is drawn on the open side's layout **[read, not run]**. |
| See-through background | Yes | No dark fringe (R7). |
| Blurred bleed, "Bleed area" print file, frame picture | Yes | Letters outside what prints are cut or go round the side, as straight text is today. A frame picture is preview only: it can hide letters on screen that will print **[inferred]**. No warning in release 1 (C4). |
| Turned (landscape / portrait) layout | Yes | Customer text is added after the turn. A layout with built-in overlays never turns (`layout_orientation.py:84-85`) **[read]**. |
| Raster PDF export, dashboard, embed | Yes | Same editor, same raster print. |
| Saved design, restore, reorder | Yes, with today's limits | A "photos only" restore drops all text. A design restored onto a layout whose shape changed may have a ring running off the sheet. |
| Phone canvas editor | Yes (R18) | **[not checked]** on a device. |
| Very wide, small or large sheets | Yes, only with R16 | A radius taken from the width runs off the top and bottom of a wide sheet (a mug). |
| Old-design import | No | Imports straight text only (`lib/online-canvas-import.ts:335`) **[read]**. Whether the old tool had curved text is **[not checked]** (needs a real export). |
| Direct partner API | Not applicable | Carries no customer text **[inferred]**. |

## 4. Data shape

### 4.1 The overlay

A new overlay beside `text | shape | image` (the union is at `editor/layout/[name]/types.ts:87`) **[read]**:

```
{ "type": "arcText",
  "id": ...,
  "text": "SUPREMO TEXTILE LTD.",
  "x": 50, "y": 50,           // the CIRCLE'S CENTRE, % of canvas
  "radius": 38,               // % of canvas WIDTH, to the letters' baseline
  "centerAngle": 0,           // degrees; 0 = top, clockwise positive; where the MIDDLE of the text sits
  "reading": "cw",            // "cw": reads clockwise, letter tops outward (top arc)
                              // "ccw": reads left to right along the bottom, tops towards the centre
  "letterSpacing": 0,         // fraction of the font size; negative allowed down to a floor (R12)
  "fontSize": 40,             // print pixels: the size ACTUALLY USED (after any shrink-to-fit)
  "chosenFontSize": 48,       // print pixels: the size the customer chose (proposed name)
  "fontFamily": "Inter", "color": "#000000" }
```

- **No `fontWeight`.** Straight text has none either: `TextOverlay` carries no weight (`types.ts:24-46`), the sidebar has no weight control, the print notes "the editor never sets fontWeight" (`overlay_renderer.py:269`), and the font file endpoint serves weight 400 for every family (`browser_font_data`, `google_fonts.py:158-162`) **[read]**. A ring always prints at 400, and the ring check refuses any other value.
- **Centre, not corner.** A group move changes only `x` and `y` (`shiftOverlays`, `group-selection.ts:73-82`) **[read]**, so a ring moves correctly with no change there.
- **No `rotation` field.** `centerAngle` is the turn. Two ways to turn one thing would disagree.
- **Radius in % of canvas width**, so the ring is a true circle. Starting values and limits come from the **shorter** side (R16).
- **Baseline on the circle.**
- **Position and Shape as data (2026-12-23).** Outside and Middle are `reading: 'cw'`, Inside is `reading: 'ccw'`; Middle's baseline is half a capital height inside Outside's for the same line. The editor also saves the optional `position` (`outside`, `middle`, `inside`) and `shape` (`arc`, `full`) so the buttons show what was chosen. **Only the editor reads them; the print and the checks ignore them** (backend `check_ring` reads known keys only). A ring without them reads as Outside (`cw`) or Inside (`ccw`) and as an Arc, so older rings need no change. There is no largest-span field (D13): every ring may use the whole circle.
- **Two sizes (D14; the field names are a proposal).** `fontSize` stays **the size used**, so anything that already reads that key stays right; `chosenFontSize` is the size the customer chose. Who reads which:
  - **All four renderers and the server's checks read `fontSize` only**, from the design. No renderer works the shrink out for itself.
  - **The editor alone reads and writes `chosenFontSize`**: the size box shows and sets it, and whenever the text, font, radius or spacing changes the editor sets `fontSize` to the chosen size or, if that does not fit the circle, the largest size that fits. So deleting letters lets the text grow back up to the chosen size.
  - **The 9 pt rules:** shrink-to-fit never takes `fontSize` below 9 pt (R11); the small-text warning (R20) judges `fontSize`, which is under 9 pt only when the customer chose it so.
  - A ring without `chosenFontSize` is treated as chosen = used.

### 4.2 Why a new type and not a field on text

- **A new field on a text overlay** would be ignored by an older program: `_draw_text` reads only the keys it knows (`overlay_renderer.py:259-328`) and `check_overlays` ignores unknown fields (`vector_print.py:163-189`) **[read]**. An old worker would **print straight text in the wrong place, silently**. That is the worst outcome.
- **A new type** is at least never mistaken for text. What older code does with it is in 6.4.

## 5. The placement rule (written once, tested in all four places)

*Plain version:* the aim is that every letter sits in the same place on screen and in the printed file. "Kerning" is the small adjustment a font makes to a letter pair ("AV" sits closer than "AA").

### 5.1 The rule

For letters `g1..gn` with kerned advances `a1..an` (print px) and extra spacing `s = letterSpacing × fontSize`:

1. Total length `L = Σ(ai + s)`, minus the trailing `s`.
2. Each letter's **advance midpoint** is at distance `d_i = Σ_{j<i}(aj + s) + ai/2` from the start of the text.
3. The letter sits at `centre + radius·(sin θ, −cos θ)` with its **baseline on the circle**, on an **exact circle** (not a curve approximation).
   - **`cw` (top arc):** `θ_i = centerAngle − L/(2·radius) + d_i/radius`; the letter is turned clockwise by `θ_i`; tops point outward.
   - **`ccw` (bottom arc):** `θ_i = centerAngle + L/(2·radius) − d_i/radius`; the letter is turned by `θ_i + 180°`, so its top points at the centre and the text still reads left to right. No letter is mirrored **[inferred]**; the fixture's `ccw` cases settle it.
4. **All four places anchor the text the same way** (centred on `centerAngle` by its total length), not only space it the same way. The spike found the first letter itself 1.21 px off when this was left to Fabric (15.2).

### 5.2 Which widths, and which font features (the same in all four places)

- **Advances are the font's kerned advances as HarfBuzz gives them** (D8). The pair's kern belongs to the **first** letter of the pair.
- **Font features are fixed: kerning on; ligatures and contextual alternates off (`liga`, `clig`, `calt`, `dlig`).** Reason: the vector print shapes with HarfBuzz's defaults today (`hb.shape(self.hb, buf)`, `vector_print.py:263`) **[read]**, which would turn "fi" into one glyph and let a script font swap letter shapes, while the browser draws one letter at a time and Pillow's basic layout has neither. The spikes ran with kerning on and `liga` / `clig` off. (`dlig` is already off in HarfBuzz's defaults; it is named so nobody turns it on.) The arc code passes the feature set explicitly; **straight text's shaping is not changed**.
- **The unit placed is a cluster** (a base letter with any accents on it), not a single code point. For Latin with ligatures off that is one letter with its marks.
- **Per place:**
  - *Vector PDF:* HarfBuzz with the feature set above.
  - *Raster print:* positions from HarfBuzz, **not** from Pillow's own measuring, which does not kern (15.1). `uharfbuzz` is already a dependency (`requirements.txt:27`) **[read]**.
  - *Editor and thumbnail:* each cluster drawn on its own, so no ligature can form; kerning from the browser's own measuring, each pair's kern attached to the first letter (D11). The code must never set `fontKerning = 'none'`.
  - **Ligatures in the browser's measuring: measured 2026-12-22, the gate is passed with a fix.** Hind's "fi" measures 51.4 as one glyph against 56.2 for the two letters apart, in Chromium and in iOS Safari (simulator), on a canvas that is not on the page. A `featureSettings: '"liga" 0, "clig" 0, "calt" 0, "dlig" 0'` descriptor on the FontFace brings it to 56.2 in both. A ring therefore draws from its own registration of the font file (`"<Family> (print, ring)"`, `ringFontStack` in `lib/overlay-fonts.ts`); straight text keeps its font as it was. Not measured: Firefox, Android. *(Original wording follows.)* A real risk, not measured, and a gate on the browser step (section 14). When the browser measures a pair such as "fi" to find its kern, a font with ligatures may answer with the ligature's width; the spike ran with `liga` / `clig` off, so it never saw this. The canvas 2D context has `fontKerning` and `letterSpacing` but, as far as known, no ligature switch, and CSS on a canvas that is not on the page is the trap PR #520 hit. Likely fixes: a `featureSettings` descriptor on the FontFace, or a served font with those lookups stripped, as `_pinned_inter` does for axes. **The 10-minute check:** with HarfBuzz find a listed font whose "fi" shapes to one glyph; in Chrome and simulator Safari, on an attached and a detached canvas, compare `measureText('fi')` with the ligatures-off advance sum; then again with the descriptor.

### 5.3 "Latin only" (D1), defined by the existing check

A ring's text is first cleaned by `printable_text` (what the font cannot print is left out, as for straight text, `text_coverage.py:260`). If what remains needs a shaping engine (`text_needs_shaping`, `text_coverage.py:198`, which reads the existing script list `_SHAPED_BLOCKS`, `:126-135`) **[read]**, the ring is refused with a message. No new script rule is written. Right-to-left and other unproofed scripts are already removed by `printable_text`, so in practice the refusal is about Indian scripts. The editor should learn the answer from the server (the existing `POST /api/text/printable`) rather than keep a second list in TypeScript **[inferred]**.

Why Indian scripts wait: letters join and reorder (in कि the vowel sign is drawn before the consonant), so the ring must be placed group by group, identically in three engines; and Hindi, Bengali and Punjabi hang from a top line that turning each group separately would break into steps **[inferred]**. Two words tried in the spike are in 15.2.

### 5.4 Sizes and the 9 pt minimum

- **[read]** The size number is the letter size in **pixels of the print file**, used unscaled (`overlay_renderer.py:265`); the PDF converts it through the layout's millimetres (`_points_per_px`, `vector_print.py:587-591`). It is true to print but is not points or millimetres, and the screen is zoomed.
- **9 pt is worked out per layout, never as a fixed pixel number:** `9 pt = 3.175 mm`, so `minimum px = 3.175 × canvas width in px ÷ canvas width in mm` (the inverse of `_points_per_px`). When the layout has no millimetres: `minimum px = 9 × dpi ÷ 72`, with dpi 300 when absent, as `_points_per_px` does. That is 37.5 px **only at 300 DPI**; ops can set a higher DPI, where the same 9 pt is more pixels.
- For information: 9 pt is about 2.3 mm of capital height (estimated, not measured from the font). The size box's smallest value today is 8 (`CanvasEditorSidebar.tsx:1001`) **[read]**, about 0.7 mm at 300 DPI.

## 6. How each place draws it, where they can drift, and version safety

### 6.1 Per place

| Place | What is built | Reuses |
|---|---|---|
| **Vector PDF** (`vector_print.py`) | A new `_arc_text` beside `_text` (`:270-297`): same glyph loop, but each glyph's transform comes from the rule. Black only at the time (the customer's colours since 2026-12-24). The cheapest of the four. | `_Font` (`:240-268`), `printable_text`, the outline pen **[read]** |
| **Raster print** (`overlay_renderer.py`) | A new `_draw_arc_text`: each cluster drawn to a small strip and placed with the existing turn-and-paste helper, including the see-through handling. | `_composite_rotated` (`:520`), the font loader, `_cap` **[read]** |
| **Live editor** (`FabricEditor.tsx`) | A new branch beside the text branch (`:1311-1318`, which builds a `Textbox`): **one Fabric object per ring**, a `FabricText` subclass that places each letter itself (6.2). Scaling and rotation locked and handles hidden (C2). | The font stack, the in-place update, the hold rules |
| **Thumbnail** (`fabric-renderer.ts`) | The same subclass, in the text branch at `:502-508`, sizes multiplied by the thumbnail multiplier. | as above |
| **Vector layout's preview** | The preview of a vector layout is the raster path drawn "shaped" (`engine.py:1149`) **[read]**; the ring there must use the same rule, so two Python engines agree with each other as well as with the browser. | |

No existing code lays text along a circle in any of the four **[read]** (searched for `path` / `arc` / `curve`; the only hits are shape SVG paths). The straight-text layout (`wrap_text`, `layout_text`, `overlay_renderer.py:159-253`) is not reusable: it lays lines in a box.

### 6.2 How the browser places letters (D8)

- **Why not Fabric's own text-on-a-path.** Fabric 7 has it (`FabricText.path`, marked BETA in its source). It measures with the browser and attaches each pair's kern to the **later** letter, where HarfBuzz attaches it to the first; so its totals match the print exactly but single letters are up to 3.6 px and 0.87 degrees off (15.2) **[measured]**. It also wraps a too-long text round onto itself silently.
- **What was built (2026-12-22): not a `FabricText` subclass.** A plain `FabricObject` subclass, `ArcTextObject` (`lib/arc-text-object.ts`), with its own `_render` that draws each cluster with `fillText` at the place the rule gives. It uses nothing private in Fabric, so the pinning test the next bullet asks for is not needed; its box is the whole circle plus the letters' reach (no clipping by the object cache), and a click selects only on a letter (`perPixelTargetFind`). Browser against print, the same two rings (top and bottom, Inter 40 px on 600 px): wedge centroids 0.57 px apart on average, 1.9 px at most (wedges cut some letters in two); no shift improves the overlap. *(The plan as first written follows.)* One `FabricText` subclass per ring overrides Fabric's private `_measureLine` and writes each letter's place, angle and box width from the rule in section 5. This kept one object per overlay, which the editor assumes (`lib/fabric-selection.ts:25-26` looks an overlay up by `__overlayIdx`) **[read]**. Shown to work once in a scratch spike, Chromium only: the drawn ink changed and survived Fabric's own re-measure **[measured, not product code]**.
- **Three catches for the builder:**
  1. On a path Fabric draws each glyph at minus half **its own box width**, so that width must be set to the rule's advance (or the centre offset by the difference).
  2. Fabric's per-letter drawing and the object's size are switched on by a path being set, so a path must still be set, or those two methods overridden too.
  3. `_measureLine` and `__charBounds` are **private**: a Fabric upgrade can break this. A Jest test must pin what is relied on, as `lib/__tests__/fabric-gesture.test.ts` does for the gesture code.
  (Read in the Fabric 7.4.0 build during the spike. The copy installed in the main checkout is 7.2.0 while the lockfile pins 7.4.0, so these were **not re-read on 2026-12-21**; re-read them in 7.4.0 before building.)
- **Where the widths come from (D11):** the browser's own measuring, each pair's kern attached to the first letter; no server call and no new library. If the ligature check (5.2) fails for some fonts, the fallbacks for those are HarfBuzz in the page or widths sent by the server.
- **Not checked under the subclass:** selection, hit testing, typing on the canvas (not offered), Safari.

### 6.3 Where the places can disagree

| Risk | Detail | Handling |
|---|---|---|
| **Letter widths** | Three measuring engines. An error of `e` px in length is an angle error of `e / radius`: on a 40 mm stamp (radius about 150 px at 300 DPI) 3 px is about 1.1 degrees. | One source of widths (5.2); the shared fixture. |
| **Font file** | The editor draws from the print's own font file. For the bundled Inter the browser is served a copy with its axes fixed (weight 400, optical size 14), built by `_pinned_inter` / `browser_font_data` (`services/google_fonts.py:138`, `:158`), served by `GET /api/fonts/file/Inter`; the print still reads the variable file and pins optical size 14 itself (`vector_print.py:246`) **[read]** (PR #520). A ring must load its font through the same stack. | State of Safari: 15.4. |
| **Rounding** | Pillow pastes at whole pixels and does not turn a strip at all under 0.5 degrees; the PDF has no rounding. Worst error of the existing turn-and-paste helper: 0.69 px along the radius (720 angles, Pillow 13) **[measured]**. | Hence the raster target of 1 px and the PDF target of 0.5 px (section 0.4). The golden print test compares the raster only. |
| **Direction and start** | A sign error puts the text at the wrong end of the ring; a bottom arc can come out upside down or backwards. | A fixture case for each. |
| **Baseline or centre line** | If one place used the letter's centre line, the text would sit half a capital height off the ring. | Fixed by the rule (baseline on the circle) and a fixture case. |
| **Unprintable characters** | If one place drops an emoji and another keeps it, the lengths differ and the ring turns. | All four lay out the same remaining letters (R8). |

### 6.4 Version safety: a ring is never printed wrongly in silence

**What code from before this work does with a ring** **[read]**:

- *Raster print:* logs "Unknown overlay type … skipping" and prints **without the ring, reporting success** (`overlay_renderer.py:116-117`). Raster submits check no overlay at all today (`_refuse_vector_design` runs only for vector layouts, `api/views/render.py:31-48`, called at `:750`).
- *Vector print:* refuses loudly, at the submit and again in the worker (`check_overlays`, `vector_print.py:163-189`; `render_vector_pdf`, `:636`, `:647`).
- *Template save:* refuses (`template_decoration.py:83-84`).

Nothing can make an already-old program fail. The protection against it is the deploy rule and the rollback rule in section 11.

**What release 1 does (C3):**

1. **Any failure to draw an `arcText` fails the order; it is never skipped.** Raising inside the drawing code is not enough: the overlay loop swallows every error except `FontUnavailable` (`overlay_renderer.py:118-123`), and the engine swallows the whole overlay step the same way ("continuing without overlays", `layout_engine/engine.py:897-900`) **[read]**. So a missing radius, a bad number or a memory error on one letter would print without the ring and report success. It needs **one dedicated error class** that is re-raised at both of those places and caught in `render_canvas_task` beside `LayoutHasNoFrames` (`api/tasks.py:636`) so the job fails at once without retrying.
2. **Calendars and books wrap any error** in `RuntimeError("Render failed on …")` at three places (`engine.py:1304`, `:1469-1470`, `:1591-1592`) **[read]**, which hides the dedicated error from that catch. Either let it through unwrapped at those three places, or accept that such a job retries three times before failing (still loud, slower). **One-place alternative:** all three wrappers raise `from exc`, so `tasks.py` can test the error's `__cause__` for the dedicated class instead of editing three sites.
3. **A program that has the type but cannot draw it** (for example the shaping library missing in that image) raises the same error.
4. **Every other unknown type keeps today's skip.** So no stored layout or template can start failing, and no scan of stored data is needed.
5. **The submit checks rings before anything is stored**, on raster layouts too, so a bad ring is refused with a message rather than failing later in the worker:
   - **On raster layouts the new check looks at `arcText` overlays only.** Straight text, shapes and images on those layouts behave **exactly as today**: no new caps, no new refusals.
   - **The 5,000-characters-per-side and 100-items-per-side caps exist only on vector layouts** (`check_overlays`, `vector_print.py:158-160`) and stay there. On a vector layout a ring simply counts towards them like any other item.
   - What is checked on a ring: its values are numbers in range (R12), no weight other than 400 (4.1), its own caps (R10), Latin only (5.3), that it fits the whole circle at its `fontSize` (R11), and the calendar rule (R19). Whether two rings run into each other is **not** checked by the server; that is an editor warning only (R22).
6. **`inks_something` must learn the type** (`vector_print.py:192-214`): it has branches for image, shape and text only, so a vector design holding **only** rings would be refused as "nothing to print" **[read]**.

Existing designs are unaffected: none contains an `arcText`, and nothing rewrites saved overlays **[inferred]**.

## 7. Everything that must learn the new type

Where each place is was **[read]** on 2026-12-21. Paths under `editor/layout/[name]/` unless a folder is given.

| Place | What changes |
|---|---|
| `types.ts:87` | add `ArcTextOverlay` to the `Overlay` union |
| `FabricEditor.tsx` | build branch (beside `:1311`); in-place update `applyOverlayToObject` (`:231`, one branch per type); the rebuild signature `needsFullRebuild` (`:780`); the hold rule for an object in the hand; the selection report (`:1664`, names text, shape and image only); the read-back after a move (`:1600`, per type), which for a ring is **`x` and `y` only** (C2) |
| `FabricEditor.tsx:352-354`, `fabric-renderer.ts:496` | the print-font loading filters on `type === 'text'`. Missed for a ring, its font never loads and the browser draws the blank font: **invisible text** in the editor and thumbnail |
| `fabric-renderer.ts:502` | build branch |
| `side-cards.ts:69-76` `keepShape` | **new branch**, before the "same shape, leave it" return: a ring has no `width` / `height`, so on a swap between sides of different shapes today's code would give it not-a-number `width` / `height` (null once saved) and leave its radius unfitted to the new page. Still needed after C1 and C2 (a swap is a customer action). Size it as R16 does (radius follows the page, letter size stays in print pixels) **[inferred]** |
| `useUnprintableText.ts:23` and its other text filters, `canvasText` | they select `type === 'text'`; a ring is skipped unless taught, so emoji would stay and the places would disagree |
| `LayersPanel.tsx:107-109` | an unknown type falls into the image branch (label "Icon"); a ring needs its own row |
| `group-selection.ts:126` `groupAlignments` | tests `type === 'text'`; a ring must count as text there (Centre and Middle only). The group move itself needs no change |
| `lib/fabric-selection.ts:25-26`, the sidebar's selected-layer type | recognise the new kind of layer |
| `CanvasEditorSidebar.tsx` | the Curve section (R1, R2, D6); hidden where the setting, the page (C1) or the calendar rule (D10) says so; the canvas editor already knows the product type and the open side, so D10 is one yes/no passed in |
| `CanvasEditorModal.tsx` Save changes | the collision warning (R22): warn, never block |
| `editor/layouts/templates/[layout]/[id]/page.tsx:666` | pass "no Curve" to the canvas editor (C1) |
| `services/vector_print.py` | `_KINDS`, `_STRINGS`, `_NUMBERS` (`:152-157`), `inks_something`, new `_arc_text`, the dispatch in `render_vector_pdf` (`:636-647`) |
| `services/overlay_renderer.py` | dispatch (`:110-117`), new `_draw_arc_text`, the dedicated error re-raised (`:118-123`) |
| `layout_engine/engine.py` | re-raise at `:897-900`; the three wrappers (`:1304`, `:1469`, `:1591`); the vector preview's shaped drawing (`:1149`) |
| `api/tasks.py:636` | catch the dedicated error, fail without retry |
| `api/views/render.py:31-48`, `:750` | the ring checks of 6.4 item 5, on raster submits too; the calendar refusal (R19): an `arcText` on a calendar canvas whose `surface_key` is not `cover_front` or `cover_back`, a plain type check with no font or grid code |
| Layout save (`api/views/layout_admin.py`; `api/validators.py:134` `_check_overlays` runs for calendars and books only and reads `x, y, width, height`, no `type`) | refuse `arcText` in a layout definition, every product type (C1) |
| `services/template_decoration.py:83-84` | **no change**: it already refuses the type (C1) |
| `layout-template.ts:185` `placeOverlay` | **one guard only in release 1** (built 2026-12-22: an `arcText` is returned as it is, so the type checks and nothing computes not-a-number sizes). **No placement logic.** Its only callers place template decoration (`placeSideOverlays`, `:214`, called from `templateOverlays` `:237` and `template-authoring.ts:41`) **[read]**, and a template cannot hold a ring (C1), so nothing can carry an `arcText` through it. When templates gain rings it needs a branch: its generic branch would set `width` / `height` from fields a ring does not have |
| `services/book_layout.py` gutter shift | **no change**: it moves only the layout's own items, which cannot be rings (C1) |
| `useImposition.ts:302` | no drawing code of its own, but the ring's font must be loaded before the sheet is drawn |
| `services/restore_manifest.py:104-107`, the webhook payload | **no change**: the first reads only `image` overlays, the second carries no overlays |
| The setting | `CURVED_TEXT` on `GET /api/config`, read through `lib/runtime-config.ts` (section 11) |
| `CLAUDE.md`, `docs/` | the drift-trap list gains arc text and its fixture |

**An older editor meeting a ring** (a frontend rollback, or a stale tab): it draws nothing for it and lists it in Layers as "Icon" **[read]**; it probably keeps it in the design and saves it unchanged **[inferred, not run]**. Its submit still sends the ring, and the server checks of 6.4 are what protect that case.

## 8. Requirements

Numbered and testable. Numbers are the original ones; R14, R15 and R17 are not in release 1 (see the Change log).

**Placement**
- **R1.** When a customer adds curved text and types "SUPREMO", it appears on a ring round the centre of what the layout prints, reading clockwise, tops outward, in the live editor and on the card.
- **R2.** When the customer picks Bottom arc, the text reads left to right along the bottom with letter tops towards the centre (the sample's "www.supremo.web").
- **R3.** When the customer changes radius, size, letter spacing or position on the ring, all four places show the change with every letter inside the tolerance set in section 0.4. The tolerance is about each letter, not the total length.
- **R4.** When a group holding a ring is moved, the ring keeps its shape and moves the same distance as the rest.
- **R5.** When the design is saved and reloaded, or restored as a design from the embedding page, the ring is exactly as left.

**Printing**
- **R6.** On a vector layout the PDF holds the ring's letters as outlines (no embedded font, no picture), black, on the arc the customer saw; white text stays white as today.
- **R7.** On a raster layout the print file draws the same arc, including on a see-through background with no dark fringe.
- **R8.** Characters the font cannot print are left out in all four places and the editor says why, as for straight text.
- **R9.** A design with a ring is never printed as straight text and never silently without the ring: release 1 and later either draw it correctly or fail the order with a message (6.4).

**Limits**
- **R10.** A ring holds at most N characters, and a side at most G ring letters in total (numbers set in the limits step; first proposals 100 and 400). These two caps apply on every layout. Nothing else is capped on raster layouts (6.4).
- **R11.** When the text is too long for the whole circle (every shape, D13) the editor shrinks the letters to fit, never below 9 pt; past that the box takes no more letters. When letters are deleted the text grows back, up to the size the customer chose (D14). The print uses the used size saved in the design (`fontSize`, 4.1), never one worked out again. The server's "does it fit" check allows **a small tolerance**, or a ring the editor saved would be refused at submit over a rounding difference.
- **R12.** Radius, size and spacing are bounded: a radius floor so letters cannot fold in on themselves, a spacing floor, and caps on letter size against the sheet (each letter is drawn on its own picture in memory). A value outside the bounds is refused at the submit with a message, never clamped in one place only. Numbers set in the limits step.
- **R13.** Latin only (D1), by the rule in 5.3.

**Every layout kind**
- **R16.** When a ring is added on any sheet (square, wide, tall, tiny, huge) it starts fully inside it: centred on what the layout prints, radius and letter size taken from the **shorter** side.
- **R18.** On a phone every ring control is reachable in the canvas editor's bottom sheet; a ring is **moved by touch and resized by the fields** (C2).
- **R19.** No curved text on a calendar's date grid (D9, D10): the Curve section is absent on month pages and the poster and present on cover sheets, and the server refuses an `arcText` on a calendar canvas whose `surface_key` is not `cover_front` or `cover_back`, whatever the setting says (hiding the control alone would let a direct submit print a ring under the grid). Straight text on calendars is unchanged.
- **R20.** When a ring, or any text on a vector layout, is under 9 pt (5.4), the editor warns and does not block, however the size was set (straight text on a vector layout can still be dragged by a corner to under 9 pt). For a ring being shrunk to fit, R11's floor applies instead.

**Controls (D6, D12, D13, C2, C5)**
- **R21.** The Text tab offers Add text and Add curved text side by side. A selected ring is edited in the sidebar with Shape (Arc, Full circle) and Position (Outside, Middle, Inside) as icon buttons, and Radius, Letter spacing and Position on ring as small number fields with an icon and a unit. A ring has no left / centre / right alignment and no handles; its selection is a dashed line along the letters with a dot at each end (drawn on the editing layer only, never in an export).
- **R22.** When the customer presses Save changes in the canvas editor and two rings' letters run into each other, the editor says so and names what to do (shorten a line, make it smaller, or move it round the ring). **It warns and does not block**: the customer can save as it is, and the submit is never refused for it (D13). *How "run into each other" could be judged (a proposal):* for two rings on the same card whose centres are the same within a small distance, their **angle ranges overlap, compared round the circle (modulo 360, so a ring crossing the top is judged rightly)** (each range is `centerAngle` ± half the text's length over its radius) **and their letter bands overlap** (each band runs from the baseline one capital height outward for `cw`, inward for `ccw`). Rings with different centres are not judged in release 1.

## 9. Edge cases

| Case | Behaviour |
|---|---|
| Empty text | Not drawn, not an error, as straight text (`overlay_renderer.py:261-263`) **[read]**. The editor removes an empty ring when its text box is left, as it does for text **[inferred]**. |
| One letter | Placed at `centerAngle`. |
| Longer than the whole circle | R11. |
| Letters deleted after a shrink | The text grows back, up to the chosen size (D14). |
| Radius made smaller while the text is already at the 9 pt floor | Not specified yet: either the Radius field stops where the text still fits, or the ring is refused with a message. An open engineering point, settled with the limits (section 0.5). |
| Two rings on one circle | Allowed, even when a long line reaches the other one. If their letters run into each other the editor warns at Save changes and does not block (R22). An Outside ring and an Inside ring no longer share one band by default (D12, superseded); two arcs that stop next to each other do not warn. |
| Line break in the text | Not supported: removed in the editor; two rings are two overlays. |
| Spaces | Count in the length. Leading and trailing spaces are trimmed on save, or they shift the centring. |
| Emoji, unprintable characters | Left out everywhere, same remaining letters (R8). |
| Font not available | The job retries then fails rather than printing in another font, as today (`overlay_renderer.py:118-121`) **[read]**. |
| Group selection | A group moves as one and is never resized or turned, as today. |
| Existing data, migration, permissions | No saved design has the type; no database change; same roles as text. |
| Turned layout | Rings are added on the already-turned sheet; nothing turns a design. |
| Setting off, design already has a ring | Still opens, still prints (section 11). |

## 10. Success measure

1. **The stamp operator accepts customer-built round stamps with no redrawing**, on the first 10 orders that use a ring. Read it as: the count of orders where the operator reports a redraw or a rejection for ring text. Target 0.
2. **The four places agree.** The shared fixture passes in all four within the tolerances, and a real-engine pixel test of a ring on the raster print passes. Read it as: the local suites green, and the fixture's expected positions unchanged across a Fabric version bump.

## 11. Rollout, the setting and rollback

**The setting (D4).** One runtime setting, off by default: `CURVED_TEXT = off | vector | all`, where `vector` means layouts marked for vector PDF output. Built like `SERVER_PHOTO_COPIES`: read from `GET /api/config` through `lib/runtime-config.ts`, changed by restarting the backend, no rebuild.

- **It controls only who can add a new ring. It never controls printing.** The server draws any ring it is sent, whatever the setting, and the checks of 6.4 apply at every submit. If "off" refused rings, every saved design and queued job that already holds one would fail the moment someone switched off.
- **It cannot switch rings off for one layout kind only.** If one kind shows a fault after `all`, the choice is back to `vector` or leave it on. The calendar rule (R19) is separate from the setting.
- Templates need no rule here: they cannot hold a ring in release 1 (C1).

**Deploy rule.** The setting is moved off `off` **only after the web server, the workers and the frontend all carry the release, and the worker's image is confirmed to be the new one** (the worker is a separate image and has been stale before; also check `docker ps` shows no worker restarting). Until then nothing can create a ring, so nothing can meet an older program.

**Order.**
1. Deploy backend, workers and frontend with the setting `off`. Confirm all three.
2. Set `vector`. The stamp operator checks a real stamp.
3. Test each layout kind of section 3, then set `all`.

**Rollback.**
- If rings misbehave: **set `off` first and fix forward.** Designs that already hold a ring still print.
- **Never roll the web server or the workers back to a version from before this release once a ring may exist.** Older code does not check raster submits and prints **without the ring, reporting success** (6.4). Waiting for queued jobs is not enough: saved drafts and open tabs can submit a ring days later.
- Rolling the frontend back is safe for printing (section 7, last paragraph).

**Cost on the worker.** Per-letter strips and per-glyph transforms, bounded by R10. A text-heavy side already took 23 s and 0.9 GB at 100 full texts (the comment at `vector_print.py:160`) **[read]**, which is why caps exist; the ring caps are measured the same way in the limits step.

## 12. Risks

- **Drift between engines** (6.3): one rule, one fixture, measured tolerances.
- **An older program meets a ring** (6.4): new type, fail-loud for rings, deploy rule, rollback rule.
- **Private Fabric members** (6.2): a pinning Jest test; re-read on every Fabric upgrade.
- **A ring's box covers what is inside it** (section 0.5).
- **Memory and time per side** (R10, R12).
- **Safari** is the browser most likely to differ; state in 15.4.
- **Two rings colliding** is only warned about, by the owner's choice (D13): a customer who ignores the warning gets overlapping letters in print.
- **Fonts that join letters** ("fi"): the browser's measuring (D11) is unproven for them until the check in 5.2 is run.

## 13. Test plan

1. **Fixture** `storage/parity-fixtures/arc-text.json`, read by a Jest test and a Python test (the pattern of `shape-catalog.json`). Each case gives inputs and the expected place and angle of every letter. Cases: top arc, bottom arc, one letter, a text filling about 300 degrees, negative spacing, a non-square canvas, a scaled canvas (the thumbnail multiplier), a layout above 300 DPI (the 9 pt rule), a word with "fi" (no ligature), an accented letter (one cluster). Sizes are illustrative until real stamp sizes are known (section 0.5): a 40 mm stamp at 300 DPI is about 472 px across, ring radius about 150 px, font 36 to 48 px.
2. **Python, real engine** `services/tests/test_arc_text.py`: each letter's ink on the circle within tolerance; bottom-arc letters not mirrored; clean alpha on a see-through sheet; the PDF's paths read back and compared with the raster at the same points.
3. **Fail-loud tests:** a ring that cannot be drawn fails the job on a generic layout, a calendar and a book (not printed without it); an unknown *other* type is still skipped; a vector design with only rings is accepted. **Refusals (C1):** layout save and template save each refuse an `arcText`; the Curve section is absent on the template authoring page. **Old-worker check:** run a vector design with a ring against a worker built from the commit before this work: it must refuse or fail the job, never print straight text. A raster layout cannot pass this (an old worker skips the ring), so there the protection is the deploy rule only; settle it by running, it was only read.
4. **Submit tests:** a bad ring is refused on a raster layout; **straight text of any length and any number of items on a raster layout is accepted exactly as before**; a ring the editor shrank to fit is accepted (the tolerance of R11); two rings that run into each other are **accepted** (R22 is a warning only).
5. **Golden print** case for a ring on a round badge, beside `round_badge_with_bleed` in `test_print_golden.py`.
6. **Jest:** the subclass's placement against the fixture; the Fabric pinning test; `keepShape` for a ring (no not-a-number); the Curve controls; shrink and grow-back (a long text shrinks, deleting letters returns it to the chosen size and no further, `fontSize` never under 9 pt by shrinking; D14); the collision warning (R22: a long top line over a bottom line in the same band warns and Save still works; two lines that stop next to each other, a top and a bottom line in different bands, and two rings with different centres do not warn); a ring in the hand during the in-place update; undo; group move (R4); the font loading for a ring.
7. **Browser:** a Playwright check that the card's ring and the real print file agree at chosen points (as `e2e/wrap.spec.ts` does), in Chromium and in Safari on the iOS simulator; the dashboard print sheet's ring against the server print of the same card.
8. **Calendar (R19).** Curve absent on month and poster pages, present on cover sheets; a ring sent directly on a month or poster canvas is refused, with the setting on and off; a ring on a cover prints; straight text on a month page is unchanged.
9. **Setting:** with `off`, a saved design holding a ring still opens, submits and prints.
10. **Printed test ring** at 9, 12 and 18 pt from the PDF, and **a real stamp** made by the operator from a sample-style design. Not replaceable by tests; they settle section 0.4.
11. **Per layout kind, before `all`:** one real render of each "Yes" row of section 3, including a swapped pair of sides (same and different shapes), a wrap, a see-through sheet and a turned layout.

## 14. Build order (relative size, no dates)

| Step | What | Size |
|---|---|---|
| 0 | Measuring spike. **Done** (section 15). | S |
| 1 | **Print and safety together (C3):** the type known to every checker (section 7), the fail-loud rule, the submit checks (the fit check against the whole circle and the calendar refusal included, now that D10 and D13 are settled; the limit numbers arrive in step 3), raster `_draw_arc_text`, vector `_arc_text`, the fixture, real-engine and golden tests. Verifiable alone with hand-written JSON. **Then print the test ring.** | L |
| 2 | **Browser renderers.** Gate: the ligature check of 5.2 done (widths otherwise come from the browser's own measuring, D11). The subclass in the editor and thumbnail, in-place update, undo, group move, selection (section 0.5), the pinning test. | L |
| 3 | **Controls and limits:** the Curve section, Shape, Position and the starting values (D6, D12), shrink-to-fit with the two sizes (D14), the collision warning (R22), the limit numbers measured on the worker, messages, the small-text warning, unprintable text, the phone sheet, hiding Curve on calendar month and poster pages (D10; must be in before `all`). | M |
| 4 | **Switch on:** `vector`, real stamp; then every layout kind, then `all`. | M |
| Later | The follow-ups of 2.3. | |

## 15. What was measured (scratch spikes, no product code)

Method: HarfBuzz 0.57 and Pillow 13.0 in Python; Fabric 7.4.0 run in Chromium on a full-circle path of radius 236 px (20 mm at 300 DPI). Fonts: the bundled Inter at optical size 14, and Parisienne. Sizes 2.5, 4 and 6 mm. The harness is not committed; the kern-cause script is `docs/spikes/curved-text/kern_cause.py` with its output beside it.

### 15.1 The Python engines (2026-12-17)

| Measured | Result | What it decides |
|---|---|---|
| Pillow basic layout against HarfBuzz, both without kerning | totals differ by at most 5.5 px (0.67 degrees at 20 mm) | Close, but the raster ring still takes its positions from HarfBuzz |
| HarfBuzz with kerning against without | totals differ by up to 22.6 px (up to 2.7 degrees at each end) | Kerning must be used (D8) |
| Variable Inter with its optical size not pinned | totals off by up to 85 px (about 10 degrees at each end) | The font must be the pinned one everywhere (6.3) |

### 15.2 Fabric's own path layout (2026-12-17, reproduced independently 2026-12-20)

| Measured | Result | What it decides |
|---|---|---|
| Fabric's kerned total against HarfBuzz's | 0.00 px in all 18 cases | The browser and the print agree on total length |
| Fabric's per-letter place against the rule | worst 0.5 to 3.6 px, 0.13 to 0.87 degrees; worst case Parisienne at 6 mm | Fabric's own layout misses the 0.5 degree target, hence D8 |
| Cause | Fabric puts each pair's kern on the later letter, HarfBuzz on the first. Offsets predicted from that match the measured ones within 0.1 px (two fonts at 6 mm, one string, "ACME STAMP CO") | Placing letters ourselves removes it |
| Not re-anchored (first letter taken as Fabric puts it) | Inter worst 3.18 px (0.77 degrees); the first letter is itself 1.21 px off | Rule 5.1 item 4 |
| Fabric's circle | approximated with curves: length 1483.02 against the true 1482.83, up to 0.28 px | Place letters on an exact circle (5.1 item 3) |
| The per-letter subclass | drawn ink changed and survived Fabric's re-measure; Chromium only, two cases | 6.2 |
| Selection box of a full-circle text | 473 × 473 px, the circle's square; per-pixel hit test in the blank centre: no hit | 0.5 |
| Hindi "नमस्ते" and Tamil "தமிழ்" | Fabric 3 groups each, HarfBuzz 3 clusters each | Counts agree on two words only; decides nothing for D1 |

### 15.3 The browser's own kerned widths (2026-12-20) — the evidence behind D11

Each letter's advance taken as its own width plus its pair's kern, attached to the first letter, read from the browser's `measureText`; compared with HarfBuzz (kerning on, ligatures off). 16 cases: 2 fonts, 4 texts, 2 sizes (6 mm and 3.2 mm).

| Browser | Worst per-letter error | Worst running error | At 236 px radius |
|---|---|---|---|
| Playwright Chromium 153 | 0.008 px | 0.098 px | 0.024 degrees |
| The owner's Chrome 159 | 0.008 px | 0.098 px | 0.024 degrees |
| iOS simulator Safari 27.2, Parisienne | 0.000 px | 0.000 px | 0 |
| iOS simulator Safari 27.2, Inter, with the optical size held at 14 | 0.000 px | 0.000 px | 0 |

- **Tested: within 0.1 px in Chromium, the owner's Chrome and the iOS simulator's Safari.** The owner chose this route on 2026-12-21 (D11).
- Kerning is real: Inter "AVATAR To You" at 6 mm carries 32.7 px of it in both the browser and HarfBuzz, and the sum of the pairs equals the whole string's width to 0.000 px in all three browsers. With `fontKerning = 'none'` Chrome loses all of it (7.9 degrees), so the code must never set that.
- The 3.2 mm size was 37.80 px on both sides, not 37.5.

### 15.4 Safari and Inter's optical size

- **The fault (found 2026-12-20):** Safari ignored the editor's optical-size pin for text on a canvas that is not on the page and picked the size from the text size, so Inter was laid out with the wrong cut: up to 5.26 px per letter and 14.2 degrees on a ring, and 4.6% to 8.8% narrower for straight text.
- **Fixed by PR #520 (merged):** `GET /api/fonts/file/Inter` serves Inter with its axes fixed (weight 400, optical size 14), so there is nothing left for the browser to pick; the print is untouched (`_pinned_inter`, `browser_font_data`, `services/google_fonts.py:138`, `:158`) **[read]**. No `font-optical-sizing` style is needed. After it, Safari on the iOS simulator matched Chrome on 12 width measurements of straight text (reported with that PR; not re-run for this document).
- **Still not verified:** a real iPhone; desktop Safari; the real editor page in Safari; other variable fonts that have an optical-size axis of their own (only the bundled Inter is pinned).

### 15.3 The worker, measured (2026-12-22, the backend image under a 2 GB cap)

| Measured | Result | What it decides |
|---|---|---|
| 1 ring of 100 letters on a 472 px stamp sheet, size 40; 4 such rings (the per-side cap of 400) | 0.1 s, 96 to 98 MB | Caps of 100 letters a ring and 400 a side are far inside what the worker takes |
| 100 letters at size 300 on 4800 x 4800 px | 1.9 s, 360 MB | |
| 100 letters at size 900 on 8000 x 8000 px (64 MP) | 11 s, 836 MB | Time and memory grow with the letter size, because each letter is drawn on its own strip |
| 4 rings of 100 letters in the PDF, 8000 x 8000 px | 0.1 s, 252 KB | The PDF is cheap |
| The old cap on a letter, twice the sheet's long side (size 16000 here) | one strip of about 1 GB | **Not safe.** Capped at **half the long side** (`MAX_RING_FONT_OF_LONG_SIDE`, server check and editor) |

## 16. Not verified

- **Built so far (2026-12-22):** steps 1, 2 and 3 (the print, the safety rule, the browser's drawing, the Curve section, the `CURVED_TEXT` setting, shrink-to-fit, the collision warning, the limits). Step 4, switching it on, was done on 2026-12-23. Still owed: the checks on a real stamp and on each kind of layout. The numbers in section 15 are from scratch spikes.
- **Safari, checked on 2026-12-22 on the iOS simulator (iPhone 17, iOS 27.2), phone layout, against a backend serving the pinned Inter (PR #520):** the Curve section shows on the phone sheet's Text tab; a preset adds a ring and it draws; a long text shrinks to fit; the presets and all three sliders are reachable by scrolling the sheet; a tap in the empty middle deselects and a tap on a letter selects; a finger drag by a letter moves the ring (letters past the card's edge are clipped); two rings on one circle show the collision warning after Save changes and the save still goes through. **Placement against the print**, the same two rings as in Chromium: wedge centroids 0.56 px apart on average (1.0 and 2.5 px at most), the same as Chromium. **Safari measures the unpinned variable Inter 4.7% too narrow** ("H" 708.0 against HarfBuzz's 743.2 at 1000 px; with the pinned file 743.2, every string measured equal to HarfBuzz), which is the optical-size trap of PR #520: a ring in a variable font other than the bundled Inter would meet it, and only Inter is pinned. (The first Chromium figure in 6.2 used the unpinned file, which Chromium reads correctly.) **Not checked in Safari:** a real iPhone, desktop Safari for the ring, typing on the phone's real keyboard (the simulator's keyboard dropped the first typed letter, so a ring read "UPREMO"; the field itself held that text), a variable font other than Inter.
- **Step 3, checked in Chromium on 2026-12-22** (a vector layout, `CURVED_TEXT=all`): the Curve section shows beside Add New Text; the three presets add a ring; a long text shrinks and grows back; Bottom arc reads left to right upright at the bottom; a click on a letter selects the ring and a click in the empty middle does not; dragging by a letter moves the ring; Save changes draws it on the card; Save and continue is accepted by the server (202); the worker's PDF outlines lie in the expected band (215.6 to 253.9 px against 216.0 to 253.2). **Not checked here (Safari is above):** a real iPhone (R18), Firefox, Android, a printed ring, the calendar rule in a real calendar, the Curve section hidden by each setting value in a real page (Jest only).
- **Step 2, items from before (some now answered above):** a click on a letter selects the ring, a click in the empty middle does not, dragging a letter moves it (real browser, and Safari); the ring drawn in Safari (only its ligature measuring was checked there); the selection border, which is the whole circle's square; a Shift + drag box inside a big ring picks the ring up (its bounding square, not its letters); a group's Centre / Middle moves the circle's centre, so a top arc will not look centred (decide: refuse rings in group alignment); when the ring's font fails to load the ring falls back to Google's copy, which joins letters, and nothing marks the ring as degraded; the ring's font file is fetched a second time beside the print face (reuse the buffer); the sidebar shows an empty panel for a selected ring until the Curve section exists.
- **Browsers:** Firefox, Android, desktop Safari and a real iPhone for anything; the subclass outside Chromium; a phone for the controls.
- **The collision rule (R22):** the way of judging it is a proposal; nothing has been drawn or tried.
- **Widths (D11):** fonts with ligatures (5.2, a gate), letter spacing, other fonts, sizes below 37.8 px, Indian scripts.
- **Fabric:** the reading behind 6.2 against 7.4.0 on 2026-12-21 (installed copy is 7.2.0); a click on a letter with per-pixel hit testing; which side of a clockwise path Fabric calls "outside" (not needed if the rule's own angles are used).
- **An older editor** keeping an unknown overlay in the saved design unchanged (read, not run).
- **A swap between sides of different shapes** with text on the card (read, not run).
- **Production:** how many vector layouts exist and their sizes; whether the old design tool has curved text.
- **Paper and rubber:** the tolerances, the 9 pt minimum, the operator's acceptance.

## Change log

Dated history only. Nothing here overrides the sections above.

| Date | What changed |
|---|---|
| 2026-12-15 | First written, after PR #495 (vector output phase 1). Six owner questions (Q1 to Q6). |
| 2026-12-16 | Second review: the layout-kind table checked row by row; found that the raster print's two catch-alls would swallow a plain error, that raster submits check no overlays, and that the font loading filters on text. |
| 2026-12-17 | Re-checked against `main` after PRs #504 to #506. Owner answered Q1 to Q6 (now D1 to D6). Owner ruled out the calendar date grid (D9). Measuring spike run (15.1, 15.2): the earlier "no kerning" proposal was replaced by kerned advances. A third check traced the ring-size fault on a side swap and where calendar grid boxes come from. The loss of typed text when swapping vector sides of different shapes was fixed separately (PR #508). |
| 2026-12-19 | Owner decided the Curve section, the presets and sliders, shrink-to-fit, the 9 pt warning, and kerned spacing with per-letter browser placement (D3, D6, D7, D8). Cause of Fabric's per-letter error found. |
| 2026-12-20 | Spike reproduced independently. Browser kerned widths measured in three browsers (15.3). Safari optical-size fault found. Owner's answer on the date grid: disabled there, allowed everywhere else. Rounding of the raster turn-and-paste measured. Independent validation applied (PR #519); wording changed to "vector layouts" (PR #521). |
| 2026-12-20/21 | PR #520 merged: Inter served to the browser with fixed axes; the Safari notes updated (15.4). |
| 2026-12-21 | This rewrite: one statement per fact, history moved here. Owner approved cuts C1 to C5. New open questions O4 (Full ring) and O5 (shrink remembers the size). Added: the fixed font-feature set and clusters (5.2), "Latin only" through the existing check (5.3), 9 pt worked out per layout (5.4), a tolerance on the server's fit check (R11), raster submit checks for rings only (6.4), ring selection on the open list (section 0.5). CTO review applied the same day: no `fontWeight` on a ring, the ligature gate (5.2), the `__cause__` alternative (6.4), the option A cost detail and the old-worker test restored. |
| 2026-12-21 | **Owner answered all five open questions; they are now D10 to D14.** O1 (calendar date grid, A or B) → **B** (D10); option A moved to the follow-ups with its cost notes (2.3). O2 (where the browser gets kerned widths) → **the browser's own measuring** (D11). O3 (Bottom arc one capital height further out) → **yes** (D12). O4 (what Full ring means; arcs held to their half) → **no half limit; a warning at Save changes when two rings' letters run into each other** (D13, new R22); the proposed largest-span field was dropped, and Full ring and Top arc are the same in the saved data. O5 (shrink remembers the chosen size) → **yes** (D14): `fontSize` is the size used, a second field holds the chosen size. |
| 2026-12-23 | Owner feedback, second round: Shape and Position became icon buttons and Radius, Letter spacing and Position on ring small number fields (R21, D6, C2, R18); clicking beside or between letters now selects a ring, by a solid hit band wider than the letters (section 0.5, how a ring is selected). |
| 2026-12-23 | Owner feedback after release: the selection was invisible (now a dashed arc with end dots), the first click waited for the ring font (now fetched when the editor opens), and Full ring equalled Top arc (presets replaced by Shape and Position, entry by an Add curved text button). D6, D12 and D13 changed as recorded there. |

**Requirements: what moved**

| Old | Now |
|---|---|
| R1 to R13, R16, R18, R19, R20 | Same numbers. R10 and R11 reworded (caps for rings only on raster; fit tolerance; fit is against the whole circle, D13; the text grows back to the chosen size, D14). R19 is option B (D10). R18 is now "move by touch, resize by sliders" (C2). |
| R14 (a template's ring placed on another layout) | Follow-up (C1) |
| R15 (ops save a template or layout holding a ring) | Removed; release 1 refuses both (C1) |
| R17 (warning when part of a ring will not print) | Follow-up (C4) |
| — | R21 added: states the decided controls (D6, D12) with cuts C2 and C5 |
| — | R22 added: the collision warning at Save changes (D13) |

**Superseded and removed, so nobody looks for them**

- A separate first release that only knew the type and failed orders; the stricter rule for every unknown type; the scan of stored layouts and templates for stray types (all replaced by C3).
- "Templates follow the switch" and the `placeOverlay` branch as release-1 work (C1).
- Corner scaling of a ring, `arcFromObject`, the rotate handle, the Top / Bottom buttons (C2, C5).
- A fixed 37.5 px minimum (5.4), and `font-optical-sizing: none` as the Safari fix (15.4).
- Owner questions renamed: Q1 → D1, Q2 → D2, Q3 → D3, Q4 → D4, Q5 → D5, Q6 → D6.
