// Echte PDF-Anmerkungen: schreiben (mit eigener Darstellung, in Acrobat bearbeitbar)
// und lesen (eigene verlustfrei, fremde Standard-Anmerkungen umgewandelt).

import {
  PDFDocument,
  PDFPage,
  PDFFont,
  PDFDict,
  PDFArray,
  PDFName,
  PDFNumber,
  PDFString,
  PDFHexString,
  PDFRef,
  StandardFonts,
  BlendMode,
  pushGraphicsState,
  popGraphicsState,
  drawObject,
} from "pdf-lib";
import { Painter } from "./painter";
import type { Annot, FontFamily, PageScale, Pt, Rect } from "./types";
import { areaLabel, centroid, hexToRgb01, lengthLabel, normRect, symbolLines, uid } from "./geometry";

/** eigener Schlüssel: kompletter Anmerkungsdatensatz für verlustfreies Wiederöffnen */
export const DATA_KEY = "PDFEditorData";
/** Deckkraft des Markers (wie im Bauportal) */
export const MARKER_OPACITY = 0.35;

// ---------- Schriften ----------
export class Fonts {
  private cache = new Map<string, PDFFont>();
  constructor(private doc: PDFDocument) {}
  async get(family: FontFamily = "sans", bold = false): Promise<PDFFont> {
    const name = {
      sans: bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica,
      serif: bold ? StandardFonts.TimesRomanBold : StandardFonts.TimesRoman,
      mono: bold ? StandardFonts.CourierBold : StandardFonts.Courier,
    }[family];
    let f = this.cache.get(name);
    if (!f) {
      f = await this.doc.embedFont(name);
      this.cache.set(name, f);
    }
    return f;
  }
}

/** Zeichen, die die Standardschrift nicht kennt, ersetzen statt abzustürzen */
export function safeText(font: PDFFont, s: string): string {
  let out = "";
  for (const ch of s) {
    try {
      font.encodeText(ch);
      out += ch;
    } catch {
      const map: Record<string, string> = { "≈": "~", "–": "-", "—": "-", "„": '"', "“": '"', "”": '"', "‚": "'", "‘": "'", "’": "'" };
      out += map[ch] ?? "?";
    }
  }
  return out;
}

/** Rechteck so beschreiben, dass Inhalt darin auf dem Bildschirm aufrecht steht */
export function uprightFrame(r: Rect, angle: number) {
  const a = ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
  switch (a) {
    case 90:
      return { x: r.x + r.w, y: r.y, w: r.h, h: r.w, angle: 90 };
    case 180:
      return { x: r.x + r.w, y: r.y + r.h, w: r.w, h: r.h, angle: 180 };
    case 270:
      return { x: r.x, y: r.y + r.h, w: r.h, h: r.w, angle: 270 };
    default:
      return { x: r.x, y: r.y, w: r.w, h: r.h, angle: 0 };
  }
}

function dataUrlBytes(url: string): { bytes: Uint8Array; png: boolean } {
  const [head, b64] = url.split(",");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, png: head.includes("png") };
}

export function quadsOf(a: { rect: Rect; quads?: Rect[] }): Rect[] {
  return a.quads?.length ? a.quads : [a.rect];
}

// ---------- Darstellung ----------

async function label(p: Painter, fonts: Fonts, at: Pt, text: string, color: string, angle: number, size = 9) {
  const font = await fonts.get("sans", true);
  const t = safeText(font, text);
  const w = font.widthOfTextAtSize(t, size);
  p.frame(at.x, at.y, angle, () => {
    p.rect({ x: -w / 2 - 2, y: -size * 0.35 - 2, w: w + 4, h: size + 3 }, { fill: "#ffffff", opacity: 0.9 });
    p.text(t, font, size, -w / 2, -size * 0.35 + 1, { color });
  });
}

