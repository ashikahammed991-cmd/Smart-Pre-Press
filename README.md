# Smart Pre-Press

Press automation for print shops: drop in the customer PDFs, type the quantities, and get the **ups, the paper ratio, the cost and a print-ready imposed PDF** for CTP.

## What it does (v1.0)

1. **Add PDFs or a whole folder.** The trim size comes from each PDF's TrimBox (MediaBox if there is none) and `/Rotate` is respected.
2. **Type the quantity** for every job.
3. **You type the total ups once**, as rows × columns (e.g. 3 × 6 = 18), above the job list, and the quantity of each PDF. The program does the rest:
   - *Combine into shared plates* (default): PDFs are merged onto shared plates. "Combine for: Fewest plates" (default) merges as long as the ups allow, even if that prints more sheets; "Lowest total cost" merges only when that saves money. The ups are shared between the sizes by quantity so every size finishes together. Layouts are always cuttable with straight cuts (rows first, then columns).
   - *Each PDF on its own plates*: every PDF uses all the ups.
   - **Every plate set has exactly the typed total ups and the same press sheet**, so the whole job has one ratio. (Spare ups go to the sizes that need them most.)
   - *Auto press sheet*: the whole job gets the smallest sheet cut from the parent sheet (between your smallest and largest machine sheet) that holds its ups; the **ratio** follows from that. Or choose a fixed sheet size.
   - **Cut marks** at every cut: horizontal ticks (left, right) for the row cuts, vertical ticks (top, bottom) for the column cuts; with mixed sizes each row also gets its own ticks in the bleed gap.
4. **Costing**: paper (parent sheets needed × price, from the ratio, plus make-ready and spoilage sheets), plates, make-ready, machine run, finishing, overhead and profit. The cost of a sheet set is shared between its jobs by the sheet area they use, so you get a cost and a price per piece for every job. Export it as CSV.
5. **Export plate PDF**: one page per sheet side. Front/back jobs (PDFs with two pages) are imposed work-and-turn (the back is mirrored left-to-right). Each page has cut ticks, registration targets, a CMYK colour bar and a slug line.

The artwork is **not re-rendered**: pages are embedded as they are, so vectors stay vectors and images keep their full resolution and their colour spaces.

## Settings

The settings panel shows only the plate layout (like the Illustrator plate dialog): **Rows, Columns, Horizontal GAP, Vertical GAP, Cutting Mark LENGTH, Cutting Mark GAP**, and the total ups. The gap is the distance between trim edges; bleed is shrunk to fit inside it. Everything else (press sheet limits, parent sheet and ratio, plates, machine, finishing, overhead, profit, currency) is under **Advanced**, with sensible defaults. All lengths are in millimetres. Settings are remembered between runs.

## Known limits

- Plates are **composite** CMYK imposed pages. Separate C / M / Y / K plate files need a separation engine and are planned (see ROADMAP.md); a CTP RIP can separate the composite file.
- Only pages 1 (front) and 2 (back) of each PDF are used.
- Every job is one flat piece; booklet / signature imposition is not included yet.
- Cut ticks are drawn at the edges of the printed block; very irregular gang layouts may need the cutter to follow the trim lines.

## Develop

```
npm install
npm run dev       # web preview on http://localhost:1420
npm run tauri dev # desktop app
```

Releases are built by GitHub Actions: push a tag such as `v1.0.0` and installers appear in a draft Release.

The previous Illustrator-style editor is kept in the Git history (tag `v0.8.0`).

MIT licensed.

## v1.7
- **Run** button: nothing is planned until you press Run. Afterwards every plate (sheet side) is shown as an artboard; Export PDF / CSV use exactly these plates. Changing anything marks the result as out of date until Run is pressed again.
- Typed Rows × Columns is now strictly kept (every row has exactly the typed number of columns).

## v1.7.1
- "Max paper waste (%)" option: sets are merged into fewer plates only while the extra printed pieces stay under this limit; when waste would grow, more plates are used (same ups and ratio on all).
- Colour plates are no longer counted; "Plates" = the plate artboards. CMYK separation happens when the PDF is output.

## v1.7.2
- CSV simplified: Plate no, Size, Quantity, Ups, Sheet run, Printed, Extra (+ a Total row per plate).
- "Show plate previews" checkbox hides/shows the plate artboards.

