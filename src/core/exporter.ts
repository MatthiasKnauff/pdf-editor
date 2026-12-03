// Schreibt den aktuellen Zustand (Seiten, Anmerkungen, Formular) in ein neues PDF.
// Läuft ohne Oberfläche und ohne PDFium, damit es vollständig testbar ist.

import {
  PDFDocument,
  PDFPage,
  PDFFont,
  StandardFonts,
  rgb,
  degrees,
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  PDFHexString,
  PDFName,
  PDFArray,
  PDFString,
  PDFTextField,
  PDFCheckBox,
  PDFDropdown,
  PDFRadioGroup,
  PDFOptionList,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  setStrokingRgbColor,
  setFillingRgbColor,
  setLineWidth,
  setLineCap,
  setLineJoin,
  moveTo,
  lineTo,
  closePath,
  stroke,
  fill,
  setGraphicsState,
} from "pdf-lib";
import type { Annot, DocState, FontFamily, PageScale, Pt, Rect, SourceFile } from "./types";
import { areaLabel, centroid, hexToRgb01, lengthLabel } from "./geometry";

export class ExportError extends Error {}

const col = (hex: string) => rgb(...hexToRgb01(hex));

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

class Fonts {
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

/** In einem gedrehten lokalen Koordinatensystem zeichnen */
function withFrame(page: PDFPage, x: number, y: number, angle: number, draw: () => void, sx = 1) {
  const rad = (angle * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(c * sx, s * sx, -s, c, x, y));
  draw();
  page.pushOperators(popGraphicsState());
}

function strokePath(page: PDFPage, pts: Pt[], color: string, width: number, closed = false) {
  if (pts.length < 2) return;
  const [r, g, b] = hexToRgb01(color);
  page.pushOperators(
    pushGraphicsState(),
    setStrokingRgbColor(r, g, b),
    setLineWidth(width),
    setLineCap(LineCapStyle.Round),
    setLineJoin(LineJoinStyle.Round),
    moveTo(pts[0].x, pts[0].y),
    ...pts.slice(1).map((p) => lineTo(p.x, p.y)),
    ...(closed ? [closePath()] : []),
    stroke(),
    popGraphicsState(),
  );
}

function fillPolygon(doc: PDFDocument, page: PDFPage, pts: Pt[], color: string, opacity: number) {
  const [r, g, b] = hexToRgb01(color);
  const gs = doc.context.obj({ Type: "ExtGState", ca: opacity, CA: opacity });
  const key = page.node.newExtGState("GS", doc.context.register(gs));
  page.pushOperators(
    pushGraphicsState(),
    setGraphicsState(key),
    setFillingRgbColor(r, g, b),
    moveTo(pts[0].x, pts[0].y),
    ...pts.slice(1).map((p) => lineTo(p.x, p.y)),
    closePath(),
    fill(),
    popGraphicsState(),
  );
}

function dataUrlBytes(url: string): { bytes: Uint8Array; png: boolean } {
  const [head, b64] = url.split(",");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, png: head.includes("png") };
}

/** Beschriftung (z. B. Messwert) mit weißem Hintergrund, aufrecht für die Ansicht */
async function label(page: PDFPage, fonts: Fonts, at: Pt, text: string, color: string, angle: number, size = 9) {
  const font = await fonts.get("sans", true);
  const t = safeText(font, text);
  const w = font.widthOfTextAtSize(t, size);
  withFrame(page, at.x, at.y, angle, () => {
    page.drawRectangle({ x: -w / 2 - 2, y: -size * 0.35 - 2, width: w + 4, height: size + 3, color: rgb(1, 1, 1), opacity: 0.9 });
    page.drawText(t, { x: -w / 2, y: -size * 0.35 + 1, size, font, color: col(color) });
  });
}