function arrowHead(a: Pt, b: Pt, width: number): Pt[] {
  const ang = Math.atan2(b.y - a.y, b.x - a.x);
  const len = Math.max(8, width * 4);
  return [b, { x: b.x - len * Math.cos(ang - 0.45), y: b.y - len * Math.sin(ang - 0.45) }, { x: b.x - len * Math.cos(ang + 0.45), y: b.y - len * Math.sin(ang + 0.45) }];
}

/** Darstellung einer Anmerkung zeichnen (im PDF-Raum der Seite) */
export async function paint(doc: PDFDocument, p: Painter, fonts: Fonts, a: Annot, viewAngle: number, scale?: PageScale) {
  switch (a.type) {
    case "ink":
      p.polyline(a.points, a.color, a.width, false, a.marker ? MARKER_OPACITY : 1);
      break;
    case "cloud":
    case "check":
    case "cross":
      for (const l of symbolLines(a)) p.polyline(l, a.color, a.width);
      break;
    case "line":
    case "arrow":
      p.polyline([a.a, a.b], a.color, a.width);
      if (a.type === "arrow") p.polygon(arrowHead(a.a, a.b, a.width), a.color);
      break;
    case "rect":
      p.rect(a.rect, { stroke: a.color, width: a.width, fill: a.fill });
      break;
    case "ellipse":
      p.ellipse(a.rect, { stroke: a.color, width: a.width, fill: a.fill });
      break;
    case "highlight":
      for (const q of quadsOf(a)) p.rect(q, { fill: a.color, opacity: 0.4, blend: BlendMode.Multiply });
      break;
    case "underline":
    case "strike":
      for (const q of quadsOf(a)) {
        const t = Math.max(0.6, q.h * 0.07);
        const y = a.type === "underline" ? q.y + t : q.y + q.h * 0.42;
        p.polyline([{ x: q.x, y }, { x: q.x + q.w, y }], a.color, t);
      }
      break;
    case "text": {
      if (a.cover) p.rect(a.cover, { fill: "#ffffff" });
      const font = await fonts.get(a.font);
      const rad = (a.angle * Math.PI) / 180;
      const down = { x: Math.sin(rad), y: -Math.cos(rad) };
      a.text.split("\n").forEach((line, i) => {
        const off = i * a.size * 1.2;
        p.text(safeText(font, line), font, a.size, a.pos.x + down.x * off, a.pos.y + down.y * off, { color: a.color, angle: a.angle });
      });
      break;
    }
    case "note": {
      // Sprechblase (für eingebrannte Fassung; als echte Anmerkung zeichnet der Betrachter selbst)
      const r = { x: a.pos.x, y: a.pos.y - 18, w: 18, h: 18 };
      p.rect({ x: r.x, y: r.y + 4, w: 18, h: 14 }, { fill: a.color, stroke: "#8a6a10", width: 0.8 });
      p.polygon([{ x: r.x + 4, y: r.y + 4 }, { x: r.x + 9, y: r.y + 4 }, { x: r.x + 4, y: r.y }], a.color);
      break;
    }
    case "image": {
      const { bytes, png } = dataUrlBytes(a.dataUrl);
      const img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const f = uprightFrame(a.rect, a.angle);
      p.frame(f.x, f.y, f.angle, () => p.image(img, 0, 0, f.w, f.h));
      break;
    }
    case "stamp": {
      const f = uprightFrame(a.rect, a.angle);
      const font = await fonts.get("sans", true);
      const small = await fonts.get("sans", false);
      const main = safeText(font, a.text);
      const sub = safeText(small, a.sub);
      const hasSub = sub.trim().length > 0;
      const bw = Math.max(1.5, f.h * 0.06);
      const mainSize = Math.min(f.h * (hasSub ? 0.48 : 0.62), (f.w - 4 * bw) / Math.max(1, font.widthOfTextAtSize(main, 1)));
      const subSize = Math.min(f.h * 0.2, (f.w - 4 * bw) / Math.max(1, small.widthOfTextAtSize(sub, 1)));
      p.frame(f.x, f.y, f.angle, () => {
        p.rect({ x: bw / 2, y: bw / 2, w: f.w - bw, h: f.h - bw }, { stroke: a.color, width: bw });
        const mw = font.widthOfTextAtSize(main, mainSize);
        const my = hasSub ? f.h * 0.42 : (f.h - mainSize * 0.7) / 2;
        p.text(main, font, mainSize, (f.w - mw) / 2, my, { color: a.color, opacity: 0.9 });
        if (hasSub) {
          const sw = small.widthOfTextAtSize(sub, subSize);
          p.text(sub, small, subSize, (f.w - sw) / 2, f.h * 0.14, { color: a.color, opacity: 0.9 });
        }
      });
      break;
    }
    case "measure": {
      p.polyline([a.a, a.b], a.color, 1.2);
      const ang = Math.atan2(a.b.y - a.a.y, a.b.x - a.a.x);
      const t = { x: -Math.sin(ang) * 5, y: Math.cos(ang) * 5 };
      for (const q of [a.a, a.b]) p.polyline([{ x: q.x - t.x, y: q.y - t.y }, { x: q.x + t.x, y: q.y + t.y }], a.color, 1.2);
      await label(p, fonts, { x: (a.a.x + a.b.x) / 2, y: (a.a.y + a.b.y) / 2 }, lengthLabel(a.a, a.b, scale), a.color, viewAngle);
      break;
    }
    case "area":
      if (a.points.length < 3) break;
      p.polygon(a.points, a.color, 0.15);
      p.polyline(a.points, a.color, 1.2, true);
      await label(p, fonts, centroid(a.points), areaLabel(a.points, scale), a.color, viewAngle);
      break;
    case "ocr": {
      // unsichtbare Textebene: durchsuchbar und kopierbar, aber nicht sichtbar
      const font = await fonts.get("sans");
      for (const w of a.words) {
        const t = safeText(font, w.text);
        if (!t.trim()) continue;
        const size = Math.max(1, w.rect.h * 0.85);
        const tw = font.widthOfTextAtSize(t, size);
        const sx = tw > 0 ? w.rect.w / tw : 1;
        p.frame(w.rect.x, w.rect.y + w.rect.h * 0.2, 0, () => p.text(t, font, size, 0, 0, { opacity: 0 }), sx);
      }
      break;
    }
    case "textedit":
      // steht schon im Seiteninhalt (von PDFium geändert)
      break;
  }
}

