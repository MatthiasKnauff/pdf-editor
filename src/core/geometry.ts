import type { Annot, Pt, Rect, PageScale } from "./types";

let counter = 0;
export function uid(prefix = "id"): string {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}-${counter.toString(36)}`;
}

export const dist = (a: Pt, b: Pt) => Math.hypot(b.x - a.x, b.y - a.y);

/** Fläche eines Polygons (Gaußsche Trapezformel), immer positiv */
export function polygonArea(pts: Pt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    s += p.x * q.y - q.x * p.y;
  }
  return Math.abs(s) / 2;
}

export function polygonPerimeter(pts: Pt[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) s += dist(pts[i], pts[(i + 1) % pts.length]);
  return s;
}

/** Zahl im deutschen Format, z. B. 1.234,56 */
export function fmt(n: number, digits = 2): string {
  return n.toLocaleString("de-DE", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 1 PDF-Punkt = 1/72 Zoll = 0,3528 mm auf dem Papier */
export const METERS_PER_POINT_PAPER = 0.0254 / 72;

export function scaleFromRatio(denominator: number): PageScale {
  return { metersPerPoint: METERS_PER_POINT_PAPER * denominator, label: `1:${denominator}` };
}

export const SCALE_PRESETS = [1, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];

/** Maßstab aus einer bekannten Strecke: Länge in Punkt und echte Länge in Metern */
export function scaleFromCalibration(lengthPt: number, meters: number): PageScale {
  const mpp = meters / lengthPt;
  const ratio = mpp / METERS_PER_POINT_PAPER;
  return { metersPerPoint: mpp, label: `kalibriert (≈ 1:${Math.round(ratio)})` };
}

export type MeasureUnit = "m" | "cm" | "mm";
let unit: MeasureUnit = "m";
/** Einheit für Messbeschriftungen (aus den Einstellungen) */
export function setMeasureUnit(u: MeasureUnit) {
  unit = u;
}
const UNIT = { m: { f: 1, d: 2 }, cm: { f: 100, d: 1 }, mm: { f: 1000, d: 0 } };

export function lengthLabel(a: Pt, b: Pt, scale?: PageScale): string {
  const d = dist(a, b);
  if (!scale) return `${fmt(d * 25.4 / 72, 1)} mm (Papier)`;
  const u = UNIT[unit];
  return `${fmt(d * scale.metersPerPoint * u.f, u.d)} ${unit}`;
}

export function areaLabel(pts: Pt[], scale?: PageScale): string {
  const a = polygonArea(pts);
  const u = polygonPerimeter(pts);
  if (!scale) {
    const mm = 25.4 / 72;
    return `${fmt(a * mm * mm / 100, 1)} cm² (Papier)`;
  }
  const m = scale.metersPerPoint;
  // Flächen immer in m² (übliche Angabe), Umfang in der gewählten Einheit
  const lu = UNIT[unit];
  return `${fmt(a * m * m)} m²  ·  U = ${fmt(u * m * lu.f, lu.d)} ${unit}`;
}

export function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

function boundsOf(pts: Pt[]): Rect {
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** Umgebendes Rechteck einer Anmerkung im PDF-Raum (für Auswahl/Treffer) */
export function annotBounds(a: Annot): Rect | null {
  switch (a.type) {
    case "ink":
    case "area":
      return boundsOf(a.points);
    case "line":
    case "arrow":
    case "measure":
      return boundsOf([a.a, a.b]);
    case "rect":
    case "ellipse":
    case "cloud":
    case "check":
    case "cross":
    case "highlight":
    case "underline":
    case "strike":
    case "image":
    case "stamp":
    case "textedit":
      return a.rect;
    case "text": {
      const lines = a.text.split("\n");
      const w = Math.max(...lines.map((l) => l.length)) * a.size * 0.55;
      const h = lines.length * a.size * 1.2;
      // grob, abhängig von der Laufrichtung
      const rad = (a.angle * Math.PI) / 180;
      const dx = { x: Math.cos(rad), y: Math.sin(rad) };
      const dy = { x: Math.sin(rad), y: -Math.cos(rad) }; // Zeilen nach „unten“
      const p0 = { x: a.pos.x - dy.x * a.size, y: a.pos.y - dy.y * a.size };
      const pts = [
        p0,
        { x: p0.x + dx.x * w, y: p0.y + dx.y * w },
        { x: p0.x + dy.x * h, y: p0.y + dy.y * h },
        { x: p0.x + dx.x * w + dy.x * h, y: p0.y + dx.y * w + dy.y * h },
      ];
      if (a.cover) pts.push({ x: a.cover.x, y: a.cover.y }, { x: a.cover.x + a.cover.w, y: a.cover.y + a.cover.h });
      return boundsOf(pts);
    }
    case "note":
      return { x: a.pos.x, y: a.pos.y - 18, w: 18, h: 18 };
    case "ocr":
      return null;
  }
}

function inRect(p: Pt, r: Rect, tol: number) {
  return p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol;
}

function segDist(p: Pt, a: Pt, b: Pt): number {
  const l2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  if (l2 === 0) return dist(p, a);
  let t = ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / l2;
  t = Math.max(0, Math.min(1, t));
  return dist(p, { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
}

/** Trifft der Punkt die Anmerkung? tol in PDF-Punkt */
export function hitTest(a: Annot, p: Pt, tol: number): boolean {
  switch (a.type) {
    case "ink":
      for (let i = 1; i < a.points.length; i++)
        if (segDist(p, a.points[i - 1], a.points[i]) <= tol + a.width / 2) return true;
      return a.points.length === 1 && dist(p, a.points[0]) <= tol;
    case "line":
    case "arrow":
    case "measure":
      return segDist(p, a.a, a.b) <= tol + 2;
    case "area": {
      for (let i = 0; i < a.points.length; i++)
        if (segDist(p, a.points[i], a.points[(i + 1) % a.points.length]) <= tol + 2) return true;
      return false;
    }
    case "rect":
    case "ellipse": {
      if (a.fill) return inRect(p, a.rect, tol);
      const r = a.rect;
      const inner = { x: r.x + tol + a.width, y: r.y + tol + a.width, w: r.w - 2 * (tol + a.width), h: r.h - 2 * (tol + a.width) };
      return inRect(p, r, tol) && !(inner.w > 0 && inner.h > 0 && inRect(p, inner, 0));
    }
    default: {
      const b = annotBounds(a);
      return !!b && inRect(p, b, tol);
    }
  }
}

const mv = (p: Pt, dx: number, dy: number): Pt => ({ x: p.x + dx, y: p.y + dy });
const mvr = (r: Rect, dx: number, dy: number): Rect => ({ ...r, x: r.x + dx, y: r.y + dy });

/** Anmerkung verschieben (gibt eine neue Anmerkung zurück) */
export function moveAnnot(a: Annot, dx: number, dy: number): Annot {
  switch (a.type) {
    case "ink":
    case "area":
      return { ...a, points: a.points.map((p) => mv(p, dx, dy)) };
    case "line":
    case "arrow":
    case "measure":
      return { ...a, a: mv(a.a, dx, dy), b: mv(a.b, dx, dy) };
    case "text":
      return { ...a, pos: mv(a.pos, dx, dy), ...(a.cover ? { cover: { ...a.cover, x: a.cover.x + dx, y: a.cover.y + dy } } : {}) };
    case "note":
      return { ...a, pos: mv(a.pos, dx, dy) };
    case "ocr":
      return a;
    case "highlight":
    case "underline":
    case "strike":
      return { ...a, rect: mvr(a.rect, dx, dy), quads: a.quads?.map((q) => mvr(q, dx, dy)) };
    default:
      return { ...a, rect: mvr(a.rect, dx, dy) };
  }
}

/** Bögen der Wolke: [Anfang, Ende, Halbmesser]. Die Bögen sitzen auf einem Oval im Rahmen (wie eine gezeichnete
 *  Wolke, nicht ein Rechteck mit Wellen), gegen den Uhrzeigersinn, damit sie sich nach außen wölben.
 *  Bogenzahl nach Umfang: 8 bis 24, bei kleinen Wolken nicht feiner als 14 × Strichstärke. */
export function cloudArcs(r: Rect, width: number): [Pt, Pt, number][] {
  const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
  const umfang = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  if (!umfang) return [];
  const n = Math.max(8, Math.min(24, Math.round(umfang / Math.max(width * 14, umfang / 24))));
  // Punkte in gleichen Abständen auf dem Oval (über die Bogenlänge, nicht über den Winkel)
  const steps = 720, acc: number[] = [0];
  const at = (t: number): Pt => ({ x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) });
  for (let i = 1; i <= steps; i++) {
    const a = at((2 * Math.PI * (i - 1)) / steps), b = at((2 * Math.PI * i) / steps);
    acc.push(acc[i - 1] + Math.hypot(b.x - a.x, b.y - a.y));
  }
  const total = acc[steps];
  const pts: Pt[] = [];
  for (let k = 0, i = 0; k < n; k++) {
    const want = (total * k) / n;
    while (acc[i + 1] < want) i++;
    pts.push(at((2 * Math.PI * (i + (want - acc[i]) / (acc[i + 1] - acc[i] || 1))) / steps));
  }
  return pts.map((p, k) => {
    const q = pts[(k + 1) % n];
    return [p, q, Math.hypot(q.x - p.x, q.y - p.y) * 0.56];
  });
}

/** Linienzüge von Wolke, Haken und Kreuz im PDF-Raum – dieselben für Anzeige und Datei */
export function symbolLines(a: Extract<Annot, { type: "cloud" | "check" | "cross" }>): Pt[][] {
  const r = a.rect;
  if (a.type === "cloud") {
    // jeder Bogen nach außen gewölbt, als kurzer Linienzug
    return [cloudArcs(r, a.width).flatMap(([p0, p1, rad], i) => {
      const mx = (p0.x + p1.x) / 2, my = (p0.y + p1.y) / 2, dx = p1.x - p0.x, dy = p1.y - p0.y, l = Math.hypot(dx, dy) || 1;
      const h = Math.sqrt(Math.max(0, rad * rad - (l / 2) ** 2));
      const cx = mx - (dy / l) * h, cy = my + (dx / l) * h;
      const w0 = Math.atan2(p0.y - cy, p0.x - cx);
      let w1 = Math.atan2(p1.y - cy, p1.x - cx);
      if (w1 < w0) w1 += 2 * Math.PI; // Mittelpunkt liegt innen: der kurze Bogen wölbt sich nach außen
      return Array.from({ length: 9 }, (_, k): Pt => ({ x: cx + rad * Math.cos(w0 + ((w1 - w0) * k) / 8), y: cy + rad * Math.sin(w0 + ((w1 - w0) * k) / 8) })).slice(i ? 1 : 0);
    })];
  }
  // Haken/Kreuz in aufrechten Einheiten (u nach rechts, v nach oben, 0…1 im Kasten), dann in die Laufrichtung gedreht
  const rad = (a.angle * Math.PI) / 180, turned = Math.round(a.angle) % 180 !== 0;
  const bw = turned ? r.h : r.w, bh = turned ? r.w : r.h;
  const R = { x: Math.cos(rad), y: Math.sin(rad) }, U = { x: -Math.sin(rad), y: Math.cos(rad) };
  const c = { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  const at = (u: number, v: number): Pt => ({ x: c.x + (u - 0.5) * bw * R.x + (v - 0.5) * bh * U.x, y: c.y + (u - 0.5) * bw * R.y + (v - 0.5) * bh * U.y });
  if (a.type === "cross") return [[at(0, 0), at(1, 1)], [at(1, 0), at(0, 1)]];
  return [[at(0, 0.8 / 1.8), at(0.7 / 2.3, 0), at(1, 1)]];
}

/** Striche anderer aus dem Bauportal: nur ansehen, nicht ändern */
export const isLocked = (a: Annot) => !!a.remote && !a.remote.own;

/** Anmerkungen mit einfachem Rechteck lassen sich in der Größe ändern (nicht: zeilenweise Markierungen) */
export function hasRect(a: Annot): a is Extract<Annot, { rect: Rect }> {
  return "rect" in a && !("quads" in a && a.quads?.length);
}

/** Hex-Farbe -> [r,g,b] im Bereich 0..1 */
export function hexToRgb01(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** Schwerpunkt eines Polygons (für Flächenbeschriftung) */
export function centroid(pts: Pt[]): Pt {
  const a = polygonArea(pts);
  if (a < 1e-6) return { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length };
  let cx = 0;
  let cy = 0;
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    cx += (p.x + q.x) * f;
    cy += (p.y + q.y) * f;
    s += f;
  }
  return { x: cx / (3 * s), y: cy / (3 * s) };
}
