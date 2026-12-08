// Barcode generation for Data Merge.
//   - EAN-13, EAN-8, UPC-A, Code 128, Code 39, ITF, ITF-14 and Codabar are encoded here.
//   - Every other symbology (QR Code, Data Matrix, PDF417, Aztec, Code 93, GS1-128, UPC-E, EAN-2/5,
//     MSI, Pharmacode …) is made by the bwip-js library, which is loaded only when one is used.
// A barcode comes back either as a list of bars (stretches to fill its area) or as an SVG path
// (keeps its proportions).

export interface BarcodeType {
  id: string;
  label: string;
  kind: "1D" | "2D";
  bcid?: string; // bwip-js symbology name; absent = encoded in this file
  hint: string;
}

export const BARCODE_TYPES: BarcodeType[] = [
  { id: "ean13", label: "EAN-13", kind: "1D", hint: "12 or 13 digits (the check digit is added)" },
  { id: "ean8", label: "EAN-8", kind: "1D", hint: "7 or 8 digits (the check digit is added)" },
  { id: "upca", label: "UPC-A", kind: "1D", hint: "11 or 12 digits (the check digit is added)" },
  { id: "upce", label: "UPC-E", kind: "1D", bcid: "upce", hint: "7 or 8 digits" },
  { id: "ean5", label: "EAN-5 add-on", kind: "1D", bcid: "ean5", hint: "5 digits" },
  { id: "ean2", label: "EAN-2 add-on", kind: "1D", bcid: "ean2", hint: "2 digits" },
  { id: "code128", label: "Code 128", kind: "1D", hint: "any printable ASCII text" },
  { id: "gs1-128", label: "GS1-128", kind: "1D", bcid: "gs1-128", hint: "application identifiers, e.g. (01)12345678901231" },
  { id: "code39", label: "Code 39", kind: "1D", hint: "A-Z 0-9 - . space $ / + %" },
  { id: "code93", label: "Code 93", kind: "1D", bcid: "code93", hint: "A-Z 0-9 - . space $ / + %" },
  { id: "itf", label: "ITF (Interleaved 2 of 5)", kind: "1D", hint: "digits; an odd count gets a leading 0" },
  { id: "itf14", label: "ITF-14", kind: "1D", hint: "13 or 14 digits (the check digit is added)" },
  { id: "codabar", label: "Codabar", kind: "1D", hint: "0-9 - $ : / . + (A–D start/stop optional)" },
  { id: "msi", label: "MSI Plessey", kind: "1D", bcid: "msi", hint: "digits" },
  { id: "pharmacode", label: "Pharmacode", kind: "1D", bcid: "pharmacode", hint: "number 3 – 131070" },
  { id: "qrcode", label: "QR Code", kind: "2D", bcid: "qrcode", hint: "any text" },
  { id: "datamatrix", label: "Data Matrix", kind: "2D", bcid: "datamatrix", hint: "any text" },
  { id: "pdf417", label: "PDF417", kind: "2D", bcid: "pdf417", hint: "any text" },
  { id: "azteccode", label: "Aztec Code", kind: "2D", bcid: "azteccode", hint: "any text" },
];

export const typeById = (id: string): BarcodeType | undefined => BARCODE_TYPES.find((t) => t.id === id);

export type Rendered =
  | {
      kind: "bars";
      bars: Array<[number, number, boolean?]>; // [x, width, longer?] in modules; the guard bars of EAN/UPC are longer
      width: number;
      caption: string;
      frame?: number;
      labels?: Array<{ t: string; cx: number; span: number }>; // digits printed under (and beside) the code
    }
  | { kind: "path"; path: string; width: number; height: number; caption: string };

// ---- helpers --------------------------------------------------------------------------------