// ---------- Schreiben ----------

const rgbArr = (hex: string) => hexToRgb01(hex);
const pdfDate = (iso?: string) => PDFString.fromDate(iso ? new Date(iso) : new Date());
const flatQuads = (qs: Rect[]) => qs.flatMap((q) => [q.x, q.y + q.h, q.x + q.w, q.y + q.h, q.x, q.y, q.x + q.w, q.y]);

/** Inhalt (Text) einer Anmerkung für Kommentarlisten anderer Programme */
export function annotContents(a: Annot, scale?: PageScale): string {
  switch (a.type) {
    case "text":
    case "note":
      return a.text;
    case "stamp":
      return [a.text, a.sub].filter(Boolean).join(" ");
    case "measure":
      return lengthLabel(a.a, a.b, scale);
    case "area":
      return areaLabel(a.points, scale);
    default:
      return "";
  }
}

/** Typ-spezifische Einträge des Anmerkungs-Wörterbuchs */
function annotEntries(a: Annot, scale?: PageScale): Record<string, unknown> | null {
  switch (a.type) {
    case "ink":
      return { Subtype: "Ink", InkList: [a.points.flatMap((p) => [p.x, p.y])], BS: { W: a.width }, C: rgbArr(a.color), CA: a.marker ? MARKER_OPACITY : undefined };
    case "cloud":
    case "check":
    case "cross":
      return { Subtype: "Ink", InkList: symbolLines(a).map((l) => l.flatMap((p) => [p.x, p.y])), BS: { W: a.width }, C: rgbArr(a.color) };
    case "line":
    case "arrow":
      return { Subtype: "Line", L: [a.a.x, a.a.y, a.b.x, a.b.y], LE: ["None", a.type === "arrow" ? "ClosedArrow" : "None"], BS: { W: a.width }, C: rgbArr(a.color), IC: a.type === "arrow" ? rgbArr(a.color) : undefined };
    case "measure":
      return { Subtype: "Line", L: [a.a.x, a.a.y, a.b.x, a.b.y], LE: ["Butt", "Butt"], IT: "LineDimension", Cap: true, BS: { W: 1.2 }, C: rgbArr(a.color) };
    case "rect":
      return { Subtype: "Square", BS: { W: a.width }, C: rgbArr(a.color), IC: a.fill ? rgbArr(a.fill) : undefined };
    case "ellipse":
      return { Subtype: "Circle", BS: { W: a.width }, C: rgbArr(a.color), IC: a.fill ? rgbArr(a.fill) : undefined };
    case "highlight":
      return { Subtype: "Highlight", QuadPoints: flatQuads(quadsOf(a)), C: rgbArr(a.color) };
    case "underline":
      return { Subtype: "Underline", QuadPoints: flatQuads(quadsOf(a)), C: rgbArr(a.color) };
    case "strike":
      return { Subtype: "StrikeOut", QuadPoints: flatQuads(quadsOf(a)), C: rgbArr(a.color) };
    case "text": {
      const [r, g, b] = rgbArr(a.color);
      const font = a.font === "serif" ? "TiRo" : a.font === "mono" ? "Cour" : "Helv";
      return { Subtype: "FreeText", DA: PDFString.of(`/${font} ${a.size} Tf ${r} ${g} ${b} rg`), Rotate: ((-a.angle % 360) + 360) % 360 || undefined };
    }
    case "note":
      return { Subtype: "Text", Name: "Comment", C: rgbArr(a.color), Open: false };
    case "image":
      return { Subtype: "Stamp", Name: "Image" };
    case "stamp":
      return { Subtype: "Stamp", Name: "Approved", C: rgbArr(a.color) };
    case "area":
      return { Subtype: "Polygon", Vertices: a.points.flatMap((p) => [p.x, p.y]), IT: "PolygonDimension", BS: { W: 1.2 }, C: rgbArr(a.color), IC: rgbArr(a.color) };
    default:
      return null;
  }
  void scale;
}

