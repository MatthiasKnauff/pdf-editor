// Fotos, Stempel und Unterschriften fürs gemeinsame Skizzieren (Wunsch 04.12.2026): das Bauportal nimmt Bilder als PNG (Base64) –
// Stempel werden dafür gezeichnet, Fotos so weit verkleinert, dass sie unter der Grenze der Bauportale bleiben (Neuaufbau 400 KB).

import type { Annot } from "../core/types";

const GRENZE = 380 * 1024;   // Bytes des PNG
const cache = new Map<string, Promise<string | null>>();

const laden = (src: string) => new Promise<HTMLImageElement>((ok, nein) => {
  const i = new Image();
  i.onload = () => ok(i);
  i.onerror = () => nein(new Error("Bild nicht lesbar"));
  i.src = src;
});
const bytes = (b64: string) => Math.floor((b64.length * 3) / 4);
const png = (c: HTMLCanvasElement) => c.toDataURL("image/png").split(",")[1]!;

/** Bild auf höchstens max Bildpunkte (längere Seite) verkleinern, bis das PNG unter die Grenze passt */
async function verkleinert(src: string): Promise<string | null> {
  const img = await laden(src);
  for (let max = 1600; max >= 200; max = Math.round(max * 0.75)) {
    const f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * f));
    c.height = Math.max(1, Math.round(img.naturalHeight * f));
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    const b = png(c);
    if (bytes(b) <= GRENZE) return b;
  }
  return null;
}

/** Stempel wie in der Ansicht (Rahmen, Haupttext, Zusatz) – 4 Bildpunkte je Punkt */
function stempel(a: Extract<Annot, { type: "stamp" }>): string {
  const k = 4, w = Math.max(8, Math.round(a.rect.w * k)), h = Math.max(8, Math.round(a.rect.h * k));
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d")!;
    const bw = Math.max(1.5 * k, h * 0.06), sub = a.sub.trim().length > 0;
  g.globalAlpha = 0.9;
  g.strokeStyle = g.fillStyle = a.color;
  g.lineWidth = bw;
  g.beginPath();
  g.roundRect(bw / 2, bw / 2, w - bw, h - bw, 2 * k);
  g.stroke();
  g.textAlign = "center";
  g.font = `700 ${h * (sub ? 0.48 : 0.62)}px Arial, Helvetica, sans-serif`;
  g.fillText(a.text, w / 2, sub ? h * 0.58 : h - (h - h * 0.62 * 0.7) / 2, w - 4 * bw);
  if (sub) {
    g.font = `${h * 0.2}px Arial, Helvetica, sans-serif`;
    g.fillText(a.sub, w / 2, h * 0.86, w - 4 * bw);
  }
  return png(c);
}

/** PNG (Base64) eines Fotos, einer Unterschrift oder eines Stempels; null bei anderen Arten oder zu großem Bild.
 *  Ein PNG, das schon passt (auch eins aus dem Bauportal), geht unverändert – so erkennt der Abgleich es als dasselbe wieder. */
export function bildPng(a: Annot): Promise<string | null> {
  if (a.type !== "image" && a.type !== "stamp") return Promise.resolve(null);
  const k = a.type === "image" ? `i${a.dataUrl.length}:${a.dataUrl.slice(-64)}` : `s${a.text}|${a.sub}|${a.color}|${a.rect.w}x${a.rect.h}`;
  let p = cache.get(k);
  if (!p) {
    p = a.type === "stamp" ? Promise.resolve(stempel(a)) : (() => {
      const m = /^data:image\/png;base64,(.+)$/.exec(a.dataUrl);
      return m && bytes(m[1]!) <= GRENZE ? Promise.resolve(m[1]!) : verkleinert(a.dataUrl).catch(() => null);
    })();
    cache.set(k, p);
  }
  return p;
}
