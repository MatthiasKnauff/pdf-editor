import { describe, it, expect } from "vitest";
import { PageViewport } from "../src/core/viewport";

// gleiche Werte wie im Rust-Test (rotated.pdf): Crop-Box 100/50–300/200, Quadrat 110..130 / 60..80
const bbox: [number, number, number, number] = [100, 50, 300, 200];

describe("PageViewport", () => {
  it("90° wie PDFium", () => {
    const v = new PageViewport(bbox, 90, 1);
    expect([v.width, v.height]).toEqual([150, 200]);
    expect(v.toView({ x: 120, y: 70 })).toEqual({ x: 20, y: 20 });
  });
  it("180° wie PDFium", () => {
    const v = new PageViewport(bbox, 180, 1);
    expect([v.width, v.height]).toEqual([200, 150]);
    expect(v.toView({ x: 120, y: 70 })).toEqual({ x: 180, y: 20 });
  });
  it("Hin- und Rückrechnung für alle Drehungen", () => {
    for (const r of [0, 90, 180, 270]) {
      const v = new PageViewport(bbox, r, 1.7);
      const p = { x: 133.5, y: 177.25 };
      const back = v.toPdf(v.toView(p));
      expect(back.x).toBeCloseTo(p.x, 6);
      expect(back.y).toBeCloseTo(p.y, 6);
    }
  });
  it("Winkel: rechts auf dem Bildschirm", () => {
    for (const r of [0, 90, 180, 270]) {
      const v = new PageViewport(bbox, r, 1);
      const a = v.toView({ x: 150, y: 100 });
      const rad = (v.screenRightAngle * Math.PI) / 180;
      const b = v.toView({ x: 150 + Math.cos(rad), y: 100 + Math.sin(rad) });
      expect(b.x - a.x).toBeCloseTo(1, 6);
      expect(b.y - a.y).toBeCloseTo(0, 6);
      expect(v.viewAngle(v.screenRightAngle)).toBe(0);
    }
  });
});