## v1.8
- Top bar with two tabs: **Vector Editor** (VectorCraft, built to WebAssembly by the release workflow and copied into the app by `scripts/copy-editor.mjs`) and **Auto Plate** (this imposition tool). Both stay alive while you switch.
- VectorCraft is © its authors, MIT OR Apache-2.0 (https://github.com/storytold/vectorcraft).

## v1.9 – licence keys
- 7-day trial from the first start, then a licence key is needed. Keys: **Lifetime** or **limited** (e.g. 30 days). Offline, signed with Ed25519; the app only holds the public key.
- Make keys with `tools/License-Maker.html` (open in Chrome/Edge). Step 1 creates the key pair once (keep the private key file secret and backed up; never put it on GitHub). Step 2 makes a key for a customer.
- Put the downloaded `license-public.ts` into `src/` (replace the file) before building the release.

## v1.9.1 – three plans at first start
First start shows three choices: **Free trial (7 days)**, **30-day licence**, **Lifetime licence**. A 30-day key runs 30 days from the day it is activated (the key must be activated within 90 days of making it). License Maker has the matching options.

## v1.9.2
Version 1.9.2: Auto Plate (imposition, ratio, costing, plate PDF), Vector Editor tab, licence keys (7-day trial, 30-day, lifetime), distribution folder (installer + portable). Use your own `src/license-public.ts`.

## v1.9.4 – Windows fonts in the Vector Editor
- The Windows fonts (C:\\Windows\\Fonts and your own installed fonts, files up to 15 MB) are loaded into the Vector Editor in the background after it starts, so they appear in its normal font list. The release workflow patches VectorCraft with `window.vectorcraft.addFont` for this.

## v1.10.0 – Data Merge (like InDesign)
- **Data Merge** button in the top bar opens a panel: *Select Data Source* (Excel .xlsx or CSV/TXT, first row = field names), a field list (select a text object in the Vector Editor and click a field to bind it), *Preview* with ◀ ▶ through the records, and *Create Merged PDF* (record range, template artboard, one record per page, or several records per page in a grid with page size, margin and gap).
- It uses the editor's own variables and data sets (`dataset.import`, `variable.bind`, `dataset.select`, `document.export`).

## v1.10.1
- Data Merge reads CSV (UTF-8, or old ANSI) and Excel "Unicode Text" (.txt, UTF-16, tab separated) files, besides .xlsx.

## v1.10.2 – Data Merge in the Window menu
Data Merge is no longer a button in the top bar. Open it in the Vector Editor: **Window → Data Merge**.

## v1.10.3
The Data Merge panel can be dragged by its title bar (position remembered) and resized from its corner.

## v1.11.0 – Barcodes in Data Merge
Right-click a field in the Data Merge panel → **Generate Barcode** → pick a type. Before that, select in the editor the rectangle (no fill) that marks where the barcode goes. When you create the merged PDF, each record's value is drawn there as a vector barcode.
Types: EAN-13, EAN-8, UPC-A, UPC-E, EAN-2/5, Code 128, GS1-128, Code 39, Code 93, ITF, ITF-14, Codabar, MSI, Pharmacode, QR Code, Data Matrix, PDF417, Aztec. Keep the barcode column as Text in Excel.

## v1.11.1
Fix: build error "Cannot find module bwip-js" (type declaration added).

## v1.11.2
Barcode placement: each barcode can fill the selected area, or sit above/below the selected object (e.g. the number text) with its own width and height in mm. "Print the number" is off by default.

## v1.11.3
Barcodes are drawn on the artboard in the editor as a preview (removed automatically while the merged PDF is made).

## v1.11.4
EAN-13, UPC-A and EAN-8 look like on a pack: longer guard bars and the digits printed one by one under the bars (0 123456 789012 >). Turn on "Print the number under the barcode" to see the digits.

## v1.11.5
Data Merge panel: a ☰ menu (Select Data Source, Remove Data Source, Create Merged PDF…) and the fields as a list, one per line, with ✓ when linked and ▥ for barcode fields.

## v1.11.6
- Files dragged from a folder into the Vector Editor now open/place (the window no longer swallows the drop).
- "Recent Files" menu in the top bar: the last 12 files opened or dropped in the editor, kept between runs.
- Create Merged PDF: the result or error message now stays visible; "several records per page" has a fallback for PDFs that cannot be embedded directly.

## v1.11.7
- The "Recent Files" button is removed from the top bar.
- Data Merge: "Multiple records per page". The tag you select in the template is the first one; rows, columns and gaps (mm) lay out the others from it. If the artboard has no room, the panel shows how much more width/height is needed.

## v1.11.8
- Multiple records per page: "Preview on artboard" shows an outline for every tag slot (blue = fits, red = outside the artboard). It is removed automatically before the merged PDF is made.
- Ctrl+Z / Ctrl+Y (Ctrl+Shift+Z) work while Data Merge is open; preview drawing is taken back first so one Ctrl+Z undoes your last real step.
- Ctrl+click selects the single object inside a group.

## v1.11.9
- Ctrl+Z also works when a checkbox/button in the Data Merge panel has focus, and it undoes barcode assignments/removals (our own undo stack, interleaved with the editor's history).

## v1.11.10
- Clicking a field that is already linked to the selected object unlinks it (undo with Ctrl+Z).