/** Datensatz für verlustfreies Wiederöffnen */
/** Daten zum verlustfreien Wiederöffnen – ohne die Verbindung zum Bauportal (gilt nur für die laufende Sitzung) */
function dataRecord(a: Annot): string {
  const { remote: _remote, ...rest } = a;
  return JSON.stringify(rest);
}

export interface WriteOptions {
  /** Anmerkungen in den Seiteninhalt einbrennen (nicht mehr bearbeitbar) */
  flatten?: boolean;
  author?: string;
}

/** Eine Anmerkung auf eine Seite schreiben */
export async function writeAnnot(doc: PDFDocument, page: PDFPage, fonts: Fonts, a: Annot, viewAngle: number, scale: PageScale | undefined, o: WriteOptions) {
  if (a.type === "textedit") return;
  const p = new Painter(doc);
  await paint(doc, p, fonts, a, viewAngle, scale);
  const ctx = doc.context;
  // Texterkennung ist immer Seiteninhalt (unsichtbarer Text, keine Anmerkung)
  const flatten = o.flatten || a.type === "ocr";
  if (p.empty && a.type !== "note") return;
  const bbox = p.empty ? [0, 0, 0, 0] : p.bbox(a.type === "ocr" ? 0 : 1);
  const form = ctx.register(ctx.formXObject(p.ops, { BBox: bbox, Resources: p.resources() } as never));
  if (flatten) {
    const name = page.node.newXObject("PDFE", form);
    page.pushOperators(pushGraphicsState(), drawObject(name), popGraphicsState());
    return;
  }
  const entries = annotEntries(a, scale);
  if (!entries) return;
  const rect = a.type === "note" ? [a.pos.x, a.pos.y - 18, a.pos.x + 18, a.pos.y] : bbox;
  const dict: Record<string, unknown> = {
    Type: "Annot",
    ...Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== undefined)),
    Rect: rect,
    F: 4, // drucken
    NM: PDFString.of(a.id),
    M: pdfDate(a.modified ?? a.created),
    CreationDate: pdfDate(a.created),
    [DATA_KEY]: PDFHexString.fromText(dataRecord(a)),
  };
  const author = a.author ?? o.author;
  if (author) dict.T = PDFHexString.fromText(author);
  const contents = annotContents(a, scale);
  if (contents) dict.Contents = PDFHexString.fromText(contents);
  // Notizen zeichnet der Betrachter selbst als Symbol; alle anderen mit eigener Darstellung
  if (a.type !== "note") dict.AP = { N: form };
  page.node.addAnnot(ctx.register(ctx.obj(dict as never)));
}

