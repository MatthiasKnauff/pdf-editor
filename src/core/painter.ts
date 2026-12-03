// Zeichner für Anmerkungs-Darstellungen (PDF „Appearance Streams“).
// Sammelt PDF-Operatoren, benötigte Ressourcen (Schriften, Bilder, Transparenz)
// und den umgebenden Rahmen – dieselbe Darstellung dient als echte Anmerkung
// oder (eingebrannt) als Teil des Seiteninhalts.

import {
  PDFDocument,
  PDFFont,
  PDFImage,
  PDFName,
  PDFOperator,
  PDFRef,
  BlendMode,
  LineCapStyle,
  LineJoinStyle,
  rgb,
  degrees,
  drawEllipse,
  drawRectangle,
  drawText,
  pushGraphicsState,
  popGraphicsState,
  concatTransformationMatrix,
  setStrokingRgbColor,
  setFillingRgbColor,
  setLineWidth,
  setLineCap,
  setLineJoin,
  setGraphicsState,
  moveTo,
  lineTo,
  closePath,
  stroke,
  fill,
  drawObject,
} from "pdf-lib";
import type { Pt, Rect } from "./types";
import { hexToRgb01 } from "./geometry";

type M = [number, number, number, number, number, number];
const mul = (a: M, b: M): M => [
  a[0] * b[0] + a[1] * b[2],
  a[0] * b[1] + a[1] * b[3],
  a[2] * b[0] + a[3] * b[2],
  a[2] * b[1] + a[3] * b[3],
  a[4] * b[0] + a[5] * b[2] + b[4],
  a[4] * b[1] + a[5] * b[3] + b[5],
];

export const col = (hex: string) => rgb(...hexToRgb01(hex));