/** What Excel and CSV files do to numbers: "5901234123457.0", "5.9012E+12". */
export function cleanValue(raw: string): string {
  let t = raw.trim();
  if (/^\d+\.0+$/.test(t)) t = t.replace(/\.0+$/, "");
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(t)) {
    throw new Error(`“${raw}” was turned into a scientific number by Excel. Format the barcode column as Text and save the file again.`);
  }
  return t;
}

function digitsOnly(text: string, what: string): string {
  const t = text.replace(/[\s-]/g, "");
  if (!/^\d+$/.test(t)) throw new Error(`${what} needs digits only, but the value is “${text}”.`);
  return t;
}

/** The GS1 check digit for the digits `d` (without the check digit). */
export function gs1Check(d: string): number {
  let s = 0;
  for (let i = 0; i < d.length; i++) s += Number(d[i]) * ((d.length - 1 - i) % 2 === 0 ? 3 : 1);
  return (10 - (s % 10)) % 10;
}

function withCheck(d: string, dataLen: number, what: string): string {
  if (d.length === dataLen) return d + gs1Check(d);
  if (d.length === dataLen + 1) {
    if (Number(d[dataLen]) !== gs1Check(d.slice(0, dataLen))) {
      throw new Error(`${what}: the check digit of ${d} is wrong (it should be ${gs1Check(d.slice(0, dataLen))}).`);
    }
    return d;
  }
  throw new Error(`${what} needs ${dataLen} or ${dataLen + 1} digits, but “${d}” has ${d.length}.`);
}

/** Bars from a module string like "1011": 1 = bar, 0 = space. `left` modules of quiet zone first. */
function barsFromBits(bits: string, left: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] === "1") {
      let j = i;
      while (j < bits.length && bits[j] === "1") j++;
      out.push([left + i, j - i]);
      i = j;
    } else i++;
  }
  return out;
}

function bitsFromWidths(widths: string, startWithBar = true): string {
  let bar = startWithBar;
  let s = "";
  for (const c of widths) {
    s += (bar ? "1" : "0").repeat(Number(c));
    bar = !bar;
  }
  return s;
}

// ---- EAN / UPC ------------------------------------------------------------------------------

const EAN_L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const EAN_R = EAN_L.map((p) => p.replace(/./g, (c) => (c === "0" ? "1" : "0")));
const EAN_G = EAN_R.map((p) => p.split("").reverse().join(""));
const EAN_PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

/** EAN-13, UPC-A and EAN-8 as printed on packs: longer guard bars, digits under the bars. */
function eanRendered(kind: "ean13" | "upca" | "ean8", d: string): Rendered {
  const bitsOf = (n: number, g: boolean): string => (g ? EAN_G : EAN_L)[n];
  const segs: Array<{ bits: string; tall: boolean }> = [];
  let quietL: number;
  let quietR: number;
  const labels: Array<{ t: string; cx: number; span: number }> = [];
  if (kind === "ean8") {
    quietL = 7;
    quietR = 7;
    segs.push({ bits: "101", tall: true });
    for (let i = 0; i < 4; i++) segs.push({ bits: EAN_L[Number(d[i])], tall: false });
    segs.push({ bits: "01010", tall: true });
    for (let i = 4; i < 8; i++) segs.push({ bits: EAN_R[Number(d[i])], tall: false });
    segs.push({ bits: "101", tall: true });
    labels.push({ t: d.slice(0, 4), cx: 7 + 3 + 14, span: 28 }, { t: d.slice(4), cx: 7 + 36 + 14, span: 28 });
  } else {
    quietL = 11;
    quietR = 7;
    const e = kind === "upca" ? "0" + d : d; // UPC-A is EAN-13 with a leading 0
    const parity = EAN_PARITY[Number(e[0])];
    segs.push({ bits: "101", tall: true });
    for (let i = 0; i < 6; i++) segs.push({ bits: bitsOf(Number(e[i + 1]), parity[i] === "G"), tall: kind === "upca" && i === 0 });
    segs.push({ bits: "01010", tall: true });
    for (let i = 7; i < 13; i++) segs.push({ bits: EAN_R[Number(e[i])], tall: kind === "upca" && i === 12 });
    segs.push({ bits: "101", tall: true });
    if (kind === "ean13") {
      labels.push({ t: d[0], cx: 6, span: 7 }, { t: d.slice(1, 7), cx: 11 + 3 + 21, span: 42 }, { t: d.slice(7), cx: 11 + 50 + 21, span: 42 }, { t: ">", cx: 11 + 95 + 3, span: 5 });
    } else {
      labels.push({ t: d[0], cx: 6, span: 7 }, { t: d.slice(1, 6), cx: 11 + 10 + 17.5, span: 35 }, { t: d.slice(6, 11), cx: 11 + 50 + 17.5, span: 35 }, { t: d[11], cx: 11 + 95 + 4, span: 7 });
    }
  }
  const bars: Array<[number, number, boolean?]> = [];
  let pos = quietL;
  for (const sg of segs) {
    let i = 0;
    while (i < sg.bits.length) {
      if (sg.bits[i] === "1") {
        let j = i;
        while (j < sg.bits.length && sg.bits[j] === "1") j++;
        bars.push([pos + i, j - i, sg.tall]);
        i = j;
      } else i++;
    }
    pos += sg.bits.length;
  }
  return { kind: "bars", bars, width: pos + quietR, caption: d, labels };
}