// ---------- Lesen ----------

function num(d: PDFDict, key: string): number | undefined {
  const v = d.lookup(PDFName.of(key));
  return v instanceof PDFNumber ? v.asNumber() : undefined;
}

function nums(d: PDFDict, key: string): number[] {
  const v = d.lookup(PDFName.of(key));
  if (!(v instanceof PDFArray)) return [];
  return v.asArray().map((x) => {
    const n = d.context.lookup(x);
    return n instanceof PDFNumber ? n.asNumber() : 0;
  });
}

function text(d: PDFDict, key: string): string | undefined {
  const v = d.lookup(PDFName.of(key));
  if (v instanceof PDFString || v instanceof PDFHexString) return v.decodeText();
  return undefined;
}

function name(d: PDFDict, key: string): string | undefined {
  const v = d.lookup(PDFName.of(key));
  return v instanceof PDFName ? v.decodeText() : undefined;
}

/** PDF-Farbe (Grau/RGB/CMYK) -> #rrggbb */
function color(d: PDFDict, key: string, fallback = "#e03131"): string {
  const c = nums(d, key);
  let r: number, g: number, b: number;
  if (c.length === 1) r = g = b = c[0];
  else if (c.length === 3) [r, g, b] = c;
  else if (c.length === 4) {
    const [cc, m, y, k] = c;
    r = (1 - cc) * (1 - k);
    g = (1 - m) * (1 - k);
    b = (1 - y) * (1 - k);
  } else return fallback;
  const h = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, "0");
  return `#${h(r)}${h(g)}${h(b)}`;
}

function borderWidth(d: PDFDict): number {
  const bs = d.lookup(PDFName.of("BS"));
  if (bs instanceof PDFDict) {
    const w = num(bs, "W");
    if (w !== undefined) return w;
  }
  const border = nums(d, "Border");
  return border.length >= 3 ? border[2] : 1;
}

function pdfDateToIso(s?: string): string | undefined {
  const m = s?.match(/^D?:?(\d{4})(\d{2})?(\d{2})?(\d{2})?(\d{2})?(\d{2})?/);
  if (!m) return undefined;
  const [, y, mo = "01", d = "01", h = "00", mi = "00", se = "00"] = m;
  return new Date(`${y}-${mo}-${d}T${h}:${mi}:${se}`).toISOString();
}

function quadsFrom(d: PDFDict): Rect[] {
  const q = nums(d, "QuadPoints");
  const out: Rect[] = [];
  for (let i = 0; i + 7 < q.length; i += 8) {
    const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]];
    const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    out.push({ x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y });
  }
  return out;
}