async function drawAnnot(doc: PDFDocument, page: PDFPage, fonts: Fonts, a: Annot, viewAngle: number, scale?: PageScale) {
  switch (a.type) {
    case "ink":
      strokePath(page, a.points, a.color, a.width);
      break;
    case "line":
    case "arrow": {
      strokePath(page, [a.a, a.b], a.color, a.width);
      if (a.type === "arrow") {
        const ang = Math.atan2(a.b.y - a.a.y, a.b.x - a.a.x);
        const len = Math.max(8, a.width * 4);
        const p1 = { x: a.b.x - len * Math.cos(ang - 0.45), y: a.b.y - len * Math.sin(ang - 0.45) };
        const p2 = { x: a.b.x - len * Math.cos(ang + 0.45), y: a.b.y - len * Math.sin(ang + 0.45) };
        fillPolygon(doc, page, [a.b, p1, p2], a.color, 1);
      }
      break;
    }
    case "rect":
      page.drawRectangle({
        x: a.rect.x, y: a.rect.y, width: a.rect.w, height: a.rect.h,
        borderColor: col(a.color), borderWidth: a.width,
        color: a.fill ? col(a.fill) : undefined,
      });
      break;
    case "ellipse":
      page.drawEllipse({
        x: a.rect.x + a.rect.w / 2, y: a.rect.y + a.rect.h / 2,
        xScale: a.rect.w / 2, yScale: a.rect.h / 2,
        borderColor: col(a.color), borderWidth: a.width,
        color: a.fill ? col(a.fill) : undefined,
      });
      break;
    case "highlight":
      page.drawRectangle({
        x: a.rect.x, y: a.rect.y, width: a.rect.w, height: a.rect.h,
        color: col(a.color), opacity: 0.4, blendMode: BlendMode.Multiply,
      });
      break;
    case "text": {
      const font = await fonts.get(a.font);
      const rad = (a.angle * Math.PI) / 180;
      const down = { x: Math.sin(rad), y: -Math.cos(rad) };
      a.text.split("\n").forEach((line, i) => {
        const off = i * a.size * 1.2;
        page.drawText(safeText(font, line), {
          x: a.pos.x + down.x * off, y: a.pos.y + down.y * off,
          size: a.size, font, color: col(a.color), rotate: degrees(a.angle),
        });
      });
      break;
    }
    case "note": {
      // echte PDF-Kommentar-Anmerkung (wie in Acrobat), keine aufgemalte Grafik
      const [r, g, b] = hexToRgb01(a.color);
      const dict = doc.context.obj({
        Type: "Annot",
        Subtype: "Text",
        Rect: [a.pos.x, a.pos.y - 18, a.pos.x + 18, a.pos.y],
        Contents: PDFHexString.fromText(a.text),
        T: PDFHexString.fromText("Kommentar"),
        Name: "Comment",
        C: [r, g, b],
        F: 4,
        M: PDFString.fromDate(new Date()),
      });
      page.node.addAnnot(doc.context.register(dict));
      break;
    }
    case "image": {
      const { bytes, png } = dataUrlBytes(a.dataUrl);
      const img = png ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const f = uprightFrame(a.rect, a.angle);
      withFrame(page, f.x, f.y, f.angle, () => page.drawImage(img, { x: 0, y: 0, width: f.w, height: f.h }));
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
      withFrame(page, f.x, f.y, f.angle, () => {
        page.drawRectangle({ x: bw / 2, y: bw / 2, width: f.w - bw, height: f.h - bw, borderColor: col(a.color), borderWidth: bw, opacity: 0, borderOpacity: 0.9 });
        const mw = font.widthOfTextAtSize(main, mainSize);
        const my = hasSub ? f.h * 0.42 : (f.h - mainSize * 0.7) / 2;
        page.drawText(main, { x: (f.w - mw) / 2, y: my, size: mainSize, font, color: col(a.color), opacity: 0.9 });
        if (hasSub) {
          const sw = small.widthOfTextAtSize(sub, subSize);
          page.drawText(sub, { x: (f.w - sw) / 2, y: f.h * 0.14, size: subSize, font: small, color: col(a.color), opacity: 0.9 });
        }
      });
      break;
    }
    case "textedit": {
      // Original abdecken, neuen Text darüber schreiben
      const pad = 0.5;
      page.drawRectangle({ x: a.rect.x - pad, y: a.rect.y - pad, width: a.rect.w + 2 * pad, height: a.rect.h + 2 * pad, color: rgb(1, 1, 1) });
      const font = await fonts.get(a.font, a.bold);
      const f = uprightFrame(a.rect, a.angle);
      const baseline = Math.max(0, (f.h - a.size) / 2) + a.size * 0.22;
      withFrame(page, f.x, f.y, f.angle, () => {
        a.text.split("\n").forEach((line, i) => {
          page.drawText(safeText(font, line), { x: 0, y: baseline - i * a.size * 1.2, size: a.size, font, color: col(a.color) });
        });
      });
      break;
    }
    case "measure": {
      strokePath(page, [a.a, a.b], a.color, 1.2);
      const ang = Math.atan2(a.b.y - a.a.y, a.b.x - a.a.x);
      const t = { x: -Math.sin(ang) * 5, y: Math.cos(ang) * 5 };
      for (const p of [a.a, a.b]) strokePath(page, [{ x: p.x - t.x, y: p.y - t.y }, { x: p.x + t.x, y: p.y + t.y }], a.color, 1.2);
      await label(page, fonts, { x: (a.a.x + a.b.x) / 2, y: (a.a.y + a.b.y) / 2 }, lengthLabel(a.a, a.b, scale), a.color, viewAngle);
      break;
    }
    case "area": {
      if (a.points.length < 3) break;
      fillPolygon(doc, page, a.points, a.color, 0.15);
      strokePath(page, a.points, a.color, 1.2, true);
      await label(page, fonts, centroid(a.points), areaLabel(a.points, scale), a.color, viewAngle);
      break;
    }
    case "ocr": {
      // unsichtbare Textebene: durchsuchbar und kopierbar, aber nicht sichtbar
      const font = await fonts.get("sans");
      for (const w of a.words) {
        const t = safeText(font, w.text);
        if (!t.trim()) continue;
        const size = Math.max(1, w.rect.h * 0.85);
        const tw = font.widthOfTextAtSize(t, size);
        const sx = tw > 0 ? w.rect.w / tw : 1;
        withFrame(page, w.rect.x, w.rect.y + w.rect.h * 0.2, 0, () => {
          page.drawText(t, { x: 0, y: 0, size, font, opacity: 0 });
        }, sx);
      }
      break;
    }
  }
}