export class Painter {
  readonly ops: PDFOperator[] = [];
  private fonts = new Map<PDFRef, string>();
  private images = new Map<PDFRef, string>();
  private states = new Map<string, string>();
  private ctm: M = [1, 0, 0, 1, 0, 0];
  private stack: M[] = [];
  private box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };

  constructor(private doc: PDFDocument) {}

  /** Punkt (lokal) in den Rahmen aufnehmen, mit Rand */
  private grow(x: number, y: number, pad = 0) {
    const m = this.ctm;
    const px = m[0] * x + m[2] * y + m[4];
    const py = m[1] * x + m[3] * y + m[5];
    const b = this.box;
    b.x0 = Math.min(b.x0, px - pad);
    b.y0 = Math.min(b.y0, py - pad);
    b.x1 = Math.max(b.x1, px + pad);
    b.y1 = Math.max(b.y1, py + pad);
  }

  get empty() {
    return !isFinite(this.box.x0);
  }

  /** umgebender Rahmen im PDF-Raum [x0, y0, x1, y1] */
  bbox(margin = 1): [number, number, number, number] {
    const b = this.box;
    return [b.x0 - margin, b.y0 - margin, b.x1 + margin, b.y1 + margin];
  }

  private fontName(f: PDFFont) {
    let n = this.fonts.get(f.ref);
    if (!n) {
      n = `F${this.fonts.size}`;
      this.fonts.set(f.ref, n);
    }
    return n;
  }

  private imageName(img: PDFImage) {
    let n = this.images.get(img.ref);
    if (!n) {
      n = `Im${this.images.size}`;
      this.images.set(img.ref, n);
    }
    return n;
  }

  /** Transparenz/Füllmodus als Grafikzustand */
  private gs(opacity: number, blend?: BlendMode): string {
    const key = `${opacity}|${blend ?? ""}`;
    let n = this.states.get(key);
    if (!n) {
      n = `GS${this.states.size}`;
      this.states.set(key, n);
    }
    return n;
  }

  resources() {
    const ctx = this.doc.context;
    const res: Record<string, unknown> = {};
    if (this.fonts.size) res.Font = Object.fromEntries([...this.fonts].map(([ref, n]) => [n, ref]));
    if (this.images.size) res.XObject = Object.fromEntries([...this.images].map(([ref, n]) => [n, ref]));
    if (this.states.size)
      res.ExtGState = Object.fromEntries(
        [...this.states].map(([key, n]) => {
          const [op, blend] = key.split("|");
          const d: Record<string, unknown> = { Type: "ExtGState", ca: Number(op), CA: Number(op) };
          if (blend) d.BM = blend;
          return [n, ctx.obj(d as never)];
        }),
      );
    return ctx.obj(res as never);
  }

  // ---- Transformation ----
  push(a: number, b: number, c: number, d: number, e: number, f: number) {
    this.stack.push(this.ctm);
    this.ctm = mul([a, b, c, d, e, f], this.ctm);
    this.ops.push(pushGraphicsState(), concatTransformationMatrix(a, b, c, d, e, f));
  }
  pop() {
    this.ctm = this.stack.pop() ?? [1, 0, 0, 1, 0, 0];
    this.ops.push(popGraphicsState());
  }
  /** lokales System: Ursprung (x, y), gedreht um angle Grad, optional waagerecht gestreckt */
  frame(x: number, y: number, angle: number, draw: () => void, sx = 1) {
    const r = (angle * Math.PI) / 180;
    const c = Math.cos(r);
    const s = Math.sin(r);
    this.push(c * sx, s * sx, -s, c, x, y);
    draw();
    this.pop();
  }

  // ---- Zeichnen ----
  polyline(pts: Pt[], color: string, width: number, closed = false, opacity = 1) {
    if (pts.length < 2) return;
    const [r, g, b] = hexToRgb01(color);
    for (const p of pts) this.grow(p.x, p.y, width / 2 + 1);
    this.ops.push(
      pushGraphicsState(),
      ...(opacity < 1 ? [setGraphicsState(this.gs(opacity))] : []),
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

  polygon(pts: Pt[], color: string, opacity = 1) {
    if (pts.length < 3) return;
    const [r, g, b] = hexToRgb01(color);
    for (const p of pts) this.grow(p.x, p.y);
    this.ops.push(
      pushGraphicsState(),
      ...(opacity < 1 ? [setGraphicsState(this.gs(opacity))] : []),
      setFillingRgbColor(r, g, b),
      moveTo(pts[0].x, pts[0].y),
      ...pts.slice(1).map((p) => lineTo(p.x, p.y)),
      closePath(),
      fill(),
      popGraphicsState(),
    );
  }

  rect(r: Rect, o: { stroke?: string; width?: number; fill?: string; opacity?: number; blend?: BlendMode }) {
    const w = o.stroke ? o.width ?? 1 : 0;
    this.grow(r.x, r.y, w);
    this.grow(r.x + r.w, r.y + r.h, w);
    const gsName = (o.opacity ?? 1) < 1 || o.blend ? this.gs(o.opacity ?? 1, o.blend) : undefined;
    this.ops.push(
      ...drawRectangle({
        x: r.x, y: r.y, width: r.w, height: r.h,
        borderWidth: w, color: o.fill ? col(o.fill) : undefined, borderColor: o.stroke ? col(o.stroke) : undefined,
        rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0), graphicsState: gsName,
      }),
    );
  }

  ellipse(r: Rect, o: { stroke?: string; width?: number; fill?: string }) {
    const w = o.stroke ? o.width ?? 1 : 0;
    this.grow(r.x, r.y, w);
    this.grow(r.x + r.w, r.y + r.h, w);
    this.ops.push(
      ...drawEllipse({
        x: r.x + r.w / 2, y: r.y + r.h / 2, xScale: r.w / 2, yScale: r.h / 2,
        borderWidth: w, color: o.fill ? col(o.fill) : undefined, borderColor: o.stroke ? col(o.stroke) : undefined,
      }),
    );
  }

  text(t: string, font: PDFFont, size: number, x: number, y: number, o: { color?: string; angle?: number; opacity?: number } = {}) {
    if (!t) return;
    const w = font.widthOfTextAtSize(t, size);
    const asc = font.heightAtSize(size, { descender: false });
    const desc = size * 0.25;
    this.frame(x, y, o.angle ?? 0, () => {
      this.grow(0, -desc);
      this.grow(w, asc);
      this.ops.push(
        ...drawText(font.encodeText(t), {
          color: col(o.color ?? "#000000"), font: this.fontName(font), size,
          rotate: degrees(0), xSkew: degrees(0), ySkew: degrees(0), x: 0, y: 0,
          graphicsState: (o.opacity ?? 1) < 1 ? this.gs(o.opacity ?? 1) : undefined,
        }),
      );
    });
  }

  image(img: PDFImage, x: number, y: number, w: number, h: number) {
    this.grow(x, y);
    this.grow(x + w, y + h);
    this.ops.push(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, y), drawObject(PDFName.of(this.imageName(img))), popGraphicsState());
  }
}
