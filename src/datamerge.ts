// Data Merge for the Vector Editor, like InDesign's Data Merge panel:
//   1. Select Data Source (an Excel .xlsx or a CSV file): every column becomes a field.
//   2. Select a text object in the editor and click a field: the text is bound to the field.
//   3. Preview the records one by one.
//   4. Create the merged PDF: one record per artboard page, or several records per page in a grid.
// It drives the editor through window.vectorcraft (variable.* / dataset.* / document.export).

import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { saveBytes } from "./io";
import { readDataFile, toCsv, type Rows } from "./mergedata";
import { BARCODE_TYPES, barcodeSvg, renderBarcode, typeById, type Rendered } from "./barcode";

interface EditorApi {
  execute?: (command: string, params?: Record<string, unknown>) => Promise<any>;
}

const MM = 72 / 25.4;

/** Where a barcode goes: the bounds of the object that was selected in the editor. */
interface BcBind {
  field: string; // the column's header, as in the file
  type: string; // barcode type id
  ab: number; // artboard index
  x: number;
  y: number;
  w: number;
  h: number;
  mode: "fill" | "above" | "below"; // fill = the selected area itself; above/below = next to the selected object
  wMm: number; // size used by above/below
  hMm: number;
}

/** The barcode rectangle in PDF points (origin bottom-left) for one placement. */
function bcGeom(b: BcBind, k: number, abr: { x: number; y: number }, ph: number): { left: number; bottom: number; rw: number; rh: number } {
  const sw = b.w * k;
  const sh = b.h * k;
  const sl = (b.x - abr.x) * k;
  const st = (b.y - abr.y) * k; // distance of the object's top edge from the page top
  if (b.mode === "fill") return { left: sl, bottom: ph - st - sh, rw: sw, rh: sh };
  const rw = b.wMm * MM;
  const rh = b.hMm * MM;
  const gap = 1 * MM;
  const left = sl + (sw - rw) / 2;
  return { left, bottom: b.mode === "above" ? ph - (st - gap) : ph - (st + sh + gap) - rh, rw, rh };
}

/** The barcode's rectangle in document units (top-left origin; one unit = one point). */
function bcRectDoc(b: BcBind): { x: number; y: number; w: number; h: number } {
  if (b.mode === "fill") return { x: b.x, y: b.y, w: b.w, h: b.h };
  const w = b.wMm * MM;
  const h = b.hMm * MM;
  const gap = 1 * MM;
  return { x: b.x + (b.w - w) / 2, y: b.mode === "above" ? b.y - gap - h : b.y + b.h + gap, w, h };
}

/** SVG path data of a rendered barcode placed in `r` (document units), for the editor's preview. */
function bcPathData(code: Rendered, r: { x: number; y: number; w: number; h: number }, textH: number): string {
  const areaH = r.h - textH;
  const f = (n: number): string => String(Math.round(n * 1000) / 1000);
  if (code.kind === "bars") {
    const sx = r.w / code.width;
    const t = code.frame ? Math.min(code.frame * sx, areaH * 0.2) : 0;
    let d = code.bars
      .map(([x, w, tall]) => {
        const ext = tall && textH > 0 ? textH * 0.55 : 0;
        return `M${f(r.x + x * sx)} ${f(r.y + t)}h${f(w * sx)}v${f(areaH - 2 * t + ext)}h${f(-w * sx)}Z`;
      })
      .join("");
    if (t) {
      const fx = (code.frame ?? 0) * sx;
      d += `M${f(r.x)} ${f(r.y)}h${f(r.w)}v${f(t)}h${f(-r.w)}Z`;
      d += `M${f(r.x)} ${f(r.y + areaH - t)}h${f(r.w)}v${f(t)}h${f(-r.w)}Z`;
      d += `M${f(r.x)} ${f(r.y + t)}h${f(fx)}v${f(areaH - 2 * t)}h${f(-fx)}Z`;
      d += `M${f(r.x + r.w - fx)} ${f(r.y + t)}h${f(fx)}v${f(areaH - 2 * t)}h${f(-fx)}Z`;
    }
    return d;
  }
  const k = Math.min(r.w / code.width, areaH / code.height);
  const ox = r.x + (r.w - code.width * k) / 2;
  const oy = r.y + (areaH - code.height * k) / 2;
  const toks = code.path.match(/[a-zA-Z]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
  let out = "";
  let cmd = "";
  for (let i = 0; i < toks.length; ) {
    if (/[a-zA-Z]/.test(toks[i])) {
      cmd = toks[i++];
      if (cmd === "Z" || cmd === "z") out += "Z";
      continue;
    }
    const n = (): number => Number(toks[i++]);
    switch (cmd) {
      case "M": case "L": out += `${cmd}${f(ox + n() * k)} ${f(oy + n() * k)}`; if (cmd === "M") cmd = "L"; break;
      case "m": case "l": out += `${cmd}${f(n() * k)} ${f(n() * k)}`; if (cmd === "m") cmd = "l"; break;
      case "H": out += `H${f(ox + n() * k)}`; break;
      case "V": out += `V${f(oy + n() * k)}`; break;
      case "h": out += `h${f(n() * k)}`; break;
      case "v": out += `v${f(n() * k)}`; break;
      default: throw new Error("preview: unsupported path command " + cmd);
    }
  }
  return out;
}

function drawBarcode(page: PDFPage, font: PDFFont, r: Rendered, left: number, bottom: number, rw: number, rh: number, showText: boolean): void {
  const black = rgb(0, 0, 0);
  const labelled = r.kind === "bars" && !!r.labels;
  const textH = showText && (r.caption || labelled) ? rh * 0.18 : 0;
  const areaH = rh - textH;
  const areaBottom = bottom + textH;
  if (r.kind === "bars") {
    const sx = rw / r.width;
    const t = r.frame ? Math.min(r.frame * sx, areaH * 0.2) : 0;
    for (const [x, w, tall] of r.bars) {
      // the guard bars of EAN/UPC reach down into the digit line
      const ext = tall && textH > 0 ? textH * 0.55 : 0;
      page.drawRectangle({ x: left + x * sx, y: areaBottom + t - ext, width: w * sx, height: areaH - 2 * t + ext, color: black, borderWidth: 0 });
    }
    if (t) {
      const fx = (r.frame ?? 0) * sx;
      const box = (x: number, y: number, w: number, h: number): void => page.drawRectangle({ x, y, width: w, height: h, color: black, borderWidth: 0 });
      box(left, areaBottom, rw, t);
      box(left, areaBottom + areaH - t, rw, t);
      box(left, areaBottom + t, fx, areaH - 2 * t);
      box(left + rw - fx, areaBottom + t, fx, areaH - 2 * t);
    }
  } else {
    const k = Math.min(rw / r.width, areaH / r.height);
    const dw = r.width * k;
    const dh = r.height * k;
    // pdf-lib draws an SVG path from its top-left corner, y pointing down
    page.drawSvgPath(r.path, { x: left + (rw - dw) / 2, y: areaBottom + areaH - (areaH - dh) / 2, scale: k, color: black, borderWidth: 0 });
  }
  if (textH > 0 && r.kind === "bars" && r.labels) {
    // digits one by one under their bars, like on a pack: 0 | 123456 | 789012 >
    const sx = rw / r.width;
    const size = Math.min(textH * 0.85, (7 * sx) / 0.62);
    for (const g of r.labels) {
      const cell = g.span / g.t.length;
      for (let i = 0; i < g.t.length; i++) {
        const cx = left + (g.cx - g.span / 2 + (i + 0.5) * cell) * sx;
        const wd = font.widthOfTextAtSize(g.t[i], size);
        page.drawText(g.t[i], { x: cx - wd / 2, y: bottom + textH * 0.12, size, font, color: black });
      }
    }
  } else if (textH > 0) {
    let size = textH * 0.9;
    const tw = font.widthOfTextAtSize(r.caption, size);
    if (tw > rw * 0.98) size *= (rw * 0.98) / tw;
    const w2 = font.widthOfTextAtSize(r.caption, size);
    page.drawText(r.caption, { x: left + (rw - w2) / 2, y: bottom + textH * 0.2, size, font, color: black });
  }
}

function api(): EditorApi | null {
  try {
    const f = document.getElementById("vc-frame") as HTMLIFrameElement | null;
    const w = f?.contentWindow as (Window & { vectorcraft?: EditorApi }) | null | undefined;
    return w?.vectorcraft ?? null;
  } catch {
    return null;
  }
}

function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e));