// ---- Code 128 -------------------------------------------------------------------------------

const C128 =
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112".split(
    " ",
  );

export function code128Codes(text: string): number[] {
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (c < 32 || c > 126) throw new Error(`Code 128 here handles printable ASCII only (“${ch}” is not).`);
  }
  const n = text.length;
  const digitRun = (i: number): number => {
    let k = 0;
    while (i + k < n && text[i + k] >= "0" && text[i + k] <= "9") k++;
    return k;
  };
  const codes: number[] = [];
  let set: "B" | "C";
  let i = 0;
  const first = digitRun(0);
  if (first >= 4 || (first === n && first >= 2 && first % 2 === 0)) {
    set = "C";
    codes.push(105);
  } else {
    set = "B";
    codes.push(104);
  }
  while (i < n) {
    if (set === "C") {
      if (digitRun(i) >= 2) {
        codes.push(Number(text.slice(i, i + 2)));
        i += 2;
      } else {
        codes.push(100);
        set = "B";
      }
    } else {
      const run = digitRun(i);
      if (run >= 4 && i > 0) {
        if (run % 2 === 1) {
          codes.push(text.charCodeAt(i) - 32);
          i++;
        }
        codes.push(99);
        set = "C";
      } else if (run >= 4 && i === 0) {
        codes.push(99);
        set = "C";
      } else {
        codes.push(text.charCodeAt(i) - 32);
        i++;
      }
    }
  }
  let sum = codes[0];
  for (let k = 1; k < codes.length; k++) sum += codes[k] * k;
  codes.push(sum % 103, 106);
  return codes;
}

function code128Bits(text: string): string {
  return code128Codes(text).map((c) => bitsFromWidths(C128[c])).join("");
}

// ---- Code 39 / ITF / Codabar ----------------------------------------------------------------