function fillForm(doc: PDFDocument, values: DocState["form"]) {
  const names = Object.keys(values);
  if (!names.length) return;
  const form = doc.getForm();
  for (const name of names) {
    const v = values[name];
    let field;
    try {
      field = form.getField(name);
    } catch {
      continue;
    }
    if (field instanceof PDFTextField) field.setText(String(v ?? ""));
    else if (field instanceof PDFCheckBox) (v ? field.check() : field.uncheck());
    else if (field instanceof PDFDropdown) field.select(String(v));
    else if (field instanceof PDFRadioGroup) field.select(String(v));
    else if (field instanceof PDFOptionList) field.select(String(v));
  }
}

/** Verweise auf alle Anmerkungen (inkl. Formular-Widgets) der Seiten */
function annotRefs(pages: PDFPage[]): Set<string> {
  const set = new Set<string>();
  for (const p of pages) {
    const arr = p.node.Annots();
    if (!arr) continue;
    for (let i = 0; i < arr.size(); i++) set.add(arr.get(i).toString());
  }
  return set;
}

/** Formularfelder entfernen, deren Widgets alle auf gelöschten Seiten lagen */
function dropOrphanFields(doc: PDFDocument, everywhere: Set<string>, kept: Set<string>) {
  let form;
  try {
    form = doc.getForm();
  } catch {
    return;
  }
  for (const field of form.getFields()) {
    const widgets = field.acroField.getWidgets();
    if (!widgets.length) continue;
    const alive = widgets.some((w) => {
      const ref = doc.context.getObjectRef(w.dict)?.toString();
      if (!ref) return true;
      // Widgets, die nie auf einer Seite lagen (versteckte Felder), bleiben
      return kept.has(ref) || !everywhere.has(ref);
    });
    if (!alive) {
      // form.removeField() sucht die (gelöschte) Seite und scheitert – darum direkt austragen
      const parent = field.acroField.getParent();
      if (parent) {
        const kids = parent.dict.lookup(PDFName.of("Kids"), PDFArray);
        const i = kids.asArray().findIndex((k) => k.toString() === field.ref.toString());
        if (i >= 0) kids.remove(i);
      } else form.acroForm.removeField(field.acroField);
      for (const w of widgets) {
        const ref = doc.context.getObjectRef(w.dict);
        if (ref) doc.context.delete(ref);
      }
      doc.context.delete(field.ref);
    }
  }
}

export interface ExportOptions {
  /** Anmerkungen weglassen (z. B. für Vergleich mit Original) */
  skipAnnots?: boolean;
}

