// Drucken in eine PDF-Datei (Wunsch 04.12.2026): als Vektor-PDF (wie das Original – Linien und Text bleiben scharf und durchsuchbar)
// oder als Pixel-PDF (jede Seite ein Bild) in drei Stufen, wahlweise mit Höchstgröße in MB. Gezeichnet wird das fertige Druck-PDF
// (mit Kommentaren, Stempeln, Unterschriften und Ausschnitt) – so sieht die Bilddatei genau aus wie der Ausdruck.

import { PDFDocument } from "pdf-lib";
import { PageViewport } from "../core/viewport";
import { closePdf, openPdf, renderTile } from "../core/engine";

export type Stufe = "klein" | "mittel" | "gross";
export const STUFEN: { wert: Stufe; titel: string; dpi: number; qualitaet: number }[] = [
  { wert: "klein", titel: "klein (Mail)", dpi: 120, qualitaet: 0.7 },
  { wert: "mittel", titel: "mittel", dpi: 200, qualitaet: 0.8 },
  { wert: "gross", titel: "groß (Druckerei)", dpi: 300, qualitaet: 0.9 },
];

/** größte Seitenlänge in Bildpunkten – mehr hält ein Canvas nicht sicher */
const MAX_SEITE = 14000;

async function seiteAlsJpeg(doc: number, i: number, bbox: [number, number, number, number], rotate: number, dpi: number, qualitaet: number, grau: boolean): Promise<{ jpeg: Uint8Array; w: number; h: number }> {
  let vp = new PageViewport(bbox, rotate, dpi / 72);
  const lang = Math.max(vp.width, vp.height);
  if (lang > MAX_SEITE) vp = new PageViewport(bbox, rotate, (dpi / 72) * (MAX_SEITE / lang));
  const W = Math.max(1, Math.round(vp.width)), H = Math.max(1, Math.round(vp.height));
  const c = document.createElement("canvas");
  c.width = W;
  c.height = H;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, W, H);
  const T = 2048;
  for (let y = 0; y < H; y += T)
    for (let x = 0; x < W; x += T) {
      const t = await renderTile(doc, i, W, H, 0, x, y, Math.min(T, W - x), Math.min(T, H - y), true);
      if (grau) for (let k = 0; k < t.data.length; k += 4) { const l = 0.299 * t.data[k]! + 0.587 * t.data[k + 1]! + 0.114 * t.data[k + 2]!; t.data[k] = t.data[k + 1] = t.data[k + 2] = l; }
      g.putImageData(t, x, y);
    }
  const blob = await new Promise<Blob>((ok, nein) => c.toBlob((b) => (b ? ok(b) : nein(new Error("Bild ließ sich nicht erzeugen"))), "image/jpeg", qualitaet));
  return { jpeg: new Uint8Array(await blob.arrayBuffer()), w: vp.width / (vp.scale), h: vp.height / (vp.scale) };
}

/** Pixel-PDF aus einem fertigen Druck-PDF: die Seiten (Index ab 0) als Bilder in Originalgröße.
 *  maxMb: wird die Datei größer, rechnet es mit geringerer Auflösung und Qualität neu, bis sie passt (höchstens 6 Versuche). */
export async function pixelPdf(bytes: Uint8Array, seiten: number[], o: { stufe: Stufe; maxMb?: number; grau: boolean; fortschritt?: (n: number, von: number) => void }): Promise<{ pdf: Uint8Array; dpi: number }> {
  const e = await openPdf(bytes);
  try {
    const s = STUFEN.find((x) => x.wert === o.stufe)!;
    let dpi = s.dpi, q = s.qualitaet;
    for (let versuch = 0; ; versuch++) {
      const out = await PDFDocument.create();
      for (const [n, i] of seiten.entries()) {
        o.fortschritt?.(n, seiten.length);
        const p = e.pages[i]!;
        const b = await seiteAlsJpeg(e.doc, i, p.bbox, p.rotate, dpi, q, o.grau);
        const bild = await out.embedJpg(b.jpeg);
        out.addPage([b.w, b.h]).drawImage(bild, { x: 0, y: 0, width: b.w, height: b.h });
      }
      const pdf = await out.save();
      if (!o.maxMb || pdf.length <= o.maxMb * 1024 * 1024 || versuch >= 5 || dpi <= 60) return { pdf, dpi };
      // Größe wächst etwa mit dem Quadrat der Auflösung
      const f = Math.sqrt((o.maxMb * 1024 * 1024) / pdf.length) * 0.95;
      dpi = Math.max(60, Math.floor(dpi * Math.min(0.9, f)));
      q = Math.max(0.5, q - 0.05);
    }
  } finally {
    closePdf(e.doc);
  }
}

/** Vektor-PDF: nur die gewählten Seiten (in dieser Reihenfolge) aus dem fertigen Druck-PDF */
export async function vektorPdf(bytes: Uint8Array, seiten: number[]): Promise<Uint8Array> {
  const quelle = await PDFDocument.load(bytes, { updateMetadata: false });
  if (seiten.length === quelle.getPageCount() && seiten.every((s, i) => s === i)) return bytes;
  const out = await PDFDocument.create();
  for (const p of await out.copyPages(quelle, seiten)) out.addPage(p);
  return out.save();
}