const C39: Record<string, string> = {
  "0": "bsbSBsBsb", "1": "BsbSbsbsB", "2": "bsBSbsbsB", "3": "BsBSbsbsb", "4": "bsbSBsbsB", "5": "BsbSBsbsb", "6": "bsBSBsbsb", "7": "bsbSbsBsB",
  "8": "BsbSbsBsb", "9": "bsBSbsBsb", A: "BsbsbSbsB", B: "bsBsbSbsB", C: "BsBsbSbsb", D: "bsbsBSbsB", E: "BsbsBSbsb", F: "bsBsBSbsb",
  G: "bsbsbSBsB", H: "BsbsbSBsb", I: "bsBsbSBsb", J: "bsbsBSBsb", K: "BsbsbsbSB", L: "bsBsbsbSB", M: "BsBsbsbSb", N: "bsbsBsbSB",
  O: "BsbsBsbSb", P: "bsBsBsbSb", Q: "bsbsbsBSB", R: "BsbsbsBSb", S: "bsBsbsBSb", T: "bsbsBsBSb", U: "BSbsbsbsB", V: "bSBsbsbsB",
  W: "BSBsbsbsb", X: "bSbsBsbsB", Y: "BSbsBsbsb", Z: "bSBsBsbsb", "-": "bSbsbsBsB", ".": "BSbsbsBsb", " ": "bSBsbsBsb", "*": "bSbsBsBsb",
  $: "bSbSbSbsb", "/": "bSbSbsbSb", "+": "bSbsbSbSb", "%": "bsbSbSbSb",
};

const WIDE = 3;
const letterBits = (pat: string): string => pat.split("").map((c) => ((c === "b" || c === "B") ? "1" : "0").repeat(c === c.toUpperCase() ? WIDE : 1)).join("");

function code39Bits(text: string): string {
  const t = text.toUpperCase();
  for (const ch of t) if (ch === "*" || !(ch in C39)) throw new Error(`Code 39 cannot contain “${ch}”.`);
  return ("*" + t + "*").split("").map((c) => letterBits(C39[c])).join("0");
}

const ITF = ["nnwwn", "wnnnw", "nwnnw", "wwnnn", "nnwnw", "wnwnn", "nwwnn", "nnnww", "wnnwn", "nwnwn"];
function itfBits(d: string): string {
  let s = "1010"; // start: narrow bar, space, bar, space
  for (let i = 0; i < d.length; i += 2) {
    const a = ITF[Number(d[i])];
    const b = ITF[Number(d[i + 1])];
    for (let k = 0; k < 5; k++) {
      s += "1".repeat(a[k] === "w" ? WIDE : 1);
      s += "0".repeat(b[k] === "w" ? WIDE : 1);
    }
  }
  return s + "1".repeat(WIDE) + "01" ; // stop: wide bar, narrow space, narrow bar
}

const CODABAR: Record<string, string> = {
  "0": "bsbsbSB", "1": "bsbsBSb", "2": "bsbSbsB", "3": "BSbsbsb", "4": "bsBsbSb", "5": "BsbsbSb", "6": "bSbsbsB", "7": "bSbsBsb", "8": "bSBsbsb",
  "9": "BsbSbsb", "-": "bsbSBsb", $: "bsBSbsb", ":": "BsbsBsB", "/": "BsBsbsB", ".": "BsBsBsb", "+": "bsBsBsB", A: "bsBSbSb", B: "bSbSbsB",
  C: "bsbSbSB", D: "bsbSBSb",
};
function codabarBits(text: string): string {
  let t = text.toUpperCase();
  if (!/^[A-D].*[A-D]$/.test(t)) t = "A" + t + "A";
  for (const ch of t) if (!(ch in CODABAR)) throw new Error(`Codabar cannot contain “${ch}”.`);
  return t.split("").map((c) => letterBits(CODABAR[c])).join("0");
}

// ---- bwip-js --------------------------------------------------------------------------------