export function initDataMerge(): void {
  const panel = document.createElement("div");
  panel.id = "dm-panel";
  panel.hidden = true;
  panel.innerHTML = `
    <div class="dm-head"><b>Data Merge</b><span class="dm-hbtns"><button id="dm-menu" title="Menu">☰</button><button id="dm-close" title="Close">×</button></span></div>
    <div id="dm-dd" hidden>
      <button id="dm-m-pick">Select Data Source…</button>
      <button id="dm-m-remove" disabled>Remove Data Source</button>
      <div class="dm-dd-sep"></div>
      <button id="dm-m-make" disabled>Create Merged PDF…</button>
    </div>
    <div class="dm-body">
      <button id="dm-pick" class="primary">Select Data Source…</button>
      <input id="dm-file" type="file" accept=".xlsx,.csv,.txt,.tsv" hidden />
      <div id="dm-info" class="dm-dim">No data source yet. Use a CSV or an Excel “Unicode Text” (.txt) file (or .xlsx); the first row holds the field names.</div>
      <div id="dm-fields-title" class="dm-title" hidden>Fields <span class="dm-dim">– select a text object in the editor, then click a field (✓ = linked). Right-click a field to make it a barcode.</span></div>
      <div id="dm-fields"></div>
      <div id="dm-bc-wrap" hidden>
        <div class="dm-title">Barcodes</div>
        <label class="dm-row"><input type="checkbox" id="dm-bc-text" /> Print the number under the barcode (leave off if the tag already shows it)</label>
        <div id="dm-bc"><span class="dm-dim">None yet. In the editor select a rectangle where the barcode should go (or the number text, to put the barcode above it), then right-click a field → Generate Barcode.</span></div>
      </div>
      <div id="dm-prev" hidden>
        <div class="dm-title">Preview</div>
        <div class="dm-row"><button id="dm-back">◀</button><span id="dm-rec">1 / 1</span><button id="dm-next">▶</button></div>
      </div>
      <div id="dm-out" hidden>
        <div class="dm-title">Create Merged PDF <button id="dm-out-x" title="Close">×</button></div>
        <div class="dm-row">Records <input id="dm-from" type="number" min="1" value="1" /> to <input id="dm-to" type="number" min="1" value="1" /></div>
        <div class="dm-row">Template artboard <input id="dm-ab" type="number" min="1" value="1" /></div>
        <label class="dm-row"><input type="radio" name="dm-mode" value="single" checked /> One record per page</label>
        <label class="dm-row"><input type="radio" name="dm-mode" value="grid" /> Multiple records per page</label>
        <div id="dm-grid" hidden>
          <label class="dm-row"><input type="checkbox" id="dm-gprev" checked /> Preview on artboard</label>
          <div class="dm-dim">Select the first tag in the editor (the whole tag, grouped), then press the button. The other tags follow it in rows and columns.</div>
          <div class="dm-row"><button id="dm-tag">Use selection as first tag</button></div>
          <div id="dm-tag-info" class="dm-dim">No first tag set yet.</div>
          <div class="dm-row">Rows <input id="dm-rows" type="number" min="0" value="1" /> Columns <input id="dm-cols" type="number" min="0" value="1" /> <span class="dm-dim">(0 = as many as fit)</span></div>
          <div class="dm-row">Gap: horizontal <input id="dm-gx" type="number" min="0" step="0.5" value="3" /> vertical <input id="dm-gy" type="number" min="0" step="0.5" value="3" /> mm</div>
          <div id="dm-fit"></div>
        </div>
        <button id="dm-make" class="primary">Create</button>
      </div>
      <div id="dm-msg"></div>
    </div>`;
  document.body.appendChild(panel);

  // Drag the panel by its title bar, like any other window; the position is remembered.
  const head = panel.querySelector<HTMLElement>(".dm-head")!;
  const place = (x: number, y: number): void => {
    const nx = Math.min(Math.max(0, x), window.innerWidth - 80);
    const ny = Math.min(Math.max(0, y), window.innerHeight - 40);
    panel.style.left = nx + "px";
    panel.style.top = ny + "px";
    panel.style.right = "auto";
  };
  try {
    const sv = JSON.parse(localStorage.getItem("spp-dm-pos") || "null") as { x: number; y: number } | null;
    if (sv) place(sv.x, sv.y);
  } catch { /* ignore */ }
  head.addEventListener("pointerdown", (e) => {
    if ((e.target as HTMLElement).closest("button")) return;
    const r = panel.getBoundingClientRect();
    const dx = e.clientX - r.left;
    const dy = e.clientY - r.top;
    head.setPointerCapture(e.pointerId);
    const move = (m: PointerEvent): void => place(m.clientX - dx, m.clientY - dy);
    const up = (): void => {
      head.removeEventListener("pointermove", move);
      head.removeEventListener("pointerup", up);
      try {
        const q = panel.getBoundingClientRect();
        localStorage.setItem("spp-dm-pos", JSON.stringify({ x: q.left, y: q.top }));
      } catch { /* ignore */ }
    };
    head.addEventListener("pointermove", move);
    head.addEventListener("pointerup", up);
    e.preventDefault();
  });

  const $ = <T extends HTMLElement>(id: string): T => panel.querySelector("#" + id) as T;
  const msg = $("dm-msg");
  const say = (t: string, bad = false): void => {
    msg.textContent = t;
    msg.className = bad ? "bad" : "";
  };

  let names: string[] = [];
  let records: string[][] = [];
  const bcs: BcBind[] = [];
  // barcode list changes are not editor steps: keep our own undo stack, tied to the editor's history length
  const hostUndo: Array<{ snap: BcBind[]; len: Promise<number> }> = [];
  const pushHost = (): void => {
    const snap = bcs.map((b) => ({ ...b }));
    const len = (async () => {
      const h = await histLen();
      return h === pvEnd && pvBase >= 0 ? pvBase : h;
    })();
    hostUndo.push({ snap, len });
    if (hostUndo.length > 100) hostUndo.shift();
  };
  const boundSet = new Set<string>(); // fields that were linked to an object in the editor
  const fieldRows = new Map<string, HTMLElement>();
  let headers: string[] = [];
  let count = 0;
  let cur = 0;

  const editor = (): EditorApi | null => {
    const a = api();
    if (!a?.execute) {
      say("The Vector Editor is not ready. Open the Vector Editor tab and wait until it has loaded.", true);
      return null;
    }
    return a;
  };


  // ---- barcodes: right-click a field, pick a type -------------------------------------------
  const labelOf = (h: string): string => h.replace(/^[#@]/, "");
  const bcWrap = $("dm-bc-wrap");
  /** The mark next to each field: ✓ once it is linked, ▥ with the type when it is a barcode. */
  const updateMarks = (): void => {
    for (const [h, row] of fieldRows) {
      const mark = row.querySelector<HTMLElement>(".dm-fmark")!;
      const bc = bcs.filter((b) => b.field === h);
      const parts: string[] = [];
      if (boundSet.has(h)) parts.push("✓");
      if (bc.length) parts.push("▥ " + [...new Set(bc.map((b) => typeById(b.type)?.label ?? b.type))].join(", "));
      mark.textContent = parts.join("  ");
      row.classList.toggle("on", parts.length > 0);
    }
  };
  const bcList = $("dm-bc");
  const bcText = $<HTMLInputElement>("dm-bc-text");
  bcText.addEventListener("change", () => void redrawPreview());

  const ctx = document.createElement("div");
  ctx.id = "dm-ctx";
  ctx.hidden = true;
  document.body.appendChild(ctx);
  const closeCtx = (): void => {
    ctx.hidden = true;
  };
  document.addEventListener("pointerdown", (e) => {
    if (!ctx.hidden && !ctx.contains(e.target as Node)) closeCtx();
  }, true);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeCtx();
  });
  window.addEventListener("blur", closeCtx);

  const refreshBarcodes = async (): Promise<void> => {
    updateMarks();
    bcWrap.hidden = headers.length === 0;
    bcList.textContent = "";
    if (!bcs.length) {
      const d = document.createElement("span");
      d.className = "dm-dim";
      d.textContent = "None yet. In the editor select a rectangle where the barcode should go, then right-click a field → Generate Barcode.";
      bcList.appendChild(d);
      return;
    }
    for (const b of bcs.slice()) {
      const row = document.createElement("div");
      row.className = "dm-bc-row";
      const pre = document.createElement("span");
      pre.className = "dm-bc-pre";
      const lab = document.createElement("span");
      lab.className = "dm-bc-lab";
      lab.textContent = `${labelOf(b.field)} → ${typeById(b.type)?.label ?? b.type} (artboard ${b.ab + 1})`;
      const del = document.createElement("button");
      del.textContent = "×";
      del.title = "Remove this barcode";
      del.addEventListener("click", () => {
        const i = bcs.indexOf(b);
        if (i >= 0) {
          pushHost();
          bcs.splice(i, 1);
        }
        void refreshBarcodes();
        void redrawPreview();
      });
      row.append(pre, lab, del);
      bcList.appendChild(row);
      const opt = document.createElement("div");
      opt.className = "dm-bc-opt";
      const sel = document.createElement("select");
      for (const [v, t] of [["fill", "Fill the selected area"], ["above", "Above the selected object"], ["below", "Below the selected object"]] as const) {
        const o = document.createElement("option");
        o.value = v;
        o.textContent = t;
        sel.appendChild(o);
      }
      sel.value = b.mode;
      const mk = (label: string, val: number, set: (n: number) => void): HTMLInputElement => {
        const l = document.createElement("label");
        l.textContent = label + " ";
        const inp = document.createElement("input");
        inp.type = "number";
        inp.min = "3";
        inp.step = "1";
        inp.value = String(val);
        inp.addEventListener("change", () => {
          const n = Number(inp.value);
          if (n > 0) {
            set(n);
            void redrawPreview();
          }
        });
        l.appendChild(inp);
        opt.appendChild(l);
        return inp;
      };
      opt.prepend(sel);
      const wIn = mk("W", b.wMm, (n) => (b.wMm = n));
      const hIn = mk("H", b.hMm, (n) => (b.hMm = n));
      const sync = (): void => {
        wIn.disabled = hIn.disabled = b.mode === "fill";
      };
      sel.addEventListener("change", () => {
        b.mode = sel.value as BcBind["mode"];
        sync();
        void redrawPreview();
      });
      sync();
      const mmTxt = document.createElement("span");
      mmTxt.className = "dm-dim";
      mmTxt.textContent = "mm";
      opt.appendChild(mmTxt);
      bcList.appendChild(opt);
      const col = headers.indexOf(b.field);
      try {
        const r = await renderBarcode(b.type, records[cur]?.[col] ?? "");
        pre.innerHTML = barcodeSvg(r);
        pre.title = r.caption || "";
      } catch (e) {
        pre.textContent = "⚠";
        pre.title = errText(e);
        lab.title = errText(e);
        lab.classList.add("bad");
      }
    }
  };

  const assignBarcode = async (field: string, type: string): Promise<void> => {
    const ed = editor();
    if (!ed?.execute) return;
    try {
      const info = await ed.execute("document.inspect", { depth: 0 });
      const sb = info?.selectionBounds;
      if (!sb || !(sb.width > 0) || !(sb.height > 0)) {
        say("First select the object that marks the barcode area in the editor (a rectangle, no fill is best), then right-click the field again.", true);
        return;
      }
      const abs: Array<{ x: number; y: number; width: number; height: number }> = Array.isArray(info.artboards) ? info.artboards : [];
      const cx = sb.x + sb.width / 2;
      const cy = sb.y + sb.height / 2;
      let ab = abs.findIndex((a) => cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height);
      if (ab < 0) ab = 0;
      // a flat object (a line of text) cannot hold a barcode: put the barcode above it
      const flat = sb.height < sb.width * 0.3;
      const item: BcBind = { field, type, ab, x: sb.x, y: sb.y, w: sb.width, h: sb.height, mode: flat ? "above" : "fill", wMm: 40, hMm: 12 };
      const same = bcs.findIndex((b) => b.field === field && Math.abs(b.x - item.x) < 0.5 && Math.abs(b.y - item.y) < 0.5);
      pushHost();
      if (same >= 0) bcs[same] = item;
      else bcs.push(item);
      say(`${typeById(type)?.label} barcode set for “${labelOf(field)}” on artboard ${ab + 1}.`);
      await refreshBarcodes();
      void redrawPreview();
    } catch (e) {
      say(errText(e), true);
    }
  };

  const showCtx = (field: string, x: number, y: number): void => {
    ctx.textContent = "";
    const head = document.createElement("div");
    head.className = "dm-ctx-head";
    head.textContent = `Generate Barcode – ${labelOf(field)}`;
    ctx.appendChild(head);
    for (const kind of ["1D", "2D"] as const) {
      const sub = document.createElement("div");
      sub.className = "dm-ctx-sub";
      sub.textContent = kind === "1D" ? "Linear barcodes" : "2D barcodes";
      ctx.appendChild(sub);
      for (const t of BARCODE_TYPES.filter((q) => q.kind === kind)) {
        const it = document.createElement("button");
        it.className = "dm-ctx-item";
        it.textContent = t.label;
        it.title = t.hint;
        it.addEventListener("click", () => {
          closeCtx();
          void assignBarcode(field, t.id);
        });
        ctx.appendChild(it);
      }
    }
    if (bcs.some((b) => b.field === field)) {
      const rm = document.createElement("button");
      rm.className = "dm-ctx-item dm-ctx-rm";
      rm.textContent = "Remove barcode from this field";
      rm.addEventListener("click", () => {
        closeCtx();
        for (let i = bcs.length - 1; i >= 0; i--) if (bcs[i].field === field) bcs.splice(i, 1);
        void refreshBarcodes();
        void redrawPreview();
      });
      ctx.appendChild(rm);
    }
    ctx.hidden = false;
    ctx.style.left = Math.max(4, Math.min(x, window.innerWidth - ctx.offsetWidth - 8)) + "px";
    ctx.style.top = Math.max(4, Math.min(y, window.innerHeight - ctx.offsetHeight - 8)) + "px";
  };


  // ---- preview of the barcodes on the artboard (removed again before the merged PDF is made) ----
  let pvIds: number[] = [];
  let pvBusy = false;
  let pvAgain = false;
  let pvBase = -1; // history length before the preview was drawn
  let pvEnd = -1; // history length right after it was drawn
  const histLen = async (): Promise<number> => {
    const ed = editor();
    const info = await ed?.execute?.("document.inspect", { depth: 0 });
    return Array.isArray(info?.history) ? info.history.length : -1;
  };
  const gridOn = (): boolean =>
    (panel.querySelector('input[name="dm-mode"]:checked') as HTMLInputElement).value === "grid" && $<HTMLInputElement>("dm-gprev").checked;
  const clearPreview = async (): Promise<void> => {
    const ed = editor();
    if (!ed?.execute || !pvIds.length) return;
    const ids = pvIds;
    pvIds = [];
    try {
      await ed.execute("object.delete", { ids });
    } catch {
      try {
        await ed.execute("select.set", { ids });
        await ed.execute("edit.clear", {});
      } catch { /* the objects may already be gone */ }
    }
  };
  const redrawPreview = async (): Promise<void> => {
    if (pvBusy) {
      pvAgain = true;
      return;
    }
    pvBusy = true;
    try {
      do {
        pvAgain = false;
        const ed = editor();
        const h0 = await histLen();
        if (h0 !== pvEnd) pvBase = h0; // the user did something since: this is the new state without a preview
        await clearPreview();
        if (!ed?.execute) break;
        if (gridOn() && firstTag) {
          try {
            const abr = await artboardOf(firstTag.ab);
            if (abr) {
              const f = fitOf(firstTag, abr);
              const gx = num("dm-gx", 0) * MM;
              const gy = num("dm-gy", 0) * MM;
              for (let r = 0; r < f.rows; r++) {
                for (let c = 0; c < f.cols; c++) {
                  const x = firstTag.x + c * (firstTag.w + gx);
                  const y = firstTag.y + r * (firstTag.h + gy);
                  const out = x + firstTag.w > abr.x + abr.width + 0.05 || y + firstTag.h > abr.y + abr.height + 0.05;
                  const d = `M ${x} ${y} L ${x + firstTag.w} ${y} L ${x + firstTag.w} ${y + firstTag.h} L ${x} ${y + firstTag.h} Z`;
                  const made = await ed.execute("path.create", { d });
                  const id = made?.id as number;
                  await ed.execute("paint.setFill", { id, none: true, focus: false });
                  await ed.execute("paint.setStroke", { id, color: out ? "#ff0000" : "#0090ff", focus: false });
                  pvIds.push(id);
                }
              }
            }
          } catch { /* the preview is only a help */ }
        }
        if (!bcs.length || !headers.length) {
          await ed.execute("select.none", {}).catch(() => undefined);
          pvEnd = await histLen();
          break;
        }
        for (const b of bcs) {
          try {
            const code = await renderBarcode(b.type, records[cur]?.[headers.indexOf(b.field)] ?? "");
            const rc = bcRectDoc(b);
            const textH = bcText.checked && (code.caption || (code.kind === "bars" && code.labels)) ? rc.h * 0.18 : 0;
            const made = await ed.execute("path.create", { d: bcPathData(code, rc, textH) });
            const id = made?.id as number;
            await ed.execute("paint.setFill", { id, color: "#000000", focus: false });
            await ed.execute("paint.setStroke", { id, none: true, focus: false });
            pvIds.push(id);
            if (textH > 0) {
              const size = textH * 0.85;
              const sx = rc.w / (code.kind === "bars" ? code.width : 1);
              const parts = code.kind === "bars" && code.labels ? code.labels.map((g) => ({ t: g.t, cx: rc.x + g.cx * sx })) : [{ t: code.caption, cx: rc.x + rc.w / 2 }];
              for (const g of parts) {
                const t = await ed.execute("text.create", { x: g.cx, y: rc.y + rc.h - textH * 0.2, text: g.t, size, justify: "center" });
                if (typeof t?.id === "number") pvIds.push(t.id);
              }
            }
          } catch { /* a bad value shows as ⚠ in the list; nothing is drawn for it */ }
        }
        await ed.execute("select.none", {}).catch(() => undefined);
        pvEnd = await histLen();
      } while (pvAgain);
    } finally {
      pvBusy = false;
    }
  };

  const showRecord = async (i: number): Promise<void> => {
    const a = editor();
    if (!a?.execute || !names.length) return;
    cur = Math.min(Math.max(0, i), names.length - 1);
    $("dm-rec").textContent = `${cur + 1} / ${names.length}`;
    try {
      const r = await a.execute("dataset.select", { name: names[cur] });
      if (r && typeof r === "object" && r.warning) say(String(r.warning));
      else say("");
      void refreshBarcodes();
      void redrawPreview();
    } catch (e) {
      say(errText(e), true);
    }
  };

  // Window > Data Merge inside the Vector Editor posts {spp:"spp:data-merge"} to this page.
  window.addEventListener("message", (ev) => {
    const d = ev.data as { spp?: string } | null;
    if (d && d.spp === "spp:data-merge") panel.hidden = !panel.hidden;
  });
  $("dm-close").addEventListener("click", () => (panel.hidden = true));
  $("dm-pick").addEventListener("click", () => $<HTMLInputElement>("dm-file").click());

  // ☰ menu: Select / Remove Data Source, Create Merged PDF…
  const dd = $("dm-dd");
  const syncMenu = (): void => {
    $<HTMLButtonElement>("dm-m-remove").disabled = headers.length === 0;
    $<HTMLButtonElement>("dm-m-make").disabled = headers.length === 0;
  };
  $("dm-menu").addEventListener("click", (e) => {
    e.stopPropagation();
    dd.hidden = !dd.hidden;
  });
  panel.addEventListener("pointerdown", (e) => {
    if (!dd.hidden && !dd.contains(e.target as Node) && e.target !== $("dm-menu")) dd.hidden = true;
  });
  $("dm-m-pick").addEventListener("click", () => {
    dd.hidden = true;
    $<HTMLInputElement>("dm-file").click();
  });
  $("dm-m-make").addEventListener("click", () => {
    dd.hidden = true;
    $("dm-out").hidden = false;
    $("dm-out").scrollIntoView({ block: "nearest" });
  });
  $("dm-out-x").addEventListener("click", () => ($("dm-out").hidden = true));
  $("dm-m-remove").addEventListener("click", () => {
    dd.hidden = true;
    void (async () => {
      const a = editor();
      try {
        say("Removing the data source…");
        await clearPreview();
        if (a?.execute && names.length) {
          await a.execute("dataset.delete", { names }).catch(() => undefined);
          const vars = headers.map((h) => h.replace(/^[#@]/, ""));
          await a.execute("variable.delete", { names: vars }).catch(() => undefined);
        }
        names = [];
        headers = [];
        records = [];
        count = 0;
        cur = 0;
        bcs.length = 0;
        hostUndo.length = 0;
        boundSet.clear();
        fieldRows.clear();
        $("dm-fields").textContent = "";
        $("dm-fields-title").hidden = true;
        $("dm-prev").hidden = true;
        $("dm-out").hidden = true;
        bcWrap.hidden = true;
        $("dm-info").textContent = "No data source yet. Use a CSV or an Excel “Unicode Text” (.txt) file (or .xlsx); the first row holds the field names.";
        syncMenu();
        void refreshBarcodes();
        say("Data source removed. The text in the layout stays as it was last shown.");
      } catch (e) {
        say(errText(e), true);
      }
    })();
  });

  $<HTMLInputElement>("dm-file").addEventListener("change", (ev) => {
    const f = (ev.target as HTMLInputElement).files?.[0];
    (ev.target as HTMLInputElement).value = "";
    if (!f) return;
    void (async () => {
      const a = editor();
      if (!a?.execute) return;
      try {
        say("Reading the data file…");
        const all: Rows = await readDataFile(f);
        if (all.length < 2) throw new Error("The file needs a header row and at least one record.");
        // drop columns without a field name
        const keep = all[0].map((h, i) => (h.trim() ? i : -1)).filter((i) => i >= 0);
        const rows = all.map((r) => keep.map((i) => r[i] ?? ""));
        rows[0] = rows[0].map((h) => h.trim());
        const res = await a.execute("dataset.import", { csv: toCsv(rows) });
        headers = rows[0];
        records = rows.slice(1);
        bcs.length = 0;
        hostUndo.length = 0;
        names = Array.isArray(res?.names) ? (res.names as string[]) : rows.slice(1).map((_, i) => `Data Set ${i + 1}`);
        count = names.length;
        $("dm-info").textContent = `${f.name}: ${count} records, ${headers.length} fields.`;
        const fields = $("dm-fields");
        fields.textContent = "";
        fieldRows.clear();
        boundSet.clear();
        for (const h of headers) {
          const label = h.replace(/^[#@]/, "");
          const b = document.createElement("div");
          b.className = "dm-frow";
          b.tabIndex = 0;
          const nm = document.createElement("span");
          nm.className = "dm-fname";
          nm.textContent = label;
          const mk = document.createElement("span");
          mk.className = "dm-fmark";
          b.append(nm, mk);
          b.title = h.startsWith("@") ? "Image field" : h.startsWith("#") ? "Show/hide field" : "Text field: binds the selected text object";
          b.addEventListener("contextmenu", (ev) => {
            ev.preventDefault();
            showCtx(h, ev.clientX, ev.clientY);
          });
          b.addEventListener("click", () => {
            void (async () => {
              const ed = editor();
              if (!ed?.execute) return;
              try {
                const r = await ed.execute("variable.bind", { variable: label });
                const ok = !!(r && (r.bound?.length ?? r.bound));
                const already = !!(r && r.already?.length);
                if (!ok && already) {
                  // clicking a field that is already linked to the selected object unlinks it
                  await ed.execute("variable.unbind", { variable: label });
                  boundSet.delete(h);
                  updateMarks();
                  say(`Unlinked “${label}”.`);
                  return;
                }
                if (ok || already) {
                  boundSet.add(h);
                  updateMarks();
                }
                say(ok ? `Linked to “${label}”.` : already ? `Already linked to “${label}”.` : `Select an object in the editor first, then click “${label}”.`);
              } catch (e) {
                say(errText(e), true);
              }
            })();
          });
          fieldRows.set(h, b);
          fields.appendChild(b);
        }
        $("dm-fields-title").hidden = false;
        void refreshBarcodes();
        $("dm-prev").hidden = false;
        syncMenu();
        $<HTMLInputElement>("dm-from").value = "1";
        $<HTMLInputElement>("dm-to").value = String(count);
        $<HTMLInputElement>("dm-to").max = String(count);
        $("dm-rec").textContent = `1 / ${count}`;
        say("Data source loaded. In the editor, select a text object and click a field to bind it.");
        await showRecord(0);
      } catch (e) {
        say(errText(e), true);
      }
    })();
  });

  $("dm-back").addEventListener("click", () => void showRecord(cur - 1));
  $("dm-next").addEventListener("click", () => void showRecord(cur + 1));
  panel.querySelectorAll('input[name="dm-mode"]').forEach((r) =>
    r.addEventListener("change", () => ($("dm-grid").hidden = !(panel.querySelector('input[name="dm-mode"]:checked') as HTMLInputElement).value.startsWith("grid"))),
  );

  const num = (id: string, def: number): number => {
    const v = Number($<HTMLInputElement>(id).value);
    return Number.isFinite(v) ? v : def;
  };

  // ---- Multiple records per page: the tag in the template is the first one; the rest follow it ----
  interface Tag { x: number; y: number; w: number; h: number; ab: number }
  let firstTag: Tag | null = null;
  const tagInfo = $("dm-tag-info");
  const fitBox = $("dm-fit");

  /** How many rows and columns the artboard holds from the first tag, and what is missing for the wanted ones. */
  const fitOf = (t: Tag, abr: { x: number; y: number; width: number; height: number }) => {
    const gx = num("dm-gx", 0) * MM;
    const gy = num("dm-gy", 0) * MM;
    const left0 = t.x - abr.x;
    const top0 = t.y - abr.y;
    const maxCols = Math.max(0, Math.floor((abr.width - left0 + gx + 0.01) / (t.w + gx)));
    const maxRows = Math.max(0, Math.floor((abr.height - top0 + gy + 0.01) / (t.h + gy)));
    const wantCols = Math.floor(num("dm-cols", 1));
    const wantRows = Math.floor(num("dm-rows", 1));
    const cols = wantCols > 0 ? wantCols : Math.max(1, maxCols);
    const rows = wantRows > 0 ? wantRows : Math.max(1, maxRows);
    const extraW = Math.max(0, left0 + cols * t.w + (cols - 1) * gx - abr.width);
    const extraH = Math.max(0, top0 + rows * t.h + (rows - 1) * gy - abr.height);
    return { cols, rows, maxCols, maxRows, extraW, extraH, ok: extraW < 0.05 && extraH < 0.05 && maxCols > 0 && maxRows > 0 };
  };
  const fitText = (f: ReturnType<typeof fitOf>): string => {
    if (f.ok) return `Fits: ${f.cols} × ${f.rows} = ${f.cols * f.rows} tags per page.`;
    const parts: string[] = [];
    if (f.extraW > 0.05) parts.push(`${f.cols} columns need ${(f.extraW / MM).toFixed(1)} mm more width (${f.maxCols} column${f.maxCols === 1 ? "" : "s"} fit)`);
    if (f.extraH > 0.05) parts.push(`${f.rows} rows need ${(f.extraH / MM).toFixed(1)} mm more height (${f.maxRows} row${f.maxRows === 1 ? "" : "s"} fit)`);
    return "Not enough room on the artboard: " + parts.join("; ") + ".";
  };
  const artboardOf = async (ab: number): Promise<{ x: number; y: number; width: number; height: number } | null> => {
    const a = editor();
    if (!a?.execute) return null;
    const info = await a.execute("document.inspect", { depth: 0 });
    const f = Array.isArray(info?.artboards) ? info.artboards[ab] : null;
    return f && f.width > 0 ? f : null;
  };
  const checkFit = async (): Promise<void> => {
    if (!firstTag) {
      fitBox.textContent = "";
      return;
    }
    try {
      const abr = await artboardOf(firstTag.ab);
      if (!abr) return;
      const f = fitOf(firstTag, abr);
      fitBox.textContent = fitText(f);
      fitBox.className = f.ok ? "ok" : "bad";
      void redrawPreview();
    } catch (e) {
      fitBox.textContent = errText(e);
      fitBox.className = "bad";
    }
  };
  const setTagFromSelection = async (): Promise<boolean> => {
    const a = editor();
    if (!a?.execute) return false;
    try {
      const info = await a.execute("document.inspect", { depth: 0 });
      const sb = info?.selectionBounds;
      if (!sb || !(sb.width > 0) || !(sb.height > 0)) {
        tagInfo.textContent = "Nothing is selected in the editor. Select the first tag (group it first) and press the button again.";
        return false;
      }
      const abs: Array<{ x: number; y: number; width: number; height: number }> = Array.isArray(info.artboards) ? info.artboards : [];
      const cx = sb.x + sb.width / 2;
      const cy = sb.y + sb.height / 2;
      let ab = abs.findIndex((q) => cx >= q.x && cx <= q.x + q.width && cy >= q.y && cy <= q.y + q.height);
      if (ab < 0) ab = 0;
      firstTag = { x: sb.x, y: sb.y, w: sb.width, h: sb.height, ab };
      $<HTMLInputElement>("dm-ab").value = String(ab + 1);
      tagInfo.textContent = `First tag: ${(sb.width / MM).toFixed(1)} × ${(sb.height / MM).toFixed(1)} mm on artboard ${ab + 1}.`;
      await checkFit();
      return true;
    } catch (e) {
      tagInfo.textContent = errText(e);
      return false;
    }
  };
  $("dm-tag").addEventListener("click", () => void setTagFromSelection());
  $("dm-gprev").addEventListener("change", () => void redrawPreview());
  panel.querySelectorAll('input[name="dm-mode"]').forEach((r) => r.addEventListener("change", () => void redrawPreview()));

  // Ctrl+Z / Ctrl+Y like everywhere else. The preview drawn on the artboard is taken back first,
  // so one Ctrl+Z undoes the user's last real step, not a preview step.
  let undoBusy = false;
  const doUndo = async (redo: boolean): Promise<void> => {
    const ed = editor();
    if (!ed?.execute || undoBusy) return;
    undoBusy = true;
    try {
      if (redo) {
        await ed.execute("edit.redo", {});
        return;
      }
      const h = await histLen();
      const top = hostUndo[hostUndo.length - 1];
      if (top && (await top.len) === (h === pvEnd && pvBase >= 0 ? pvBase : h)) {
        hostUndo.pop();
        bcs.length = 0;
        bcs.push(...top.snap);
        void refreshBarcodes();
        return;
      }
      if (pvIds.length && h === pvEnd && pvBase >= 0) {
        for (let n = h - pvBase; n > 0; n--) await ed.execute("edit.undo", {});
      }
      pvIds = [];
      await ed.execute("edit.undo", {});
      pvEnd = -1;
    } catch { /* nothing to undo */ } finally {
      undoBusy = false;
      void redrawPreview();
    }
  };
  const onKey = (e: KeyboardEvent): void => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    const t = e.target as HTMLElement | null;
    if (t && t.ownerDocument === document) {
      const ty = (t as HTMLInputElement).type;
      const typing = t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/^(checkbox|radio|button|range|file)$/.test(ty));
      if (typing) return; // text boxes keep their own undo
    }
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) void doUndo(false);
    else if (k === "y" || (k === "z" && e.shiftKey)) void doUndo(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  document.addEventListener("keydown", onKey, true);
  const hookFrame = (): void => {
    try {
      const d = (document.getElementById("vc-frame") as HTMLIFrameElement | null)?.contentDocument;
      if (d && !(d as unknown as { _sppKey?: boolean })._sppKey) {
        (d as unknown as { _sppKey?: boolean })._sppKey = true;
        d.addEventListener("keydown", onKey, true);
      }
    } catch { /* cross-origin: the editor's own shortcut stays */ }
  };
  setInterval(hookFrame, 1500);
  for (const id of ["dm-rows", "dm-cols", "dm-gx", "dm-gy"]) $(id).addEventListener("input", () => void checkFit());

  $("dm-make").addEventListener("click", () => {
    void (async () => {
      const a = editor();
      if (!a?.execute || !names.length) return;
      const from = Math.max(1, Math.floor(num("dm-from", 1)));
      const to = Math.min(count, Math.floor(num("dm-to", count)));
      if (to < from) {
        say("“To” must not be smaller than “From”.", true);
        return;
      }
      const ab = Math.max(1, Math.floor(num("dm-ab", 1))) - 1;
      const grid = (panel.querySelector('input[name="dm-mode"]:checked') as HTMLInputElement).value === "grid";
      const make = $<HTMLButtonElement>("dm-make");
      make.disabled = true;
      let finalMsg = null as [string, boolean] | null; // shown after the preview refresh, which clears the message line
      try {
        await clearPreview(); // the preview barcodes must not be exported with the artboard
        const out = await PDFDocument.create();
        let pg: ReturnType<PDFDocument["addPage"]> | null = null;
        let slot = 0;
        // barcodes of this artboard: check and draw every value before anything is exported
        const jobs = bcs.filter((b) => b.ab === ab);
        const cache = new Map<BcBind, Rendered[]>();
        let abr = { x: 0, y: 0, width: 1, height: 1 };
        if (jobs.length || grid) {
          const found = await artboardOf(ab);
          if (!found) throw new Error(`Artboard ${ab + 1} was not found in the editor.`);
          abr = found;
        }
        // Multiple records per page: the first tag and the room for the rows and columns
        let tag: Tag | null = null;
        let gcols = 1;
        let grows = 1;
        if (grid) {
          if (!firstTag) await setTagFromSelection();
          tag = firstTag;
          if (!tag) throw new Error("Select the first tag in the editor, then press “Use selection as first tag”.");
          if (tag.ab !== ab) throw new Error(`The first tag is on artboard ${tag.ab + 1} but the template artboard is ${ab + 1}.`);
          const f = fitOf(tag, abr);
          fitBox.textContent = fitText(f);
          fitBox.className = f.ok ? "ok" : "bad";
          if (!f.ok) throw new Error(fitText(f));
          gcols = f.cols;
          grows = f.rows;
        }
        if (jobs.length) {
          const errs: string[] = [];
          for (const b of jobs) {
            const col = headers.indexOf(b.field);
            const arr: Rendered[] = [];
            for (let i = from; i <= to && errs.length < 6; i++) {
              try {
                arr[i - from] = await renderBarcode(b.type, records[i - 1]?.[col] ?? "");
              } catch (e) {
                errs.push(`Record ${i}, “${labelOf(b.field)}”: ${errText(e)}`);
              }
            }
            cache.set(b, arr);
          }
          if (errs.length) throw new Error("Barcode problem – nothing was created.\n" + errs.slice(0, 5).join("\n"));
        } else if (bcs.length) {
          say(`No barcode is placed on artboard ${ab + 1}.`);
        }
        for (let i = from; i <= to; i++) {
          say(`Creating record ${i - from + 1} of ${to - from + 1}…`);
          await a.execute("dataset.select", { name: names[i - 1] });
          const r = await a.execute("document.export", { format: "pdf", artboard: ab });
          if (!r?.dataBase64) throw new Error("The editor did not return a PDF for record " + i + ".");
          const src = await PDFDocument.load(b64ToBytes(r.dataBase64 as string));
          if (jobs.length) {
            const font = await src.embedFont(StandardFonts.Helvetica);
            const page = src.getPage(0);
            const { width: pw, height: ph } = page.getSize();
            const k = pw / abr.width;
            for (const b of jobs) {
              const bar = cache.get(b)?.[i - from];
              if (!bar) continue;
              const g = bcGeom(b, k, abr, ph);
              drawBarcode(page, font, bar, g.left, g.bottom, g.rw, g.rh, bcText.checked);
            }
          }
          if (!grid) {
            const [p] = await out.copyPages(src, [0]);
            out.addPage(p);
          } else {
            // only the tag is cut out of the artboard page and put into its place in the grid
            const sp = src.getPage(0);
            const { width: pw, height: ph } = sp.getSize();
            const k = pw / abr.width;
            const bw = tag!.w * k;
            const bh = tag!.h * k;
            const l0 = (tag!.x - abr.x) * k;
            const t0 = (tag!.y - abr.y) * k;
            const box = { left: l0, right: l0 + bw, bottom: ph - t0 - bh, top: ph - t0 };
            let emb: Awaited<ReturnType<PDFDocument["embedPage"]>>;
            try {
              [emb] = await out.embedPages([sp], [box]);
            } catch {
              const [cp] = await out.copyPages(src, [0]); // some PDFs only embed this way
              emb = await out.embedPage(cp, box);
            }
            const perPage = gcols * grows;
            if (slot % perPage === 0) pg = out.addPage([pw, ph]);
            const n = slot % perPage;
            const c = n % gcols;
            const rr = Math.floor(n / gcols);
            pg!.drawPage(emb, { x: l0 + c * (bw + num("dm-gx", 0) * MM * k), y: ph - t0 - bh - rr * (bh + num("dm-gy", 0) * MM * k) });
            slot++;
          }
          if (i % 5 === 0) await new Promise((res) => setTimeout(res, 0));
        }
        const bytes = await out.save();
        const ok = await saveBytes("merged.pdf", bytes, "pdf", "PDF");
        finalMsg = [ok ? `Merged PDF saved: ${out.getPageCount()} page(s) from ${to - from + 1} record(s).` : "Cancelled.", false];
      } catch (e) {
        finalMsg = [errText(e), true];
      } finally {
        make.disabled = false;
        await showRecord(cur);
        if (finalMsg) say(finalMsg[0], finalMsg[1]);
      }
    })();
  });
}
