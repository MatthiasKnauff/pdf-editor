// Bauportal: Skizzenstriche ⇄ Anmerkungen.
// Im Bauportal hängt ein Strich an einer Seite des Plans („ziel:seite:N“); seine Punkte sind Tausendstel der Seitenbreite,
// wie die Seite gezeigt wird (mit /Rotate), Ursprung oben links. Strichstärke und Schriftgröße legt das Bauportal fest
// (dicke = 2,5 Tausendstel) – sie werden hier daraus abgeleitet und nicht übertragen.

import type { Annot, Pt, Rect } from "./types";
import { PageViewport, type BBox } from "./viewport";
import { normRect, uid } from "./geometry";

export type Form = "stift" | "marker" | "pfeil" | "rechteck" | "wolke" | "kreis" | "haken" | "kreuz" | "text" | "bild";
export interface Stroke {
  form: Form;
  farbe: string;
  punkte: [number, number][];
  text?: string;
  /** form „bild“ (Foto, Stempel, Unterschrift): das PNG als Base64 */
  png?: string;
}
/** So liefert das Bauportal einen Strich */
export interface RemoteStroke {
  id: string;
  eigen: boolean;
  von?: string | null;
  werte: { form?: unknown; farbe?: unknown; punkte?: unknown; text?: unknown; bild?: unknown; anker?: unknown; zeit?: unknown };
}

/** Linienstärke des Bauportals in Tausendsteln */
const DICKE = 2.5;
const HAKEN = DICKE * 6;
const KREUZ = DICKE * 5;

/** Umrechnung für eine Seite des Plans: Ansicht mit 1000 Einheiten Breite */
export function strokeFrame(bbox: BBox, rotate: number): PageViewport {
  const r = ((rotate % 360) + 360) % 360;
  const width = r % 180 === 0 ? bbox[2] - bbox[0] : bbox[3] - bbox[1];
  return new PageViewport(bbox, r, 1000 / width);
}

export const anchorOf = (pageIndex: number) => `ziel:seite:${pageIndex + 1}`;
export function pageOfAnchor(anker: unknown): number | null {
  const m = /^ziel:seite:(\d{1,4})$/.exec(String(anker ?? ""));
  return m ? Number(m[1]) - 1 : null;
}

const round = (n: number) => Math.round(n * 10) / 10;
const pt = (vp: PageViewport, p: Pt): [number, number] => {
  const v = vp.toView(p);
  return [round(v.x), round(v.y)];
};
const corners = (vp: PageViewport, r: Rect): [number, number][] => {
  const v = vp.rectToView(r);
  return [[round(v.x), round(v.y)], [round(v.x + v.w), round(v.y + v.h)]];
};
const center = (r: Rect): Pt => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Welche Anmerkungen ins Bauportal gehen (die Skizzen-Formen) */
export function syncable(a: Annot): boolean {
  return ["ink", "line", "arrow", "rect", "ellipse", "cloud", "check", "cross", "text", "image", "stamp"].includes(a.type);
}

/** Anmerkung → Strich (null: diese Art geht nicht ins Bauportal); png: das Bild bei Foto, Stempel, Unterschrift (bildPng) */
export function strokeOf(a: Annot, vp: PageViewport, png?: string | null): Stroke | null {
  switch (a.type) {
    case "image":
    case "stamp":
      return png ? { form: "bild", farbe: "#111111", punkte: corners(vp, a.rect), png } : null;
    case "ink":
      return { form: a.marker ? "marker" : "stift", farbe: a.color, punkte: a.points.map((p) => pt(vp, p)) };
    case "line":
      return { form: "stift", farbe: a.color, punkte: [pt(vp, a.a), pt(vp, a.b)] };
    case "arrow":
      return { form: "pfeil", farbe: a.color, punkte: [pt(vp, a.a), pt(vp, a.b)] };
    case "rect":
    case "ellipse":
    case "cloud":
      return { form: a.type === "rect" ? "rechteck" : a.type === "ellipse" ? "kreis" : "wolke", farbe: a.color, punkte: corners(vp, a.rect) };
    case "check": {
      // Ankerpunkt des Hakens: Knick links oben vom Mittelpunkt des Kastens (aufrecht gesehen)
      const c = vp.toView(center(a.rect));
      return { form: "haken", farbe: a.color, punkte: [[round(c.x - 0.15 * HAKEN), round(c.y + 0.1 * HAKEN)]] };
    }
    case "cross":
      return { form: "kreuz", farbe: a.color, punkte: [pt(vp, center(a.rect))] };
    case "text":
      return { form: "text", farbe: a.color, punkte: [pt(vp, a.pos)], text: a.text.replace(/\s*\n\s*/g, " ").slice(0, 200) };
    default:
      return null;
  }
}