async function viaBwip(bcid: string, text: string): Promise<Rendered> {
  const mod: any = await import("bwip-js");
  const lib: any = mod.default ?? mod;
  if (typeof lib.toSVG !== "function") throw new Error("The barcode library (bwip-js) is not available.");
  const opts: Record<string, unknown> = { bcid, text, includetext: false };
  if (bcid === "qrcode") opts.eclevel = "M";
  const svg: string = lib.toSVG(opts);
  const vb = /viewBox="\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*"/.exec(svg);
  let w = vb ? Number(vb[3]) : NaN;
  let h = vb ? Number(vb[4]) : NaN;
  if (!(w > 0 && h > 0)) {
    w = Number(/width="([\d.]+)/.exec(svg)?.[1]);
    h = Number(/height="([\d.]+)/.exec(svg)?.[1]);
  }
  const d = [...svg.matchAll(/<path[^>]*?\sd="([^"]+)"/g)].map((m) => m[1]).join(" ");
  if (!d || !(w > 0 && h > 0)) throw new Error(`The barcode library gave an unexpected result for ${bcid}.`);
  return { kind: "path", path: d, width: w, height: h, caption: "" };
}

// ---- public ---------------------------------------------------------------------------------

export async function renderBarcode(typeId: string, raw: string): Promise<Rendered> {
  const t = typeById(typeId);
  if (!t) throw new Error("Unknown barcode type " + typeId);
  const text = cleanValue(raw);
  if (!text) throw new Error("The value is empty.");
  switch (typeId) {
    case "ean13": {
      const d = withCheck(digitsOnly(text, "EAN-13"), 12, "EAN-13");
      return eanRendered("ean13", d);
    }
    case "ean8": {
      const d = withCheck(digitsOnly(text, "EAN-8"), 7, "EAN-8");
      return eanRendered("ean8", d);
    }
    case "upca": {
      const d = withCheck(digitsOnly(text, "UPC-A"), 11, "UPC-A");
      return eanRendered("upca", d);
    }
    case "code128": {
      const bits = code128Bits(text);
      return { kind: "bars", bars: barsFromBits(bits, 10), width: 20 + bits.length, caption: text };
    }
    case "code39": {
      const bits = code39Bits(text);
      return { kind: "bars", bars: barsFromBits(bits, 10), width: 20 + bits.length, caption: text.toUpperCase() };
    }
    case "itf":
    case "itf14": {
      let d = digitsOnly(text, "ITF");
      if (typeId === "itf14") d = withCheck(d, 13, "ITF-14");
      else if (d.length % 2 === 1) d = "0" + d;
      const bits = itfBits(d);
      return { kind: "bars", bars: barsFromBits(bits, 10), width: 20 + bits.length, caption: d };
    }
    case "codabar": {
      const bits = codabarBits(text);
      return { kind: "bars", bars: barsFromBits(bits, 10), width: 20 + bits.length, caption: text };
    }
    default: {
      if (!t.bcid) throw new Error("Unsupported barcode type " + typeId);
      const r = await viaBwip(t.bcid, text);
      if (t.kind === "1D") r.caption = text;
      return r;
    }
  }
}

/** A small SVG of a rendered barcode, for the panel's preview. */
export function barcodeSvg(r: Rendered, h = 36): string {
  if (r.kind === "bars") {
    const t = r.frame ? Math.min(20, (r.frame / r.width) * 100 * 2.2) : 0; // frame thickness in the 100-high box
    const rects =
      r.bars.map(([x, w, tall]) => `<rect x="${x}" y="${t}" width="${w}" height="${(tall ? 100 : r.labels ? 84 : 100) - 2 * t}"/>`).join("") +
      (t ? `<rect x="0" y="0" width="${r.width}" height="${t}"/><rect x="0" y="${100 - t}" width="${r.width}" height="${t}"/><rect x="0" y="0" width="${r.frame}" height="100"/><rect x="${r.width - (r.frame ?? 0)}" y="0" width="${r.frame}" height="100"/>` : "");
    const wpx = Math.round((r.width / 100) * h * 2.2);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r.width} 100" preserveAspectRatio="none" width="${wpx}" height="${h}" fill="#000"><rect x="0" y="0" width="${r.width}" height="100" fill="#fff"/>${rects}</svg>`;
  }
  const wpx = Math.round((r.width / r.height) * h);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r.width} ${r.height}" width="${wpx}" height="${h}"><rect width="${r.width}" height="${r.height}" fill="#fff"/><path d="${r.path}" fill="#000"/></svg>`;
}
