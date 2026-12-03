import type { Pt } from "./types";

/** Sichtbarer Bereich einer Seite im PDF-Raum [x0, y0, x1, y1] */
export type BBox = [number, number, number, number];

/**
 * Umrechnung zwischen PDF-Benutzerraum und Bildschirm-Pixeln einer Seite.
 * Gleiche Konvention wie PDFium beim Zeichnen: Drehung im Uhrzeigersinn,
 * Ursprung oben links. (Durch Rust-Tests mit gedrehten Seiten abgesichert.)
 */
export class PageViewport {
  readonly width: number;
  readonly height: number;

  constructor(
    readonly bbox: BBox,
    /** Gesamtdrehung (PDF-Drehung + Nutzerdrehung), 0/90/180/270 */
    readonly rotation: number,
    /** Pixel pro PDF-Punkt */
    readonly scale: number,
  ) {
    const [x0, y0, x1, y1] = bbox;
    const w = (x1 - x0) * scale;
    const h = (y1 - y0) * scale;
    const turned = rotation % 180 !== 0;
    this.width = turned ? h : w;
    this.height = turned ? w : h;
  }

  /** PDF-Punkt -> Pixel */
  toView(p: Pt): Pt {
    const [x0, y0, x1, y1] = this.bbox;
    const s = this.scale;
    switch (this.rotation) {
      case 90:
        return { x: (p.y - y0) * s, y: (p.x - x0) * s };
      case 180:
        return { x: (x1 - p.x) * s, y: (p.y - y0) * s };
      case 270:
        return { x: (y1 - p.y) * s, y: (x1 - p.x) * s };
      default:
        return { x: (p.x - x0) * s, y: (y1 - p.y) * s };
    }
  }

  /** Pixel -> PDF-Punkt */
  toPdf(v: Pt): Pt {
    const [x0, y0, x1, y1] = this.bbox;
    const s = this.scale;
    switch (this.rotation) {
      case 90:
        return { x: v.y / s + x0, y: v.x / s + y0 };
      case 180:
        return { x: x1 - v.x / s, y: v.y / s + y0 };
      case 270:
        return { x: x1 - v.y / s, y: y1 - v.x / s };
      default:
        return { x: v.x / s + x0, y: y1 - v.y / s };
    }
  }

  /** Richtung „nach rechts auf dem Bildschirm“ als Winkel im PDF-Raum (Grad, gegen Uhrzeigersinn) */
  get screenRightAngle(): number {
    return this.rotation % 360;
  }

  /** Winkel im PDF-Raum -> Drehung auf dem Bildschirm (Grad, im Uhrzeigersinn wie CSS/SVG) */
  viewAngle(pdfAngle: number): number {
    return (((this.rotation - pdfAngle) % 360) + 360) % 360;
  }

  /** Rechteck im PDF-Raum -> Pixel-Rechteck */
  rectToView(r: { x: number; y: number; w: number; h: number }) {
    const a = this.toView({ x: r.x, y: r.y });
    const b = this.toView({ x: r.x + r.w, y: r.y + r.h });
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
  }
}