/** Gleicher Inhalt? (zum Erkennen eigener Änderungen) */
/** Vergleichsschlüssel eines Strichs – das Bild nur als Prüfsumme (sonst trüge jeder Schlüssel das ganze PNG) */
export const strokeKey = (s: Stroke) => JSON.stringify(s.png ? { ...s, png: pruefsumme(s.png) } : s);
function pruefsumme(t: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193);
  return `${t.length}:${(h >>> 0).toString(36)}`;
}

function readPoints(v: unknown): [number, number][] {
  let p: unknown = v;
  if (typeof v === "string") {
    try {
      p = JSON.parse(v);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(p)) return [];
  return p.filter((x): x is [number, number] => Array.isArray(x) && x.length === 2 && x.every((y) => typeof y === "number" && Number.isFinite(y)));
}

/** Strich des Bauportals → Anmerkung (bild braucht das Bild als data-URL) */
export function annotOf(r: RemoteStroke, vp: PageViewport, image?: string): Annot | null {
  const w = r.werte;
  const punkte = readPoints(w.punkte);
  if (!punkte.length) return null;
  const color = /^#[0-9a-f]{6}$/i.test(String(w.farbe ?? "")) ? String(w.farbe) : "#e0322b";
  const k = 1 / vp.scale; // Punkt je Tausendstel
  const P = (p: [number, number]) => vp.toPdf({ x: p[0], y: p[1] });
  const [a, b] = [punkte[0], punkte[punkte.length - 1]];
  const base = { id: uid("a"), remote: { id: r.id, own: r.eigen, ...(r.von ? { by: r.von } : {}) }, ...(r.von ? { author: r.von } : {}), ...(w.zeit ? { created: String(w.zeit) } : {}) };
  const angle = vp.screenRightAngle;
  // aufrechter Kasten (Breite × Höhe wie gezeigt) um einen Punkt der Ansicht
  const box = (c: [number, number], bw: number, bh: number): Rect => {
    const m = P(c), turned = vp.rotation % 180 !== 0;
    const W = (turned ? bh : bw) * k, H = (turned ? bw : bh) * k;
    return { x: m.x - W / 2, y: m.y - H / 2, w: W, h: H };
  };
  switch (w.form) {
    case "stift":
    case undefined:
      return { ...base, type: "ink", points: punkte.map(P), color, width: DICKE * k };
    case "marker":
      return { ...base, type: "ink", points: punkte.map(P), color, width: DICKE * 6 * k, marker: true };
    case "pfeil":
      return { ...base, type: "arrow", a: P(a), b: P(b), color, width: DICKE * k };
    case "rechteck":
    case "kreis":
    case "wolke": {
      const type = w.form === "rechteck" ? "rect" : w.form === "kreis" ? "ellipse" : "cloud";
      return { ...base, type, rect: normRect(P(a), P(b)), color, width: DICKE * k } as Annot;
    }
    case "haken":
      return { ...base, type: "check", rect: box([a[0] + 0.15 * HAKEN, a[1] - 0.1 * HAKEN], 2.3 * HAKEN, 1.8 * HAKEN), color, width: DICKE * k, angle };
    case "kreuz":
      return { ...base, type: "cross", rect: box(a, 2 * KREUZ, 2 * KREUZ), color, width: DICKE * k, angle };
    case "text":
      return { ...base, type: "text", pos: P(a), text: String(w.text ?? ""), size: DICKE * 7 * k, color, angle, font: "sans" };
    case "bild":
      if (!image || punkte.length < 2) return null;
      return { ...base, type: "image", rect: normRect(P(a), P(b)), dataUrl: image, angle };
    default:
      return null;
  }
}