function boundsOfRects(rs: Rect[]): Rect {
  const x0 = Math.min(...rs.map((r) => r.x));
  const y0 = Math.min(...rs.map((r) => r.y));
  const x1 = Math.max(...rs.map((r) => r.x + r.w));
  const y1 = Math.max(...rs.map((r) => r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Fremde Standard-Anmerkung in eigenes Modell umwandeln (null = nicht übernehmen) */
function convert(d: PDFDict): Annot[] | null {
  const sub = name(d, "Subtype");
  const r = nums(d, "Rect");
  if (r.length < 4) return null;
  const rect = normRect({ x: r[0], y: r[1] }, { x: r[2], y: r[3] });
  const base = { author: text(d, "T"), created: pdfDateToIso(text(d, "CreationDate")), modified: pdfDateToIso(text(d, "M")) };
  const c = color(d, "C");
  const w = borderWidth(d);
  // Rand innerhalb des Rechtecks (RD) berücksichtigen
  const rd = nums(d, "RD");
  const inner = rd.length === 4 ? { x: rect.x + rd[0], y: rect.y + rd[3], w: rect.w - rd[0] - rd[2], h: rect.h - rd[1] - rd[3] } : { x: rect.x + w / 2, y: rect.y + w / 2, w: rect.w - w, h: rect.h - w };
  switch (sub) {
    case "Ink": {
      const list = d.lookup(PDFName.of("InkList"));
      if (!(list instanceof PDFArray)) return null;
      const out: Annot[] = [];
      for (const s of list.asArray()) {
        const arr = d.context.lookup(s);
        if (!(arr instanceof PDFArray)) continue;
        const v = arr.asArray().map((x) => (d.context.lookup(x) as PDFNumber).asNumber());
        const points: Pt[] = [];
        for (let i = 0; i + 1 < v.length; i += 2) points.push({ x: v[i], y: v[i + 1] });
        if (points.length) out.push({ id: uid("a"), type: "ink", points, color: c, width: w, ...base });
      }
      return out;
    }
    case "Line": {
      const l = nums(d, "L");
      if (l.length < 4) return null;
      const le = d.lookup(PDFName.of("LE"));
      const ends = le instanceof PDFArray ? le.asArray().map((x) => (d.context.lookup(x) as PDFName).decodeText()) : [];
      const arrow = ends.some((e) => /Arrow/.test(e));
      let a = { x: l[0], y: l[1] };
      let b = { x: l[2], y: l[3] };
      if (arrow && /Arrow/.test(ends[0] ?? "") && !/Arrow/.test(ends[1] ?? "")) [a, b] = [b, a];
      return [{ id: uid("a"), type: arrow ? "arrow" : "line", a, b, color: c, width: w, ...base }];
    }
    case "Square":
    case "Circle": {
      const fill = nums(d, "IC").length ? color(d, "IC") : undefined;
      return [{ id: uid("a"), type: sub === "Square" ? "rect" : "ellipse", rect: inner, color: c, width: w, fill, ...base }];
    }
    case "Highlight":
    case "Underline":
    case "StrikeOut": {
      const quads = quadsFrom(d);
      const type = sub === "Highlight" ? "highlight" : sub === "Underline" ? "underline" : "strike";
      return [{ id: uid("a"), type, rect: quads.length ? boundsOfRects(quads) : rect, quads: quads.length > 1 ? quads : undefined, color: color(d, "C", "#ffe066"), ...base }];
    }
    case "Polygon": {
      const v = nums(d, "Vertices");
      const points: Pt[] = [];
      for (let i = 0; i + 1 < v.length; i += 2) points.push({ x: v[i], y: v[i + 1] });
      return points.length >= 3 ? [{ id: uid("a"), type: "area", points, color: c, ...base }] : null;
    }
    case "PolyLine": {
      const v = nums(d, "Vertices");
      const points: Pt[] = [];
      for (let i = 0; i + 1 < v.length; i += 2) points.push({ x: v[i], y: v[i + 1] });
      return points.length >= 2 ? [{ id: uid("a"), type: "ink", points, color: c, width: w, ...base }] : null;
    }
    case "Text": {
      return [{ id: uid("a"), type: "note", pos: { x: rect.x, y: rect.y + rect.h }, text: text(d, "Contents") ?? "", color: color(d, "C", "#fcc419"), ...base }];
    }
    case "FreeText": {
      const da = text(d, "DA") ?? "";
      const size = Number(da.match(/([\d.]+)\s+Tf/)?.[1] ?? 12) || 12;
      const rgbm = da.match(/([\d.]+)\s+([\d.]+)\s+([\d.]+)\s+rg/);
      const g = da.match(/([\d.]+)\s+g\b/);
      const h = (v: string) => Math.round(Number(v) * 255).toString(16).padStart(2, "0");
      const col = rgbm ? `#${h(rgbm[1])}${h(rgbm[2])}${h(rgbm[3])}` : g ? `#${h(g[1])}${h(g[1])}${h(g[1])}` : "#000000";
      const font: FontFamily = /Cour/i.test(da) ? "mono" : /Ti|Times/i.test(da) ? "serif" : "sans";
      const content = (text(d, "Contents") ?? "").replace(/\r\n?/g, "\n");
      return [{ id: uid("a"), type: "text", pos: { x: rect.x + 2, y: rect.y + rect.h - size - 1 }, text: content, size, color: col, angle: 0, font, ...base }];
    }
    default:
      return null;
  }
}

export interface ReadResult {
  /** übernommene Anmerkungen je Seitenindex */
  annots: Map<number, Annot[]>;
  /** PDF ohne die übernommenen Anmerkungen (null = nichts übernommen, Original unverändert nutzen) */
  bytes: Uint8Array | null;
}

/**
 * Anmerkungen eines PDFs übernehmen: eigene (mit Datensatz) verlustfrei, fremde Standard-Anmerkungen
 * umgewandelt. Übernommene werden aus dem PDF entfernt, damit sie nicht doppelt erscheinen.
 * Links, Formularfelder und unbekannte Arten bleiben unverändert im PDF.
 */
export async function readAnnots(bytes: Uint8Array): Promise<ReadResult> {
  const annots = new Map<number, Annot[]>();
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false });
  } catch {
    return { annots, bytes: null }; // z. B. verschlüsselt
  }
  let changed = false;
  doc.getPages().forEach((page, i) => {
    const arr = page.node.Annots();
    if (!arr) return;
    const keep: PDFRef[] = [];
    const taken = new Set<string>();
    const list: Annot[] = [];
    // 1. Durchgang: übernehmen
    for (const ref of arr.asArray()) {
      const d = doc.context.lookup(ref);
      if (!(d instanceof PDFDict)) continue;
      const data = text(d, DATA_KEY);
      let got: Annot[] | null = null;
      if (data) {
        try {
          got = [JSON.parse(data) as Annot];
        } catch {
          got = null;
        }
      }
      if (!got) {
        // ausgeblendete/versteckte Anmerkungen nicht anfassen
        const flags = num(d, "F") ?? 0;
        if (!(flags & 2)) got = convert(d);
      }
      if (got?.length) {
        list.push(...got);
        taken.add(ref.toString());
        const popup = d.get(PDFName.of("Popup"));
        if (popup) taken.add(popup.toString());
      }
    }
    if (!taken.size) return;
    for (const ref of arr.asArray()) if (!taken.has(ref.toString())) keep.push(ref as PDFRef);
    page.node.set(PDFName.of("Annots"), doc.context.obj(keep));
    for (const t of taken) {
      const r = arr.asArray().find((x) => x.toString() === t);
      if (r instanceof PDFRef) doc.context.delete(r);
    }
    annots.set(i, list);
    changed = true;
  });
  return { annots, bytes: changed ? await doc.save({ useObjectStreams: true }) : null };
}