/** Erzeugt das fertige PDF aus Quelldateien und Zustand */
export async function exportPdf(sources: SourceFile[], state: DocState, opts: ExportOptions = {}): Promise<Uint8Array> {
  let base: PDFDocument;
  try {
    base = sources[0] ? await PDFDocument.load(sources[0].bytes, { updateMetadata: false }) : await PDFDocument.create();
  } catch (e) {
    if (String(e).includes("encrypted")) {
      throw new ExportError("Das PDF ist verschlüsselt. Geänderte Fassungen können nur ohne Schutz gespeichert werden.");
    }
    throw new ExportError("Das PDF konnte nicht zum Speichern gelesen werden: " + String(e));
  }

  // Formular füllen, solange alle Seiten noch da sind
  try {
    fillForm(base, state.form);
  } catch (e) {
    throw new ExportError("Formular konnte nicht ausgefüllt werden: " + String(e));
  }

  const original = base.getPages();
  const allAnnots = annotRefs(original);
  const used = new Map<number, number>();
  for (const ref of state.pages) if (ref.src === 0) used.set(ref.index, (used.get(ref.index) ?? 0) + 1);

  // Mehrfach verwendete eigene Seiten vorab kopieren
  const extraCopies = new Map<number, PDFPage[]>();
  for (const [idx, n] of used) {
    if (n > 1) extraCopies.set(idx, await base.copyPages(base, new Array(n - 1).fill(idx)));
  }

  // Seiten anderer Dateien kopieren
  const foreign = new Map<number, PDFDocument>();
  const foreignPages = new Map<string, PDFPage[]>();
  for (const ref of state.pages) {
    if (ref.src <= 0) continue;
    if (!foreign.has(ref.src)) {
      const src = sources[ref.src];
      if (!src) throw new ExportError("Eingefügte Datei fehlt");
      try {
        foreign.set(ref.src, await PDFDocument.load(src.bytes, { updateMetadata: false }));
      } catch {
        throw new ExportError(`„${src.name}“ ist verschlüsselt oder beschädigt und kann nicht eingefügt werden.`);
      }
    }
  }
  for (const [srcIdx, fdoc] of foreign) {
    const wanted = state.pages.filter((r) => r.src === srcIdx);
    const copies = await base.copyPages(fdoc, wanted.map((r) => r.index));
    wanted.forEach((r, i) => {
      const k = `${srcIdx}:${r.index}`;
      foreignPages.set(k, [...(foreignPages.get(k) ?? []), copies[i]]);
    });
  }

  // alle Seiten aus dem Seitenbaum nehmen und in neuer Reihenfolge einsetzen
  for (let i = base.getPageCount() - 1; i >= 0; i--) base.removePage(i);

  const firstUse = new Set<number>();
  const finalPages: PDFPage[] = [];
  for (const ref of state.pages) {
    let page: PDFPage;
    if (ref.src === -1) {
      page = base.addPage([ref.size?.w ?? 595.28, ref.size?.h ?? 841.89]);
    } else {
      if (ref.src === 0) {
        if (!firstUse.has(ref.index)) {
          firstUse.add(ref.index);
          page = original[ref.index];
        } else {
          page = extraCopies.get(ref.index)!.shift()!;
        }
      } else {
        page = foreignPages.get(`${ref.src}:${ref.index}`)!.shift()!;
      }
      base.addPage(page);
    }
    const total = ((page.getRotation().angle + ref.rot) % 360 + 360) % 360;
    page.setRotation(degrees(total));
    finalPages.push(page);
  }

  dropOrphanFields(base, allAnnots, annotRefs(finalPages));

  // Formular-Darstellung aktualisieren (nach dem Umsortieren, Felder sind gefüllt)
  if (Object.keys(state.form).length) {
    try {
      const helv = await base.embedFont(StandardFonts.Helvetica);
      base.getForm().updateFieldAppearances(helv);
    } catch {
      /* Darstellung erzeugt der Betrachter dann selbst */
    }
  }

  if (!opts.skipAnnots) {
    const fonts = new Fonts(base);
    for (let i = 0; i < state.pages.length; i++) {
      const ref = state.pages[i];
      const list = state.annots[ref.id] ?? [];
      if (!list.length) continue;
      const page = finalPages[i];
      const viewAngle = page.getRotation().angle;
      for (const a of list) await drawAnnot(base, page, fonts, a, viewAngle, state.scales[ref.id]);
    }
  }

  // Formularfelder ohne NeedAppearances-Flag lassen Betrachter ggf. leer: Flag setzen
  if (Object.keys(state.form).length) {
    try {
      base.getForm().acroForm.dict.set(PDFName.of("NeedAppearances"), base.context.obj(true));
    } catch {
      /* kein Formular */
    }
  }

  return base.save({ useObjectStreams: true });
}
